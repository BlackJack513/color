import { randomUUID } from "node:crypto";
import {
  buildObservation,
  createGame,
  resolveRound,
  validateAction,
} from "../engine/game.mjs";
import {
  ENGINE_VERSION,
  PROTOCOL_VERSION,
  RULES_VERSION,
} from "../engine/constants.mjs";
import { createPracticeBot } from "../bots/index.mjs";
import {
  normalizeMatchConfig,
  publicAction,
  publicCaptures,
  publicPlayers,
  snapshotInitialState,
} from "./match.mjs";

export const HUMAN_PLAYER_NAME = "你";

const ILLEGAL_REASONS = {
  wall: "前方是墙",
  out_of_bounds: "前方是地图边界",
  unknown_action: "未知动作",
};

function nowIso() {
  return new Date().toISOString();
}

function snapshotState(state) {
  return {
    round: state.round,
    totalRounds: state.totalRounds,
    grid: state.grid.slice(),
    players: publicPlayers(state),
    map: state.map ? { ...state.map } : null,
    status: state.status,
    result: state.result ?? null,
  };
}

function humanFailure(validation) {
  const reason = ILLEGAL_REASONS[validation.reason] ?? "这个方向走不了";
  return {
    ok: false,
    code: "illegal_action",
    reason: validation.reason,
    message: `${reason}，请换一个方向。`,
  };
}

/**
 * Create a human-vs-bot match. The human is a participant whose action is
 * submitted over HTTP; after every accepted action the bot answers in the same
 * synchronous round. There are no technical fouls: an illegal human direction
 * is rejected without consuming a round, and the bot can only emit legal moves.
 */
export function createHumanMatch({
  config = {},
  bot = "greedy",
  humanPlayer = 0,
  matchId,
} = {}) {
  const cfg = normalizeMatchConfig(config);
  const human = Number(humanPlayer);
  if (human !== 0 && human !== 1) {
    throw new Error("humanPlayer 必须是 0 或 1");
  }
  if (typeof bot !== "string" || !bot.trim()) {
    throw new Error("bot 必须是本地陪练 bot id");
  }
  const botId = bot.trim();
  const botAgent = createPracticeBot(botId);
  const botPlayer = human === 0 ? 1 : 0;
  const id = matchId ?? `human-${randomUUID()}`;
  const state = createGame({
    seed: cfg.seed,
    rounds: cfg.rounds,
    wallPairs: cfg.wallPairs,
  });
  state.players[human].name = HUMAN_PLAYER_NAME;
  state.players[botPlayer].name = botAgent.name;

  const playerMeta = [0, 1].map((playerId) =>
    playerId === human
      ? {
          id: playerId,
          kind: "human",
          name: HUMAN_PLAYER_NAME,
          version: null,
          endpoint: null,
        }
      : {
          id: playerId,
          kind: "local",
          name: botAgent.name,
          version: botAgent.version ?? null,
          endpoint: null,
        },
  );

  const record = {
    id,
    kind: "human",
    status: "playing",
    config: cfg,
    botId,
    botAgent,
    humanPlayer: human,
    botPlayer,
    state,
    events: [],
    lastRound: null,
    result: null,
    replay: null,
    createdAt: Date.now(),
  };

  const replay = {
    replayVersion: 1,
    matchId: id,
    mode: "human",
    protocol: PROTOCOL_VERSION,
    rulesVersion: RULES_VERSION,
    engineVersion: ENGINE_VERSION,
    createdAt: nowIso(),
    seed: cfg.seed,
    totalRounds: cfg.rounds,
    config: {
      timeoutMs: cfg.timeoutMs,
      faultLimit: cfg.faultLimit,
      wallPairs: cfg.wallPairs,
      humanPlayer: human,
      bot: botId,
    },
    players: playerMeta,
    initialState: snapshotInitialState(state),
    events: [],
    result: null,
    faultCounts: [0, 0],
  };

  const startEvent = {
    type: "match_start",
    matchId: id,
    mode: "human",
    protocol: PROTOCOL_VERSION,
    rulesVersion: RULES_VERSION,
    seed: cfg.seed,
    totalRounds: cfg.rounds,
    timeoutMs: cfg.timeoutMs,
    faultLimit: cfg.faultLimit,
    humanPlayer: human,
    players: playerMeta.map((player) => ({ ...player })),
    state: replay.initialState,
  };

  replay.events.push(startEvent);
  record.events.push(startEvent);
  record.replay = replay;
  return record;
}

/**
 * Submit one human action. The bot acts in the same round, and the returned
 * event has the same shape as a referee round event, so the existing sandbox UI
 * can render it without a separate protocol.
 */
export function applyHumanAction(record, rawAction) {
  if (!record) {
    return { ok: false, code: "not_found", message: "对局不存在" };
  }
  if (record.status !== "playing") {
    return { ok: false, code: "finished", message: "对局已经结束" };
  }

  const state = record.state;
  const validation = validateAction(state, record.humanPlayer, rawAction);
  if (!validation.valid) {
    return humanFailure(validation);
  }

  let botAction = "WAIT";
  try {
    const observation = buildObservation(state, record.botPlayer, {
      matchId: record.id,
      lastRound: record.lastRound,
    });
    const botValidation = validateAction(
      state,
      record.botPlayer,
      record.botAgent.act(observation),
    );
    if (botValidation.valid) botAction = botValidation.action;
  } catch {
    botAction = "WAIT";
  }

  const submitted = [];
  submitted[record.humanPlayer] = validation.action;
  submitted[record.botPlayer] = botAction;
  const roundResult = resolveRound(state, submitted);
  record.state = roundResult.state;

  const event = {
    type: "round",
    matchId: record.id,
    mode: "human",
    round: record.state.round,
    actions: roundResult.actions.map(publicAction),
    captures: publicCaptures(roundResult.captures),
    faults: [],
    grid: record.state.grid.slice(),
    players: publicPlayers(record.state),
    scores: record.state.players.map((player) => player.score),
  };
  record.events.push(event);
  record.replay.events.push(event);
  record.lastRound = {
    round: record.state.round,
    actions: event.actions,
    captures: event.captures,
    scores: event.scores,
  };

  if (record.state.status === "finished") {
    record.status = "finished";
    record.result = record.state.result;
    record.replay.result = record.result;
    record.replay.finalState = snapshotInitialState(record.state);
    record.replay.finishedAt = nowIso();
    const endEvent = {
      type: "match_end",
      matchId: record.id,
      mode: "human",
      result: record.result,
      rounds: record.state.round,
      faultCounts: [0, 0],
    };
    record.events.push(endEvent);
    record.replay.events.push(endEvent);
    return {
      ok: true,
      event,
      endEvent,
      finished: true,
      result: record.result,
      state: snapshotState(record.state),
    };
  }

  return {
    ok: true,
    event,
    endEvent: null,
    finished: false,
    result: null,
    state: snapshotState(record.state),
  };
}

export function humanMatchSnapshot(record) {
  return {
    id: record.id,
    kind: "human",
    status: record.status,
    config: record.config,
    bot: {
      id: record.botId,
      name: record.botAgent.name,
      version: record.botAgent.version ?? null,
    },
    humanPlayer: record.humanPlayer,
    round: record.state.round,
    totalRounds: record.state.totalRounds,
    state: snapshotState(record.state),
    result: record.result,
    replay: record.status === "finished" ? record.replay : null,
  };
}
