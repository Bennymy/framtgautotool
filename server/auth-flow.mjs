import crypto from "node:crypto";

function base64url(input) {
  return Buffer.from(input)
    .toString("base64")
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/g, "");
}

function base64urlDecode(input) {
  const padded = input.replaceAll("-", "+").replaceAll("_", "/").padEnd(Math.ceil(input.length / 4) * 4, "=");
  return Buffer.from(padded, "base64");
}

function safeEqualHex(left, right) {
  const leftBuffer = Buffer.from(left, "hex");
  const rightBuffer = Buffer.from(right, "hex");

  if (leftBuffer.length !== rightBuffer.length) {
    return false;
  }

  return crypto.timingSafeEqual(leftBuffer, rightBuffer);
}

function getCheckString(params) {
  return [...params.entries()]
    .filter(([key]) => key !== "hash")
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([key, value]) => `${key}=${value}`)
    .join("\n");
}

export function verifyTelegramMiniAppInitData(initData, botToken, { maxAgeSeconds = 86400 } = {}) {
  const params = new URLSearchParams(initData);
  const hash = params.get("hash");
  const authDate = Number(params.get("auth_date") || 0);

  if (!hash || !authDate) {
    throw new Error("Invalid Telegram initData");
  }

  const ageSeconds = Math.floor(Date.now() / 1000) - authDate;
  if (ageSeconds > maxAgeSeconds) {
    throw new Error("Telegram initData expired");
  }

  const secret = crypto.createHmac("sha256", "WebAppData").update(botToken).digest();
  const expected = crypto.createHmac("sha256", secret).update(getCheckString(params)).digest("hex");

  if (!safeEqualHex(expected, hash)) {
    throw new Error("Telegram initData hash mismatch");
  }

  const user = JSON.parse(params.get("user") || "{}");
  return { user, authDate, startParam: params.get("start_param") };
}

export function verifyTelegramLoginWidgetPayload(payload, botToken, { maxAgeSeconds = 86400 } = {}) {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(payload)) {
    if (value !== undefined && value !== null) {
      params.set(key, String(value));
    }
  }

  const hash = params.get("hash");
  const authDate = Number(params.get("auth_date") || 0);

  if (!hash || !authDate) {
    throw new Error("Invalid Telegram login payload");
  }

  const ageSeconds = Math.floor(Date.now() / 1000) - authDate;
  if (ageSeconds > maxAgeSeconds) {
    throw new Error("Telegram login payload expired");
  }

  const secret = crypto.createHash("sha256").update(botToken).digest();
  const expected = crypto.createHmac("sha256", secret).update(getCheckString(params)).digest("hex");

  if (!safeEqualHex(expected, hash)) {
    throw new Error("Telegram login hash mismatch");
  }

  return {
    user: {
      id: Number(payload.id),
      first_name: payload.first_name,
      last_name: payload.last_name,
      username: payload.username,
      photo_url: payload.photo_url,
    },
    authDate,
  };
}

export function signFarmtgJwt(payload, secret, { expiresInSeconds = 3600 } = {}) {
  const now = Math.floor(Date.now() / 1000);
  const header = {
    alg: "HS256",
    typ: "JWT",
  };
  const body = {
    ...payload,
    iat: now,
    exp: now + expiresInSeconds,
  };

  const unsigned = `${base64url(JSON.stringify(header))}.${base64url(JSON.stringify(body))}`;
  const signature = crypto.createHmac("sha256", secret).update(unsigned).digest();

  return `${unsigned}.${base64url(signature)}`;
}

export function verifyJwt(token, secret) {
  const parts = token.split(".");
  if (parts.length !== 3) {
    throw new Error("Invalid JWT");
  }

  const [encodedHeader, encodedPayload, encodedSignature] = parts;
  const unsigned = `${encodedHeader}.${encodedPayload}`;
  const expected = base64url(crypto.createHmac("sha256", secret).update(unsigned).digest());
  const expectedBuffer = Buffer.from(expected);
  const signatureBuffer = Buffer.from(encodedSignature);

  if (expectedBuffer.length !== signatureBuffer.length || !crypto.timingSafeEqual(expectedBuffer, signatureBuffer)) {
    throw new Error("JWT signature mismatch");
  }

  const payload = JSON.parse(base64urlDecode(encodedPayload).toString("utf8"));
  if (payload.exp && Math.floor(Date.now() / 1000) >= payload.exp) {
    throw new Error("JWT expired");
  }

  return payload;
}

export function createFarmtgWsTokenForTelegramUser(telegramUser, jwtSecret) {
  return signFarmtgJwt(
    {
      sub: String(telegramUser.id),
      tg_id: Number(telegramUser.id),
    },
    jwtSecret,
  );
}

export function createAssistantTokenForTelegramUser(telegramUser, secret, { expiresInSeconds = 3600 } = {}) {
  return signFarmtgJwt(
    {
      sub: String(telegramUser.id),
      tg_id: Number(telegramUser.id),
      username: telegramUser.username || "",
      scope: ["farm:read", "farm:harvest", "farm:plant"],
      token_use: "assistant",
    },
    secret,
    { expiresInSeconds },
  );
}

export function verifyAssistantToken(token, secret) {
  const payload = verifyJwt(token, secret);
  if (payload.token_use !== "assistant") {
    throw new Error("JWT is not an assistant token");
  }

  return payload;
}
