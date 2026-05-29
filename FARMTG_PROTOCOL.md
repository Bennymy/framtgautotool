# FarmTG 抓包协议记录

抓包时间：2026-05-18

## 入口

Telegram Mini App 入口：

```txt
https://t.me/Joyhpyy_bot?startapp=f_43116569
```

游戏 iframe：

```txt
https://farmtg.top/#/
```

## WebSocket

游戏核心操作走 WebSocket。

```txt
wss://farmtg.top/api/game/ws
```

握手要求：

- `Origin: https://farmtg.top`
- 普通浏览器 WebSocket 握手即可
- 握手成功返回 `101 Switching Protocols`

## 认证

WebSocket 建连后第一帧发送：

```json
{
  "type": "auth",
  "token": "<jwt>"
}
```

本次抓到的 token 特征：

- 类型：JWT
- 长度：153

认证成功返回：

```json
{
  "type": "auth_ok"
}
```

生产方案建议：独立网页使用 Telegram Login / Mini App initData 登录你的后端；你的后端校验后签发或换取游戏 JWT，再交给托管 worker 使用。不要让普通用户手动提交 cookie、Telegram 登录态或验证码。

## 初始化动作

认证成功后，前端会连续发送：

```json
{ "type": "action", "rid": "1", "action": "get_inventory", "data": {} }
{ "type": "action", "rid": "2", "action": "get_tool_inventory", "data": {} }
{ "type": "action", "rid": "3", "action": "get_active_pet", "data": {} }
{ "type": "action", "rid": "4", "action": "get_active_decorations", "data": {} }
{ "type": "action", "rid": "5", "action": "get_pet_inventory", "data": {} }
```

`rid` 是客户端递增请求 ID，响应里会带回同一个 `rid`。

## 地块状态推送

服务端会推送：

```json
{
  "type": "plots",
  "plots": [
    {
      "plot_index": 0,
      "stage": "mature",
      "crop_id": "69f85a3a2c24a6892a6110bf",
      "crop_name": "白萝卜",
      "mature_seconds": 60,
      "planted_at": "2026-05-18T12:54:07Z",
      "harvest_times": 1,
      "max_harvest_times": 1,
      "yield_per_season": 5,
      "progress": 1
    }
  ],
  "user": {
    "coins": 2050,
    "tickets": 2,
    "exp": 44,
    "level": 1,
    "unlocked_plots": 1
  }
}
```

判断规则：

- `stage === "mature"` 或 `progress >= 1`：可收获
- `plots` 数组只包含已种植地块
- 空地可以用 `0..unlocked_plots-1` 减去 `plots[].plot_index` 推导

## 收菜

请求：

```json
{
  "type": "action",
  "rid": "8",
  "action": "harvest_all",
  "data": {}
}
```

响应：

```json
{
  "type": "result",
  "rid": "8",
  "ok": true,
  "data": {
    "harvested_count": 1,
    "cleared_count": 1,
    "failed_count": 0,
    "items": [
      {
        "plot_index": 0,
        "exp_gain": 1,
        "exp": 43,
        "level": 1,
        "yield": 5,
        "withered": true,
        "cleared": true,
        "crop_name": "白萝卜"
      }
    ]
  }
}
```

## 种菜

请求：

```json
{
  "type": "action",
  "rid": "9",
  "action": "plant",
  "data": {
    "plot_index": 0,
    "crop_id": "69f85a3a2c24a6892a6110bf"
  }
}
```

响应：

```json
{
  "type": "result",
  "rid": "9",
  "ok": true,
  "data": {
    "data": {
      "plot_index": 0,
      "crop_id": "69f85a3a2c24a6892a6110bf",
      "crop_name": "白萝卜",
      "mature_seconds": 60,
      "status": "growing",
      "yield_per_season": 5
    }
  }
}
```

## 种子库存

`get_inventory` 返回：

```json
{
  "type": "result",
  "rid": "1",
  "ok": true,
  "data": {
    "data": [
      {
        "crop_id": "69f85a3a2c24a6892a6110bf",
        "count": 8,
        "crop_name": "白萝卜",
        "price": 10,
        "mature_seconds": 60,
        "fruit_coins": 20,
        "harvest_times": 1,
        "yield_per_season": 5,
        "exp_per_season": 1
      }
    ]
  }
}
```

## HTTP 接口

无需认证：

```txt
GET https://farmtg.top/api/config
```

需要 `Authorization`：

```txt
GET https://farmtg.top/api/game/tasks
GET https://farmtg.top/api/game/mails
GET https://farmtg.top/api/game/friend-requests/pending-count
```
