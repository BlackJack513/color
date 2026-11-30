/**
 * 涂色 (Tu Se) 本地规则引擎。
 *
 * 这是 docs/RULES.md 与 src/engine/game.mjs 中规则的独立、零分配友好的
 * 重实现，只用于参赛 bot 内部推演，不修改任何公共文件。
 *
 * 坐标约定：index = row * 12 + col。
 */

export const BOARD_WIDTH = 12;
export const BOARD_HEIGHT = 12;
export const CELL_COUNT = BOARD_WIDTH * BOARD_HEIGHT;

export const CELL_EMPTY = -1;
export const CELL_WALL = -2;

export const ACTION_NAMES = Object.freeze([
  "UP",
  "DOWN",
  "LEFT",
  "RIGHT",
  "WAIT",
]);

const UP = -BOARD_WIDTH;
const DOWN = BOARD_WIDTH;
const LEFT = -1;
const RIGHT = 1;

/** 搜索使用的临时缓冲区。函数调用不会重入，因此可以安全复用。 */
const reached = new Uint8Array(CELL_COUNT);
const visited = new Uint8Array(CELL_COUNT);
const claimA = new Int16Array(CELL_COUNT);
const claimB = new Int16Array(CELL_COUNT);
const floodQueue = new Int16Array(CELL_COUNT);

const distMine = new Uint8Array(CELL_COUNT);
const distTheirs = new Uint8Array(CELL_COUNT);
const bfsQueue = new Int16Array(CELL_COUNT);

const FRONTIER_WEIGHT = (() => {
  const value = Number(process.env.XINGSHI_FRONTIER_WEIGHT);
  return Number.isFinite(value) ? value : 40;
})();

export function rowOf(index) {
  return (index / BOARD_WIDTH) | 0;
}

export function colOf(index) {
  return index % BOARD_WIDTH;
}

export function indexOf(row, col) {
  return row * BOARD_WIDTH + col;
}

export function isInside(row, col) {
  return row >= 0 && row < BOARD_HEIGHT && col >= 0 && col < BOARD_WIDTH;
}

export function isBoardFilled(grid) {
  for (let index = 0; index < CELL_COUNT; index += 1) {
    if (grid[index] === CELL_EMPTY) return false;
  }
  return true;
}

export function countCells(grid, color) {
  let score = 0;
  for (let index = 0; index < CELL_COUNT; index += 1) {
    if (grid[index] === color) score += 1;
  }
  return score;
}

/**
 * 从 observation 构建紧凑局面。
 *
 * grid 是权威来源；玩家位置只从 players[].pos 读取，不假设落在自己颜色上。
 */
export function stateFromObservation(observation) {
  const grid = new Int8Array(CELL_COUNT);
  const rows = Array.isArray(observation?.grid) ? observation.grid : [];
  for (let row = 0; row < BOARD_HEIGHT; row += 1) {
    const line = String(rows[row] ?? "");
    for (let col = 0; col < BOARD_WIDTH; col += 1) {
      const char = line[col] ?? ".";
      const index = row * BOARD_WIDTH + col;
      if (char === "#") grid[index] = CELL_WALL;
      else if (char === "A") grid[index] = 0;
      else if (char === "B") grid[index] = 1;
      else grid[index] = CELL_EMPTY;
    }
  }

  const pos = new Int16Array(2);
  pos[0] = -1;
  pos[1] = -1;
  for (const player of observation?.players ?? []) {
    if (player && (player.id === 0 || player.id === 1)) {
      const [row, col] = player.pos ?? [0, 0];
      pos[player.id] = row * BOARD_WIDTH + col;
    }
  }

  const you = observation?.you === 1 ? 1 : 0;
  const totalRounds = Number.isInteger(observation?.totalRounds)
    ? observation.totalRounds
    : 500;
  const completedRounds = Number.isInteger(observation?.completedRounds)
    ? observation.completedRounds
    : Math.max(0, (Number.isInteger(observation?.round) ? observation.round : 1) - 1);
  const roundsLeft = Math.max(0, totalRounds - completedRounds);

  return { grid, pos, you, roundsLeft, totalRounds, completedRounds };
}

/**
 * 当前位置可以尝试的落点。返回目标 index 数组，-1 表示 WAIT。
 * 顺序与 ACTION_NAMES 一致：UP, DOWN, LEFT, RIGHT, WAIT。
 */
export function legalTargets(grid, position) {
  const targets = [];
  const row = rowOf(position);
  const col = colOf(position);

  if (row > 0 && grid[position + UP] !== CELL_WALL) targets.push(position + UP);
  if (row < BOARD_HEIGHT - 1 && grid[position + DOWN] !== CELL_WALL) {
    targets.push(position + DOWN);
  }
  if (col > 0 && grid[position + LEFT] !== CELL_WALL) targets.push(position + LEFT);
  if (col < BOARD_WIDTH - 1 && grid[position + RIGHT] !== CELL_WALL) {
    targets.push(position + RIGHT);
  }
  targets.push(-1);
  return targets;
}

export function targetToAction(position, target) {
  if (target < 0 || target >= CELL_COUNT) return "WAIT";
  const fromRow = (position / BOARD_WIDTH) | 0;
  const fromCol = position % BOARD_WIDTH;
  const toRow = (target / BOARD_WIDTH) | 0;
  const toCol = target % BOARD_WIDTH;
  const dr = toRow - fromRow;
  const dc = toCol - fromCol;
  if (dr === -1 && dc === 0) return "UP";
  if (dr === 1 && dc === 0) return "DOWN";
  if (dr === 0 && dc === -1) return "LEFT";
  if (dr === 0 && dc === 1) return "RIGHT";
  return "WAIT";
}



/**
 * 模拟一个完整回合：移动结算 -> 落点涂色 -> 双方自动包围。
 *
 * 只接受合法目标（由 legalTargets 生成）；非法方向会退化为 WAIT。
 */
export function simulate(grid, posA, posB, targetA, targetB) {
  const next = grid.slice();

  let movingA = targetA >= 0;
  let movingB = targetB >= 0;

  // 目标由 legalTargets 生成；这里只做越界/墙的廉价兜底。
  if (movingA && (targetA >= CELL_COUNT || next[targetA] === CELL_WALL)) {
    movingA = false;
  }
  if (movingB && (targetB >= CELL_COUNT || next[targetB] === CELL_WALL)) {
    movingB = false;
  }

  let cancelA = false;
  let cancelB = false;

  // 同目标、交换起点：两个移动都取消。
  if (movingA && movingB) {
    if (targetA === targetB) {
      cancelA = true;
      cancelB = true;
    } else if (targetA === posB && targetB === posA) {
      cancelA = true;
      cancelB = true;
    }
  }

  // 目标格在结算后仍被对方占据 -> 取消；取消会连锁，迭代到稳定。
  let changed = true;
  while (changed) {
    changed = false;
    if (movingA && !cancelA && targetA === posB && (!movingB || cancelB)) {
      cancelA = true;
      changed = true;
    }
    if (movingB && !cancelB && targetB === posA && (!movingA || cancelA)) {
      cancelB = true;
      changed = true;
    }
  }

  let nextA = posA;
  let nextB = posB;
  if (movingA && !cancelA) {
    nextA = targetA;
    next[targetA] = 0;
  }
  if (movingB && !cancelB) {
    nextB = targetB;
    next[targetB] = 1;
  }

  applyEnclosures(next);

  return { grid: next, posA: nextA, posB: nextB };
}

/**
 * 按规则对两种颜色分别计算封闭区域，然后同时应用。
 *
 * 对颜色 C：墙和 C 色格是屏障；从地图边沿洪水填充。不能被边沿到达、
 * 且包含 C 色格（同时含有可转化格）的连通块会转化为 C。
 * 重叠格归区域面积大者，面积相同保持原色。
 */
export function applyEnclosures(grid) {
  claimA.fill(0);
  claimB.fill(0);

  for (let color = 0; color < 2; color += 1) {
    // 1. 从地图边沿开始洪水填充，标记仍能从外部到达的格子。
    reached.fill(0);
    let tail = 0;
    for (let row = 0; row < BOARD_HEIGHT; row += 1) {
      for (let col = 0; col < BOARD_WIDTH; col += 1) {
        if (
          row !== 0 &&
          row !== BOARD_HEIGHT - 1 &&
          col !== 0 &&
          col !== BOARD_WIDTH - 1
        ) {
          continue;
        }
        const index = row * BOARD_WIDTH + col;
        if (grid[index] === color || grid[index] === CELL_WALL) continue;
        if (reached[index]) continue;
        reached[index] = 1;
        floodQueue[tail] = index;
        tail += 1;
      }
    }

    for (let head = 0; head < tail; head += 1) {
      const index = floodQueue[head];
      const row = (index / BOARD_WIDTH) | 0;
      const col = index % BOARD_WIDTH;

      if (row > 0) {
        const next = index + UP;
        if (!reached[next] && grid[next] !== CELL_WALL && grid[next] !== color) {
          reached[next] = 1;
          floodQueue[tail] = next;
          tail += 1;
        }
      }
      if (row < BOARD_HEIGHT - 1) {
        const next = index + DOWN;
        if (!reached[next] && grid[next] !== CELL_WALL && grid[next] !== color) {
          reached[next] = 1;
          floodQueue[tail] = next;
          tail += 1;
        }
      }
      if (col > 0) {
        const next = index + LEFT;
        if (!reached[next] && grid[next] !== CELL_WALL && grid[next] !== color) {
          reached[next] = 1;
          floodQueue[tail] = next;
          tail += 1;
        }
      }
      if (col < BOARD_WIDTH - 1) {
        const next = index + RIGHT;
        if (!reached[next] && grid[next] !== CELL_WALL && grid[next] !== color) {
          reached[next] = 1;
          floodQueue[tail] = next;
          tail += 1;
        }
      }
    }

    // 2. 扫描不能被边沿到达的非墙连通块。
    visited.fill(0);
    const claims = color === 0 ? claimA : claimB;

    for (let start = 0; start < CELL_COUNT; start += 1) {
      if (visited[start] || reached[start] || grid[start] === CELL_WALL) continue;

      let regionTail = 1;
      floodQueue[0] = start;
      visited[start] = 1;
      let containsColor = false;

      for (let head = 0; head < regionTail; head += 1) {
        const index = floodQueue[head];
        if (grid[index] === color) containsColor = true;

        const row = (index / BOARD_WIDTH) | 0;
        const col = index % BOARD_WIDTH;

        if (row > 0) {
          const next = index + UP;
          if (!visited[next] && !reached[next] && grid[next] !== CELL_WALL) {
            visited[next] = 1;
            floodQueue[regionTail] = next;
            regionTail += 1;
          }
        }
        if (row < BOARD_HEIGHT - 1) {
          const next = index + DOWN;
          if (!visited[next] && !reached[next] && grid[next] !== CELL_WALL) {
            visited[next] = 1;
            floodQueue[regionTail] = next;
            regionTail += 1;
          }
        }
        if (col > 0) {
          const next = index + LEFT;
          if (!visited[next] && !reached[next] && grid[next] !== CELL_WALL) {
            visited[next] = 1;
            floodQueue[regionTail] = next;
            regionTail += 1;
          }
        }
        if (col < BOARD_WIDTH - 1) {
          const next = index + RIGHT;
          if (!visited[next] && !reached[next] && grid[next] !== CELL_WALL) {
            visited[next] = 1;
            floodQueue[regionTail] = next;
            regionTail += 1;
          }
        }
      }

      if (!containsColor) continue;

      let convertible = false;
      for (let i = 0; i < regionTail; i += 1) {
        if (grid[floodQueue[i]] !== color) {
          convertible = true;
          break;
        }
      }
      if (!convertible) continue;

      const size = regionTail;
      for (let i = 0; i < regionTail; i += 1) {
        claims[floodQueue[i]] = size;
      }
    }
  }

  // 3. 同时应用：重叠格归较大区域；相同面积保持原色。
  for (let index = 0; index < CELL_COUNT; index += 1) {
    if (grid[index] === CELL_WALL) continue;
    const sizeA = claimA[index];
    const sizeB = claimB[index];
    if (sizeA === 0 && sizeB === 0) continue;
    if (sizeA === sizeB) continue;
    const owner = sizeA > sizeB ? 0 : 1;
    if (grid[index] !== owner) grid[index] = owner;
  }
}

/** 只计算当前棋盘上会被双方包围翻转的格子数，便于调试。 */
export function enclosurePreview(grid) {
  const copy = grid.slice();
  const beforeA = countCells(copy, 0);
  const beforeB = countCells(copy, 1);
  applyEnclosures(copy);
  const afterA = countCells(copy, 0);
  const afterB = countCells(copy, 1);
  return { grid: copy, gainedA: afterA - beforeA, gainedB: afterB - beforeB };
}

function bfsDistances(grid, start, distances) {
  distances.fill(255);
  if (start < 0) return;

  distances[start] = 0;
  let tail = 1;
  bfsQueue[0] = start;

  for (let head = 0; head < tail; head += 1) {
    const index = bfsQueue[head];
    const nextDistance = distances[index] + 1;
    const row = (index / BOARD_WIDTH) | 0;
    const col = index % BOARD_WIDTH;

    if (row > 0) {
      const next = index + UP;
      if (distances[next] === 255 && grid[next] !== CELL_WALL) {
        distances[next] = nextDistance;
        bfsQueue[tail] = next;
        tail += 1;
      }
    }
    if (row < BOARD_HEIGHT - 1) {
      const next = index + DOWN;
      if (distances[next] === 255 && grid[next] !== CELL_WALL) {
        distances[next] = nextDistance;
        bfsQueue[tail] = next;
        tail += 1;
      }
    }
    if (col > 0) {
      const next = index + LEFT;
      if (distances[next] === 255 && grid[next] !== CELL_WALL) {
        distances[next] = nextDistance;
        bfsQueue[tail] = next;
        tail += 1;
      }
    }
    if (col < BOARD_WIDTH - 1) {
      const next = index + RIGHT;
      if (distances[next] === 255 && grid[next] !== CELL_WALL) {
        distances[next] = nextDistance;
        bfsQueue[tail] = next;
        tail += 1;
      }
    }
  }
}

/**
 * 静态评估：当前实际分差为主，辅以“距离竞赛”对空地归属的估计。
 *
 * frontier 使用有界距离差，避免远处不可达区域的噪声压过真实得分。
 */
export function evaluate(grid, posA, posB, myId) {
  const opponentId = myId === 0 ? 1 : 0;
  let mine = 0;
  let theirs = 0;

  for (let index = 0; index < CELL_COUNT; index += 1) {
    const cell = grid[index];
    if (cell === myId) mine += 1;
    else if (cell === opponentId) theirs += 1;
  }

  const scoreDiff = mine - theirs;

  bfsDistances(grid, myId === 0 ? posA : posB, distMine);
  bfsDistances(grid, opponentId === 0 ? posA : posB, distTheirs);

  let frontier = 0;
  for (let index = 0; index < CELL_COUNT; index += 1) {
    if (grid[index] !== CELL_EMPTY) continue;
    const mineDistance = distMine[index];
    const theirDistance = distTheirs[index];
    if (mineDistance === 255 || theirDistance === 255) continue;
    let delta = theirDistance - mineDistance;
    if (delta > 3) delta = 3;
    else if (delta < -3) delta = -3;
    frontier += delta;
  }

  return scoreDiff * 1000 + frontier * FRONTIER_WEIGHT;
}
