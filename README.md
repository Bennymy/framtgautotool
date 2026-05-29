# FarmTG 自动农场控制台

这是一个独立网页原型，用于给 FarmTG 玩家配置自动种菜、自动收菜和查看执行日志。

当前版本使用前端 mock 数据演示交互。接入真实游戏时，建议把“自动执行”放在你的后端服务，而不是让用户浏览器一直在线。

## 文件

- `index.html`：页面结构
- `styles.css`：响应式界面样式
- `app.js`：演示数据、托管开关、地块渲染、mock API 替换点
- `FARMTG_PROTOCOL.md`：本次抓包得到的 WebSocket/HTTP 协议记录
- `AUTH_FLOW.md`：Telegram 登录校验与 JWT 签发方式
- `server/auth-flow.mjs`：Telegram 签名校验和 JWT 签发工具
- `server/assistant-api.mjs`：独立网页后端，提供授权和托管配置接口
- `server/farmtg-client.mjs`：Node WebSocket 客户端骨架
- `server/run-once.mjs`：单次自动收菜、补种 worker 示例

## 推荐真实架构

1. 独立网页负责 Telegram 登录、托管配置、状态展示和日志展示。
2. 后端验证 Telegram 登录数据，生成你的业务会话。
3. 后端定时任务读取用户农场状态。
4. 后端按用户配置调用种菜、收菜逻辑。
5. 网页通过 API 查询状态和日志。

## 必要 API

### 获取农场状态

```http
GET /api/farm/state
Authorization: Bearer <token>
```

```json
{
  "coins": 1650,
  "exp": "36/155",
  "assistantEnabled": true,
  "nextRunAt": 1779123600000,
  "plots": [
    { "id": 1, "status": "ready", "crop": "carrot", "readyAt": 1779123300000 },
    { "id": 2, "status": "growing", "crop": "corn", "readyAt": 1779123900000 },
    { "id": 3, "status": "empty" },
    { "id": 4, "status": "locked" }
  ]
}
```

### 保存托管配置

```http
POST /api/farm/assistant/config
Authorization: Bearer <token>
Content-Type: application/json
```

```json
{
  "enabled": true,
  "crop": "carrot",
  "intervalSeconds": 60,
  "autoHarvest": true,
  "autoPlant": true
}
```

### 获取执行日志

```http
GET /api/farm/assistant/logs?limit=50
Authorization: Bearer <token>
```

```json
{
  "items": [
    {
      "id": "log_1",
      "createdAt": 1779123600000,
      "message": "执行完成：收获 2 块，补种 3 块"
    }
  ]
}
```

## Telegram 登录

独立网页建议使用 Telegram Login Widget，后端必须校验 Telegram 返回数据里的 hash。

后端校验通过后，把 Telegram 用户映射到你的游戏用户，再签发自己的短期 token。

不要让用户提交 Telegram 登录态、cookie、session、二维码截图或验证码。

## 接入位置

在 `app.js` 里替换这两个函数：

```js
async function fetchFarmState() {
  return fetch("/api/farm/state").then((res) => res.json());
}

async function saveAssistantConfig(config) {
  return fetch("/api/farm/assistant/config", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(config),
  }).then((res) => res.json());
}
```

真实上线时，还需要把 token 加进 `Authorization` header。

## Worker 示例

抓包确认游戏操作走 WebSocket。单次 worker 示例：

```bash
FARMTG_JWT="<server-issued-jwt>" \
FARMTG_CROP_ID="69f85a3a2c24a6892a6110bf" \
node server/run-once.mjs
```

行为：

1. 连接 `wss://farmtg.top/api/game/ws`
2. 发送 `{ "type": "auth", "token": "<jwt>" }`
3. 等待 `plots` 状态
4. 有成熟作物时发送 `harvest_all`
5. 有空地且库存足够时发送 `plant`

生产环境不要让用户手动填写 JWT。应由你的后端校验 Telegram 登录后签发/换取 JWT，并把自动托管任务放进队列定时执行。

## 独立网页后端

开发预览：

```bash
cd /Users/benny/Desktop/需求/farm-assistant-web

ALLOW_DEV_AUTH=1 \
ASSISTANT_TOKEN_SECRET="dev-assistant-secret" \
node server/assistant-api.mjs
```

打开：

```txt
http://127.0.0.1:8787
```

可用接口：

```txt
POST /api/assistant/authorize
POST /api/assistant/config
GET  /api/assistant/config
POST /api/assistant/run-once
```

生产环境需要配置：

```bash
TG_BOT_TOKEN="<BotFather token>"
ASSISTANT_TOKEN_SECRET="<assistant token secret>"
FARMTG_JWT_SECRET="<game websocket jwt secret>"
```
