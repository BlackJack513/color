/**
 * 星蚀 · 涂色单挑赛 bot
 *
 * 策略：
 *   - 同时行动的零和对局，使用迭代加深 alpha-beta。
 *   - 对手层按“对手自身即时收益”选择反应，避免把它假设成能看见我方
 *     本回合动作的全知者而过度保守。
 *   - 评估以实际分差为主，用双方到空地的 BFS 距离竞赛估计未来归属。
 *   - 迭代加深 + 时间预算，保证每回合远低于 timeoutMs。
 */

import {
  CELL_COUNT,
  CELL_EMPTY,
  evaluate,
  isBoardFilled,
  legalTargets,
  simulate,
  stateFromObservation,
  targetToAction,
} from "./engine.mjs";

export const NAME = "星蚀";
export const VERSION = "1.0.0";

const SEARCH_TIMEOUT = Symbol("search-timeout");
const NODE_CHECK_MASK = 127;

function envInteger(name, fallback, min, max) {
  const value = Number(process.env[name]);
  if (!Number.isFinite(value)) return fallback;
  return Math.max(min, Math.min(max, Math.round(value)));
}

const MAX_DEPTH = envInteger("XINGSHI_MAX_DEPTH", 5, 1, 8);
const OPPONENT_CANDIDATES = envInteger("XINGSHI_OPPONENT_CANDIDATES", 1, 1, 5);

let nodeCounter = 0;

function now() {
  return globalThis.performance?.now?.() ?? Date.now();
}

function checkDeadline(deadline) {
  nodeCounter += 1;
  if ((nodeCounter & NODE_CHECK_MASK) === 0 && now() > deadline) {
    throw SEARCH_TIMEOUT;
  }
}

function quickScore(grid, playerId) {
  const opponentId = 1 - playerId;
  let mine = 0;
  let theirs = 0;
  for (let index = 0; index < CELL_COUNT; index += 1) {
    const cell = grid[index];
    if (cell === playerId) mine += 1;
    else if (cell === opponentId) theirs += 1;
  }
  return mine - theirs;
}

function movePriority(grid, target, myId) {
  if (target < 0) return -20;
  const cell = grid[target];
  if (cell === CELL_EMPTY) return 30;
  if (cell === 1 - myId) return 40;
  if (cell === myId) return 0;
  return -10;
}

function orderRootTargets(grid, targets, myId) {
  return targets
    .slice()
    .sort((a, b) => movePriority(grid, b, myId) - movePriority(grid, a, myId));
}

function rootSearch(state, depth, deadline, myId, ordering) {
  let bestValue = -Infinity;
  let bestTarget = ordering[0];
  let alpha = -Infinity;

  for (const target of ordering) {
    const value = minNode(
      state,
      target,
      depth,
      state.roundsLeft,
      alpha,
      Infinity,
      myId,
      deadline,
    );
    if (value > bestValue) {
      bestValue = value;
      bestTarget = target;
    }
    if (value > alpha) alpha = value;
  }

  return { target: bestTarget, value: bestValue };
}

function maxNode(state, depth, roundsLeft, alpha, beta, myId, deadline) {
  if (depth <= 0 || roundsLeft <= 0 || isBoardFilled(state.grid)) {
    return evaluate(state.grid, state.posA, state.posB, myId);
  }

  checkDeadline(deadline);

  const myPos = myId === 0 ? state.posA : state.posB;
  const targets = legalTargets(state.grid, myPos);

  let best = -Infinity;
  for (const target of targets) {
    const value = minNode(
      state,
      target,
      depth,
      roundsLeft,
      alpha,
      beta,
      myId,
      deadline,
    );
    if (value > best) best = value;
    if (best > alpha) alpha = best;
    if (alpha >= beta) break;
  }

  return best;
}

function minNode(state, myTarget, depth, roundsLeft, alpha, beta, myId, deadline) {
  checkDeadline(deadline);

  const opponentId = 1 - myId;
  const opponentPos = myId === 0 ? state.posB : state.posA;
  const targets = legalTargets(state.grid, opponentPos);

  if (OPPONENT_CANDIDATES >= targets.length) {
    targets.sort(
      (a, b) =>
        movePriority(state.grid, b, opponentId) - movePriority(state.grid, a, opponentId),
    );
    let worst = Infinity;
    for (const opponentTarget of targets) {
      const child = simulate(
        state.grid,
        state.posA,
        state.posB,
        myId === 0 ? myTarget : opponentTarget,
        myId === 0 ? opponentTarget : myTarget,
      );
      const value = maxNode(
        child,
        depth - 1,
        roundsLeft - 1,
        alpha,
        beta,
        myId,
        deadline,
      );
      if (value < worst) worst = value;
      if (worst < beta) beta = worst;
      if (beta <= alpha) break;
    }
    return worst;
  }

  // 同时行动时对手看不到我方本回合动作。只在“对对手自己最有价值”的
  // 几个候选里取最坏结果，避免把对手假设成能完美针对我方的全知者。
  const candidates = [];
  for (const opponentTarget of targets) {
    const child = simulate(
      state.grid,
      state.posA,
      state.posB,
      myId === 0 ? myTarget : opponentTarget,
      myId === 0 ? opponentTarget : myTarget,
    );
    candidates.push({
      child,
      value: quickScore(child.grid, opponentId),
    });
  }
  candidates.sort((a, b) => b.value - a.value);

  const limit = Math.min(OPPONENT_CANDIDATES, candidates.length);
  let worst = Infinity;
  for (let index = 0; index < limit; index += 1) {
    const value = maxNode(
      candidates[index].child,
      depth - 1,
      roundsLeft - 1,
      alpha,
      beta,
      myId,
      deadline,
    );
    if (value < worst) worst = value;
    if (worst < beta) beta = worst;
    if (beta <= alpha) break;
  }

  return worst;
}

function fallbackTarget(targets) {
  for (const target of targets) {
    if (target >= 0) return target;
  }
  return -1;
}

export function chooseAction(observation, options = {}) {
  const state = stateFromObservation(observation);
  const myId = state.you;
  const myPos = myId === 0 ? state.pos[0] : state.pos[1];
  const opponentPos = myId === 0 ? state.pos[1] : state.pos[0];

  if (myPos < 0 || opponentPos < 0) return "WAIT";

  const targets = legalTargets(state.grid, myPos);
  if (targets.length === 0) return "WAIT";

  // 根节点使用紧凑局面结构。
  state.posA = state.pos[0];
  state.posB = state.pos[1];

  const deadline = now() + (options.timeBudgetMs ?? 90);
  const maxDepth = Math.min(
    options.maxDepth ?? MAX_DEPTH,
    Math.max(1, state.roundsLeft),
  );

  let bestTarget = fallbackTarget(targets);
  let ordering = orderRootTargets(state.grid, targets, myId);
  let completedDepth = 0;

  for (let depth = 1; depth <= maxDepth; depth += 1) {
    if (now() > deadline) break;
    try {
      const result = rootSearch(state, depth, deadline, myId, ordering);
      bestTarget = result.target;
      ordering = [bestTarget, ...ordering.filter((target) => target !== bestTarget)];
      completedDepth = depth;
    } catch (error) {
      if (error === SEARCH_TIMEOUT) break;
      throw error;
    }
    if (now() > deadline) break;
  }

  if (options.stats) {
    options.stats.depth = completedDepth;
    options.stats.target = bestTarget;
  }

  const action = targetToAction(myPos, bestTarget);
  const legal = Array.isArray(observation?.legalActions)
    ? observation.legalActions
    : null;
  if (legal && legal.length > 0 && !legal.includes(action)) return "WAIT";
  return action;
}

export function createBot(options = {}) {
  const stats = { depth: 0, target: -1 };
  const searchOptions = { ...options, stats };
  return {
    name: NAME,
    version: VERSION,
    stats,
    act(observation) {
      try {
        return chooseAction(observation, searchOptions);
      } catch (error) {
        // 任何内部异常都退化为合法 WAIT，避免技术犯规。
        return "WAIT";
      }
    },
  };
}
