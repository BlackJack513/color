#!/usr/bin/env node
import assert from "node:assert/strict";
import {
  applyMatch,
  buildFinalSchedule,
  buildQualifierSchedule,
  createStats,
  rankStats,
} from "./lib/tournament.mjs";

let passed = 0;
let failed = 0;

function test(name, fn) {
  try {
    fn();
    passed += 1;
    console.log(`ok ${passed} - ${name}`);
  } catch (error) {
    failed += 1;
    console.error(`not ok - ${name}`);
    console.error(error);
  }
}

function makeBots(count) {
  return Array.from({ length: count }, (_, index) => ({
    id: `bot-${index}`,
    kind: "local",
    bot: index % 2 === 0 ? "random" : "greedy",
    name: `Bot ${index}`,
  }));
}

test("11 bots target 100 gives every bot exactly 100 appearances", () => {
  const bots = makeBots(11);
  const schedule = buildQualifierSchedule(bots, {
    targetAppearances: 100,
    seed: "qualifier-even",
  });
  const counts = Object.values(schedule.appearances);
  assert.equal(schedule.matches.length, (11 * 100) / 2);
  assert.equal(counts.length, 11);
  assert.deepEqual(new Set(counts), new Set([100]));
  assert.equal(Object.values(schedule.overQuota).reduce((sum, n) => sum + n, 0), 0);
  for (const match of schedule.matches) {
    assert.notEqual(match.a.id, match.b.id);
    assert.ok(match.seed.startsWith("qualifier-even:q:"));
  }
});

test("odd total appearances still meets every quota", () => {
  const bots = makeBots(11);
  const schedule = buildQualifierSchedule(bots, {
    targetAppearances: 3,
    seed: "qualifier-odd",
  });
  const counts = Object.values(schedule.appearances);
  assert.equal(schedule.matches.length, 17);
  assert.ok(counts.every((count) => count >= 3));
  assert.ok(counts.every((count) => count <= 4));
  assert.equal(counts.reduce((sum, n) => sum + n, 0), 34);
  assert.equal(Object.values(schedule.overQuota).reduce((sum, n) => sum + n, 0), 1);
});

test("roulette schedule is deterministic for the same seed", () => {
  const bots = makeBots(12);
  const first = buildQualifierSchedule(bots, { targetAppearances: 5, seed: "stable" });
  const second = buildQualifierSchedule(bots, { targetAppearances: 5, seed: "stable" });
  assert.deepEqual(
    first.matches.map((match) => [match.a.id, match.b.id]),
    second.matches.map((match) => [match.a.id, match.b.id]),
  );
});

test("final schedule pairs everyone and swaps sides", () => {
  const entrants = makeBots(4);
  const schedule = buildFinalSchedule(entrants, { gamesPerPair: 4, seed: "final" });
  assert.equal(schedule.pairs.length, 6);
  assert.equal(schedule.matches.length, 24);
  for (const match of schedule.matches) {
    const pair = schedule.pairs[match.pairIndex];
    assert.equal(match.gameIndex % 2, match.a.id === pair.b ? 1 : 0);
    assert.equal(match.a.id === pair.a || match.a.id === pair.b, true);
    assert.notEqual(match.a.id, match.b.id);
  }
});

test("standings order by points, wins, draws, diff, faults", () => {
  const bots = makeBots(3);
  const stats = createStats(bots);
  applyMatch(
    stats,
    { stage: "final", index: 0, pairIndex: 0, gameIndex: 0, a: bots[0], b: bots[1], seed: "s0" },
    { winner: 0, scores: [40, 20], reason: "rounds", faultCounts: [0, 1] },
  );
  applyMatch(
    stats,
    { stage: "final", index: 1, pairIndex: 0, gameIndex: 1, a: bots[1], b: bots[0], seed: "s1" },
    { winner: 1, scores: [35, 25], reason: "rounds", faultCounts: [0, 0] },
  );
  applyMatch(
    stats,
    { stage: "final", index: 2, pairIndex: 1, gameIndex: 0, a: bots[0], b: bots[2], seed: "s2" },
    { winner: null, scores: [30, 30], reason: "draw", faultCounts: [0, 0] },
  );

  const ranked = rankStats(stats);
  assert.equal(ranked[0].id, "bot-0");
  assert.equal(ranked[0].points, 7);
  assert.equal(ranked[0].wins, 2);
  assert.equal(ranked[1].id, "bot-2");
  assert.equal(ranked[1].points, 1);
  assert.equal(ranked[2].id, "bot-1");
  assert.equal(ranked[2].points, 0);
});

test("handshake failure is recorded without scores", () => {
  const bots = makeBots(2);
  const stats = createStats(bots);
  applyMatch(
    stats,
    { stage: "final", index: 0, pairIndex: 0, gameIndex: 0, a: bots[0], b: bots[1], seed: "s0" },
    {
      winner: 0,
      scores: null,
      reason: "handshake",
      errors: [{ player: 1, message: "boom" }],
    },
  );
  const a = stats.get("bot-0");
  const b = stats.get("bot-1");
  assert.equal(a.wins, 1);
  assert.equal(b.handshakeLosses, 1);
  assert.equal(a.scoreDiff, 0);
});

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) process.exitCode = 1;
