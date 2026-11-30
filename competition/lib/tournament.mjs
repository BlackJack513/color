import { createRng } from "../../src/engine/rng.mjs";

export const QUALIFIER_TARGET_APPEARANCES = 100;
export const FINAL_GAMES_PER_PAIR = 500;
export const FINALISTS = 10;

function assertBots(bots, minimum = 2) {
  if (!Array.isArray(bots) || bots.length < minimum) {
    throw new Error(`至少需要 ${minimum} 个 bot`);
  }
  const seen = new Set();
  for (const bot of bots) {
    if (!bot || typeof bot.id !== "string" || bot.id.trim() === "") {
      throw new Error("每个 bot 必须有非空字符串 id");
    }
    if (seen.has(bot.id)) {
      throw new Error(`bot id 重复：${bot.id}`);
    }
    seen.add(bot.id);
  }
}

export function buildQualifierSchedule(
  bots,
  { targetAppearances = QUALIFIER_TARGET_APPEARANCES, seed = "tu-se-qualifier" } = {},
) {
  assertBots(bots);
  if (!Number.isInteger(targetAppearances) || targetAppearances < 1) {
    throw new Error("targetAppearances 必须是正整数");
  }

  const rng = createRng(seed);
  const remaining = new Map(bots.map((bot) => [bot.id, targetAppearances]));
  const appearances = new Map(bots.map((bot) => [bot.id, 0]));
  const overQuota = new Map(bots.map((bot) => [bot.id, 0]));
  const matches = [];
  const safetyLimit = bots.length * targetAppearances * 2 + bots.length;

  while ([...remaining.values()].some((count) => count > 0)) {
    if (matches.length >= safetyLimit) {
      throw new Error("轮盘赛程生成超过安全上限，请检查 bot 配置");
    }

    const open = bots.filter((bot) => remaining.get(bot.id) > 0);
    let first;
    let second;

    if (open.length >= 2) {
      const topCount = Math.max(...open.map((bot) => remaining.get(bot.id)));
      first = rng.pick(open.filter((bot) => remaining.get(bot.id) === topCount));
      const rest = open.filter((bot) => bot.id !== first.id);
      const nextCount = Math.max(...rest.map((bot) => remaining.get(bot.id)));
      second = rng.pick(rest.filter((bot) => remaining.get(bot.id) === nextCount));
    } else if (open.length === 1) {
      first = open[0];
      second = rng.pick(bots.filter((bot) => bot.id !== first.id));
    } else {
      break;
    }

    const firstBefore = remaining.get(first.id);
    const secondBefore = remaining.get(second.id);
    remaining.set(first.id, Math.max(0, firstBefore - 1));
    remaining.set(second.id, Math.max(0, secondBefore - 1));
    if (firstBefore <= 0) overQuota.set(first.id, overQuota.get(first.id) + 1);
    if (secondBefore <= 0) overQuota.set(second.id, overQuota.get(second.id) + 1);
    appearances.set(first.id, appearances.get(first.id) + 1);
    appearances.set(second.id, appearances.get(second.id) + 1);

    const flip = rng.next() < 0.5;
    const a = flip ? first : second;
    const b = flip ? second : first;
    const index = matches.length;
    matches.push({
      stage: "qualifier",
      index,
      pairIndex: index,
      gameIndex: 0,
      a,
      b,
      seed: `${seed}:q:${index}`,
      matchId: `q-${String(index).padStart(5, "0")}-${a.id}-${b.id}`,
    });
  }

  return {
    targetAppearances,
    matches,
    appearances: Object.fromEntries(appearances),
    overQuota: Object.fromEntries(overQuota),
  };
}

export function buildFinalSchedule(
  entrants,
  { gamesPerPair = FINAL_GAMES_PER_PAIR, seed = "tu-se-final" } = {},
) {
  assertBots(entrants);
  if (!Number.isInteger(gamesPerPair) || gamesPerPair < 1) {
    throw new Error("gamesPerPair 必须是正整数");
  }

  const pairs = [];
  const matches = [];
  let pairIndex = 0;

  for (let i = 0; i < entrants.length; i += 1) {
    for (let j = i + 1; j < entrants.length; j += 1) {
      const first = entrants[i];
      const second = entrants[j];
      pairs.push({
        pairIndex,
        a: first.id,
        b: second.id,
        games: gamesPerPair,
      });

      for (let gameIndex = 0; gameIndex < gamesPerPair; gameIndex += 1) {
        const swap = gameIndex % 2 === 1;
        const a = swap ? second : first;
        const b = swap ? first : second;
        const index = matches.length;
        matches.push({
          stage: "final",
          index,
          pairIndex,
          gameIndex,
          a,
          b,
          seed: `${seed}:f:${pairIndex}:${gameIndex}`,
          matchId: `f-${String(pairIndex).padStart(2, "0")}-${String(gameIndex).padStart(4, "0")}`,
        });
      }
      pairIndex += 1;
    }
  }

  return { gamesPerPair, pairs, matches };
}

export function pairKey(aId, bId) {
  return [aId, bId].sort().join("::");
}

export function createStats(bots) {
  return new Map(
    bots.map((bot) => [
      bot.id,
      {
        id: bot.id,
        name: bot.name ?? bot.id,
        kind: bot.kind ?? "unknown",
        played: 0,
        wins: 0,
        draws: 0,
        losses: 0,
        points: 0,
        scoreFor: 0,
        scoreAgainst: 0,
        scoreDiff: 0,
        faults: 0,
        handshakeLosses: 0,
      },
    ]),
  );
}

export function applyMatch(stats, match, result) {
  const a = stats.get(match.a.id);
  const b = stats.get(match.b.id);
  if (!a || !b) {
    throw new Error(`统计表缺少 bot：${match.a.id} / ${match.b.id}`);
  }

  a.played += 1;
  b.played += 1;

  const scores = Array.isArray(result.scores) ? result.scores : [0, 0];
  a.scoreFor += scores[0] ?? 0;
  a.scoreAgainst += scores[1] ?? 0;
  b.scoreFor += scores[1] ?? 0;
  b.scoreAgainst += scores[0] ?? 0;
  a.scoreDiff = a.scoreFor - a.scoreAgainst;
  b.scoreDiff = b.scoreFor - b.scoreAgainst;

  if (result.winner === 0) {
    a.wins += 1;
    b.losses += 1;
    a.points += 3;
  } else if (result.winner === 1) {
    b.wins += 1;
    a.losses += 1;
    b.points += 3;
  } else {
    a.draws += 1;
    b.draws += 1;
    a.points += 1;
    b.points += 1;
  }

  if (Array.isArray(result.faultCounts)) {
    a.faults += result.faultCounts[0] ?? 0;
    b.faults += result.faultCounts[1] ?? 0;
  }

  if (result.reason === "handshake" && Array.isArray(result.errors)) {
    for (const error of result.errors) {
      if (error.player === 0) a.handshakeLosses += 1;
      if (error.player === 1) b.handshakeLosses += 1;
    }
  }

  return {
    stage: match.stage,
    index: match.index,
    pairIndex: match.pairIndex,
    gameIndex: match.gameIndex,
    a: match.a.id,
    b: match.b.id,
    seed: match.seed,
    winner: result.winner ?? null,
    scores: result.scores ?? null,
    reason: result.reason ?? "unknown",
    faultCounts: result.faultCounts ?? null,
  };
}

export function compareStats(a, b) {
  if (b.points !== a.points) return b.points - a.points;
  if (b.wins !== a.wins) return b.wins - a.wins;
  if (b.draws !== a.draws) return b.draws - a.draws;
  if (b.scoreDiff !== a.scoreDiff) return b.scoreDiff - a.scoreDiff;
  if (a.faults !== b.faults) return a.faults - b.faults;
  if (a.id < b.id) return -1;
  if (a.id > b.id) return 1;
  return 0;
}

export function rankStats(stats) {
  return [...stats.values()]
    .sort(compareStats)
    .map((entry, index) => ({ ...entry, rank: index + 1 }));
}

export function selectFinalists(standings, limit = FINALISTS) {
  return standings.slice(0, Math.min(limit, standings.length));
}
