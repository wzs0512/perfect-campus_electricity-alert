"use strict";

const dns = require("node:dns");

dns.setDefaultResultOrder("ipv4first");

const GATEWAY_ENDPOINTS = [
  "https://cloudpaygateway.17wanxiao.com/paygateway/smallpaygateway/trade",
  "https://cloudpaygateway.59wanmei.com:8087/paygateway/smallpaygateway/trade",
];
const USER_AGENT =
  "Mozilla/5.0 (Linux; Android 12; wv) AppleWebKit/537.36 " +
  "(KHTML, like Gecko) Version/4.0 Chrome/110.0 Mobile Safari/537.36 " +
  "Wanxiao/5.8.9 Wmxy/5.8.27";

function loadConfig() {
  const raw = process.env.CONFIG_JSON;
  if (!raw) throw new Error("GitHub Secret CONFIG_JSON 未配置。");
  let config;
  try {
    config = JSON.parse(raw);
  } catch {
    throw new Error("GitHub Secret CONFIG_JSON 不是合法 JSON。");
  }
  if (!config.schoolcode || !config.payproid) {
    throw new Error("配置缺少 schoolcode 或 payproid。");
  }
  if (!config.roomverify && (!config.buildingName || !config.roomNumber)) {
    throw new Error("配置需要 roomverify，或同时提供 buildingName 和 roomNumber。");
  }
  config.threshold = Number(config.threshold || 30);
  config.notifyMode = config.notifyMode || "daily";
  config.channels = Array.isArray(config.channels) ? config.channels : [];
  if (!config.channels.length) throw new Error("配置中没有通知渠道。");
  return config;
}

function gatewayTimestamp() {
  const d = new Date();
  const pad = (value) => String(value).padStart(2, "0");
  return (
    `${String(d.getFullYear()).slice(-2)}-${pad(d.getMonth() + 1)}-` +
    `${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:` +
    `${pad(d.getSeconds())}`
  );
}

function gatewayEndpoints(config) {
  return [
    ...new Set(
      [config.gatewayUrl, ...GATEWAY_ENDPOINTS].filter(Boolean).map(String)
    ),
  ];
}

function errorDetail(error) {
  const cause = error && error.cause ? error.cause : {};
  return [
    error && error.message,
    cause.code && `code=${cause.code}`,
    cause.errno && `errno=${cause.errno}`,
    cause.syscall && `syscall=${cause.syscall}`,
    cause.hostname && `hostname=${cause.hostname}`,
    cause.message && `cause=${cause.message}`,
  ]
    .filter(Boolean)
    .join(" | ");
}

async function gatewayRequestOnce(endpoint, method, bizcontent) {
  const origin = new URL(endpoint).origin;
  const response = await fetch(endpoint, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      Origin: origin,
      Referer: `${origin}/pay/index.html`,
      "user-agent": USER_AGENT,
    },
    body: JSON.stringify({
      method,
      bizcontent: JSON.stringify(bizcontent),
      timestamp: gatewayTimestamp(),
      sourceId: 2,
    }),
    signal: AbortSignal.timeout(25000),
  });
  const text = await response.text();
  if (!response.ok) {
    throw new Error(`云缴费接口 HTTP ${response.status}：${text.slice(0, 160)}`);
  }
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error(`云缴费接口返回了非 JSON 内容：${text.slice(0, 160)}`);
  }
  if (String(data.returncode) !== "SUCCESS") {
    throw new Error(String(data.returnmsg || data.subMsg || "云缴费接口返回失败"));
  }
  return data.businessData;
}

async function gatewayRequest(method, bizcontent, config) {
  const failures = [];
  for (const endpoint of gatewayEndpoints(config)) {
    for (let attempt = 1; attempt <= 2; attempt += 1) {
      try {
        return await gatewayRequestOnce(endpoint, method, bizcontent);
      } catch (error) {
        const host = new URL(endpoint).host;
        failures.push(`${host} 第${attempt}次：${errorDetail(error)}`);
        if (attempt === 1) {
          await new Promise((resolve) => setTimeout(resolve, 1500));
        }
      }
    }
  }
  throw new Error(`云缴费接口不可达。${failures.join("；")}`);
}

async function listRooms(config, optype, parents = {}) {
  return gatewayRequest(
    "samllProgramGetRoom",
    {
      schoolno: String(config.schoolcode),
      optype,
      payproid: String(config.payproid),
      areaid: String(parents.areaid || "0"),
      buildid: String(parents.buildid || "0"),
      unitid: String(parents.unitid || "0"),
      levelid: String(parents.levelid || "0"),
      businesstype: String(config.businesstype || "2"),
      idserial: "",
    },
    config
  );
}

function buildingKey(value) {
  const text = String(value || "")
    .replace(/\s+/g, "")
    .replace(/学生公寓|公寓|宿舍/g, "")
    .replace(/号楼|栋|楼/g, "")
    .replace(/[号区]/g, "");
  const match = text.match(/(\d+)([A-Ca-c])?/);
  if (!match) return text.toLowerCase();
  return `${Number(match[1])}${match[2] ? match[2].toUpperCase() : ""}`;
}

function roomNumberFromName(name) {
  const text = String(name || "").replace(
    /照明|空调|电表|电控|热水|冷水|插座/g,
    ""
  );
  const matches = [...text.matchAll(/(\d+)/g)].map((match) => match[1]);
  return matches.length ? String(Number(matches[matches.length - 1])) : "";
}

async function resolveRooms(config) {
  if (config.roomverify) {
    return [
      {
        roomverify: String(config.roomverify),
        name: String(config.roomLabel || config.roomverify),
      },
    ];
  }

  const areas = await listRooms(config, 1);
  const wantedCampus = String(config.campusName || "").trim();
  const candidateAreas = wantedCampus
    ? areas.filter((area) => String(area.name).includes(wantedCampus))
    : areas;
  if (!candidateAreas.length) throw new Error("没有匹配到校区。");

  const wantedBuilding = buildingKey(config.buildingName);
  const buildings = [];
  for (const area of candidateAreas) {
    const list = await listRooms(config, 2, { areaid: area.id });
    for (const building of list) {
      if (buildingKey(building.name) === wantedBuilding) {
        buildings.push({ ...building, campusName: area.name, areaid: area.id });
      }
    }
  }
  if (!buildings.length) throw new Error("没有匹配到宿舍楼。");
  if (buildings.length > 1) {
    throw new Error("匹配到多个宿舍楼，请在配置中填写 campusName。");
  }

  const building = buildings[0];
  const floors = await listRooms(config, 3, {
    areaid: building.areaid,
    buildid: building.id,
  });
  const wantedRoom = String(Number(config.roomNumber));
  const keyword = String(config.roomKeyword || "").trim();
  const matches = [];
  for (const floor of floors) {
    const rooms = await listRooms(config, 4, {
      areaid: building.areaid,
      buildid: building.id,
      levelid: floor.id,
    });
    for (const room of rooms) {
      if (roomNumberFromName(room.name) !== wantedRoom) continue;
      if (keyword && !String(room.name).includes(keyword)) continue;
      matches.push({
        roomverify: String(room.id),
        name: String(room.name),
        buildingName: building.name,
      });
    }
  }
  if (!matches.length) throw new Error("没有匹配到房间或电表。");
  return matches;
}

async function queryRoomState(config, room) {
  const data = await gatewayRequest(
    "samllProgramGetRoomState",
    {
      payproid: String(config.payproid),
      schoolcode: String(config.schoolcode),
      roomverify: room.roomverify,
      businesstype: String(config.businesstype || "2"),
    },
    config
  );
  const remaining = Number(data && data.quantity);
  if (!Number.isFinite(remaining)) throw new Error("接口没有返回剩余电量。");
  return {
    name: room.name,
    remaining,
    unit: data.quantityunit || "度",
  };
}

function formatBalance(value) {
  return Number(value).toFixed(2).replace(/\.?0+$/, "");
}

function displayRoom(config, room, states) {
  if (config.roomLabel && states.length === 1) return String(config.roomLabel);
  const building = String(config.buildingName || "")
    .replace(/学生公寓/g, "")
    .replace(/公寓/g, "")
    .trim();
  const shown = building
    ? `${building}${config.roomNumber || ""}`
    : room.name;
  return states.length > 1 ? `${shown}（${states.length}个电表）` : shown;
}

function buildMessage(config, rooms, states, testMode) {
  const lowers = states.filter((state) => state.remaining < config.threshold);
  const isLow = lowers.length > 0;
  const roomLabel = displayRoom(config, rooms[0], states);
  const details = states
    .map(
      (state) =>
        `${state.name}：剩余 ${formatBalance(state.remaining)} ${
          state.unit || "度"
        }`
    )
    .join("\n");

  if (testMode) {
    return {
      title: `测试通知：${roomLabel}`,
      content: [
        "【测试通知】完美校园电费查询已连通。",
        details,
        `提醒阈值：${formatBalance(config.threshold)} 度`,
        `测试时间：${new Date().toLocaleString("zh-CN", {
          hour12: false,
        })}`,
      ].join("\n"),
      isLow,
    };
  }

  const minBalance = Math.min(...states.map((state) => state.remaining));
  const titlePrefix = isLow ? "低电费提醒" : "电费查询";
  let title = `${titlePrefix}：${roomLabel} ${formatBalance(minBalance)}度`;
  if (title.length > 32) {
    title = `${titlePrefix}：剩余${formatBalance(minBalance)}度`;
  }
  const content = [
    `【${titlePrefix}】沧州交通学院`,
    details,
    `提醒阈值：${formatBalance(config.threshold)} 度`,
    isLow
      ? "剩余电量已低于阈值，请及时充值，避免突然断电。"
      : "当前电量正常。",
    `查询时间：${new Date().toLocaleString("zh-CN", { hour12: false })}`,
  ].join("\n");
  return { title, content, isLow };
}

async function postForm(url, form) {
  const response = await fetch(url, {
    method: "POST",
    headers: {
      "content-type": "application/x-www-form-urlencoded;charset=UTF-8",
      "user-agent": USER_AGENT,
    },
    body: form,
    signal: AbortSignal.timeout(30000),
  });
  const text = await response.text();
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error("通知接口返回了非 JSON 内容。");
  }
  return data;
}

async function sendServerChan(channel, title, content) {
  const key = String(channel.sendKey || "").trim();
  if (!key) throw new Error("Server酱 SendKey 为空。");
  let url;
  if (/^https?:\/\//i.test(key)) {
    url = key;
  } else if (key.startsWith("sctp")) {
    const match = /^sctp(\d+)t/.exec(key);
    if (!match) throw new Error("Server酱³ SendKey 格式不正确。");
    url = `https://${match[1]}.push.ft07.com/send/${encodeURIComponent(
      key
    )}.send`;
  } else {
    url = `https://sctapi.ftqq.com/${encodeURIComponent(key)}.send`;
  }
  const data = await postForm(url, new URLSearchParams({ title, desp: content }));
  if (Number(data.code) !== 0) {
    throw new Error(String(data.message || data.msg || "Server酱发送失败"));
  }
}

async function sendQmsg(channel, title, content) {
  if (!channel.key || !channel.qq) throw new Error("Qmsg 配置不完整。");
  const data = await postForm(
    `https://qmsg.zendee.cn/send/${encodeURIComponent(channel.key)}`,
    new URLSearchParams({
      qq: String(channel.qq),
      msg: `${title}\n${content}`,
    })
  );
  if (data.success !== true) {
    throw new Error(String(data.msg || data.message || "Qmsg 发送失败"));
  }
}

async function sendWxPusher(channel, title, content) {
  if (!channel.appToken || !channel.uid) {
    throw new Error("WxPusher 配置不完整。");
  }
  const response = await fetch("https://wxpusher.zjiecode.com/api/send/message", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "user-agent": USER_AGENT,
    },
    body: JSON.stringify({
      appToken: channel.appToken,
      content: `${title}\n${content}`,
      summary: title,
      contentType: 1,
      uids: [channel.uid],
    }),
    signal: AbortSignal.timeout(30000),
  });
  const data = await response.json();
  if (Number(data.code) !== 1000 || data.success !== true) {
    throw new Error(String(data.msg || "WxPusher 发送失败"));
  }
}

async function sendPushPlus(channel, title, content) {
  if (!channel.token) throw new Error("PushPlus token 为空。");
  const response = await fetch("https://www.pushplus.plus/send", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "user-agent": USER_AGENT,
    },
    body: JSON.stringify({
      token: channel.token,
      title,
      content,
      template: "txt",
    }),
    signal: AbortSignal.timeout(30000),
  });
  const data = await response.json();
  if (Number(data.code) !== 200) {
    throw new Error(String(data.msg || "PushPlus 发送失败"));
  }
}

async function sendChannel(channel, title, content) {
  switch (channel.type) {
    case "serverchan":
      return sendServerChan(channel, title, content);
    case "qmsg":
      return sendQmsg(channel, title, content);
    case "wxpusher":
      return sendWxPusher(channel, title, content);
    case "pushplus":
      return sendPushPlus(channel, title, content);
    default:
      throw new Error(`不支持的通知渠道：${channel.type}`);
  }
}

async function main() {
  const config = loadConfig();
  let rooms;
  const states = [];
  try {
    rooms = await resolveRooms(config);
    for (const room of rooms) {
      states.push(await queryRoomState(config, room));
    }
  } catch (error) {
    for (const channel of config.channels) {
      try {
        await sendChannel(
          channel,
          "完美校园电费查询失败",
          [
            "今天的自动电费查询没有成功。",
            "请打开 GitHub Actions 查看运行记录，并检查房间配置或云缴费接口。",
          ].join("\n")
        );
      } catch {
        // Keep the original query error in the workflow log.
      }
    }
    throw error;
  }

  const testMode = String(process.env.TEST_NOTIFICATION).toLowerCase() === "true";
  const isLow = states.some((state) => state.remaining < config.threshold);
  const shouldNotify = testMode || config.notifyMode === "daily" || isLow;
  if (!shouldNotify) {
    console.log("CHECK_OK notification_not_required=true");
    return;
  }

  const message = buildMessage(config, rooms, states, testMode);
  for (const channel of config.channels) {
    await sendChannel(channel, message.title, message.content);
  }
  console.log(
    `CHECK_OK notification_sent=true low=${String(
      Boolean(message.isLow)
    ).toLowerCase()}`
  );
}

if (require.main === module) {
  main().catch((error) => {
    const message = String(error.message || error)
      .replace(/[\r\n]+/g, " ")
      .slice(0, 180);
    console.error(`::error::电费查询或通知失败：${message}`);
    process.exitCode = 1;
  });
}

module.exports = {
  buildMessage,
  buildingKey,
  resolveRooms,
  roomNumberFromName,
};
