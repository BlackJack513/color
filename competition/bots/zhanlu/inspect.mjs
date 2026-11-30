#!/usr/bin/env node
/**
 * 调试：跑一局并定期打印棋盘，观察策略行为。
 *
 *   node competition/bots/zhanlu/inspect.mjs --seed demo-1 --my A --budget 30
 */

import { runMatch } from "../../../src/referee/match.mjs";
import { createLocalAgent, createPracticeBot } from "../../../src/bots/index.mjs";
import { createBot } from "./bot.mjs";

function parseArgs(argv) {
  const options = {
    seed: "inspect-1",
    my: "A",
    opponent: "greedy",
    rounds: 500,
    wallPairs: 8,
    budget: 30,
    every: 25,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const value = argv[i + 1];
    if (value === undefined) throw new Error(`选项 ${argv[i]} 缺少值`);
    if (argv[i] === "--seed") options.seed = value;
    else if (argv[i] === "--my") options.my = value;
    else if (argv[i] === "--opponent") options.opponent = value;
    else if (argv[i] === "--rounds") options.rounds = Number(value);
    else if (argv[i] === "--wall-pairs") options.wallPairs = Number(value);
    else if (argv[i] === "--budget") options.budget = Number(value);
    else if (argv[i] === "--every") options.every = Number(value);
    else throw new Error(`未知选项 ${argv[i]}`);
    i += 1;
  }
  return options;
}

function renderGrid(grid, players) {
  const lines = [];
  const occupant = new Map();
  for (const player of players) {
    occupant.set(player.pos[0] * 12 + player.pos[1], player.id);
  }
  for (let row = 0; row < 12; row += 1) {
    let line = "";
    for (let col = 0; col < 12; col += 1) {
      const index = row * 12 + col;
      const cell = grid[index];
      if (occupant.has(index)) line += occupant.get(index) === 0 ? "@" : "%";
      else line += cell === -2 ? "#" : cell === -1 ? "." : cell === 0 ? "a" : "b";
    }
    lines.push(line);
  }
  return lines.join("\n");
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  const myIsA = options.my !== "B";
  const rawBot = createBot({ timeBudgetMs: options.budget });

  const myAgent = createLocalAgent({ playerId: myIsA ? 0 : 1, bot: rawBot });
  const opponentAgent = createLocalAgent({
    playerId: myIsA ? 1 : 0,
    bot: createPracticeBot(options.opponent),
  });

  const { result, replay } = await runMatch({
    agents: myIsA ? [myAgent, opponentAgent] : [opponentAgent, myAgent],
    config: {
      seed: options.seed,
      rounds: options.rounds,
      wallPairs: options.wallPairs,
      timeoutMs: 1000,
      faultLimit: 3,
    },
    matchId: `inspect-${options.seed}`,
    onEvent(event) {
      if (event.type !== "round") return;
      if (event.round % options.every !== 0 && event.round !== options.rounds) return;
      console.log(
        `\nR${event.round} score=${event.scores.join(":")} ` +
          `actions=${event.actions
            .map((action) => `${action.player}${action.action}${action.moved ? "*" : ""}`)
            .join(" ")} ` +
          `captures=${event.captures.map((c) => `${c.player}+${c.count}`).join(",") || "-"}`,
      );
      console.log(renderGrid(event.grid, event.players));
    },
  });

  console.log(
    `\n结果 ${result.reason} ${result.scores?.join(":")} winner=${result.winner}`,
  );
  if (replay.finalState) {
    console.log("\n最终：");
    console.log(renderGrid(replay.finalState.grid, replay.finalState.players));
  }
}

main().catch((error) => {
  console.error(`[inspect] ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
});
