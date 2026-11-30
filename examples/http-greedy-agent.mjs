#!/usr/bin/env node
/**
 * Reference external AI service for the 1v1 sandbox.
 *
 * It implements the two endpoints the referee needs:
 *   POST /api/hello  -> identity handshake
 *   POST /api/turn   -> choose one action from the observation
 *
 * The strategy is the bundled greedy bot. Replace `chooseAction` with your own
 * algorithm to participate; the protocol does not require this exact file.
 */
import http from "node:http";
import { createGreedyBot } from "../src/bots/index.mjs";
import { PROTOCOL_VERSION } from "../src/engine/constants.mjs";

const PORT = Number(process.env.PORT ?? 4100);
const HOST = process.env.HOST ?? "127.0.0.1";
const NAME = "HTTP 贪心示例";
const VERSION = "1.0.0";
const bot = createGreedyBot();
const MAX_BODY_BYTES = 2 * 1024 * 1024;

function sendJson(res, status, body) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(payload),
    "cache-control": "no-store",
  });
  res.end(payload);
}

async function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(new Error("request body too large"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      try {
        const text = Buffer.concat(chunks).toString("utf8");
        resolve(text ? JSON.parse(text) : {});
      } catch {
        reject(new Error("invalid JSON"));
      }
    });
    req.on("error", reject);
  });
}

function chooseAction(observation) {
  // The bundled bot expects the public observation and returns an action string.
  return bot.act(observation);
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url ?? "/", `http://${req.headers.host ?? "localhost"}`);
    if (req.method !== "POST") {
      sendJson(res, 405, { error: "Method not allowed" });
      return;
    }
    if (url.pathname !== "/api/hello" && url.pathname !== "/api/turn") {
      sendJson(res, 404, { error: "Not found" });
      return;
    }

    const body = await readJsonBody(req);
    if (url.pathname === "/api/hello") {
      sendJson(res, 200, {
        protocol: PROTOCOL_VERSION,
        playerId: body.playerId,
        name: NAME,
        version: VERSION,
      });
      return;
    }

    const action = chooseAction(body);
    sendJson(res, 200, { action });
  } catch (error) {
    sendJson(res, 400, {
      error: error instanceof Error ? error.message : String(error),
    });
  }
});

server.listen(PORT, HOST, () => {
  console.log(`涂色 HTTP AI 示例已启动：http://${HOST}:${PORT}`);
  console.log("在沙盒中把 A 或 B 的地址填成这个 URL。");
});

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => {
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 1000).unref();
  });
}
