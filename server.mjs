import http from "node:http";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";
import {
  DEFAULT_ROUNDS,
  ENGINE_VERSION,
  PROTOCOL_VERSION,
  RULES_VERSION,
} from "./src/engine/constants.mjs";
import {
  HttpAgent,
  normalizeMatchConfig,
  runMatch,
} from "./src/referee/match.mjs";
import {
  applyHumanAction,
  createHumanMatch,
  humanMatchSnapshot,
} from "./src/referee/human-match.mjs";
import {
  PRACTICE_BOTS,
  createLocalAgent,
  createPracticeBot,
} from "./src/bots/index.mjs";

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(ROOT, "public");
const DOCS_DIR = path.join(ROOT, "docs");
const MAX_BODY_BYTES = 64 * 1024;
const MAX_MATCHES = 40;
const MAX_HUMAN_MATCHES = 20;
const PORT = Number(process.env.PORT ?? 3000);
const HOST = process.env.HOST ?? "127.0.0.1";

const matches = new Map();
const humanMatches = new Map();

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".md": "text/markdown; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
};

function json(res, status, body) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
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
        reject(new Error("请求体过大"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (chunks.length === 0) {
        resolve({});
        return;
      }
      try {
        const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
          reject(new Error("请求体必须是 JSON 对象"));
          return;
        }
        resolve(parsed);
      } catch {
        reject(new Error("请求体不是合法 JSON"));
      }
    });
    req.on("error", reject);
  });
}

function makeSseWriter(res) {
  return (event) => {
    res.write(`data: ${JSON.stringify(event)}\n\n`);
  };
}

function broadcast(record, event) {
  for (const response of record.subscribers) {
    try {
      makeSseWriter(response)(event);
    } catch {
      record.subscribers.delete(response);
    }
  }
}

function closeSubscribers(record) {
  for (const response of record.subscribers) {
    if (response.__tuSeHeartbeat) clearInterval(response.__tuSeHeartbeat);
    try {
      response.end();
    } catch {
      // already closed
    }
  }
  record.subscribers.clear();
}

function evictOldMatches() {
  if (matches.size <= MAX_MATCHES) return;
  const candidates = [...matches.values()]
    .filter((record) => record.status !== "running")
    .sort((a, b) => a.createdAt - b.createdAt);
  while (matches.size > MAX_MATCHES && candidates.length > 0) {
    matches.delete(candidates.shift().id);
  }
}

function evictOldHumanMatches() {
  if (humanMatches.size <= MAX_HUMAN_MATCHES) return;
  const candidates = [...humanMatches.values()].sort(
    (a, b) => a.createdAt - b.createdAt,
  );
  while (humanMatches.size > MAX_HUMAN_MATCHES) {
    const victim =
      candidates.find((record) => record.status !== "playing") ?? candidates[0];
    if (!victim) break;
    humanMatches.delete(victim.id);
    candidates.splice(candidates.indexOf(victim), 1);
  }
}

function startHumanMatch(body) {
  const rawConfig =
    body.config && typeof body.config === "object" ? body.config : {};
  const bot = body.bot === undefined ? "greedy" : String(body.bot);
  const humanPlayer =
    body.humanPlayer === undefined ? 0 : Number(body.humanPlayer);
  const record = createHumanMatch({
    config: rawConfig,
    bot,
    humanPlayer,
  });
  humanMatches.set(record.id, record);
  evictOldHumanMatches();
  return record;
}

function buildAgents(playerSpecs, config) {
  if (!Array.isArray(playerSpecs) || playerSpecs.length !== 2) {
    throw new Error("players 必须包含两个玩家");
  }
  return playerSpecs.map((spec, playerId) => {
    if (!spec || typeof spec !== "object") {
      throw new Error(`玩家 ${playerId} 配置无效`);
    }
    if (spec.kind === "local") {
      const botId = spec.bot === undefined ? "random" : String(spec.bot);
      return createLocalAgent({
        playerId,
        bot: createPracticeBot(botId),
      });
    }
    if (spec.kind === "http") {
      if (typeof spec.url !== "string" || !spec.url.trim()) {
        throw new Error(`玩家 ${playerId} 缺少外部 AI 地址`);
      }
      return new HttpAgent({
        baseUrl: spec.url.trim(),
        playerId,
        timeoutMs: config.timeoutMs,
      });
    }
    throw new Error(`玩家 ${playerId} 的 kind 必须是 local 或 http`);
  });
}

async function startMatch(body) {
  const rawConfig =
    body.config && typeof body.config === "object" ? body.config : {};
  const config = normalizeMatchConfig(rawConfig);
  const agents = buildAgents(body.players, config);
  const matchId = randomUUID();
  const record = {
    id: matchId,
    status: "running",
    config,
    events: [],
    subscribers: new Set(),
    replay: null,
    result: null,
    error: null,
    endEvent: null,
    createdAt: Date.now(),
  };
  matches.set(matchId, record);
  evictOldMatches();

  runMatch({
    agents,
    config,
    matchId,
    onEvent(event) {
      if (event.type === "match_end") {
        record.endEvent = event;
        return;
      }
      record.events.push(event);
      broadcast(record, event);
    },
    onLog(message) {
      console.log(`[match ${matchId.slice(0, 8)}] ${message}`);
    },
  })
    .then(({ replay, result }) => {
      record.replay = replay;
      record.result = result;
      record.status = "finished";
      if (record.endEvent) {
        record.events.push(record.endEvent);
        broadcast(record, record.endEvent);
      }
      closeSubscribers(record);
    })
    .catch((error) => {
      record.status = "error";
      record.error = error instanceof Error ? error.message : String(error);
      const event = {
        type: "match_error",
        matchId,
        message: record.error,
      };
      record.events.push(event);
      broadcast(record, event);
      closeSubscribers(record);
      console.error(`[match ${matchId.slice(0, 8)}] 失败`, error);
    });

  return { matchId, config };
}

async function serveStatic(req, res, pathname) {
  let baseDir = PUBLIC_DIR;
  let relative = pathname === "/" ? "index.html" : pathname.replace(/^\/+/, "");
  if (relative === "docs") {
    res.writeHead(302, { location: "/docs/" });
    res.end();
    return;
  }
  if (relative.startsWith("docs/")) {
    baseDir = DOCS_DIR;
    relative = relative.slice("docs/".length);
    if (!relative || relative.endsWith("/")) relative += "index.html";
  }

  const filePath = path.resolve(baseDir, relative);
  const relativeCheck = path.relative(baseDir, filePath);
  if (relativeCheck.startsWith("..") || path.isAbsolute(relativeCheck)) {
    json(res, 403, { error: "Forbidden" });
    return;
  }

  try {
    const content = await readFile(filePath);
    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, {
      "content-type": MIME[ext] ?? "application/octet-stream",
      "cache-control": "no-cache",
      "x-content-type-options": "nosniff",
      "content-security-policy":
        "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'",
      "referrer-policy": "no-referrer",
    });
    res.end(content);
  } catch (error) {
    if (error && error.code === "ENOENT") {
      json(res, 404, { error: "Not found" });
    } else {
      json(res, 500, { error: "读取文件失败" });
    }
  }
}

function serveSse(req, res, matchId) {
  const record = matches.get(matchId);
  if (!record) {
    json(res, 404, { error: "对局不存在" });
    return;
  }
  res.writeHead(200, {
    "content-type": "text/event-stream; charset=utf-8",
    "cache-control": "no-cache, no-transform",
    connection: "keep-alive",
    "x-accel-buffering": "no",
    "x-content-type-options": "nosniff",
  });
  res.write(": connected\n\n");
  const write = makeSseWriter(res);
  for (const event of record.events) {
    write(event);
  }
  if (record.status === "finished" || record.status === "error") {
    res.end();
    return;
  }

  record.subscribers.add(res);
  res.__tuSeHeartbeat = setInterval(() => {
    try {
      res.write(": ping\n\n");
    } catch {
      clearInterval(res.__tuSeHeartbeat);
      record.subscribers.delete(res);
    }
  }, 15000);

  req.on("close", () => {
    if (res.__tuSeHeartbeat) clearInterval(res.__tuSeHeartbeat);
    record.subscribers.delete(res);
  });
}

export function createSandboxServer() {
  return http.createServer(handleRequest);
}

async function handleRequest(req, res) {
  const method = req.method ?? "GET";

  try {
    const url = new URL(req.url ?? "/", `http://${req.headers.host ?? "localhost"}`);
    const pathname = decodeURIComponent(url.pathname);
    if (method === "GET" && pathname === "/api/health") {
      json(res, 200, {
        ok: true,
        protocol: PROTOCOL_VERSION,
        rulesVersion: RULES_VERSION,
        engineVersion: ENGINE_VERSION,
        bots: PRACTICE_BOTS,
        modes: ["ai", "human"],
        defaults: {
          rounds: DEFAULT_ROUNDS,
          wallPairs: 8,
          timeoutMs: 1000,
          faultLimit: 3,
        },
      });
      return;
    }

    if (method === "POST" && pathname === "/api/matches") {
      const body = await readJsonBody(req);
      const { matchId, config } = await startMatch(body);
      json(res, 202, { id: matchId, status: "running", config });
      return;
    }

    if (method === "POST" && pathname === "/api/human-matches") {
      const body = await readJsonBody(req);
      const record = startHumanMatch(body);
      json(res, 201, {
        ...humanMatchSnapshot(record),
        event: record.events[0],
      });
      return;
    }

    const humanMoveMatch = pathname.match(
      /^\/api\/human-matches\/([^/]+)\/move$/,
    );
    if (method === "POST" && humanMoveMatch) {
      const record = humanMatches.get(humanMoveMatch[1]);
      if (!record) {
        json(res, 404, { error: "人机对局不存在" });
        return;
      }
      const body = await readJsonBody(req);
      const outcome = applyHumanAction(record, body.action);
      if (!outcome.ok) {
        json(res, outcome.code === "finished" ? 409 : 422, {
          ok: false,
          code: outcome.code,
          reason: outcome.reason ?? null,
          error: outcome.message,
        });
        return;
      }
      json(res, 200, {
        ok: true,
        ...outcome,
        id: record.id,
        status: record.status,
        round: record.state.round,
        totalRounds: record.state.totalRounds,
      });
      return;
    }

    const humanGetMatch = pathname.match(/^\/api\/human-matches\/([^/]+)$/);
    if (method === "GET" && humanGetMatch) {
      const record = humanMatches.get(humanGetMatch[1]);
      if (!record) {
        json(res, 404, { error: "人机对局不存在" });
        return;
      }
      json(res, 200, humanMatchSnapshot(record));
      return;
    }

    const eventMatch = pathname.match(/^\/api\/matches\/([^/]+)\/events$/);
    if (method === "GET" && eventMatch) {
      serveSse(req, res, eventMatch[1]);
      return;
    }

    const matchMatch = pathname.match(/^\/api\/matches\/([^/]+)$/);
    if (method === "GET" && matchMatch) {
      const record = matches.get(matchMatch[1]);
      if (!record) {
        json(res, 404, { error: "对局不存在" });
        return;
      }
      json(res, 200, {
        id: record.id,
        status: record.status,
        config: record.config,
        result: record.result,
        error: record.error,
        replay: record.replay,
      });
      return;
    }

    if (method === "GET") {
      await serveStatic(req, res, pathname);
      return;
    }

    json(res, 405, { error: "Method not allowed" });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (!res.headersSent) {
      json(res, 400, { error: message });
    } else {
      try {
        res.end();
      } catch {
        // ignore
      }
    }
  }
}

const isMain =
  process.argv[1] !== undefined &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMain) {
  const server = createSandboxServer();
  server.listen(PORT, HOST, () => {
    console.log(`涂色 v1 沙盒已启动：http://${HOST}:${PORT}`);
    console.log(`协议 ${PROTOCOL_VERSION} · 规则 ${RULES_VERSION} · 引擎 ${ENGINE_VERSION}`);
  });

  for (const signal of ["SIGINT", "SIGTERM"]) {
    process.on(signal, () => {
      console.log(`\n收到 ${signal}，正在关闭...`);
      for (const record of matches.values()) {
        closeSubscribers(record);
      }
      server.close(() => process.exit(0));
      setTimeout(() => process.exit(0), 1500).unref();
    });
  }
}
