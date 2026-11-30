import { randomUUID, randomBytes } from "node:crypto";
import {
  buildObservation,
  createGame,
  resolveRound,
  validateAction,
} from "../engine/game.mjs";
import {
  API,
  DEFAULT_ROUNDS,
  DEFAULT_WALL_PAIRS,
  ENGINE_VERSION,
  MAX_ROUNDS,
  PLAYER_NAMES,
  PROTOCOL_VERSION,
  RULES_VERSION,
} from "../engine/constants.mjs";

const MAX_NAME_LENGTH = 48;
const MAX_VERSION_LENGTH = 32;
const MAX_ERROR_LENGTH = 500;
const MAX_RESPONSE_BYTES = 1024 * 1024;

export class AgentError extends Error {
  constructor(message, code = "agent") {
    super(message);
    this.name = "AgentError";
    this.code = code;
  }
}

function nowIso() {
  return new Date().toISOString();
}

function cleanText(value, maxLength, fallback = "") {
  if (typeof value !== "string") return fallback;
  const trimmed = value.trim();
  if (!trimmed) return fallback;
  return trimmed.slice(0, maxLength);
}

function cleanErrorMessage(value) {
  const text =
    value instanceof Error
      ? value.message
      : typeof value === "string"
        ? value
        : "未知错误";
  return text.slice(0, MAX_ERROR_LENGTH);
}

function toInteger(value, fallback, min, max, label) {
  const numeric = Number(value);
  if (!Number.isInteger(numeric) || numeric < min || numeric > max) {
    throw new Error(`${label} 必须是 ${min}..${max} 的整数`);
  }
  return numeric;
}

export function normalizeMatchConfig(input = {}) {
  const rounds =
    input.rounds === undefined || input.rounds === null
      ? DEFAULT_ROUNDS
      : toInteger(input.rounds, DEFAULT_ROUNDS, 1, MAX_ROUNDS, "rounds");
  const wallPairs =
    input.wallPairs === undefined || input.wallPairs === null
      ? DEFAULT_WALL_PAIRS
      : toInteger(input.wallPairs, DEFAULT_WALL_PAIRS, 0, 40, "wallPairs");
  const timeoutMs =
    input.timeoutMs === undefined || input.timeoutMs === null
      ? 1000
      : toInteger(input.timeoutMs, 1000, 100, 30000, "timeoutMs");
  const faultLimit =
    input.faultLimit === undefined || input.faultLimit === null
      ? 3
      : toInteger(input.faultLimit, 3, 1, 10, "faultLimit");
  const rawSeed =
    input.seed === undefined || input.seed === null || String(input.seed).trim() === ""
      ? randomBytes(6).toString("hex")
      : String(input.seed).trim();
  if (rawSeed.length > 128) {
    throw new Error("seed 不能超过 128 个字符");
  }
  return {
    seed: rawSeed,
    rounds,
    wallPairs,
    timeoutMs,
    faultLimit,
  };
}

export class HttpAgent {
  constructor({ baseUrl, playerId, timeoutMs = 1000, fetchImpl = globalThis.fetch }) {
    let parsed;
    try {
      parsed = new URL(baseUrl);
    } catch {
      throw new Error("AI 服务地址不是合法 URL");
    }
    if (!["http:", "https:"].includes(parsed.protocol)) {
      throw new Error("AI 服务地址必须使用 http:// 或 https://");
    }
    if (parsed.username || parsed.password) {
      throw new Error("AI 服务地址不能包含用户名或密码");
    }
    if (!parsed.pathname.endsWith("/")) parsed.pathname += "/";
    parsed.search = "";
    parsed.hash = "";
    this.baseUrl = parsed.href;
    this.playerId = playerId;
    this.timeoutMs = timeoutMs;
    this.fetchImpl = fetchImpl;
    this.kind = "http";
    this.name = null;
    this.version = null;
  }

  describe() {
    return {
      id: this.playerId,
      kind: this.kind,
      name: this.name,
      version: this.version,
      endpoint: this.baseUrl,
    };
  }

  async request(path, payload) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const response = await this.fetchImpl(new URL(path.replace(/^\//, ""), this.baseUrl), {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });
      if (!response.ok) {
        throw new AgentError(`HTTP ${response.status}`, "http");
      }
      const text = await response.text();
      if (text.length > MAX_RESPONSE_BYTES) {
        throw new AgentError("响应过大", "protocol");
      }
      let body;
      try {
        body = JSON.parse(text);
      } catch {
        throw new AgentError("响应不是合法 JSON", "protocol");
      }
      if (!body || typeof body !== "object" || Array.isArray(body)) {
        throw new AgentError("响应必须是 JSON 对象", "protocol");
      }
      return body;
    } catch (error) {
      if (error instanceof AgentError) throw error;
      if (error && error.name === "AbortError") {
        throw new AgentError(`请求超时（${this.timeoutMs}ms）`, "timeout");
      }
      throw new AgentError(`请求失败：${cleanErrorMessage(error)}`, "transport");
    } finally {
      clearTimeout(timer);
    }
  }

  async hello({ matchId } = {}) {
    return this.request(API.hello, {
      protocol: PROTOCOL_VERSION,
      playerId: this.playerId,
      matchId: matchId ?? null,
    });
  }

  async turn(observation) {
    const body = await this.request(API.turn, observation);
    if (typeof body.action !== "string") {
      throw new AgentError("响应缺少字符串字段 action", "protocol");
    }
    return body.action;
  }

  async close() {}
}

export function snapshotInitialState(state) {
  return {
    grid: state.grid.slice(),
    players: state.players.map((player) => ({
      id: player.id,
      name: player.name,
      pos: player.pos.slice(),
      score: player.score,
    })),
    map: state.map ? { ...state.map } : null,
  };
}

export function publicAction(entry) {
  return {
    player: entry.playerId,
    requested: entry.requested,
    action: entry.action,
    valid: entry.valid,
    moved: entry.moved,
    from: entry.from.slice(),
    to: entry.to.slice(),
    reason: entry.reason,
    invalidReason: entry.invalidReason,
  };
}

export function publicCaptures(captures) {
  return captures.map((capture) => ({
    player: capture.player,
    cells: capture.cells.slice(),
    count: capture.count,
  }));
}

export function publicPlayers(state) {
  return state.players.map((player) => ({
    id: player.id,
    name: player.name,
    pos: player.pos.slice(),
    score: player.score,
  }));
}

function validateHello(hello, playerId) {
  if (!hello || typeof hello !== "object") {
    throw new AgentError("hello 响应必须是对象", "protocol");
  }
  if (hello.protocol !== PROTOCOL_VERSION) {
    throw new AgentError(
      `协议版本不匹配：期望 ${PROTOCOL_VERSION}，收到 ${String(hello.protocol)}`,
      "protocol",
    );
  }
  if (Number(hello.playerId) !== playerId) {
    throw new AgentError(
      `playerId 不匹配：期望 ${playerId}，收到 ${String(hello.playerId)}`,
      "protocol",
    );
  }
  const name = cleanText(hello.name, MAX_NAME_LENGTH);
  if (!name) {
    throw new AgentError("hello 缺少非空 name", "protocol");
  }
  return {
    name,
    version: cleanText(hello.version, MAX_VERSION_LENGTH, null) ?? null,
  };
}

async function callAgentTurn(agent, observation) {
  try {
    const action = await agent.turn(observation);
    if (typeof action !== "string") {
      throw new AgentError("turn() 必须返回动作字符串", "protocol");
    }
    return { ok: true, action };
  } catch (error) {
    return {
      ok: false,
      code: error instanceof AgentError ? error.code : "agent_error",
      message: cleanErrorMessage(error),
    };
  }
}

function technicalResult(state, faultCounts, faultLimit) {
  const scores = state.players.map((player) => player.score);
  let winner = null;
  const [a, b] = faultCounts;
  if (a >= faultLimit && b >= faultLimit) {
    if (a < b) winner = 0;
    else if (b < a) winner = 1;
  } else if (a >= faultLimit) {
    winner = 1;
  } else if (b >= faultLimit) {
    winner = 0;
  }
  return {
    winner,
    scores,
    reason: "faults",
    faultCounts: [a, b],
    faultLimit,
  };
}

/**
 * Run one complete match between two agents.
 *
 * Agent interface:
 *   hello({protocol, playerId, matchId}) -> {protocol, playerId, name, version?}
 *   turn(observation) -> action string
 *   close() -> void
 *
 * onEvent receives match_start, round and match_end events (live UI).
 * The returned replay contains the initial state, every round and the result.
 */
export async function runMatch({ agents, config = {}, matchId, onEvent, onLog } = {}) {
  if (!Array.isArray(agents) || agents.length !== 2) {
    throw new Error("runMatch 需要恰好两个 agent");
  }
  for (let i = 0; i < agents.length; i += 1) {
    const agent = agents[i];
    if (!agent || typeof agent.hello !== "function" || typeof agent.turn !== "function") {
      throw new Error(`agent ${i} 必须实现 hello() 与 turn()`);
    }
  }

  const cfg = normalizeMatchConfig(config);
  const id = matchId ?? `match-${randomUUID()}`;
  let state = createGame({
    seed: cfg.seed,
    rounds: cfg.rounds,
    wallPairs: cfg.wallPairs,
  });

  const startedAt = nowIso();
  const playerMeta = agents.map((agent, playerId) => ({
    id: playerId,
    kind: agent.kind ?? "unknown",
    name: agent.name ?? PLAYER_NAMES[playerId],
    version: null,
    endpoint: agent.baseUrl ?? null,
  }));

  const replay = {
    replayVersion: 1,
    matchId: id,
    protocol: PROTOCOL_VERSION,
    rulesVersion: RULES_VERSION,
    engineVersion: ENGINE_VERSION,
    createdAt: startedAt,
    seed: cfg.seed,
    totalRounds: cfg.rounds,
    config: {
      timeoutMs: cfg.timeoutMs,
      faultLimit: cfg.faultLimit,
      wallPairs: cfg.wallPairs,
    },
    players: playerMeta,
    initialState: null,
    events: [],
    result: null,
  };

  const emit = (event) => {
    if (typeof onEvent !== "function") return;
    try {
      onEvent(event);
    } catch (error) {
      if (typeof onLog === "function") {
        onLog(`事件回调异常：${cleanErrorMessage(error)}`);
      }
    }
  };
  const log = (message) => {
    if (typeof onLog === "function") onLog(message);
  };

  const faultCounts = [0, 0];
  let result = null;
  let handshakeError = null;

  try {
    const helloResults = await Promise.allSettled(
      agents.map((agent, playerId) =>
        agent.hello({ protocol: PROTOCOL_VERSION, playerId, matchId: id }),
      ),
    );
    const helloErrors = [];

    for (let playerId = 0; playerId < helloResults.length; playerId += 1) {
      const settled = helloResults[playerId];
      if (settled.status === "rejected") {
        helloErrors.push({
          player: playerId,
          message: cleanErrorMessage(settled.reason),
        });
        continue;
      }
      try {
        const info = validateHello(settled.value, playerId);
        playerMeta[playerId].name = info.name;
        playerMeta[playerId].version = info.version;
        state.players[playerId].name = info.name;
      } catch (error) {
        helloErrors.push({
          player: playerId,
          message: cleanErrorMessage(error),
        });
      }
    }

    if (helloErrors.length > 0) {
      handshakeError = helloErrors;
      const failedPlayers = new Set(helloErrors.map((item) => item.player));
      let winner = null;
      if (failedPlayers.size === 1) {
        winner = failedPlayers.has(0) ? 1 : 0;
      }
      result = {
        winner,
        scores: null,
        reason: "handshake",
        errors: helloErrors,
      };
      replay.result = result;
      replay.finishedAt = nowIso();
      emit({
        type: "match_end",
        matchId: id,
        result,
        error: "握手失败",
      });
      return { replay, result };
    }

    replay.initialState = snapshotInitialState(state);
    const startEvent = {
      type: "match_start",
      matchId: id,
      protocol: PROTOCOL_VERSION,
      rulesVersion: RULES_VERSION,
      seed: cfg.seed,
      totalRounds: cfg.rounds,
      timeoutMs: cfg.timeoutMs,
      faultLimit: cfg.faultLimit,
      players: playerMeta.map((player) => ({ ...player })),
      state: replay.initialState,
    };
    replay.events.push(startEvent);
    emit(startEvent);
    log(
      `对局开始 ${id}，种子 ${cfg.seed}，${cfg.rounds} 回合，A=${playerMeta[0].name}，B=${playerMeta[1].name}`,
    );

    let lastPublicRound = null;
    while (state.status === "playing") {
      const observations = agents.map((_, playerId) =>
        buildObservation(state, playerId, {
          matchId: id,
          lastRound: lastPublicRound,
        }),
      );

      const outcomes = await Promise.all(
        agents.map((agent, playerId) => callAgentTurn(agent, observations[playerId])),
      );

      const faults = [];
      const rawActions = outcomes.map((outcome, playerId) => {
        if (outcome.ok) return outcome.action;
        faults.push({
          player: playerId,
          type: outcome.code,
          action: null,
          message: outcome.message,
        });
        return "WAIT";
      });

      for (let playerId = 0; playerId < rawActions.length; playerId += 1) {
        const validation = validateAction(state, playerId, rawActions[playerId]);
        if (!validation.valid) {
          faults.push({
            player: playerId,
            type: "invalid_action",
            action: rawActions[playerId],
            message: `非法动作 ${String(rawActions[playerId])}（${validation.reason}）`,
          });
        }
      }

      for (const fault of faults) {
        faultCounts[fault.player] += 1;
      }

      const roundResult = resolveRound(state, rawActions);
      state = roundResult.state;

      const event = {
        type: "round",
        matchId: id,
        round: state.round,
        actions: roundResult.actions.map(publicAction),
        captures: publicCaptures(roundResult.captures),
        faults,
        grid: state.grid.slice(),
        players: publicPlayers(state),
        scores: state.players.map((player) => player.score),
      };
      replay.events.push(event);
      emit(event);
      lastPublicRound = {
        round: state.round,
        actions: event.actions,
        captures: event.captures,
        scores: event.scores,
      };

      if (faultCounts.some((count) => count >= cfg.faultLimit)) {
        result = technicalResult(state, faultCounts, cfg.faultLimit);
        state.status = "finished";
        state.result = result;
        break;
      }
      if (state.status === "finished") {
        result = state.result;
        break;
      }
    }

    if (!result) {
      result = state.result ?? {
        winner: null,
        scores: state.players.map((player) => player.score),
        reason: "unknown",
      };
    }
    replay.result = result;
    replay.finishedAt = nowIso();
    replay.finalState = snapshotInitialState(state);
    replay.faultCounts = faultCounts.slice();

    emit({
      type: "match_end",
      matchId: id,
      result,
      rounds: state.round,
      faultCounts: faultCounts.slice(),
    });
    log(
      `对局结束 ${id}：${result.reason}，胜者 ${result.winner === null ? "平局" : playerMeta[result.winner].name}，比分 ${result.scores ? result.scores.join(":") : "N/A"}`,
    );
    return { replay, result };
  } finally {
    await Promise.allSettled(
      agents.map((agent) =>
        typeof agent.close === "function" ? agent.close() : undefined,
      ),
    );
    if (handshakeError) {
      log(`握手失败：${handshakeError.map((item) => `${item.player}:${item.message}`).join("; ")}`);
    }
  }
}
