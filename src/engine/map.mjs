import {
  BOARD_HEIGHT,
  BOARD_WIDTH,
  SPAWNS,
} from "./constants.mjs";

const CELL_COUNT = BOARD_WIDTH * BOARD_HEIGHT;
const SPAWN_INDEXES = new Set(SPAWNS.map(([row, col]) => row * BOARD_WIDTH + col));
const DIRS = [
  [-1, 0],
  [1, 0],
  [0, -1],
  [0, 1],
];

export function indexOf(row, col) {
  return row * BOARD_WIDTH + col;
}

export function rowColOf(index) {
  return [Math.floor(index / BOARD_WIDTH), index % BOARD_WIDTH];
}

export function mirrorIndex(index) {
  const row = Math.floor(index / BOARD_WIDTH);
  const col = index % BOARD_WIDTH;
  return (BOARD_HEIGHT - 1 - row) * BOARD_WIDTH + (BOARD_WIDTH - 1 - col);
}

/** FNV-1a plus a small avalanche; stable across JS runtimes. */
export function hashString(value) {
  let hash = 2166136261 >>> 0;
  for (let i = 0; i < value.length; i += 1) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  hash ^= hash >>> 16;
  hash = Math.imul(hash, 0x85ebca6b);
  hash ^= hash >>> 13;
  hash = Math.imul(hash, 0xc2b2ae35);
  hash ^= hash >>> 16;
  return hash >>> 0;
}

/** xorshift32 with a string-seedable entrance. */
export function createRng(seed) {
  let state =
    typeof seed === "number" && Number.isFinite(seed)
      ? seed >>> 0
      : hashString(String(seed));
  if (state === 0) state = 0x9e3779b9;

  function nextUint32() {
    state ^= state << 13;
    state >>>= 0;
    state ^= state >>> 17;
    state ^= state << 5;
    state >>>= 0;
    return state >>> 0;
  }

  const rng = {
    nextUint32,
    next() {
      return nextUint32() / 0x100000000;
    },
    int(maxExclusive) {
      if (!Number.isFinite(maxExclusive) || maxExclusive <= 0) return 0;
      return Math.floor(rng.next() * maxExclusive);
    },
    pick(items) {
      if (!items || items.length === 0) return undefined;
      return items[rng.int(items.length)];
    },
    shuffle(items) {
      const copy = items.slice();
      for (let i = copy.length - 1; i > 0; i -= 1) {
        const j = rng.int(i + 1);
        [copy[i], copy[j]] = [copy[j], copy[i]];
      }
      return copy;
    },
    clone() {
      return createRng(state);
    },
    getState() {
      return state >>> 0;
    },
  };
  return rng;
}

function protectedCells() {
  const protectedSet = new Set();
  for (const [row, col] of SPAWNS) {
    protectedSet.add(indexOf(row, col));
    for (const [dr, dc] of DIRS) {
      const nr = row + dr;
      const nc = col + dc;
      if (nr >= 0 && nr < BOARD_HEIGHT && nc >= 0 && nc < BOARD_WIDTH) {
        protectedSet.add(indexOf(nr, nc));
      }
    }
  }
  return protectedSet;
}

function candidatePairs() {
  const blocked = protectedCells();
  const pairs = [];
  for (let index = 0; index < CELL_COUNT; index += 1) {
    const mirror = mirrorIndex(index);
    if (index >= mirror) continue;
    if (blocked.has(index) || blocked.has(mirror)) continue;
    if (SPAWN_INDEXES.has(index) || SPAWN_INDEXES.has(mirror)) continue;
    pairs.push([index, mirror]);
  }
  return pairs;
}

function isPlayableConnected(walls) {
  const seen = new Uint8Array(CELL_COUNT);
  const startRow = SPAWNS[0][0];
  const startCol = SPAWNS[0][1];
  const start = indexOf(startRow, startCol);
  if (walls.has(start)) return false;
  const queue = [start];
  seen[start] = 1;

  for (let head = 0; head < queue.length; head += 1) {
    const index = queue[head];
    const row = Math.floor(index / BOARD_WIDTH);
    const col = index % BOARD_WIDTH;
    for (const [dr, dc] of DIRS) {
      const nr = row + dr;
      const nc = col + dc;
      if (nr < 0 || nr >= BOARD_HEIGHT || nc < 0 || nc >= BOARD_WIDTH) continue;
      const next = indexOf(nr, nc);
      if (seen[next] || walls.has(next)) continue;
      seen[next] = 1;
      queue.push(next);
    }
  }

  for (let index = 0; index < CELL_COUNT; index += 1) {
    if (!walls.has(index) && !seen[index]) return false;
  }
  return true;
}

function buildAttempt(pairCount, rng) {
  const pairs = candidatePairs();
  const shuffled = rng.shuffle(pairs);
  const walls = new Set();
  const placedPairs = [];
  for (const pair of shuffled) {
    if (placedPairs.length >= pairCount) break;
    const [a, b] = pair;
    if (walls.has(a) || walls.has(b)) continue;
    walls.add(a);
    walls.add(b);
    placedPairs.push([a, b]);
  }
  return { walls, placedPairs };
}

/**
 * Generate a point-symmetric map from a seed. Wall count is requested, but
 * candidate pairs are randomly sampled from all legal pairs. If no sampled
 * layout keeps every non-wall cell reachable from the spawns, the generator
 * retries deterministically; after 199 tries it falls back to an open map.
 */
export function generateMap(seed, options = {}) {
  const requestedPairs = Number.isInteger(options.wallPairs)
    ? Math.max(0, options.wallPairs)
    : 8;
  const seedString = String(seed);
  const rng = createRng(seedString);

  for (let attempt = 0; attempt < 200; attempt += 1) {
    const pairCount = attempt === 199 ? 0 : requestedPairs;
    const { walls, placedPairs } = buildAttempt(pairCount, rng);
    if (isPlayableConnected(walls)) {
      return {
        seed: seedString,
        wallCells: walls,
        wallCount: walls.size,
        wallPairsPlaced: placedPairs.length,
        requestedWallPairs: requestedPairs,
        attempt,
        fallback: attempt === 199 && requestedPairs > 0,
      };
    }
  }

  // Unreachable: the final attempt with no walls always succeeds.
  return {
    seed: seedString,
    wallCells: new Set(),
    wallCount: 0,
    wallPairsPlaced: 0,
    requestedWallPairs: requestedPairs,
    attempt: 199,
    fallback: true,
  };
}

/** Verify the point-symmetry invariant directly from a wall set. */
export function isSymmetricWallSet(walls) {
  for (const index of walls) {
    if (!walls.has(mirrorIndex(index))) return false;
  }
  return true;
}

/** Verify no wall occupies a spawn or a spawn-adjacent protection cell. */
export function isSpawnSafe(walls) {
  return ![...protectedCells()].some((index) => walls.has(index));
}

export { CELL_COUNT, DIRS, SPAWN_INDEXES };
