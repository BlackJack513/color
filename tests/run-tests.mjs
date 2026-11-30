import assert from "node:assert/strict";
import {
  createGame,
  resolveRound,
  renderAscii,
  detectEnclosures,
} from "../src/engine/game.mjs";
import {
  BOARD_WIDTH,
  CELL_EMPTY,
  DEFAULT_ROUNDS,
  MAX_ROUNDS,
  CELL_WALL,
  SPAWNS,
} from "../src/engine/constants.mjs";
import {
  generateMap,
  isSymmetricWallSet,
  isSpawnSafe,
  createRng,
} from "../src/engine/map.mjs";

let passed = 0;
function test(name, fn) {
  try {
    fn();
    passed += 1;
    console.log(`ok ${passed} - ${name}`);
  } catch (error) {
    console.error(`not ok - ${name}`);
    console.error(error && error.stack ? error.stack : error);
    process.exitCode = 1;
  }
}

function emptyGrid() {
  return new Array(12 * 12).fill(CELL_EMPTY);
}

function idx(row, col) {
  return row * BOARD_WIDTH + col;
}

test("default game has point-symmetric, spawn-safe walls and a connection", () => {
  for (const seed of ["arena", "seed-1", "seed-2", "hello", "42"]) {
    const game = createGame({ seed });
    const walls = new Set();
    for (let i = 0; i < game.grid.length; i += 1) {
      if (game.grid[i] === CELL_WALL) walls.add(i);
    }
    assert.equal(isSymmetricWallSet(walls), true, `symmetry for ${seed}`);
    assert.equal(isSpawnSafe(walls), true, `spawn safety for ${seed}`);
    assert.equal(walls.size % 2, 0);
    assert.equal(walls.size, game.map.wallPairs * 2);
  }
});

test("map generation is deterministic for the same seed", () => {
  const a = generateMap("deterministic-seed");
  const b = generateMap("deterministic-seed");
  assert.deepEqual([...a.wallCells].sort((x, y) => x - y), [...b.wallCells].sort((x, y) => x - y));
  assert.equal(a.attempt, b.attempt);
  assert.equal(a.wallPairsPlaced, b.wallPairsPlaced);
});

test("different seeds normally produce different maps", () => {
  const maps = new Set();
  for (let i = 0; i < 12; i += 1) {
    const map = generateMap(`map-${i}`);
    maps.add([...map.wallCells].sort((x, y) => x - y).join(","));
  }
  assert.ok(maps.size >= 8, `expected several distinct maps, got ${maps.size}`);
});

test("spawn cells start painted and score 1", () => {
  const game = createGame({ seed: "spawn" });
  assert.equal(game.grid[idx(...SPAWNS[0])], 0);
  assert.equal(game.grid[idx(...SPAWNS[1])], 1);
  assert.deepEqual(
    game.players.map((p) => p.score),
    [1, 1],
  );
  assert.equal(game.round, 0);
  assert.equal(game.status, "playing");
});

test("movement paints the destination and leaves the origin", () => {
  const game = createGame({ seed: "move" });
  const result = resolveRound(game, ["RIGHT", "LEFT"]);
  assert.equal(result.state.players[0].pos[1], 2);
  assert.equal(result.state.players[0].pos[0], 1);
  assert.equal(result.state.grid[idx(1, 2)], 0);
  assert.equal(result.state.grid[idx(1, 1)], 0);
  assert.equal(result.state.grid[idx(10, 9)], 1);
  assert.equal(result.state.round, 1);
});

test("WAIT does not paint and keeps the square in place", () => {
  const game = createGame({ seed: "wait" });
  const result = resolveRound(game, ["WAIT", "WAIT"]);
  assert.deepEqual(result.state.players[0].pos, [1, 1]);
  assert.deepEqual(result.state.players[1].pos, [10, 10]);
  assert.equal(result.actions[0].reason, "wait");
  assert.equal(result.actions[0].moved, false);
});

function craftedGame(seed, aPos, bPos, edits = []) {
  const game = createGame({ seed });
  const grid = emptyGrid();
  const players = game.players.map((player) => ({
    ...player,
    pos: player.id === 0 ? [...aPos] : [...bPos],
  }));
  grid[idx(...aPos)] = 0;
  grid[idx(...bPos)] = 1;
  for (const [row, col, value] of edits) grid[idx(row, col)] = value;
  return {
    ...game,
    grid,
    players,
  };
}

test("moving into a wall is invalid and becomes WAIT without painting", () => {
  const game = craftedGame("wall-test", [5, 5], [8, 8], [
    [5, 5, 0],
    [5, 6, CELL_WALL],
    [8, 8, 1],
  ]);
  const before = game.players[0].score;
  const result = resolveRound(game, ["RIGHT", "WAIT"]);
  assert.equal(result.actions[0].action, "WAIT");
  assert.equal(result.actions[0].valid, false);
  assert.equal(result.actions[0].invalidReason, "wall");
  assert.equal(result.actions[0].reason, "invalid_wall");
  assert.equal(result.actions[0].moved, false);
  assert.deepEqual(result.state.players[0].pos, [5, 5]);
  assert.equal(result.state.players[0].score, before);
  assert.equal(result.state.grid[idx(5, 6)], CELL_WALL);
});

test("moving out of bounds is invalid and becomes WAIT", () => {
  const game = craftedGame("bounds-test", [0, 0], [8, 8], [
    [0, 0, 0],
    [8, 8, 1],
  ]);
  const result = resolveRound(game, ["UP", "WAIT"]);
  assert.equal(result.actions[0].valid, false);
  assert.equal(result.actions[0].invalidReason, "out_of_bounds");
  assert.equal(result.actions[0].moved, false);
  assert.deepEqual(result.state.players[0].pos, [0, 0]);
});

test("unknown actions are normalized to WAIT", () => {
  const game = craftedGame("unknown-test", [5, 5], [8, 8], [
    [5, 5, 0],
    [8, 8, 1],
  ]);
  const result = resolveRound(game, ["TELEPORT", "WAIT"]);
  assert.equal(result.actions[0].action, "WAIT");
  assert.equal(result.actions[0].valid, false);
  assert.equal(result.actions[0].invalidReason, "unknown_action");
  assert.equal(result.actions[0].reason, "invalid_unknown_action");
  assert.deepEqual(result.state.players[0].pos, [5, 5]);
});

test("moving into a stationary opponent is blocked", () => {
  const game = craftedGame("blocked-test", [5, 5], [5, 6], [
    [5, 5, 0],
    [5, 6, 1],
  ]);
  const result = resolveRound(game, ["RIGHT", "WAIT"]);
  assert.equal(result.actions[0].moved, false);
  assert.equal(result.actions[0].reason, "blocked");
  assert.equal(result.actions[1].reason, "wait");
  assert.deepEqual(result.state.players[0].pos, [5, 5]);
  assert.deepEqual(result.state.players[1].pos, [5, 6]);
  assert.equal(result.state.grid[idx(5, 6)], 1);
});

test("swapping starting cells is cancelled", () => {
  const game = createGame({ seed: "swap" });
  // Put B next to A using a crafted state via structuredClone-ish clone.
  const crafted = {
    ...game,
    grid: game.grid.slice(),
    players: [
      { id: 0, name: "A", pos: [5, 5], score: 1 },
      { id: 1, name: "B", pos: [5, 6], score: 1 },
    ],
  };
  crafted.grid[idx(5, 5)] = 0;
  crafted.grid[idx(5, 6)] = 1;

  const result = resolveRound(crafted, ["RIGHT", "LEFT"]);
  assert.equal(result.actions[0].moved, false);
  assert.equal(result.actions[1].moved, false);
  assert.equal(result.actions[0].reason, "swap");
  assert.equal(result.actions[1].reason, "swap");
  assert.deepEqual(result.state.players[0].pos, [5, 5]);
  assert.deepEqual(result.state.players[1].pos, [5, 6]);
});

test("same-target collision cancels both moves", () => {
  const game = createGame({ seed: "same-target" });
  const crafted = {
    ...game,
    grid: game.grid.slice(),
    players: [
      { id: 0, name: "A", pos: [5, 5], score: 1 },
      { id: 1, name: "B", pos: [5, 7], score: 1 },
    ],
  };
  crafted.grid[idx(5, 5)] = 0;
  crafted.grid[idx(5, 7)] = 1;

  const result = resolveRound(crafted, ["RIGHT", "LEFT"]);
  assert.equal(result.actions[0].moved, false);
  assert.equal(result.actions[1].moved, false);
  assert.equal(result.actions[0].reason, "same_target");
  assert.equal(result.actions[1].reason, "same_target");
  assert.deepEqual(result.state.players[0].pos, [5, 5]);
  assert.deepEqual(result.state.players[1].pos, [5, 7]);
});

test("moving into a vacated starting cell is legal", () => {
  const game = createGame({ seed: "follow" });
  const crafted = {
    ...game,
    grid: game.grid.slice(),
    players: [
      { id: 0, name: "A", pos: [5, 5], score: 1 },
      { id: 1, name: "B", pos: [6, 5], score: 1 },
    ],
  };
  crafted.grid[idx(5, 5)] = 0;
  crafted.grid[idx(6, 5)] = 1;

  // B moves down to (7,5), A moves down into B's vacated cell.
  const result = resolveRound(crafted, ["DOWN", "DOWN"]);
  assert.equal(result.actions[0].moved, true);
  assert.equal(result.actions[1].moved, true);
  assert.deepEqual(result.state.players[0].pos, [6, 5]);
  assert.deepEqual(result.state.players[1].pos, [7, 5]);
  assert.equal(result.state.grid[idx(6, 5)], 0);
});

test("enclosing a pocket converts it to the surrounding colour", () => {
  const grid = emptyGrid();
  // A blue box 3x3 (rows 4..6, cols 4..6), orange inside at (5,5).
  for (let r = 4; r <= 6; r += 1) {
    for (let c = 4; c <= 6; c += 1) {
      grid[idx(r, c)] = 0;
    }
  }
  grid[idx(5, 5)] = 1;
  const captures = detectEnclosures(grid);
  assert.equal(captures.length, 1);
  assert.equal(captures[0].player, 0);
  assert.deepEqual(captures[0].cells, [idx(5, 5)]);
});

test("a pocket touching the map edge is not enclosed", () => {
  const grid = emptyGrid();
  // Blue C-shape around an edge-adjacent empty cell: (0,5) touches the top edge.
  for (let r = 0; r <= 2; r += 1) {
    for (let c = 4; c <= 6; c += 1) {
      grid[idx(r, c)] = 0;
    }
  }
  grid[idx(0, 5)] = CELL_EMPTY;
  // Not a fully closed boundary either; make a U-shape around (0,5) that opens
  // only to the edge: top row cells around it are blue, walls would be needed
  // to seal the top, so it must not convert.
  grid[idx(0, 4)] = 0;
  grid[idx(0, 6)] = 0;
  grid[idx(1, 4)] = 0;
  grid[idx(1, 6)] = 0;
  grid[idx(2, 5)] = 0;
  const captures = detectEnclosures(grid);
  assert.equal(captures.some((c) => c.cells.includes(idx(0, 5))), false);
});

test("pockets sealed only by walls and no colour do not convert", () => {
  const grid = emptyGrid();
  // A 3x3 wall box with an empty centre at (5,5), no blue/orange adjacency.
  for (let r = 4; r <= 6; r += 1) {
    for (let c = 4; c <= 6; c += 1) {
      grid[idx(r, c)] = CELL_WALL;
    }
  }
  grid[idx(5, 5)] = CELL_EMPTY;
  const captures = detectEnclosures(grid);
  assert.equal(captures.length, 0);
});

test("walls can help a colour close a pocket", () => {
  const grid = emptyGrid();
  // Build a box around (5,5) using blue on the left/bottom and walls elsewhere.
  grid[idx(4, 5)] = CELL_WALL;
  grid[idx(5, 4)] = 0;
  grid[idx(6, 5)] = 0;
  grid[idx(5, 6)] = CELL_WALL;
  grid[idx(5, 5)] = CELL_EMPTY;
  // Need diagonal corners sealed too; use walls.
  grid[idx(4, 4)] = CELL_WALL;
  grid[idx(4, 6)] = CELL_WALL;
  grid[idx(6, 4)] = CELL_WALL;
  grid[idx(6, 6)] = CELL_WALL;
  const captures = detectEnclosures(grid);
  assert.equal(captures.length, 1);
  assert.equal(captures[0].player, 0);
  assert.deepEqual(captures[0].cells, [idx(5, 5)]);
});

function nestedRingEdits(centreValue = CELL_EMPTY) {
  const edits = [];
  for (let r = 3; r <= 7; r += 1) {
    for (let c = 3; c <= 7; c += 1) edits.push([r, c, 0]);
  }
  for (let r = 4; r <= 6; r += 1) {
    for (let c = 4; c <= 6; c += 1) edits.push([r, c, 1]);
  }
  edits.push([5, 5, centreValue]);
  return edits;
}

test("outer enclosure wins over a nested inner enclosure", () => {
  // Outer A ring (5x5), inner B ring (3x3), one empty cell in the middle.
  // The A region is 25 cells, the B region 9 cells, so A owns every shared
  // cell: the whole B ring and the centre become A.
  const game = craftedGame("nested-enclosure", [0, 0], [11, 11], nestedRingEdits());
  const result = resolveRound(game, ["WAIT", "WAIT"]);

  assert.equal(result.state.grid[idx(5, 5)], 0);
  assert.equal(result.state.grid[idx(4, 4)], 0);
  assert.equal(result.state.grid[idx(6, 6)], 0);
  assert.equal(result.state.grid[idx(0, 0)], 0);
  assert.equal(result.state.grid[idx(11, 11)], 1);
  assert.deepEqual(
    result.captures.map((capture) => [capture.player, capture.count]),
    [[0, 9]],
  );
});

test("an inner centre already owned by the outer colour is not flipped", () => {
  // Same nested rings, but the centre is already A. The inner B ring still
  // claims it, yet the much larger outer A region must win and keep it A.
  const game = craftedGame("nested-enclosure-own", [0, 0], [11, 11], nestedRingEdits(0));
  const result = resolveRound(game, ["WAIT", "WAIT"]);

  assert.equal(result.state.grid[idx(5, 5)], 0);
  assert.equal(result.state.grid[idx(4, 4)], 0);
  assert.equal(result.state.grid[idx(6, 6)], 0);
  assert.deepEqual(
    result.captures.map((capture) => [capture.player, capture.count]),
    [[0, 8]],
  );
});

test("enclosure regions include their own colour cells for priority", () => {
  const edits = nestedRingEdits();
  const game = craftedGame("nested-region-size", [0, 0], [11, 11], edits);
  const captures = detectEnclosures(game.grid, game.width, game.height);
  const outer = captures.find((capture) => capture.player === 0);
  const inner = captures.find((capture) => capture.player === 1);
  assert.ok(outer);
  assert.ok(inner);
  assert.equal(outer.size, 25);
  assert.equal(inner.size, 9);
  assert.equal(outer.cells.length, 9);
  assert.deepEqual(inner.cells, [idx(5, 5)]);
});

test("game finishes after the configured number of rounds and scores are compared", () => {
  const game = createGame({ seed: "finish", rounds: 2 });
  let result = resolveRound(game, ["WAIT", "WAIT"]);
  assert.equal(result.finished, false);
  result = resolveRound(result.state, ["WAIT", "WAIT"]);
  assert.equal(result.finished, true);
  assert.equal(result.state.status, "finished");
  assert.equal(result.state.result.winner, null);
  assert.deepEqual(result.state.result.scores, [1, 1]);
  assert.throws(() => resolveRound(result.state, ["WAIT", "WAIT"]));
});

test("default match length is 500 rounds", () => {
  const game = createGame({ seed: "default-500" });
  assert.equal(game.totalRounds, DEFAULT_ROUNDS);
  assert.equal(DEFAULT_ROUNDS, 500);
  assert.equal(MAX_ROUNDS, 500);
  assert.throws(() => createGame({ seed: "too-long", rounds: 501 }));
});

test("filling the last empty cell ends the game immediately", () => {
  const edits = [];
  for (let row = 0; row < 12; row += 1) {
    for (let col = 0; col < 12; col += 1) {
      if ((row === 0 && col === 0) || (row === 11 && col === 11)) continue;
      if (row === 0 && col === 1) continue;
      edits.push([row, col, 0]);
    }
  }
  const game = craftedGame("board-full", [0, 0], [11, 11], edits);
  const result = resolveRound(game, ["RIGHT", "WAIT"]);
  assert.equal(result.finished, true);
  assert.equal(result.state.status, "finished");
  assert.equal(result.state.result.reason, "board_full");
  assert.equal(result.state.grid[idx(0, 1)], 0);
});

test("a full 500-round match settles by score when the board is not full", () => {
  let game = createGame({ seed: "max-rounds", rounds: MAX_ROUNDS });
  for (let i = 0; i < MAX_ROUNDS; i += 1) {
    game = resolveRound(game, ["WAIT", "WAIT"]).state;
  }
  assert.equal(game.status, "finished");
  assert.equal(game.result.reason, "draw");
  assert.equal(game.round, MAX_ROUNDS);
});

test("renderAscii contains both players and walls", () => {
  const game = createGame({ seed: "render" });
  const text = renderAscii(game);
  assert.ok(text.includes("A"));
  assert.ok(text.includes("B"));
  assert.ok(text.includes("#") || text.includes("."));
});

test("RNG is deterministic and bounded", () => {
  const a = createRng("rng");
  const b = createRng("rng");
  for (let i = 0; i < 20; i += 1) {
    const value = a.next();
    assert.ok(value >= 0 && value < 1);
    assert.equal(value, b.next());
  }
});

console.log(`\n${passed} tests passed`);
