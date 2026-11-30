#!/usr/bin/env node
/**
 * 本地自测：星蚀 vs 内置陪练，逐场交换阵营。
 *
 *   node competition/bots/zhanlu/selfplay.mjs --games 10 --opponent greedy
 *
 * 只读取公开的 src/referee/**、src/bots/**，不访问其他参赛 bot。
 */

import { runMatch } from "../../../src/referee/match.mjs";
import { createLocalAgent, createPracticeBot } from "../../../src/bots/index.mjs";
import { createBot } from "./bot.mjs";

function parseArgs(argv) {
  const options = {
    games: 10,
    opponent: "greedy",
    rounds: 500,
    wallPairs: 8,
    budget: 60,
    seedPrefix: "zhanlu-selfplay",
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const value = argv[i + 1];
    if (value === undefined) throw new Error(`选项 ${arg} 缺少值`);
    if (arg === "--games") options.games = Number(value);
    else if (arg === "--opponent") options.opponent = value;
    else if (arg === "--rounds") options.rounds = Number(value);
    else if (arg === "--wall-pairs") options.wallPairs = Number(value);
    else if (arg === "--budget") options.budget = Number(value);
    else if (arg === "--seed-prefix") options.seedPrefix = value;
    else throw new Error(`未知选项 ${arg}`);
    i += 1;
  }
  return options;
}

function percentile(values, ratio) {
  if (values.length === 0) return 0;
  const sorted = values.slice().sort((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.floor(sorted.length * ratio));
  return sorted[index];
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.opponent !== "greedy" && options.opponent !== "random") {
    throw new Error("--opponent 只支持 greedy 或 random");
  }

  let wins = 0;
  let draws = 0;
  let losses = 0;
  let scoreFor = 0;
  let scoreAgainst = 0;
  let totalMoves = 0;
  let totalMoveMs = 0;
  const moveTimes = [];
  let maxMoveMs = 0;
  let totalRounds = 0;
  let faults = 0;
  const depthCounts = new Map();

  for (let game = 0; game < options.games; game += 1) {
    const myIsA = game % 2 === 0;
    const rawBot = createBot({ timeBudgetMs: options.budget });
    const timedBot = {
      name: rawBot.name,
      version: rawBot.version,
      act(observation) {
        const started = performance.now();
        const action = rawBot.act(observation);
        const elapsed = performance.now() - started;
        totalMoves += 1;
        totalMoveMs += elapsed;
        moveTimes.push(elapsed);
        if (elapsed > maxMoveMs) maxMoveMs = elapsed;
        const depth = rawBot.stats.depth;
        depthCounts.set(depth, (depthCounts.get(depth) ?? 0) + 1);
        return action;
      },
    };

    const myAgent = createLocalAgent({ playerId: myIsA ? 0 : 1, bot: timedBot });
    const opponentAgent = createLocalAgent({
      playerId: myIsA ? 1 : 0,
      bot: createPracticeBot(options.opponent),
    });
    const agents = myIsA ? [myAgent, opponentAgent] : [opponentAgent, myAgent];

    const seed = `${options.seedPrefix}:${game}`;
    const { result, replay } = await runMatch({
      agents,
      config: {
        seed,
        rounds: options.rounds,
        wallPairs: options.wallPairs,
        timeoutMs: 1000,
        faultLimit: 3,
      },
      matchId: `selfplay-${game}`,
    });

    const myId = myIsA ? 0 : 1;
    const myScore = result.scores ? result.scores[myId] : 0;
    const otherScore = result.scores ? result.scores[1 - myId] : 0;
    scoreFor += myScore;
    scoreAgainst += otherScore;
    totalRounds += replay.events.filter((event) => event.type === "round").length;
    faults += replay.faultCounts ? replay.faultCounts[myId] : 0;

    if (result.winner === myId) wins += 1;
    else if (result.winner === null) draws += 1;
    else losses += 1;

    const label = result.winner === myId ? "胜" : result.winner === null ? "平" : "负";
    console.log(
      `#${String(game + 1).padStart(2)} ${label} ` +
        `seed=${seed} ${myScore}:${otherScore} reason=${result.reason} ` +
        `rounds=${replay.events.filter((event) => event.type === "round").length}`,
    );
  }

  console.log("\n汇总");
  console.log(
    `对局 ${options.games}（星蚀 ${wins} 胜 / ${draws} 平 / ${losses} 负）` +
      ` 总比分 ${scoreFor}:${scoreAgainst}`,
  );
  console.log(
    `场均回合 ${(totalRounds / options.games).toFixed(1)}，场均得分 ` +
      `${(scoreFor / options.games).toFixed(1)}:${(scoreAgainst / options.games).toFixed(1)}`,
  );
  console.log(
    `每回合耗时 平均 ${(totalMoveMs / Math.max(1, totalMoves)).toFixed(1)}ms ` +
      `p95 ${percentile(moveTimes, 0.95).toFixed(1)}ms 最大 ${maxMoveMs.toFixed(1)}ms ` +
      `共 ${totalMoves} 次`,
  );
  const depthSummary = [...depthCounts.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([depth, count]) => `d${depth}:${count}`)
    .join(" ");
  console.log(`搜索深度分布 ${depthSummary}`);
  console.log(`星蚀技术犯规 ${faults}`);
}

main().catch((error) => {
  console.error(`[selfplay] ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
});
