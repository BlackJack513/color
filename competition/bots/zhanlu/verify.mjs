#!/usr/bin/env node
/**
 * 校验本地引擎与公共引擎完全一致。
 *
 *   node competition/bots/zhanlu/verify.mjs
 *
 * 只读取公开的 src/engine/**，不访问任何其他 bot 目录。
 */

import {
  buildObservation,
  createGame,
  resolveRound,
} from "../../../src/engine/game.mjs";
import { ACTION_NAMES } from "../../../src/engine/constants.mjs";
import {
  applyEnclosures,
  countCells,
  stateFromObservation,
  simulate,
} from "./engine.mjs";

const BOARD_WIDTH = 12;
const CELL_COUNT = 144;

function actionToTarget(position, action) {
  const row = Math.floor(position / BOARD_WIDTH);
  const col = position % BOARD_WIDTH;
  if (action === "UP") return row > 0 ? position - BOARD_WIDTH : -1;
  if (action === "DOWN") return row < 11 ? position + BOARD_WIDTH : -1;
  if (action === "LEFT") return col > 0 ? position - 1 : -1;
  if (action === "RIGHT") return col < 11 ? position + 1 : -1;
  return -1;
}

function randomAction(rng) {
  return ACTION_NAMES[Math.floor(rng() * ACTION_NAMES.length)];
}

function makeRng(seed) {
  let state = seed >>> 0 || 1;
  return () => {
    state ^= state << 13;
    state >>>= 0;
    state ^= state >>> 17;
    state ^= state << 5;
    state >>>= 0;
    return state / 0x100000000;
  };
}

function runRandomConsistency() {
  const rng = makeRng(0x9e3779b9);
  let roundsChecked = 0;

  for (let match = 0; match < 40; match += 1) {
    let state = createGame({
      seed: `verify-${match}`,
      rounds: 200,
      wallPairs: 8,
    });

    for (let step = 0; step < 160 && state.status === "playing"; step += 1) {
      const observation = buildObservation(state, 0);
      const local = stateFromObservation(observation);
      const actionA = randomAction(rng);
      const actionB = randomAction(rng);

      const official = resolveRound(state, [actionA, actionB]);
      const simulated = simulate(
        local.grid,
        local.pos[0],
        local.pos[1],
        actionToTarget(local.pos[0], actionA),
        actionToTarget(local.pos[1], actionB),
      );

      for (let index = 0; index < CELL_COUNT; index += 1) {
        if (simulated.grid[index] !== official.state.grid[index]) {
          throw new Error(
            `随机一致性失败 match=${match} step=${step} index=${index} ` +
              `官方=${official.state.grid[index]} 本地=${simulated.grid[index]} ` +
              `actions=${actionA}/${actionB}`,
          );
        }
      }
      if (simulated.posA !== official.state.players[0].pos[0] * 12 + official.state.players[0].pos[1]) {
        throw new Error(
          `A 位置不一致 match=${match} step=${step} actions=${actionA}/${actionB}`,
        );
      }
      if (simulated.posB !== official.state.players[1].pos[0] * 12 + official.state.players[1].pos[1]) {
        throw new Error(
          `B 位置不一致 match=${match} step=${step} actions=${actionB}/${actionB}`,
        );
      }
      if (countCells(simulated.grid, 0) !== official.state.players[0].score) {
        throw new Error(`A 分数不一致 match=${match} step=${step}`);
      }
      if (countCells(simulated.grid, 1) !== official.state.players[1].score) {
        throw new Error(`B 分数不一致 match=${match} step=${step}`);
      }

      state = official.state;
      roundsChecked += 1;
    }
  }

  return roundsChecked;
}

function parseGrid(rows) {
  const grid = new Int8Array(CELL_COUNT);
  for (let row = 0; row < 12; row += 1) {
    for (let col = 0; col < 12; col += 1) {
      const char = rows[row][col];
      const index = row * 12 + col;
      if (char === "#") grid[index] = -2;
      else if (char === "A") grid[index] = 0;
      else if (char === "B") grid[index] = 1;
      else grid[index] = -1;
    }
  }
  return grid;
}

function render(grid) {
  const rows = [];
  for (let row = 0; row < 12; row += 1) {
    let line = "";
    for (let col = 0; col < 12; col += 1) {
      const cell = grid[row * 12 + col];
      line += cell === -2 ? "#" : cell === -1 ? "." : cell === 0 ? "A" : "B";
    }
    rows.push(line);
  }
  return rows.join("\n");
}

function referenceApply(grid) {
  const next = grid.slice();
  const width = 12;
  const height = 12;
  const neighbours = [
    [-1, 0],
    [1, 0],
    [0, -1],
    [0, 1],
  ];

  function reachedFromOutside(color) {
    const reached = new Uint8Array(CELL_COUNT);
    const queue = [];
    const blocked = (cell) => cell === color || cell === -2;
    for (let row = 0; row < height; row += 1) {
      for (let col = 0; col < width; col += 1) {
        if (row !== 0 && row !== height - 1 && col !== 0 && col !== width - 1) continue;
        const index = row * width + col;
        if (!blocked(next[index]) && !reached[index]) {
          reached[index] = 1;
          queue.push(index);
        }
      }
    }
    for (let head = 0; head < queue.length; head += 1) {
      const index = queue[head];
      const row = Math.floor(index / width);
      const col = index % width;
      for (const [dr, dc] of neighbours) {
        const nr = row + dr;
        const nc = col + dc;
        if (nr < 0 || nr >= height || nc < 0 || nc >= width) continue;
        const nextIndex = nr * width + nc;
        if (reached[nextIndex] || blocked(next[nextIndex])) continue;
        reached[nextIndex] = 1;
        queue.push(nextIndex);
      }
    }
    return reached;
  }

  const captures = [];
  for (const color of [0, 1]) {
    const reached = reachedFromOutside(color);
    const assigned = new Uint8Array(CELL_COUNT);
    for (let start = 0; start < CELL_COUNT; start += 1) {
      if (next[start] === -2 || reached[start] || assigned[start]) continue;
      const region = [];
      const queue = [start];
      assigned[start] = 1;
      let containsColor = false;
      for (let head = 0; head < queue.length; head += 1) {
        const index = queue[head];
        region.push(index);
        if (next[index] === color) containsColor = true;
        const row = Math.floor(index / width);
        const col = index % width;
        for (const [dr, dc] of neighbours) {
          const nr = row + dr;
          const nc = col + dc;
          if (nr < 0 || nr >= height || nc < 0 || nc >= width) continue;
          const nindex = nr * width + nc;
          if (assigned[nindex] || reached[nindex] || next[nindex] === -2) continue;
          assigned[nindex] = 1;
          queue.push(nindex);
        }
      }
      if (!containsColor) continue;
      const cells = region.filter((index) => next[index] !== color && next[index] !== -2);
      if (cells.length === 0) continue;
      captures.push({ player: color, cells, region, size: region.length });
    }
  }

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
  for (const [index, owners] of claims) {
    if (next[index] === -2) continue;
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
      const player = [...bestPlayers][0];
      if (next[index] !== player) next[index] = player;
    }
  }

  return next;
}

function runEnclosureCases() {
  const cases = [
    [
      "............",
      "............",
      "....AAAA....",
      "....A..A....",
      "....AAAA....",
      "............",
      "............",
      "............",
      "............",
      "............",
      "............",
      "............",
    ],
    [
      "BBBBBBBBBBBB",
      "B..........B",
      "B..AAAA....B",
      "B..A..A....B",
      "B..AAAA....B",
      "B..........B",
      "B..........B",
      "B..........B",
      "B..........B",
      "B..........B",
      "B..........B",
      "BBBBBBBBBBBB",
    ],
    [
      "AAAAAAAAAAAA",
      "A..........A",
      "A..BBBBBB..A",
      "A..B....B..A",
      "A..B....B..A",
      "A..B....B..A",
      "A..BBBBBB..A",
      "A..........A",
      "A..........A",
      "A..........A",
      "A..........A",
      "AAAAAAAAAAAA",
    ],
    [
      "............",
      "............",
      "............",
      "............",
      "............",
      "............",
      "............",
      "............",
      "............",
      "............",
      "............",
      "............",
    ],
  ];

  let checked = 0;
  for (const rows of cases) {
    const grid = parseGrid(rows);
    const expected = referenceApply(grid);
    const actual = grid.slice();
    applyEnclosures(actual);
    for (let index = 0; index < CELL_COUNT; index += 1) {
      if (actual[index] !== expected[index]) {
        throw new Error(
          `包围用例不一致 index=${index}\n官方:\n${render(expected)}\n本地:\n${render(actual)}`,
        );
      }
    }
    checked += 1;
  }
  return checked;
}

function main() {
  const rounds = runRandomConsistency();
  const cases = runEnclosureCases();
  console.log(`本地引擎一致性通过：随机 ${rounds} 回合，包围用例 ${cases} 个。`);
}

main();
