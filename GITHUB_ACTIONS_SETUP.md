# 沧州交通学院电费查询（GitHub Actions）

这个 fork 已适配沧州交通学院的“云缴费”接口，和原仓库使用的旧版“智能水电”接口不同。

- 学校编码：`768`
- 电费项目：`953`
- 运行时间：每天北京时间 `12:05`（UTC `04:05`）
- 默认发送：每日查询结果；低于阈值时标题会变成“低电费提醒”
- 电脑不需要开机，任务在 GitHub 的服务器上运行

## 一、配置唯一的 Secret

进入仓库：

`Settings` → `Secrets and variables` → `Actions` → `New repository secret`

- Name：`CONFIG_JSON`
- Secret：粘贴下面的 JSON

```json
{
  "schoolcode": "768",
  "payproid": "953",
  "buildingName": "10号楼",
  "roomNumber": "101",
  "threshold": 30,
  "notifyMode": "daily",
  "channels": [
    {
      "type": "serverchan",
      "sendKey": "你的 Server酱 SendKey"
    }
  ]
}
```

把 `buildingName`、`roomNumber` 改成你自己的宿舍。`buildingName` 可以写 `10号楼`、`10号学生公寓`、`16号学生公寓A区` 等。

如果房间名比较特殊（例如 `15号学生公寓A区 / 15A639照明`），推荐写成：

```json
{
  "schoolcode": "768",
  "payproid": "953",
  "buildingName": "15号学生公寓A区",
  "roomNumber": "639",
  "roomKeyword": "照明",
  "threshold": 30,
  "notifyMode": "daily",
  "channels": [
    {
      "type": "serverchan",
      "sendKey": "你的 Server酱 SendKey"
    }
  ]
}
```

`roomKeyword` 可选，用于同一房间号有照明、空调等多个电表时进一步筛选。

## 二、开通免费微信通知（Server酱）

1. 打开 <https://sct.ftqq.com/>
2. 微信扫码登录
3. 复制 `SendKey`
4. 填入上面 JSON 的 `sendKey` 字段
5. 免费版约 5 条/天，本工作流每天 1 条

免费版微信卡片可能只显示标题，所以程序会把房间号和剩余电量放进标题。

## 三、启用 Actions

1. 打开仓库的 `Actions` 标签页
2. 如果提示 fork 的 workflow 未启用，点击启用
3. 选择 `完美校园电费查询`
4. 点击 `Run workflow`
5. 勾选“发送一条测试通知”，运行一次

看到微信测试消息即配置成功。之后每天北京时间 12:05 自动查询并发送。

## 四、可选通知渠道

`channels` 支持：

```json
{ "type": "serverchan", "sendKey": "SCT..." }
```

```json
{ "type": "wxpusher", "appToken": "AT_...", "uid": "UID_..." }
```

```json
{ "type": "qmsg", "key": "Qmsg Key", "qq": "接收QQ号" }
```

PushPlus 仍兼容，但可能需要付费认证，不推荐：

```json
{ "type": "pushplus", "token": "PushPlus token" }
```

可以同时配置多个渠道，程序会全部发送。

## 五、只开启低电量提醒

把 `notifyMode` 改成：

```json
"notifyMode": "low"
```

这样只有低于 `threshold` 时才发送。

## 六、隐私与注意

- `CONFIG_JSON` 是 GitHub 加密 Secret，不会出现在仓库代码或日志里。
- 程序不会输出房间号和剩余电量到 Actions 日志。
- 如果查询接口失败，会尝试发一条“查询失败”通知到已配置渠道。
- GitHub 公共仓库如果连续 60 天没有仓库活动，定时 workflow 可能被自动停用；届时到 Actions 页面手动运行一次即可。
- 这是非官方接口适配，学校和完美校园可能调整接口。

## 七、查询失败时

- 工作流会依次尝试 `cloudpaygateway.17wanxiao.com` 和备用网关 `cloudpaygateway.59wanmei.com:8087`。
- 手动运行 `workflow_dispatch` 时，`Network diagnostics` 步骤会显示 DNS、连接和 TLS 结果，但不会输出房间号或通知密钥。
- 如果提示“没有匹配到房间或电表”，请检查 `buildingName`、`roomNumber`，复杂房间名可增加 `roomKeyword`。
- 如果两个网关都显示连接失败，说明 GitHub 海外服务器无法访问学校接口，此时需要改用本地计划任务或自建代理。
