# JWT 获取方式

不要从用户浏览器、DevTools、cookie、localStorage 里提取 JWT。给用户使用的独立网页应该由你的后端签发 JWT。

## 正确流程

1. 用户打开独立网页。
2. 用户用 Telegram Login Widget 登录，或从 Telegram Mini App 进入网页。
3. 前端把 Telegram 返回的登录数据发给你的后端。
4. 后端用 Bot Token 校验 Telegram 签名。
5. 校验通过后，后端找到或创建游戏用户。
6. 后端签发 FarmTG WebSocket 可用的 JWT。
7. 自动托管 worker 使用这个 JWT 连接：

```txt
wss://farmtg.top/api/game/ws
```

认证首包：

```json
{
  "type": "auth",
  "token": "<jwt>"
}
```

## 当前示例怎么跑

开发模式：

```bash
cd /Users/benny/Desktop/需求/farm-assistant-web

ALLOW_DEV_AUTH=1 \
ASSISTANT_TOKEN_SECRET="dev-assistant-secret" \
node server/assistant-api.mjs
```

然后打开：

```txt
http://127.0.0.1:8787
```

点击“授权自动农场”。开发模式下后端会模拟一个 Telegram 用户并返回 `assistantToken`。

生产模式：

```bash
TG_BOT_TOKEN="<BotFather 机器人 token>" \
ASSISTANT_TOKEN_SECRET="<assistant token secret>" \
FARMTG_JWT_SECRET="<游戏 WebSocket JWT secret>" \
node server/assistant-api.mjs
```

生产模式下不要设置 `ALLOW_DEV_AUTH=1`。

## 如果是 Telegram Mini App initData

前端拿到：

```js
const initData = window.Telegram.WebApp.initData;
```

发送给后端：

```http
POST /api/auth/telegram-miniapp
Content-Type: application/json
```

```json
{
  "initData": "query_id=...&user=...&auth_date=...&hash=..."
}
```

后端校验并签发：

```js
import {
  createFarmtgWsTokenForTelegramUser,
  verifyTelegramMiniAppInitData,
} from "./server/auth-flow.mjs";

const { user } = verifyTelegramMiniAppInitData(initData, process.env.TG_BOT_TOKEN);
const jwt = createFarmtgWsTokenForTelegramUser(user, process.env.FARMTG_JWT_SECRET);
```

## 如果是独立网页 Login Widget

Telegram Login Widget 会给你的回调地址传这些字段：

```json
{
  "id": "1612187117",
  "first_name": "...",
  "username": "...",
  "auth_date": "1779100000",
  "hash": "..."
}
```

后端校验并签发：

```js
import {
  createFarmtgWsTokenForTelegramUser,
  verifyTelegramLoginWidgetPayload,
} from "./server/auth-flow.mjs";

const { user } = verifyTelegramLoginWidgetPayload(req.body, process.env.TG_BOT_TOKEN);
const jwt = createFarmtgWsTokenForTelegramUser(user, process.env.FARMTG_JWT_SECRET);
```

## 关键点

- `TG_BOT_TOKEN` 是 BotFather 给你的机器人 token，只能放后端。
- `ASSISTANT_TOKEN_SECRET` 是独立网页托管 token 的 secret，只能放后端。
- `FARMTG_JWT_SECRET` 必须和游戏 WebSocket 后端验签用的 secret 一致。
- 浏览器只拿 `assistantToken`，不要拿 FarmTG 游戏 JWT。
- 如果你现有游戏后端已经有登录接口，最好直接复用现有的 JWT 签发函数。
- 如果 WebSocket 后端校验了更多字段，比如 `level`、`username`、`role`、`session_id`，签发 JWT 时要和现有后端保持一致。
- JWT 可以短期有效，比如 1 小时；托管任务执行前由后端刷新或重新签发。
