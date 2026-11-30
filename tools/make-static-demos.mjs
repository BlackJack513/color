#!/usr/bin/env node
/**
 * Generate pre-recorded bot matches for the static spectator page.
 * Run from the repository root: node tools/make-static-demos.mjs
 */
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { runMatch } from "../src/referee/match.mjs";
import { createLocalAgent, createPracticeBot } from "../src/bots/index.mjs";

const OUT_DIR = path.join(process.cwd(), "docs", "replays");

const specs = [
  {
    slug: "greedy-vs-random",
    title: "贪心涂色 vs 随机漫步",
    seed: "arena-7",
    a: "greedy",
    b: "random",
  },
  {
    slug: "random-vs-greedy",
    title: "随机漫步 vs 贪心涂色",
    seed: "arena-11",
    a: "random",
    b: "greedy",
  },
  {
    slug: "greedy-vs-greedy",
    title: "贪心涂色 vs 贪心涂色",
    seed: "mirror-42",
    a: "greedy",
    b: "greedy",
  },
];

async function main() {
  await mkdir(OUT_DIR, { recursive: true });
  const manifest = { generatedAt: new Date().toISOString(), matches: [] };

  for (const spec of specs) {
    const matchId = `static-${spec.slug}`;
    const { replay } = await runMatch({
      matchId,
      config: {
        seed: spec.seed,
        rounds: 120,
        wallPairs: 8,
        timeoutMs: 1000,
        faultLimit: 3,
      },
      agents: [
        createLocalAgent({ playerId: 0, bot: createPracticeBot(spec.a) }),
        createLocalAgent({ playerId: 1, bot: createPracticeBot(spec.b) }),
      ],
    });

    const file = `${spec.slug}.json`;
    await writeFile(path.join(OUT_DIR, file), JSON.stringify(replay, null, 2), "utf8");

    manifest.matches.push({
      slug: spec.slug,
      title: spec.title,
      file,
      seed: spec.seed,
      players: replay.players,
      result: replay.result,
      rounds: replay.events.filter((event) => event.type === "round").length,
    });
    console.log(
      `wrote docs/replays/${file}: ${replay.result.reason}, ${replay.result.scores?.join(":") ?? "no score"}`,
    );
  }

  await writeFile(
    path.join(OUT_DIR, "manifest.json"),
    JSON.stringify(manifest, null, 2),
    "utf8",
  );
  console.log("wrote docs/replays/manifest.json");
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
