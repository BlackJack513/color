import { createRng } from "../engine/map.mjs";

export const NAME = "随机漫步";
export const VERSION = "1.0.0";

/**
 * A deliberately simple baseline: pick a legal move with a seeded RNG.
 * It never remembers anything between turns and never intentionally encloses.
 */
export function createRandomBot() {
  return {
    name: NAME,
    version: VERSION,
    act(observation) {
      const legal = Array.isArray(observation.legalActions)
        ? observation.legalActions
        : [];
      if (legal.length === 0) return "WAIT";
      const rng = createRng(
        `${observation.seed}:${observation.you}:${observation.round}:random-v1`,
      );
      const moves = legal.filter((action) => action !== "WAIT");
      if (moves.length > 0 && rng.next() < 0.9) {
        return rng.pick(moves);
      }
      return legal.includes("WAIT") ? "WAIT" : rng.pick(legal);
    },
  };
}
