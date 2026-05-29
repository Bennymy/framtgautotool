import fs from "node:fs/promises";

const cdpBase = process.env.CDP_BASE || "http://127.0.0.1:9222";
const outputPath = process.env.CAPTURE_OUT || "/private/tmp/farmtg-network-capture.jsonl";
const attached = new Map();
const requests = new Map();

const sensitiveKeyPattern =
  /(?:auth|authorization|bearer|cookie|hash|initdata|jwt|query_id|secret|session|signature|telegram|tgwebapp|token)/i;
const usefulType = new Set(["Fetch", "XHR", "WebSocket", "Document"]);

function safeParseJson(value) {
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

function redactString(value) {
  if (typeof value !== "string") {
    return value;
  }

  return value
    .replace(/(tgWebAppData=)[^&\s]+/gi, "$1[REDACTED]")
    .replace(/(hash=)[^&\s]+/gi, "$1[REDACTED]")
    .replace(/(signature=)[^&\s]+/gi, "$1[REDACTED]")
    .replace(/(token=)[^&\s]+/gi, "$1[REDACTED]")
    .replace(/(auth(?:orization)?=)[^&\s]+/gi, "$1[REDACTED]")
    .replace(/(Bearer\s+)[A-Za-z0-9._~+/=-]+/gi, "$1[REDACTED]");
}

function redactedMetadata(value) {
  if (typeof value !== "string") {
    return "[REDACTED]";
  }

  let kind = "opaque";
  if (/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(value)) {
    kind = "jwt";
  } else if (value.includes("query_id=") && value.includes("auth_date=")) {
    kind = "telegram_init_data";
  } else if (/^Bearer\s+/i.test(value)) {
    kind = "bearer";
  }

  return `[REDACTED kind=${kind} len=${value.length}]`;
}

function redact(value, key = "") {
  if (value == null) {
    return value;
  }

  if (sensitiveKeyPattern.test(key)) {
    return redactedMetadata(value);
  }

  if (Array.isArray(value)) {
    return value.map((item) => redact(item));
  }

  if (typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([entryKey, entryValue]) => [entryKey, redact(entryValue, entryKey)]));
  }

  return redactString(value);
}

function redactBody(body) {
  if (!body) {
    return body;
  }

  const json = safeParseJson(body);
  if (json) {
    return redact(json);
  }

  const params = new URLSearchParams(body);
  if ([...params.keys()].length) {
    const result = {};
    for (const [key, value] of params.entries()) {
      result[key] = redact(value, key);
    }
    return result;
  }

  return redactString(body);
}

function summarizeUrl(url) {
  try {
    const parsed = new URL(url);
    return `${parsed.origin}${parsed.pathname}`;
  } catch {
    return url;
  }
}

async function appendRecord(record) {
  await fs.appendFile(outputPath, `${JSON.stringify(record)}\n`, "utf8");
}

function createCdpClient(wsUrl) {
  const socket = new WebSocket(wsUrl);
  let id = 0;
  const pending = new Map();

  socket.addEventListener("message", (event) => {
    const message = JSON.parse(event.data);
    if (message.id && pending.has(message.id)) {
      const { resolve, reject } = pending.get(message.id);
      pending.delete(message.id);
      if (message.error) {
        reject(new Error(message.error.message || JSON.stringify(message.error)));
      } else {
        resolve(message.result);
      }
      return;
    }

    socket.dispatchEvent(new MessageEvent("cdp-event", { data: message }));
  });

  return {
    send(method, params = {}) {
      const requestId = ++id;
      socket.send(JSON.stringify({ id: requestId, method, params }));
      return new Promise((resolve, reject) => {
        pending.set(requestId, { resolve, reject });
      });
    },
    onEvent(handler) {
      socket.addEventListener("cdp-event", (event) => handler(event.data));
    },
    ready: new Promise((resolve, reject) => {
      socket.addEventListener("open", resolve, { once: true });
      socket.addEventListener("error", reject, { once: true });
    }),
  };
}

async function getTargets() {
  const response = await fetch(`${cdpBase}/json`);
  if (!response.ok) {
    throw new Error(`Cannot list Chrome targets: ${response.status}`);
  }
  return response.json();
}

async function attachTarget(target) {
  if (!target.webSocketDebuggerUrl || attached.has(target.id)) {
    return;
  }

  if (!["page", "iframe", "webview"].includes(target.type)) {
    return;
  }

  const client = createCdpClient(target.webSocketDebuggerUrl);
  attached.set(target.id, client);
  await client.ready;
  await client.send("Network.enable", { maxPostDataSize: 1024 * 1024 });
  await client.send("Page.enable").catch(() => {});

  console.log(`attached: ${target.type} ${target.title || target.url}`);

  client.onEvent(async (event) => {
    try {
      if (event.method === "Network.requestWillBeSent") {
        const { requestId, request, type, wallTime, initiator } = event.params;
        const record = {
          requestId,
          type,
          method: request.method,
          url: request.url,
          headers: redact(request.headers),
          postData: redactBody(request.postData),
          initiator,
          wallTime,
        };
        requests.set(`${target.id}:${requestId}`, record);
        return;
      }

      if (event.method === "Network.webSocketCreated") {
        const output = {
          capturedAt: new Date().toISOString(),
          target: {
            id: target.id,
            type: target.type,
            title: target.title,
            url: target.url,
          },
          websocket: {
            event: "created",
            requestId: event.params.requestId,
            url: redactString(event.params.url),
          },
        };
        await appendRecord(output);
        console.log(`WS created ${summarizeUrl(event.params.url)}`);
        return;
      }

      if (event.method === "Network.webSocketWillSendHandshakeRequest") {
        const output = {
          capturedAt: new Date().toISOString(),
          target: {
            id: target.id,
            type: target.type,
            title: target.title,
            url: target.url,
          },
          websocket: {
            event: "handshakeRequest",
            requestId: event.params.requestId,
            headers: redact(event.params.request.headers),
          },
        };
        await appendRecord(output);
        console.log(`WS handshake request ${event.params.requestId}`);
        return;
      }

      if (event.method === "Network.webSocketHandshakeResponseReceived") {
        const output = {
          capturedAt: new Date().toISOString(),
          target: {
            id: target.id,
            type: target.type,
            title: target.title,
            url: target.url,
          },
          websocket: {
            event: "handshakeResponse",
            requestId: event.params.requestId,
            status: event.params.response.status,
            statusText: event.params.response.statusText,
            headers: redact(event.params.response.headers),
          },
        };
        await appendRecord(output);
        console.log(`WS handshake response ${event.params.response.status}`);
        return;
      }

      if (event.method === "Network.responseReceived") {
        const key = `${target.id}:${event.params.requestId}`;
        const record = requests.get(key);
        if (!record) {
          return;
        }

        record.response = {
          status: event.params.response.status,
          statusText: event.params.response.statusText,
          mimeType: event.params.response.mimeType,
          headers: redact(event.params.response.headers),
        };
        return;
      }

      if (event.method === "Network.loadingFinished") {
        const key = `${target.id}:${event.params.requestId}`;
        const record = requests.get(key);
        if (!record) {
          return;
        }

        let body = null;
        if (record.type !== "Image" && record.type !== "Stylesheet" && record.type !== "Script") {
          body = await client
            .send("Network.getResponseBody", { requestId: event.params.requestId })
            .then((result) => {
              if (result.base64Encoded) {
                return "[BASE64_BODY_OMITTED]";
              }
              const text = result.body.length > 8000 ? `${result.body.slice(0, 8000)}...[TRUNCATED]` : result.body;
              return redactBody(text);
            })
            .catch(() => null);
        }

        const output = {
          capturedAt: new Date().toISOString(),
          target: {
            id: target.id,
            type: target.type,
            title: target.title,
            url: target.url,
          },
          request: {
            type: record.type,
            method: record.method,
            url: redactString(record.url),
            endpoint: summarizeUrl(record.url),
            headers: record.headers,
            postData: record.postData,
          },
          response: record.response,
          responseBody: body,
        };

        if (usefulType.has(record.type) || record.method !== "GET") {
          await appendRecord(output);
          console.log(`${record.method} ${output.request.endpoint} -> ${record.response?.status ?? "?"}`);
        }

        requests.delete(key);
        return;
      }

      if (event.method === "Network.webSocketFrameSent" || event.method === "Network.webSocketFrameReceived") {
        const output = {
          capturedAt: new Date().toISOString(),
          target: {
            id: target.id,
            type: target.type,
            title: target.title,
            url: target.url,
          },
          websocket: {
            direction: event.method.endsWith("Sent") ? "sent" : "received",
            requestId: event.params.requestId,
            payload: redactBody(event.params.response.payloadData),
          },
        };
        await appendRecord(output);
        console.log(`WS ${output.websocket.direction} ${output.websocket.requestId}`);
      }
    } catch (error) {
      console.error(`capture error: ${error.message}`);
    }
  });
}

async function attachLoop() {
  await fs.writeFile(outputPath, "", "utf8");
  console.log(`writing capture to ${outputPath}`);

  setInterval(async () => {
    try {
      const targets = await getTargets();
      await Promise.all(targets.map(attachTarget));
    } catch (error) {
      console.error(error.message);
    }
  }, 1500);
}

await attachLoop();
