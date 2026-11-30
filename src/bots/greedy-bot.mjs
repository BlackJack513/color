import {
  resolveRound,
  stateFromObservation,
} from "../engine/game.mjs";

export const NAME = "贪心涂色";
export const VERSION = "1.0.0";

/**
 * One-ply greedy baseline.
 *
 * It assumes the opponent stays still for one round, simulates every legal
 * action, and picks the move with the best immediate score differential.
 * It is intentionally shallow: it does not plan enclosures several moves
 * ahead, but it does notice an immediate capture.
 */
export function createGreedyBot() {
  return {
    name: NAME,
    version: VERSION,
    act(observation) {
      const legal = Array.isArray(observation.legalActions)
        ? observation.legalActions
        : ["WAIT"];
      if (legal.length === 0) return "WAIT";

      let state;
      try {
        state = stateFromObservation(observation);
      } catch {
        return legal[0];
      }

      const you = observation.you;
      const opponent = you === 0 ? 1 : 0;
      const baseYou = observation.players.find((player) => player.id === you)?.score ?? 0;
      const baseOpponent =
        observation.players.find((player) => player.id === opponent)?.score ?? 0;

      let best = null;
      for (let index = 0; index < legal.length; index += 1) {
        const action = legal[index];
        let sim;
        try {
          sim = resolveRound(state, [you === 0 ? action : "WAIT", you === 1 ? action : "WAIT"]);
        } catch {
          continue;
        }
        const myScore = sim.state.players.find((player) => player.id === you)?.score ?? 0;
        const opponentScore =
          sim.state.players.find((player) => player.id === opponent)?.score ?? 0;
        const differential = myScore - opponentScore;
        const gain = myScore - baseYou;
        const captured = sim.captures
          .filter((capture) => capture.player === you)
          .reduce((total, capture) => total + capture.count, 0);
        const candidate = {
          action,
          differential,
          gain,
          captured,
          opponentLost: baseOpponent - opponentScore,
          index,
          isWait: action === "WAIT",
        };

        if (
          best === null ||
          candidate.differential > best.differential ||
          (candidate.differential === best.differential &&
            candidate.gain > best.gain) ||
          (candidate.differential === best.differential &&
            candidate.gain === best.gain &&
            candidate.captured > best.captured) ||
          (candidate.differential === best.differential &&
            candidate.gain === best.gain &&
            candidate.captured === best.captured &&
            Number(candidate.isWait) < Number(best.isWait)) ||
          (candidate.differential === best.differential &&
            candidate.gain === best.gain &&
            candidate.captured === best.captured &&
            candidate.isWait === best.isWait &&
            candidate.index < best.index)
        ) {
          best = candidate;
        }
      }

      return best ? best.action : legal[0];
    },
  };
}
