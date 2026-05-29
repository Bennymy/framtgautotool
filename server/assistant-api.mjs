import http from "node:http";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  createAssistantTokenForTelegramUser,
  verifyAssistantToken,
  verifyTelegramLoginWidgetPayload,
  verifyTelegramMiniAppInitData,
} from "./auth-flow.mjs";
import { FarmtgClient } from "./farmtg-client.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "..");
const port = Number(process.env.PORT || 8787);
const host = process.env.HOST || "127.0.0.1";
const assistantTokenSecret = process.env.ASSISTANT_TOKEN_SECRET || "dev-assistant-secret-change-me";
const botToken = process.env.TG_BOT_TOKEN;
const allowDevAuth = process.env.ALLOW_DEV_AUTH === "1";
const assistantTokenTtlSeconds = Number(process.env.ASSISTANT_TOKEN_TTL || 7 * 24 * 3600);
const configs = new Map();
const runners = new Map();
const RECENT_LOG_LIMIT = 40;

const mimeTypes = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".md": "text/markdown; charset=utf-8",
};

function sendJson(res, status, data) {
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
  });
  res.end(JSON.stringify(data));
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let body = "";
    req.setEncoding("utf8");
    req.on("data", (chunk) => {
      body += chunk;
      if (body.length > 1024 * 1024) {
        reject(new Error("Request body too large"));
        req.destroy();
      }
    });
    req.on("end", () => {
      if (!body) {
        resolve({});
        return;
      }

      try {
        resolve(JSON.parse(body));
      } catch {
        reject(new Error("Invalid JSON body"));
      }
    });
    req.on("error", reject);
  });
}

function getBearerToken(req) {
  const header = req.headers.authorization || "";
  const match = header.match(/^Bearer\s+(.+)$/i);
  return match?.[1] || "";
}

function authenticate(req) {
  const token = getBearerToken(req);
  if (!token) {
    throw new Error("Missing assistant token");
  }

  return verifyAssistantToken(token, assistantTokenSecret);
}

function getGameJwt(req) {
  const raw = req.headers["x-farmtg-jwt"];
  if (!raw) {
    return null;
  }
  return Array.isArray(raw) ? raw[0] : String(raw);
}

function normalizeTelegramUser(user) {
  const id = Number(user.id);
  if (!Number.isFinite(id)) {
    throw new Error("Telegram user id is required");
  }

  return {
    id,
    first_name: user.first_name || "",
    last_name: user.last_name || "",
    username: user.username || "",
    photo_url: user.photo_url || "",
  };
}

async function authorize(req, res) {
  const body = await readBody(req);
  let user;
  let authMode = "telegram";

  if (body.initData) {
    if (!botToken) {
      throw new Error("TG_BOT_TOKEN is not configured");
    }
    ({ user } = verifyTelegramMiniAppInitData(body.initData, botToken));
  } else if (body.telegramLogin) {
    if (!botToken) {
      throw new Error("TG_BOT_TOKEN is not configured");
    }
    ({ user } = verifyTelegramLoginWidgetPayload(body.telegramLogin, botToken));
  } else if (allowDevAuth) {
    authMode = "dev";
    user = {
      id: Number(body.devUserId || 1612187117),
      first_name: "Dev",
      username: "farmtg_dev",
    };
  } else {
    throw new Error("Telegram login data is required");
  }

  const telegramUser = normalizeTelegramUser(user);
  const assistantToken = createAssistantTokenForTelegramUser(telegramUser, assistantTokenSecret, {
    expiresInSeconds: assistantTokenTtlSeconds,
  });

  sendJson(res, 200, {
    assistantToken,
    tokenType: "Bearer",
    expiresIn: assistantTokenTtlSeconds,
    scope: ["farm:read", "farm:harvest", "farm:plant"],
    authMode,
    user: telegramUser,
  });
}

async function saveConfig(req, res) {
  const user = authenticate(req);
  const body = await readBody(req);
  const config = {
    enabled: Boolean(body.enabled),
    cropId: String(body.cropId || body.crop || "69f85a3a2c24a6892a6110bf"),
    intervalSeconds: Math.max(30, Number(body.intervalSeconds || 30)),
    autoHarvest: body.autoHarvest !== false,
    autoPlant: body.autoPlant !== false,
    updatedAt: new Date().toISOString(),
  };

  configs.set(String(user.tg_id), config);

  const runner = runners.get(String(user.tg_id));
  if (runner) {
    const intervalChanged = runner.config?.intervalSeconds !== config.intervalSeconds;
    runner.config = config;
    if (!config.enabled) {
      stopRunner(String(user.tg_id));
    } else if (intervalChanged && runner.running) {
      scheduleNextTick(runner);
    }
  }

  sendJson(res, 200, { ok: true, config });
}

async function getConfig(req, res) {
  const user = authenticate(req);
  sendJson(res, 200, {
    config:
      configs.get(String(user.tg_id)) || {
        enabled: false,
        cropId: "69f85a3a2c24a6892a6110bf",
        intervalSeconds: 30,
        autoHarvest: true,
        autoPlant: true,
      },
  });
}

async function getFarmState(req, res) {
  authenticate(req);
  const farmtgJwt = getGameJwt(req);

  if (!farmtgJwt) {
    sendJson(res, 412, {
      ok: false,
      error: "缺少游戏 token，请先在前端\"设置游戏 token\"粘贴你账号的 FarmTG JWT",
    });
    return;
  }

  const client = new FarmtgClient({ token: farmtgJwt });

  try {
    await client.connect();
    await client.waitForPlots();
    sendJson(res, 200, {
      plots: client.state.plots,
      user: client.state.user,
    });
  } finally {
    client.close();
  }
}

async function executeAutomationTick({ gameJwt, config }) {
  const client = new FarmtgClient({ token: gameJwt });
  const logs = [];

  try {
    await client.connect();
    await client.waitForPlots();

    if (config.autoHarvest && client.getMaturePlots().length > 0) {
      const beforeHarvestVersion = client.plotsVersion;
      const result = await client.harvestAll();
      logs.push({
        action: "harvest_all",
        harvestedCount: result.data?.harvested_count ?? 0,
        failedCount: result.data?.failed_count ?? 0,
      });
      await client.waitForPlots({ afterVersion: beforeHarvestVersion, timeoutMs: 5_000 }).catch(() => {});
    }

    if (config.autoPlant) {
      const inventory = await client.refreshInventory();
      const seed = inventory.find((item) => item.crop_id === config.cropId);
      const emptyPlots = client.getEmptyPlots();
      const plantableCount = Math.min(seed?.count ?? 0, emptyPlots.length);

      if (emptyPlots.length === 0) {
        logs.push({ action: "plant_skipped", reason: "no_empty_plots" });
      } else if (!seed) {
        logs.push({ action: "plant_skipped", reason: "seed_not_in_inventory", cropId: config.cropId });
      } else if (seed.count <= 0) {
        logs.push({ action: "plant_skipped", reason: "seed_count_zero", cropId: config.cropId });
      }

      for (const plotIndex of emptyPlots.slice(0, plantableCount)) {
        const result = await client.plant(plotIndex, config.cropId);
        logs.push({
          action: "plant",
          plotIndex,
          cropName: result.data?.data?.crop_name,
          matureSeconds: result.data?.data?.mature_seconds,
        });
      }
    }

    return { logs, plots: client.state.plots, user: client.state.user };
  } finally {
    client.close();
  }
}

async function runOnce(req, res) {
  const user = authenticate(req);
  const config = configs.get(String(user.tg_id));

  if (!config?.enabled) {
    sendJson(res, 409, { ok: false, error: "Assistant is not enabled" });
    return;
  }

  const runner = runners.get(String(user.tg_id));
  const farmtgJwt = getGameJwt(req) || runner?.gameJwt || null;
  if (!farmtgJwt) {
    sendJson(res, 412, {
      ok: false,
      error: "缺少游戏 token，请先在前端\"设置游戏 token\"粘贴你账号的 FarmTG JWT",
    });
    return;
  }

  const { logs, user: gameUser } = await executeAutomationTick({ gameJwt: farmtgJwt, config });
  sendJson(res, 200, { ok: true, logs, user: gameUser });
}

function recordRunnerLog(runner, entry) {
  runner.recentLogs.unshift({ at: new Date().toISOString(), ...entry });
  if (runner.recentLogs.length > RECENT_LOG_LIMIT) {
    runner.recentLogs.length = RECENT_LOG_LIMIT;
  }
}

function scheduleNextTick(runner) {
  clearTimeout(runner.timer);
  const intervalMs = Math.max(30, runner.config.intervalSeconds) * 1000;
  runner.nextRunAt = Date.now() + intervalMs;
  runner.timer = setTimeout(() => tickRunner(runner.tgId).catch(() => {}), intervalMs);
}

async function tickRunner(tgId) {
  const runner = runners.get(tgId);
  if (!runner || !runner.running) {
    return;
  }

  runner.lastRunAt = Date.now();

  try {
    const { logs, plots, user } = await executeAutomationTick({
      gameJwt: runner.gameJwt,
      config: runner.config,
    });
    runner.lastError = null;
    runner.lastPlots = plots;
    runner.lastUser = user;
    if (logs.length === 0) {
      recordRunnerLog(runner, { ok: true, action: "tick_noop" });
    } else {
      for (const log of logs) {
        recordRunnerLog(runner, { ok: true, ...log });
      }
    }
  } catch (error) {
    runner.lastError = error.message;
    recordRunnerLog(runner, { ok: false, action: "tick_error", error: error.message });
  }

  if (runner.running) {
    scheduleNextTick(runner);
  }
}

function stopRunner(tgId) {
  const runner = runners.get(tgId);
  if (!runner) {
    return null;
  }
  clearTimeout(runner.timer);
  runner.timer = null;
  runner.running = false;
  runner.nextRunAt = null;
  return runner;
}

function serializeRunner(runner) {
  if (!runner) {
    return { running: false, recentLogs: [] };
  }
  return {
    running: runner.running,
    config: runner.config,
    lastRunAt: runner.lastRunAt,
    nextRunAt: runner.nextRunAt,
    lastError: runner.lastError,
    recentLogs: runner.recentLogs,
    lastState: runner.lastPlots
      ? { plots: runner.lastPlots, user: runner.lastUser }
      : null,
  };
}

async function startAssistant(req, res) {
  const user = authenticate(req);
  const body = await readBody(req);
  const gameJwt = (body.gameJwt && String(body.gameJwt)) || getGameJwt(req);

  if (!gameJwt) {
    sendJson(res, 412, {
      ok: false,
      error: "缺少游戏 token，请先在前端\"设置游戏 token\"粘贴你账号的 FarmTG JWT",
    });
    return;
  }

  const incoming = body.config || {};
  const previous = configs.get(String(user.tg_id)) || {};
  const config = {
    enabled: true,
    cropId: String(incoming.cropId || incoming.crop || previous.cropId || "69f85a3a2c24a6892a6110bf"),
    intervalSeconds: Math.max(30, Number(incoming.intervalSeconds || previous.intervalSeconds || 30)),
    autoHarvest: incoming.autoHarvest !== false,
    autoPlant: incoming.autoPlant !== false,
    updatedAt: new Date().toISOString(),
  };
  configs.set(String(user.tg_id), config);

  const tgId = String(user.tg_id);
  const existing = runners.get(tgId);
  if (existing) {
    clearTimeout(existing.timer);
  }
  const runner = existing || {
    tgId,
    recentLogs: [],
    lastError: null,
    lastRunAt: null,
    nextRunAt: null,
    lastPlots: null,
    lastUser: null,
  };
  runner.config = config;
  runner.gameJwt = gameJwt;
  runner.running = true;
  runner.timer = null;
  runners.set(tgId, runner);
  recordRunnerLog(runner, { ok: true, action: "scheduler_started", intervalSeconds: config.intervalSeconds });

  scheduleNextTick(runner);
  setImmediate(() => tickRunner(tgId).catch(() => {}));

  sendJson(res, 200, { ok: true, status: serializeRunner(runner) });
}

async function stopAssistant(req, res) {
  const user = authenticate(req);
  const tgId = String(user.tg_id);
  const runner = stopRunner(tgId);
  const config = configs.get(tgId);
  if (config) {
    config.enabled = false;
    config.updatedAt = new Date().toISOString();
  }
  if (runner) {
    recordRunnerLog(runner, { ok: true, action: "scheduler_stopped" });
  }
  sendJson(res, 200, { ok: true, status: serializeRunner(runner) });
}

async function getStatus(req, res) {
  const user = authenticate(req);
  const runner = runners.get(String(user.tg_id));
  sendJson(res, 200, { status: serializeRunner(runner) });
}

async function serveStatic(req, res) {
  const url = new URL(req.url, `http://${req.headers.host}`);
  const pathname = decodeURIComponent(url.pathname);
  const requestedPath = pathname === "/" ? "/index.html" : pathname;
  const filePath = path.normalize(path.join(rootDir, requestedPath));

  if (!filePath.startsWith(rootDir)) {
    sendJson(res, 403, { error: "Forbidden" });
    return;
  }

  try {
    const file = await fs.readFile(filePath);
    res.writeHead(200, {
      "Content-Type": mimeTypes[path.extname(filePath)] || "application/octet-stream",
    });
    res.end(file);
  } catch {
    sendJson(res, 404, { error: "Not found" });
  }
}

async function handleRequest(req, res) {
  try {
    const url = new URL(req.url, `http://${req.headers.host}`);

    if (req.method === "POST" && url.pathname === "/api/assistant/authorize") {
      await authorize(req, res);
      return;
    }

    if (req.method === "POST" && url.pathname === "/api/assistant/config") {
      await saveConfig(req, res);
      return;
    }

    if (req.method === "GET" && url.pathname === "/api/assistant/config") {
      await getConfig(req, res);
      return;
    }

    if (req.method === "GET" && url.pathname === "/api/assistant/farm-state") {
      await getFarmState(req, res);
      return;
    }

    if (req.method === "POST" && url.pathname === "/api/assistant/run-once") {
      await runOnce(req, res);
      return;
    }

    if (req.method === "POST" && url.pathname === "/api/assistant/start") {
      await startAssistant(req, res);
      return;
    }

    if (req.method === "POST" && url.pathname === "/api/assistant/stop") {
      await stopAssistant(req, res);
      return;
    }

    if (req.method === "GET" && url.pathname === "/api/assistant/status") {
      await getStatus(req, res);
      return;
    }

    if (req.method === "GET" || req.method === "HEAD") {
      await serveStatic(req, res);
      return;
    }

    sendJson(res, 405, { error: "Method not allowed" });
  } catch (error) {
    sendJson(res, 400, { error: error.message });
  }
}

const server = http.createServer(handleRequest);

server.listen(port, host, () => {
  console.log(`FarmTG assistant server: http://${host}:${port}`);
  if (allowDevAuth) {
    console.log("Development auth is enabled with ALLOW_DEV_AUTH=1");
  }
});
