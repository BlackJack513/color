#!/usr/bin/env node
/**
 * 星蚀 · 涂色 HTTP 参赛服务。
 *
 * 实现裁判要求的两个接口：
 *   POST /api/hello
 *   POST /api/turn
 *
 * 启动：
 *   node competition/bots/zhanlu/server.mjs
 * 环境变量：
 *   PORT（默认 4100）、HOST（默认 127.0.0.1）、
 *   XINGSHI_BUDGET_MS（每回合搜索预算，默认 90ms）
 */

import http from "node:http";
import { createBot, NAME, VERSION } from "./bot.mjs";

const PROTOCOL = "tuse-1.0";
const MAX_BODY_BYTES = 2 * 1024 * 1024;

const PORT = Number(process.env.PORT ?? 4100);
const HOST = process.env.HOST ?? "127.0.0.1";
const TIME_BUDGET_MS = clampBudget(
  Number(process.env.XINGSHI_BUDGET_MS ?? 90),
);

const bot = createBot({ timeBudgetMs: TIME_BUDGET_MS });

function clampBudget(value) {
  if (!Number.isFinite(value)) return 90;
  return Math.max(10, Math.min(400, value));
}

function sendJson(res, status, body) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(payload),
    "cache-control": "no-store",
    connection: "keep-alive",
  });
  res.end(payload);
}

function readJsonBody(req) {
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

function isEndpoint(pathname) {
  return (
    pathname === "/api/hello" ||
    pathname === "/api/turn" ||
    pathname.endsWith("/api/hello") ||
    pathname.endsWith("/api/turn")
  );
}

const server = http.createServer(async (req, res) => {
  try {
    if (req.method !== "POST") {
      sendJson(res, 405, { error: "Method not allowed" });
      return;
    }

    const url = new URL(req.url ?? "/", `http://${req.headers.host ?? "localhost"}`);
    if (!isEndpoint(url.pathname)) {
      sendJson(res, 404, { error: "Not found" });
      return;
    }

    const body = await readJsonBody(req);

    if (url.pathname.endsWith("/api/hello")) {
      sendJson(res, 200, {
        protocol: PROTOCOL,
        playerId: body?.playerId,
        name: NAME,
        version: VERSION,
      });
      return;
    }

    let action = "WAIT";
    try {
      action = bot.act(body);
    } catch {
      action = "WAIT";
    }
    if (typeof action !== "string") action = "WAIT";
    sendJson(res, 200, { action });
  } catch (error) {
    sendJson(res, 400, {
      error: error instanceof Error ? error.message : String(error),
    });
  }
});

server.keepAliveTimeout = 65_000;
server.headersTimeout = 66_000;

server.listen(PORT, HOST, () => {
  console.log(`星蚀 · 涂色 AI 已启动：http://${HOST}:${PORT}`);
  console.log(`每回合搜索预算 ${TIME_BUDGET_MS}ms，协议 ${PROTOCOL}`);
});

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => {
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 1000).unref();
  });
}
