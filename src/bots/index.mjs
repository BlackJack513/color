import { PROTOCOL_VERSION } from "../engine/constants.mjs";
import { createRandomBot, NAME as RANDOM_NAME, VERSION as RANDOM_VERSION } from "./random-bot.mjs";
import { createGreedyBot, NAME as GREEDY_NAME, VERSION as GREEDY_VERSION } from "./greedy-bot.mjs";

export { createRandomBot, createGreedyBot };
export const PRACTICE_BOTS = Object.freeze([
  Object.freeze({ id: "random", name: RANDOM_NAME, version: RANDOM_VERSION }),
  Object.freeze({ id: "greedy", name: GREEDY_NAME, version: GREEDY_VERSION }),
]);

export function createPracticeBot(id) {
  if (id === "random") return createRandomBot();
  if (id === "greedy") return createGreedyBot();
  throw new Error(`未知陪练 bot: ${id}`);
}

/**
 * Adapt a local bot object to the same interface used by HTTP agents, so the
 * referee can run local-vs-local, local-vs-remote and be tested with fakes.
 */
export function createLocalAgent({ playerId, bot }) {
  if (!bot || typeof bot.act !== "function") {
    throw new Error("本地 bot 必须实现 act(observation)");
  }
  return {
    playerId,
    kind: "local",
    baseUrl: null,
    name: bot.name ?? "本地 Bot",
    version: bot.version ?? null,
    async hello({ playerId: expectedPlayerId }) {
      return {
        protocol: PROTOCOL_VERSION,
        playerId,
        name: bot.name ?? "本地 Bot",
        version: bot.version ?? null,
        // The referee validates the echoed playerId; report the expected one.
        expected: expectedPlayerId,
      };
    },
    async turn(observation) {
      return bot.act(observation);
    },
    async close() {},
  };
}
