import {
  ACTION_NAMES,
  BOARD_HEIGHT,
  BOARD_WIDTH,
  CELL_EMPTY,
  CELL_WALL,
  DEFAULT_ROUNDS,
  DEFAULT_WALL_PAIRS,
  MAX_ROUNDS,
  ENGINE_VERSION,
  MOVES,
  PLAYER_COLORS,
  PLAYER_IDS,
  PLAYER_NAMES,
  PROTOCOL_VERSION,
  RULES_VERSION,
  SPAWNS,
} from "./constants.mjs";
import { generateMap } from "./map.mjs";

const CELL_COUNT = BOARD_WIDTH * BOARD_HEIGHT;
const NEIGHBOURS = Object.freeze([
  Object.freeze([-1, 0]),
  Object.freeze([1, 0]),
  Object.freeze([0, -1]),
  Object.freeze([0, 1]),
]);
const COLLISION_REASONS = new Set(["same_target", "swap", "blocked"]);

function assertBoardSize(width, height) {
  if (width !== BOARD_WIDTH || height !== BOARD_HEIGHT) {
    throw new Error(`涂色 v1 只支持 ${BOARD_WIDTH}x${BOARD_HEIGHT} 地图`);
  }
}

export function indexOf(row, col, width = BOARD_WIDTH) {
  return row * width + col;
}

export function rowColOf(index, width = BOARD_WIDTH) {
  return [Math.floor(index / width), index % width];
}

export function isInside(row, col, width = BOARD_WIDTH, height = BOARD_HEIGHT) {
  return row >= 0 && row < height && col >= 0 && col < width;
}

export function countPlayerCells(state, playerId) {
  let count = 0;
  for (const cell of state.grid) {
    if (cell === playerId) count += 1;
  }
  return count;
}

export function refreshScores(state) {
  for (const player of state.players) {
    player.score = countPlayerCells(state, player.id);
  }
  return state.players.map((player) => player.score);
}

export function cloneState(state) {
  return {
    ...state,
    grid: state.grid.slice(),
    players: state.players.map((player) => ({
      ...player,
      pos: [player.pos[0], player.pos[1]],
    })),
    map: state.map ? { ...state.map } : null,
    result: state.result
      ? {
          ...state.result,
          scores: state.result.scores ? state.result.scores.slice() : null,
        }
      : null,
  };
}

export function createGame(options = {}) {
  const seed =
    options.seed === undefined || options.seed === null || options.seed === ""
      ? "arena"
      : String(options.seed);
  const rounds = Number.isInteger(options.rounds)
    ? options.rounds
    : DEFAULT_ROUNDS;
  const wallPairs = Number.isInteger(options.wallPairs)
    ? options.wallPairs
    : DEFAULT_WALL_PAIRS;

  if (rounds < 1 || rounds > MAX_ROUNDS) {
    throw new Error(`rounds 必须是 1..${MAX_ROUNDS} 的整数`);
  }
  if (wallPairs < 0 || wallPairs > 40) {
    throw new Error("wallPairs 必须是 0..40 的整数");
  }

  const map = generateMap(seed, { wallPairs });
  const grid = new Array(CELL_COUNT).fill(CELL_EMPTY);
  for (const wallIndex of map.wallCells) {
    grid[wallIndex] = CELL_WALL;
  }

  const players = SPAWNS.map(([row, col], id) => {
    const index = indexOf(row, col);
    grid[index] = id;
    return {
      id,
      name: PLAYER_NAMES[id],
      pos: [row, col],
      score: 1,
    };
  });

  const state = {
    engineVersion: ENGINE_VERSION,
    rulesVersion: RULES_VERSION,
    protocol: PROTOCOL_VERSION,
    seed,
    width: BOARD_WIDTH,
    height: BOARD_HEIGHT,
    totalRounds: rounds,
    round: 0,
    grid,
    players,
    status: "playing",
    result: null,
    map: {
      attempt: map.attempt,
      wallCount: map.wallCount,
      wallPairs: map.wallPairsPlaced,
      requestedWallPairs: map.requestedWallPairs,
      fallback: map.fallback,
    },
  };

  refreshScores(state);
  return state;
}

export function getPlayer(state, playerId) {
  const player = state.players.find((item) => item.id === playerId);
  if (!player) throw new Error(`未知玩家: ${playerId}`);
  return player;
}

export function getOpponentId(state, playerId) {
  const opponent = state.players.find((item) => item.id !== playerId);
  if (!opponent) throw new Error(`未知对手: ${playerId}`);
  return opponent.id;
}

export function cellAt(state, row, col) {
  if (!isInside(row, col, state.width, state.height)) return undefined;
  return state.grid[indexOf(row, col, state.width)];
}

export function isLegalDirection(state, playerId, action) {
  if (!Object.hasOwn(MOVES, action) || action === "WAIT") return action === "WAIT";
  const player = getPlayer(state, playerId);
  const [dr, dc] = MOVES[action];
  const row = player.pos[0] + dr;
  const col = player.pos[1] + dc;
  if (!isInside(row, col, state.width, state.height)) return false;
  return state.grid[indexOf(row, col, state.width)] !== CELL_WALL;
}

export function legalActionsFor(state, playerId) {
  return ACTION_NAMES.filter(
    (action) => action === "WAIT" || isLegalDirection(state, playerId, action),
  );
}

/**
 * Validate and normalize one submitted action. Collisions are NOT faults:
 * attempting to move into an occupied cell is legal, it just may be cancelled
 * by the simultaneous-movement resolver.
 */
export function validateAction(state, playerId, rawAction) {
  let value = rawAction;
  if (
    rawAction &&
    typeof rawAction === "object" &&
    !Array.isArray(rawAction)
  ) {
    value = rawAction.action;
  }
  const requested =
    typeof value === "string"
      ? value
      : value === undefined || value === null
        ? null
        : String(value);
  const normalized = typeof requested === "string" ? requested.trim().toUpperCase() : "";

  if (!ACTION_NAMES.includes(normalized)) {
    return {
      action: "WAIT",
      requested,
      valid: false,
      reason: "unknown_action",
      target: null,
      targetIndex: null,
    };
  }
  if (normalized === "WAIT") {
    return {
      action: "WAIT",
      requested,
      valid: true,
      reason: "wait",
      target: null,
      targetIndex: null,
    };
  }

  const player = getPlayer(state, playerId);
  const [dr, dc] = MOVES[normalized];
  const row = player.pos[0] + dr;
  const col = player.pos[1] + dc;
  if (!isInside(row, col, state.width, state.height)) {
    return {
      action: "WAIT",
      requested,
      valid: false,
      reason: "out_of_bounds",
      target: null,
      targetIndex: null,
    };
  }
  const targetIndex = indexOf(row, col, state.width);
  if (state.grid[targetIndex] === CELL_WALL) {
    return {
      action: "WAIT",
      requested,
      valid: false,
      reason: "wall",
      target: null,
      targetIndex: null,
    };
  }

  return {
    action: normalized,
    requested,
    valid: true,
    reason: "ok",
    target: [row, col],
    targetIndex,
  };
}

function cancel(entry, reason) {
  if (!entry.moving || entry.canceled) return false;
  entry.canceled = true;
  entry.cancelReason = reason;
  return true;
}

/**
 * Resolve simultaneous movement.
 *
 * Rules:
 *  1. Illegal directions become WAIT.
 *  2. If both players target the same cell, both moves are cancelled.
 *  3. Swapping starting cells is forbidden; both moves are cancelled.
 *  4. A move into a cell that remains occupied by the other player is cancelled.
 *     A move into a cell vacated by a successful move is allowed.
 *  5. Cancellations cascade, so the check above is repeated until stable.
 */
export function resolveMovement(state, validations) {
  const entries = validations.map((validation, playerId) => {
    const player = getPlayer(state, playerId);
    return {
      playerId,
      action: validation.action,
      requested: validation.requested,
      valid: validation.valid,
      invalidReason: validation.valid ? null : validation.reason,
      origin: [player.pos[0], player.pos[1]],
      originIndex: indexOf(player.pos[0], player.pos[1], state.width),
      target: validation.target,
      targetIndex: validation.targetIndex,
      moving: validation.valid && validation.action !== "WAIT",
      canceled: false,
      cancelReason: null,
      moved: false,
      finalPos: [player.pos[0], player.pos[1]],
      reason: validation.valid ? "wait" : `invalid_${validation.reason}`,
    };
  });

  let changed = true;
  while (changed) {
    changed = false;
    const active = entries.filter((entry) => entry.moving && !entry.canceled);

    // Rule 2: both players aiming at the same destination.
    const byTarget = new Map();
    for (const entry of active) {
      const list = byTarget.get(entry.targetIndex) ?? [];
      list.push(entry);
      byTarget.set(entry.targetIndex, list);
    }
    for (const group of byTarget.values()) {
      if (group.length > 1) {
        for (const entry of group) {
          if (cancel(entry, "same_target")) changed = true;
        }
      }
    }

    const remaining = entries.filter((entry) => entry.moving && !entry.canceled);

    // Rule 3: cannot swap starting cells.
    for (let i = 0; i < remaining.length; i += 1) {
      for (let j = i + 1; j < remaining.length; j += 1) {
        const a = remaining[i];
        const b = remaining[j];
        if (
          a.targetIndex === b.originIndex &&
          b.targetIndex === a.originIndex
        ) {
          if (cancel(a, "swap")) changed = true;
          if (cancel(b, "swap")) changed = true;
        }
      }
    }

    // Rule 4: cannot enter a cell that is still occupied after resolution.
    const activeNow = entries.filter((entry) => entry.moving && !entry.canceled);
    const stationary = entries.filter((entry) => !entry.moving || entry.canceled);
    for (const mover of activeNow) {
      for (const stayer of stationary) {
        if (mover.playerId === stayer.playerId) continue;
        if (mover.targetIndex === stayer.originIndex) {
          if (cancel(mover, "blocked")) changed = true;
        }
      }
    }
  }

  for (const entry of entries) {
    const player = getPlayer(state, entry.playerId);
    if (entry.moving && !entry.canceled) {
      player.pos = [entry.target[0], entry.target[1]];
      state.grid[entry.targetIndex] = entry.playerId;
      entry.moved = true;
      entry.finalPos = [player.pos[0], player.pos[1]];
      entry.reason = "moved";
    } else if (entry.canceled) {
      entry.reason = entry.cancelReason;
    }
    entry.from = [entry.origin[0], entry.origin[1]];
    entry.to = [entry.finalPos[0], entry.finalPos[1]];
    entry.collision = COLLISION_REASONS.has(entry.reason);
  }

  return entries;
}

function reachableFromOutside(grid, width, height, color) {
  const reached = new Uint8Array(width * height);
  const queue = [];
  const blocked = (cell) => cell === color || cell === CELL_WALL;

  for (let row = 0; row < height; row += 1) {
    for (let col = 0; col < width; col += 1) {
      if (row !== 0 && row !== height - 1 && col !== 0 && col !== width - 1) {
        continue;
      }
      const index = indexOf(row, col, width);
      if (!blocked(grid[index]) && !reached[index]) {
        reached[index] = 1;
        queue.push(index);
      }
    }
  }

  for (let head = 0; head < queue.length; head += 1) {
    const index = queue[head];
    const row = Math.floor(index / width);
    const col = index % width;
    for (const [dr, dc] of NEIGHBOURS) {
      const nr = row + dr;
      const nc = col + dc;
      if (!isInside(nr, nc, width, height)) continue;
      const next = indexOf(nr, nc, width);
      if (reached[next] || blocked(grid[next])) continue;
      reached[next] = 1;
      queue.push(next);
    }
  }
  return reached;
}

/**
 * Find every region enclosed by a colour.
 *
 * For colour C, treat walls and C cells as barriers. A connected component of
 * non-wall cells that (a) cannot be reached from the map edge and (b) contains
 * at least one C cell is a region governed by C. The region includes the C
 * cells themselves, so its size can resolve nesting: an outer ring always owns
 * a larger region than any ring it contains, and therefore wins every shared
 * cell inside it.
 *
 * Only non-C cells inside a region are candidates for conversion. Regions
 * touching the map edge are never enclosed, even when C wraps around them; the
 * outside of the board is open. Pockets sealed only by walls contain no colour
 * and stay as-is.
 */
export function detectEnclosures(grid, width = BOARD_WIDTH, height = BOARD_HEIGHT) {
  const captures = [];

  for (const playerId of PLAYER_IDS) {
    const reached = reachableFromOutside(grid, width, height, playerId);
    const assigned = new Uint8Array(width * height);

    for (let start = 0; start < width * height; start += 1) {
      const cell = grid[start];
      if (cell === CELL_WALL || reached[start] || assigned[start]) continue;

      const region = [];
      const queue = [start];
      assigned[start] = 1;
      let containsColor = false;

      for (let head = 0; head < queue.length; head += 1) {
        const index = queue[head];
        region.push(index);
        if (grid[index] === playerId) containsColor = true;
        const row = Math.floor(index / width);
        const col = index % width;
        for (const [dr, dc] of NEIGHBOURS) {
          const nr = row + dr;
          const nc = col + dc;
          if (!isInside(nr, nc, width, height)) continue;
          const next = indexOf(nr, nc, width);
          if (assigned[next] || reached[next] || grid[next] === CELL_WALL) continue;
          assigned[next] = 1;
          queue.push(next);
        }
      }

      if (!containsColor) continue;
      const cells = region.filter(
        (index) => grid[index] !== playerId && grid[index] !== CELL_WALL,
      );
      if (cells.length === 0) continue;
      cells.sort((a, b) => a - b);
      captures.push({
        player: playerId,
        cells,
        count: cells.length,
        region,
        size: region.length,
      });
    }
  }

  return captures;
}

function applyCaptures(state, captures) {
  // A cell may belong to several colour regions. The larger region wins, so an
  // outer ring swallows a nested inner ring completely. Equal-sized regions
  // keep the cell unchanged, preserving symmetry between the two players.
  const claims = new Map();
  for (const capture of captures) {
    for (const index of capture.region) {
      let owners = claims.get(index);
      if (!owners) {
        owners = [];
        claims.set(index, owners);
      }
      owners.push({ player: capture.player, size: capture.size });
    }
  }

  const winners = new Map();
  for (const [index, owners] of claims) {
    if (state.grid[index] === CELL_WALL) continue;
    let bestSize = -1;
    let bestPlayers = new Set();
    for (const { player, size } of owners) {
      if (size > bestSize) {
        bestSize = size;
        bestPlayers = new Set([player]);
      } else if (size === bestSize) {
        bestPlayers.add(player);
      }
    }
    if (bestPlayers.size === 1) {
      winners.set(index, [...bestPlayers][0]);
    }
  }

  const applied = new Map(PLAYER_IDS.map((id) => [id, []]));
  for (const [index, player] of winners) {
    if (state.grid[index] === player) continue;
    state.grid[index] = player;
    applied.get(player).push(index);
  }

  const result = [];
  for (const id of PLAYER_IDS) {
    const cells = applied.get(id);
    if (cells.length === 0) continue;
    cells.sort((a, b) => a - b);
    result.push({ player: id, cells, count: cells.length });
  }
  return result;
}

export function isBoardFilled(state) {
  return state.grid.every((cell) => cell !== CELL_EMPTY);
}

function finishIfNeeded(state) {
  const boardFilled = isBoardFilled(state);
  if (!boardFilled && state.round < state.totalRounds) return;
  const scores = refreshScores(state);
  const winner = scores[0] === scores[1] ? null : scores[0] > scores[1] ? 0 : 1;
  state.status = "finished";
  state.result = {
    winner,
    scores: scores.slice(),
    reason: boardFilled ? "board_full" : winner === null ? "draw" : "rounds",
  };
}

/**
 * Play one simultaneous round.
 *
 * Order: validate -> resolve collisions/movement -> paint destinations ->
 * resolve enclosures for both colours -> refresh score -> advance round.
 */
export function resolveRound(state, submittedActions) {
  if (!state || state.status !== "playing") {
    throw new Error("对局已经结束，不能继续行动");
  }

  const actions = Array.isArray(submittedActions) ? submittedActions : [];
  const validations = PLAYER_IDS.map((playerId) =>
    validateAction(state, playerId, actions[playerId]),
  );

  const next = cloneState(state);
  const resolvedActions = resolveMovement(next, validations);
  const captures = applyCaptures(
    next,
    detectEnclosures(next.grid, next.width, next.height),
  );
  refreshScores(next);
  next.round += 1;
  finishIfNeeded(next);

  return {
    state: next,
    round: next.round,
    actions: resolvedActions,
    captures,
    finished: next.status === "finished",
    result: next.result,
  };
}

export function gridRows(grid, width = BOARD_WIDTH, height = BOARD_HEIGHT) {
  const rows = [];
  for (let row = 0; row < height; row += 1) {
    let line = "";
    for (let col = 0; col < width; col += 1) {
      const cell = grid[indexOf(row, col, width)];
      if (cell === CELL_WALL) line += "#";
      else if (cell === CELL_EMPTY) line += ".";
      else if (cell === 0) line += "A";
      else if (cell === 1) line += "B";
      else line += "?";
    }
    rows.push(line);
  }
  return rows;
}

export function buildObservation(state, playerId, extras = {}) {
  const player = getPlayer(state, playerId);
  return {
    type: "turn",
    protocol: PROTOCOL_VERSION,
    rulesVersion: RULES_VERSION,
    matchId: extras.matchId ?? null,
    seed: state.seed,
    you: playerId,
    round: Math.min(state.round + 1, state.totalRounds),
    completedRounds: state.round,
    totalRounds: state.totalRounds,
    width: state.width,
    height: state.height,
    grid: gridRows(state.grid, state.width, state.height),
    players: state.players.map((item) => ({
      id: item.id,
      pos: [item.pos[0], item.pos[1]],
      score: item.score,
    })),
    legalActions: legalActionsFor(state, playerId),
    lastRound: extras.lastRound ?? null,
    color: PLAYER_COLORS[playerId],
    status: state.status,
  };
}

export function stateFromObservation(observation) {
  if (!observation || !Array.isArray(observation.grid)) {
    throw new Error("观测格式错误：缺少 grid");
  }
  const width = observation.width ?? BOARD_WIDTH;
  const height = observation.height ?? BOARD_HEIGHT;
  assertBoardSize(width, height);

  const grid = new Array(width * height).fill(CELL_EMPTY);
  for (let row = 0; row < height; row += 1) {
    const line = String(observation.grid[row] ?? "");
    for (let col = 0; col < width; col += 1) {
      const char = line[col] ?? ".";
      const index = indexOf(row, col, width);
      if (char === "#") grid[index] = CELL_WALL;
      else if (char === ".") grid[index] = CELL_EMPTY;
      else if (char >= "A" && char <= "Z") grid[index] = char.charCodeAt(0) - 65;
      else grid[index] = CELL_EMPTY;
    }
  }

  const players = (observation.players ?? []).map((player) => ({
    id: player.id,
    name: PLAYER_NAMES[player.id] ?? String(player.id),
    pos: [player.pos[0], player.pos[1]],
    score: player.score,
  }));

  return {
    engineVersion: ENGINE_VERSION,
    rulesVersion: RULES_VERSION,
    protocol: PROTOCOL_VERSION,
    seed: observation.seed ?? "reconstructed",
    width,
    height,
    totalRounds: observation.totalRounds ?? DEFAULT_ROUNDS,
    round: Math.max(0, (observation.round ?? 1) - 1),
    grid,
    players,
    status: "playing",
    result: null,
    map: null,
  };
}

export function renderAscii(state) {
  const lines = [];
  const header = "    " + Array.from({ length: state.width }, (_, i) => String(i).padStart(2, " ")).join("");
  lines.push(header);
  for (let row = 0; row < state.height; row += 1) {
    const cells = [];
    for (let col = 0; col < state.width; col += 1) {
      const index = indexOf(row, col, state.width);
      const cell = state.grid[index];
      const occupant = state.players.find(
        (player) => player.pos[0] === row && player.pos[1] === col,
      );
      if (occupant) {
        cells.push(occupant.id === 0 ? "A" : "B");
      } else if (cell === CELL_WALL) cells.push("#");
      else if (cell === CELL_EMPTY) cells.push(".");
      else cells.push(cell === 0 ? "a" : "b");
    }
    lines.push(`${String(row).padStart(2, " ")}  ${cells.join(" ")}`);
  }
  return lines.join("\n");
}

export { CELL_COUNT, NEIGHBOURS, PLAYER_COLORS };
