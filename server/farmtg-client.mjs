export class FarmtgClient {
  constructor({ token, wsUrl = "wss://farmtg.top/api/game/ws", logger = console }) {
    if (!token) {
      throw new Error("FarmTG token is required");
    }

    this.token = token;
    this.wsUrl = wsUrl;
    this.logger = logger;
    this.rid = 0;
    this.pending = new Map();
    this.plotsVersion = 0;
    this.plotWaiters = new Set();
    this.state = {
      plots: [],
      user: null,
      inventory: [],
    };
  }

  async connect() {
    this.ws = new WebSocket(this.wsUrl, {
      headers: {
        Origin: "https://farmtg.top",
      },
    });

    this.ws.addEventListener("message", (event) => this.handleMessage(event.data));
    this.ws.addEventListener("close", () => this.rejectAll(new Error("FarmTG WebSocket closed")));
    this.ws.addEventListener("error", () => this.rejectAll(new Error("FarmTG WebSocket error")));

    await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error("FarmTG WebSocket connect timeout")), 12_000);
      this.ws.addEventListener(
        "open",
        () => {
          clearTimeout(timeout);
          resolve();
        },
        { once: true },
      );
      this.ws.addEventListener(
        "error",
        () => {
          clearTimeout(timeout);
          reject(new Error("FarmTG WebSocket open failed"));
        },
        { once: true },
      );
    });

    this.send({ type: "auth", token: this.token });
    await this.waitForAuth();
    return this;
  }

  close() {
    this.ws?.close();
  }

  send(payload) {
    this.ws.send(JSON.stringify(payload));
  }

  action(action, data = {}) {
    const rid = String(++this.rid);
    this.send({ type: "action", rid, action, data });

    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        this.pending.delete(rid);
        reject(new Error(`FarmTG action timeout: ${action}`));
      }, 15_000);

      this.pending.set(rid, { action, resolve, reject, timeout });
    });
  }

  async refreshInventory() {
    const result = await this.action("get_inventory");
    this.state.inventory = result?.data?.data ?? result?.data ?? [];
    return this.state.inventory;
  }

  async harvestAll() {
    const result = await this.action("harvest_all");
    this.applyHarvestResult(result);
    return result;
  }

  plant(plotIndex, cropId) {
    return this.action("plant", {
      plot_index: plotIndex,
      crop_id: cropId,
    });
  }

  getMaturePlots() {
    return this.state.plots.filter((plot) => plot.stage === "mature" || plot.progress >= 1);
  }

  getEmptyPlots() {
    const unlocked = this.state.user?.unlocked_plots ?? 0;
    const occupied = new Set(this.state.plots.map((plot) => plot.plot_index));
    const empty = [];

    for (let index = 0; index < unlocked; index += 1) {
      if (!occupied.has(index)) {
        empty.push(index);
      }
    }

    return empty;
  }

  waitForPlots({ timeoutMs = 12_000, afterVersion = null } = {}) {
    if (this.state.user && (afterVersion === null || this.plotsVersion > afterVersion)) {
      return Promise.resolve(this.state);
    }

    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        cleanup();
        reject(new Error("Timed out waiting for FarmTG plots"));
      }, timeoutMs);

      const cleanup = () => {
        clearTimeout(timeout);
        this.plotWaiters.delete(waiter);
      };

      const waiter = {
        afterVersion,
        resolve: () => {
          cleanup();
          resolve(this.state);
        },
      };

      this.plotWaiters.add(waiter);
    });
  }

  waitForAuth() {
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        cleanup();
        reject(new Error("FarmTG auth timeout"));
      }, 12_000);

      const cleanup = () => {
        clearTimeout(timeout);
        this.onAuthOk = null;
      };

      this.onAuthOk = () => {
        cleanup();
        resolve();
      };
    });
  }

  handleMessage(raw) {
    let message;

    try {
      message = JSON.parse(raw);
    } catch {
      this.logger.warn("Ignoring non-JSON FarmTG message");
      return;
    }

    if (message.type === "auth_ok") {
      this.onAuthOk?.();
      return;
    }

    if (message.type === "plots") {
      this.state.plots = message.plots ?? [];
      this.state.user = message.user ?? null;
      this.plotsVersion += 1;
      this.resolvePlotWaiters();
      return;
    }

    if (message.type === "result" && message.rid) {
      const pending = this.pending.get(message.rid);
      if (!pending) {
        return;
      }

      clearTimeout(pending.timeout);
      this.pending.delete(message.rid);

      if (message.ok) {
        pending.resolve(message);
      } else {
        pending.reject(new Error(`FarmTG action failed: ${pending.action}`));
      }
    }
  }

  rejectAll(error) {
    for (const [, pending] of this.pending) {
      clearTimeout(pending.timeout);
      pending.reject(error);
    }
    this.pending.clear();
  }

  applyHarvestResult(result) {
    const items = result?.data?.items || [];
    const cleared = new Set(items.filter((item) => item.cleared || item.withered).map((item) => item.plot_index));

    if (cleared.size === 0) {
      return;
    }

    this.state.plots = this.state.plots.filter((plot) => !cleared.has(plot.plot_index));
    this.plotsVersion += 1;
    this.resolvePlotWaiters();
  }

  resolvePlotWaiters() {
    for (const waiter of [...this.plotWaiters]) {
      if (waiter.afterVersion === null || this.plotsVersion > waiter.afterVersion) {
        waiter.resolve();
      }
    }
  }
}
