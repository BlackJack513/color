/**
 * 涂色 (Tu Se) — v1 constants and protocol identifiers.
 *
 * Coordinate convention: row 0 is the top row, column 0 is the left column.
 * A position is always serialized as [row, column].
 */

export const PROTOCOL_VERSION = "tuse-1.0";
export const RULES_VERSION = "1.1";
export const ENGINE_VERSION = "1.1.0";

export const BOARD_WIDTH = 12;
export const BOARD_HEIGHT = 12;

export const CELL_EMPTY = -1;
export const CELL_WALL = -2;

export const PLAYER_IDS = Object.freeze([0, 1]);
export const PLAYER_LABELS = Object.freeze(["A", "B"]);
export const PLAYER_NAMES = Object.freeze(["蓝方 AI", "橙方 AI"]);
export const PLAYER_COLORS = Object.freeze(["#2563eb", "#f97316"]);

/** Spawn cells are fixed and point-symmetric. A starts top-left, B bottom-right. */
export const SPAWNS = Object.freeze([
  Object.freeze([1, 1]),
  Object.freeze([10, 10]),
]);

export const ACTION_NAMES = Object.freeze([
  "UP",
  "DOWN",
  "LEFT",
  "RIGHT",
  "WAIT",
]);

export const MOVES = Object.freeze({
  UP: Object.freeze([-1, 0]),
  DOWN: Object.freeze([1, 0]),
  LEFT: Object.freeze([0, -1]),
  RIGHT: Object.freeze([0, 1]),
});

export const DEFAULT_ROUNDS = 500;
export const MAX_ROUNDS = 500;
export const DEFAULT_WALL_PAIRS = 8;

export const API = Object.freeze({
  health: "/api/health",
  hello: "/api/hello",
  match: "/api/match",
  turn: "/api/turn",
});
