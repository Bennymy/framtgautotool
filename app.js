const cropMap = {
  radish: { name: "白萝卜", icon: "🌱" },
  carrot: { name: "胡萝卜", icon: "🥕" },
  corn: { name: "玉米", icon: "🌽" },
  wheat: { name: "小麦", icon: "🌾" },
  tomato: { name: "番茄", icon: "🍅" },
};

const cropIds = {
  carrot: "6a018ab17bcc1d7f9f9b3af3",
  radish: "69f85a3a2c24a6892a6110bf",
};

const cropKeyById = Object.fromEntries(Object.entries(cropIds).map(([key, value]) => [value, key]));
const totalPlots = 24;

const mockProtocolState = {
  nextRunAt: Date.now() + 60_000,
  assistantEnabled: false,
  plots: [
    {
      plot_index: 0,
      stage: "mature",
      crop_id: cropIds.radish,
      crop_name: "白萝卜",
      mature_seconds: 60,
      planted_at: new Date(Date.now() - 70_000).toISOString(),
      progress: 1,
    },
  ],
  user: {
    coins: 2050,
    tickets: 2,
    exp: 44,
    level: 1,
    unlocked_plots: 1,
  },
};

const elements = {
  assistantState: document.querySelector("#assistantState"),
  authorizeButton: document.querySelector("#authorizeButton"),
  authState: document.querySelector("#authState"),
  authUser: document.querySelector("#authUser"),
  autoHarvest: document.querySelector("#autoHarvest"),
  autoPlant: document.querySelector("#autoPlant"),
  coinCount: document.querySelector("#coinCount"),
  cropSelect: document.querySelector("#cropSelect"),
  farmGrid: document.querySelector("#farmGrid"),
  gameTokenButton: document.querySelector("#gameTokenButton"),
  gameTokenState: document.querySelector("#gameTokenState"),
  intervalSelect: document.querySelector("#intervalSelect"),
  logList: document.querySelector("#logList"),
  nextRun: document.querySelector("#nextRun"),
  refreshButton: document.querySelector("#refreshButton"),
  settingsForm: document.querySelector("#settingsForm"),
  toggleAssistant: document.querySelector("#toggleAssistant"),
  expCount: document.querySelector("#expCount"),
};

function extractJwt(input) {
  if (!input) return "";
  let text = String(input).trim();

  if (text.startsWith("{")) {
    try {
      const parsed = JSON.parse(text);
      if (parsed && typeof parsed.token === "string") {
        text = parsed.token;
      }
    } catch {
      // not JSON, fall through
    }
  }

  text = text.replace(/^['"]+|['"]+$/g, "");
  text = text.replace(/\s+/g, "");
  return text;
}

let farmState = normalizeFarmState(mockProtocolState);
let timerId = null;
let statusPollId = null;
let lastStatusKey = "";
let assistantSession = JSON.parse(localStorage.getItem("farmtgAssistantSession") || "null");
let gameJwt = extractJwt(localStorage.getItem("farmtgGameJwt") || "");
if (gameJwt) {
  localStorage.setItem("farmtgGameJwt", gameJwt);
}

function getReadyAt(plot) {
  if (!plot.planted_at || !plot.mature_seconds) {
    return Date.now();
  }

  return new Date(plot.planted_at).getTime() + plot.mature_seconds * 1000;
}

function normalizeFarmState(protocolState) {
  if (typeof protocolState.coins === "number") {
    return protocolState;
  }

  const user = protocolState.user || {};
  const plantedByIndex = new Map((protocolState.plots || []).map((plot) => [plot.plot_index, plot]));
  const unlockedPlots = Number(user.unlocked_plots || 0);
  const plots = Array.from({ length: totalPlots }, (_, index) => {
    const planted = plantedByIndex.get(index);

    if (index >= unlockedPlots) {
      return {
        id: index + 1,
        plotIndex: index,
        status: "locked",
      };
    }

    if (!planted) {
      return {
        id: index + 1,
        plotIndex: index,
        status: "empty",
      };
    }

    const readyAt = getReadyAt(planted);
    const status = planted.stage === "mature" || planted.progress >= 1 || readyAt <= Date.now() ? "ready" : "growing";
    const crop = cropKeyById[planted.crop_id] || planted.crop_id || "unknown";

    return {
      id: index + 1,
      plotIndex: index,
      status,
      crop,
      cropName: planted.crop_name || crop,
      readyAt,
    };
  });

  return {
    coins: user.coins ?? 0,
    exp: `${user.exp ?? 0}`,
    level: user.level ?? 1,
    unlockedPlots,
    nextRunAt: protocolState.nextRunAt ?? Date.now() + 60_000,
    assistantEnabled: Boolean(protocolState.assistantEnabled),
    plots,
  };
}

function formatCountdown(time) {
  const diff = Math.max(0, time - Date.now());
  const minutes = Math.floor(diff / 60_000);
  const seconds = Math.floor((diff % 60_000) / 1000);

  if (minutes <= 0) {
    return `${seconds} 秒`;
  }

  return `${minutes} 分 ${seconds} 秒`;
}

function nowLabel() {
  return new Intl.DateTimeFormat("zh-CN", {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).format(new Date());
}

function addLog(message) {
  const item = document.createElement("li");
  const time = document.createElement("time");
  const text = document.createElement("span");

  time.textContent = nowLabel();
  text.textContent = message;
  item.append(time, text);
  elements.logList.prepend(item);

  while (elements.logList.children.length > 40) {
    elements.logList.lastElementChild.remove();
  }
}

function renderPlot(plot) {
  const crop = cropMap[plot.crop] || { name: plot.cropName || "作物", icon: "🌱" };
  const plotButton = document.createElement("button");
  const content = document.createElement("span");
  const icon = document.createElement("span");
  const name = document.createElement("span");
  const time = document.createElement("span");

  plotButton.type = "button";
  plotButton.className = `plot ${plot.status}`;
  plotButton.setAttribute("aria-label", `地块 ${plot.plotIndex + 1}`);

  content.className = "plot-content";
  icon.className = "plot-emoji";
  name.className = "plot-name";
  time.className = "plot-time";

  if (plot.status === "empty") {
    icon.textContent = "＋";
    name.textContent = "空地";
    time.textContent = "可补种";
  } else if (plot.status === "locked") {
    icon.textContent = "🔒";
    name.textContent = "未解锁";
    time.textContent = `#${plot.plotIndex}`;
  } else {
    icon.textContent = crop.icon;
    name.textContent = plot.cropName || crop.name;
    time.textContent = plot.status === "ready" ? "可收获" : formatCountdown(plot.readyAt);
  }

  content.append(icon, name, time);
  plotButton.append(content);
  return plotButton;
}

function render() {
  elements.coinCount.textContent = farmState.coins.toLocaleString("zh-CN");
  elements.expCount.textContent = farmState.exp;
  elements.assistantState.textContent = farmState.assistantEnabled ? "运行中" : "未开启";
  elements.nextRun.textContent = farmState.assistantEnabled
    ? `下次检查：${formatCountdown(farmState.nextRunAt)}`
    : "下次检查：--";
  elements.toggleAssistant.textContent = farmState.assistantEnabled ? "暂停自动托管" : "开启自动托管";
  elements.toggleAssistant.classList.toggle("is-active", farmState.assistantEnabled);
  elements.authState.textContent = assistantSession?.assistantToken ? "已授权" : "未授权";
  elements.authUser.textContent = assistantSession?.user
    ? `${assistantSession.user.username || assistantSession.user.first_name || "Telegram 用户"} · ${assistantSession.user.id}`
    : "--";
  elements.authorizeButton.textContent = assistantSession?.assistantToken ? "重新授权" : "授权自动农场";

  if (elements.gameTokenState) {
    elements.gameTokenState.textContent = gameJwt
      ? `游戏 token：已设置（长度 ${gameJwt.length}）`
      : "游戏 token：未设置";
  }
  if (elements.gameTokenButton) {
    elements.gameTokenButton.textContent = gameJwt ? "更新游戏 token" : "设置游戏 token";
  }

  elements.farmGrid.replaceChildren(...farmState.plots.map(renderPlot));
}

function authedHeaders(extra = {}) {
  const headers = {
    Authorization: `Bearer ${assistantSession.assistantToken}`,
    ...extra,
  };
  if (gameJwt) {
    headers["X-Farmtg-Jwt"] = gameJwt;
  }
  return headers;
}

async function fetchFarmState() {
  if (!assistantSession?.assistantToken) {
    throw new Error("未授权，请先点击\"授权自动农场\"");
  }

  if (!gameJwt) {
    throw new Error("缺少游戏 token，请先点击\"设置游戏 token\"");
  }

  const response = await fetch("/api/assistant/farm-state", {
    headers: authedHeaders(),
  });

  if (!response.ok) {
    const error = await response.json().catch(() => ({ error: "获取农场状态失败" }));
    throw new Error(error.error || "获取农场状态失败");
  }

  return response.json();
}

async function saveAssistantConfig(config) {
  if (assistantSession?.assistantToken) {
    const response = await fetch("/api/assistant/config", {
      method: "POST",
      headers: authedHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify(config),
    });

    if (!response.ok) {
      const error = await response.json().catch(() => ({ error: "保存配置失败" }));
      throw new Error(error.error || "保存配置失败");
    }

    return response.json();
  }

  await new Promise((resolve) => setTimeout(resolve, 220));
  return config;
}

function getTelegramInitData() {
  return window.Telegram?.WebApp?.initData || "";
}

async function authorizeAssistant() {
  const initData = getTelegramInitData();
  const payload = initData ? { initData } : { devUserId: 1612187117 };
  const response = await fetch("/api/assistant/authorize", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify(payload),
  });

  if (!response.ok) {
    const error = await response.json().catch(() => ({ error: "授权失败" }));
    throw new Error(error.error || "授权失败");
  }

  assistantSession = await response.json();
  localStorage.setItem("farmtgAssistantSession", JSON.stringify(assistantSession));
  return assistantSession;
}

const skipReasons = {
  no_empty_plots: "没有空地",
  seed_not_in_inventory: "库存里没有该作物的种子",
  seed_count_zero: "种子数量为 0",
};

function describeServerLog(entry) {
  if (!entry.ok) {
    if (entry.action === "tick_error") {
      return `服务端执行失败：${entry.error}`;
    }
    return `服务端失败：${entry.action}${entry.error ? `（${entry.error}）` : ""}`;
  }
  switch (entry.action) {
    case "scheduler_started":
      return `后台自动托管已启动（每 ${entry.intervalSeconds} 秒检查）`;
    case "scheduler_stopped":
      return "后台自动托管已停止";
    case "harvest_all":
      return `服务端收获：${entry.harvestedCount || 0} 块${entry.failedCount ? `（失败 ${entry.failedCount}）` : ""}`;
    case "plant":
      return `服务端补种：地块 ${entry.plotIndex + 1}（${entry.cropName || ""}）`;
    case "plant_skipped":
      return `服务端跳过补种：${skipReasons[entry.reason] || entry.reason}`;
    case "tick_noop":
      return "服务端检查完成：暂无可执行地块";
    default:
      return `服务端事件：${entry.action}`;
  }
}

function applyServerStatus(status) {
  if (!status) return;
  const wasEnabled = farmState.assistantEnabled;
  farmState.assistantEnabled = Boolean(status.running);
  farmState.nextRunAt = status.nextRunAt || Date.now();

  if (status.lastState?.plots && status.lastState?.user) {
    const fresh = normalizeFarmState({
      plots: status.lastState.plots,
      user: status.lastState.user,
    });
    fresh.assistantEnabled = farmState.assistantEnabled;
    fresh.nextRunAt = farmState.nextRunAt;
    farmState = fresh;
  }

  const logs = status.recentLogs || [];
  const key = logs.map((entry) => entry.at).join("|");
  if (key !== lastStatusKey) {
    const previousLogs = new Set(lastStatusKey ? lastStatusKey.split("|") : []);
    const newLogs = logs.filter((entry) => !previousLogs.has(entry.at)).reverse();
    for (const entry of newLogs) {
      addLog(describeServerLog(entry));
    }
    lastStatusKey = key;
  }

  if (status.lastError && wasEnabled && !status.running) {
    addLog(`后台已停止：${status.lastError}`);
  }
}

async function fetchAssistantStatus() {
  if (!assistantSession?.assistantToken) return null;

  const response = await fetch("/api/assistant/status", {
    headers: authedHeaders(),
  });

  if (!response.ok) {
    const error = await response.json().catch(() => ({ error: "拉取状态失败" }));
    throw new Error(error.error || "拉取状态失败");
  }

  const payload = await response.json();
  return payload.status;
}

async function pollAssistantStatus({ silent = true } = {}) {
  try {
    const status = await fetchAssistantStatus();
    applyServerStatus(status);
  } catch (error) {
    if (!silent) addLog(`状态同步失败：${error.message}`);
  }
  render();
}

async function startBackgroundAssistant(config) {
  const response = await fetch("/api/assistant/start", {
    method: "POST",
    headers: authedHeaders({ "Content-Type": "application/json" }),
    body: JSON.stringify({ config, gameJwt }),
  });

  if (!response.ok) {
    const error = await response.json().catch(() => ({ error: "启动后台托管失败" }));
    throw new Error(error.error || "启动后台托管失败");
  }

  const payload = await response.json();
  applyServerStatus(payload.status);
  return payload.status;
}

async function stopBackgroundAssistant() {
  const response = await fetch("/api/assistant/stop", {
    method: "POST",
    headers: authedHeaders(),
  });

  if (!response.ok) {
    const error = await response.json().catch(() => ({ error: "停止后台托管失败" }));
    throw new Error(error.error || "停止后台托管失败");
  }

  const payload = await response.json();
  applyServerStatus(payload.status);
  return payload.status;
}

function startTimer() {
  clearInterval(timerId);
  timerId = setInterval(() => {
    farmState.plots = farmState.plots.map((plot) => {
      if (plot.status === "growing" && plot.readyAt <= Date.now()) {
        return { ...plot, status: "ready" };
      }

      return plot;
    });

    render();
  }, 1000);
}

function startStatusPolling() {
  clearInterval(statusPollId);
  statusPollId = setInterval(() => {
    if (assistantSession?.assistantToken) {
      pollAssistantStatus({ silent: true });
    }
  }, 5000);
}

elements.refreshButton.addEventListener("click", async () => {
  try {
    farmState = normalizeFarmState(await fetchFarmState());
    addLog("已刷新农场状态");
  } catch (error) {
    addLog(`刷新失败：${error.message}`);
  }
  render();
});

elements.authorizeButton.addEventListener("click", async () => {
  try {
    await authorizeAssistant();
    addLog("授权成功：已获得短期托管令牌");
  } catch (error) {
    addLog(`授权失败：${error.message}`);
    render();
    return;
  }

  try {
    farmState = normalizeFarmState(await fetchFarmState());
    addLog("已加载真实农场状态");
  } catch (error) {
    addLog(`暂无真实数据：${error.message}（仍显示演示数据）`);
  }

  await pollAssistantStatus({ silent: true });
  render();
});

elements.gameTokenButton?.addEventListener("click", async () => {
  const input = prompt(
    "粘贴你在 FarmTG 抓到的游戏 JWT（WS 握手后第一帧 auth 的 token 字段）。留空可清除。",
    gameJwt,
  );
  if (input === null) {
    return;
  }

  gameJwt = extractJwt(input);
  if (gameJwt) {
    const looksLikeJwt = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(gameJwt);
    localStorage.setItem("farmtgGameJwt", gameJwt);
    addLog(
      looksLikeJwt
        ? `已保存游戏 token（长度 ${gameJwt.length}）`
        : `已保存（长度 ${gameJwt.length}），但格式不像 JWT，可能会握手失败`,
    );
  } else {
    localStorage.removeItem("farmtgGameJwt");
    addLog("已清除游戏 token");
  }

  render();

  if (gameJwt && assistantSession?.assistantToken) {
    try {
      farmState = normalizeFarmState(await fetchFarmState());
      addLog("已加载真实农场状态");
      render();
    } catch (error) {
      addLog(`获取真实状态失败：${error.message}`);
    }
  }
});

elements.settingsForm.addEventListener("submit", async (event) => {
  event.preventDefault();

  if (!assistantSession?.assistantToken) {
    addLog("请先点击\"授权自动农场\"");
    return;
  }

  const wantEnable = !farmState.assistantEnabled;
  const config = {
    enabled: wantEnable,
    crop: elements.cropSelect.value,
    cropId: cropIds[elements.cropSelect.value],
    intervalSeconds: Number(elements.intervalSelect.value),
    autoHarvest: elements.autoHarvest.checked,
    autoPlant: elements.autoPlant.checked,
  };

  try {
    if (wantEnable) {
      if (!gameJwt) {
        addLog("缺少游戏 token，请先点击\"设置游戏 token\"");
        return;
      }
      await startBackgroundAssistant(config);
      addLog("自动托管已开启（后台运行，关闭网页不影响）");
    } else {
      await stopBackgroundAssistant();
      addLog("自动托管已暂停");
    }
    render();
  } catch (error) {
    addLog(`保存失败：${error.message}`);
    render();
  }
});

render();
startTimer();
startStatusPolling();
addLog("已载入演示数据。授权后会从后端拉取真实农场状态");

if (assistantSession?.assistantToken) {
  pollAssistantStatus({ silent: false });
}
