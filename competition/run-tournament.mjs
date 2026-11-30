#!/usr/bin/env node
import { createWriteStream } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createLocalAgent, createPracticeBot } from "../src/bots/index.mjs";
import {
  ENGINE_VERSION,
  PROTOCOL_VERSION,
  RULES_VERSION,
} from "../src/engine/constants.mjs";
import { HttpAgent, normalizeMatchConfig, runMatch } from "../src/referee/match.mjs";
import {
  FINAL_GAMES_PER_PAIR,
  FINALISTS,
  QUALIFIER_TARGET_APPEARANCES,
  applyMatch,
  buildFinalSchedule,
  buildQualifierSchedule,
  createStats,
  rankStats,
  selectFinalists,
} from "./lib/tournament.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));

const DEFAULTS = Object.freeze({
  botsPath: path.join(HERE, "bots.json"),
  configPath: path.join(HERE, "config.json"),
  outDir: null,
  stage: "all",
  concurrency: 4,
  rounds: 500,
  wallPairs: 8,
  timeoutMs: 1000,
  faultLimit: 3,
  targetAppearances: QUALIFIER_TARGET_APPEARANCES,
  finalGames: FINAL_GAMES_PER_PAIR,
  finalists: FINALISTS,
  seed: "tu-se-2026",
  limit: null,
  dryRun: false,
  saveReplays: false,
  allowHandshakeFailure: false,
});

function usage() {
  console.log(`《涂色》单挑赛编排器

用法:
  node competition/run-tournament.mjs [选项]

选项:
  --bots <路径>               参赛名单 JSON（默认 competition/bots.json）
  --config <路径>             赛制配置 JSON（默认 competition/config.json）
  --out <目录>                结果目录（默认 competition/results/<时间戳>）
  --stage <all|qualifier>     运行阶段（默认 all）
  --concurrency <1..64>       并发对局数（默认 4）
  --rounds <1..500>           单场回合数（默认 500）
  --wall-pairs <0..40>        墙对数（默认 8）
  --timeout-ms <100..30000>   单次 HTTP 超时（默认 1000）
  --fault-limit <1..10>       技术犯规上限（默认 3）
  --target-appearances <n>    海选每人出场次数（默认 100）
  --final-games <n>           决赛每对场次（默认 500）
  --finalists <n>             晋级人数（默认 10）
  --seed <字符串>             总种子前缀（默认 tu-se-2026）
  --limit <n>                 每阶段最多运行 n 场（仅调试）
  --save-replays              保存每场完整 replay（体积很大）
  --dry-run                   只生成赛程与预计场次，不运行对局
  --allow-handshake-failure   预检失败时仍继续（默认直接退出）
  -h, --help                  显示帮助

示例:
  node competition/run-tournament.mjs --dry-run
  node competition/run-tournament.mjs --stage qualifier --limit 20
  node competition/run-tournament.mjs --concurrency 1 --save-replays --limit 5
`);
}

function parseArgs(argv) {
  const options = { ...DEFAULTS, provided: new Set() };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "-h" || arg === "--help") {
      options.help = true;
      continue;
    }
    if (arg === "--dry-run") {
      options.dryRun = true;
      continue;
    }
    if (arg === "--save-replays") {
      options.saveReplays = true;
      continue;
    }
    if (arg === "--allow-handshake-failure") {
      options.allowHandshakeFailure = true;
      continue;
    }
    if (!arg.startsWith("--")) {
      throw new Error(`未知参数：${arg}`);
    }

    const equals = arg.indexOf("=");
    let key;
    let value;
    if (equals >= 0) {
      key = arg.slice(2, equals);
      value = arg.slice(equals + 1);
    } else {
      key = arg.slice(2);
      value = argv[i + 1];
      if (value === undefined || value.startsWith("--")) {
        throw new Error(`选项 --${key} 缺少值`);
      }
      i += 1;
    }

    options.provided.add(key);
    if (key === "bots") options.botsPath = value;
    else if (key === "config") options.configPath = value;
    else if (key === "out") options.outDir = value;
    else if (key === "stage") options.stage = value;
    else if (key === "concurrency") options.concurrency = Number(value);
    else if (key === "rounds") options.rounds = Number(value);
    else if (key === "wall-pairs") options.wallPairs = Number(value);
    else if (key === "timeout-ms") options.timeoutMs = Number(value);
    else if (key === "fault-limit") options.faultLimit = Number(value);
    else if (key === "target-appearances") options.targetAppearances = Number(value);
    else if (key === "final-games") options.finalGames = Number(value);
    else if (key === "finalists") options.finalists = Number(value);
    else if (key === "seed") options.seed = value;
    else if (key === "limit") options.limit = Number(value);
    else throw new Error(`未知选项 --${key}`);
  }
  return options;
}

function assertInteger(value, label, min, max) {
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new Error(`${label} 必须是 ${min}..${max} 的整数`);
  }
}

async function readJson(file) {
  const text = (await readFile(file, "utf8")).replace(/^\uFEFF/, "");
  try {
    return JSON.parse(text);
  } catch (error) {
    throw new Error(`${file} 不是合法 JSON：${error.message}`);
  }
}

async function writeJson(file, value) {
  await writeFile(file, `${JSON.stringify(value, null, 2)}\n`, "utf8");
}

function normalizeBots(raw, source) {
  const entries = Array.isArray(raw) ? raw : raw?.bots;
  if (!Array.isArray(entries) || entries.length < 2) {
    throw new Error(`${source} 至少需要 2 个 bot`);
  }
  const seen = new Set();
  return entries.map((entry, index) => {
    if (!entry || typeof entry !== "object") {
      throw new Error(`${source} 第 ${index + 1} 项必须是对象`);
    }
    const id = typeof entry.id === "string" ? entry.id.trim() : "";
    if (!id) throw new Error(`${source} 第 ${index + 1} 项缺少非空 id`);
    if (id.length > 64) throw new Error(`bot id 不能超过 64 个字符：${id}`);
    if (seen.has(id)) throw new Error(`${source} 中 bot id 重复：${id}`);
    seen.add(id);

    const kind = entry.kind ?? (entry.url ? "http" : "local");
    if (!["local", "http"].includes(kind)) {
      throw new Error(`bot ${id} 的 kind 必须是 local 或 http`);
    }

    if (kind === "http") {
      if (typeof entry.url !== "string" || !entry.url.trim()) {
        throw new Error(`HTTP bot ${id} 缺少 url`);
      }
      let parsed;
      try {
        parsed = new URL(entry.url.trim());
      } catch {
        throw new Error(`HTTP bot ${id} 的 url 不是合法 URL`);
      }
      if (!["http:", "https:"].includes(parsed.protocol)) {
        throw new Error(`HTTP bot ${id} 的 url 必须使用 http:// 或 https://`);
      }
      return {
        id,
        kind,
        name: typeof entry.name === "string" && entry.name.trim() ? entry.name.trim() : id,
        url: entry.url.trim(),
      };
    }

    const builtin = entry.bot ?? id;
    if (!["random", "greedy"].includes(builtin)) {
      throw new Error(`本地 bot ${id} 的 bot 必须是 random 或 greedy`);
    }
    return {
      id,
      kind,
      name: typeof entry.name === "string" && entry.name.trim() ? entry.name.trim() : builtin,
      bot: builtin,
    };
  });
}

function loadConfig(raw, options) {
  const config = {
    qualifier: {
      targetAppearances: raw?.qualifier?.targetAppearances ?? DEFAULTS.targetAppearances,
      seed: raw?.qualifier?.seed ?? `${options.seed}:qualifier`,
    },
    final: {
      gamesPerPair: raw?.final?.gamesPerPair ?? DEFAULTS.finalGames,
      finalists: raw?.final?.finalists ?? DEFAULTS.finalists,
      seed: raw?.final?.seed ?? `${options.seed}:final`,
    },
    match: {
      rounds: raw?.match?.rounds ?? DEFAULTS.rounds,
      wallPairs: raw?.match?.wallPairs ?? DEFAULTS.wallPairs,
      timeoutMs: raw?.match?.timeoutMs ?? DEFAULTS.timeoutMs,
      faultLimit: raw?.match?.faultLimit ?? DEFAULTS.faultLimit,
    },
    run: {
      concurrency: raw?.run?.concurrency ?? DEFAULTS.concurrency,
      saveReplays: raw?.run?.saveReplays ?? DEFAULTS.saveReplays,
    },
  };

  if (options.provided.has("concurrency")) config.run.concurrency = options.concurrency;
  if (options.provided.has("rounds")) config.match.rounds = options.rounds;
  if (options.provided.has("wall-pairs")) config.match.wallPairs = options.wallPairs;
  if (options.provided.has("timeout-ms")) config.match.timeoutMs = options.timeoutMs;
  if (options.provided.has("fault-limit")) config.match.faultLimit = options.faultLimit;
  if (options.provided.has("target-appearances")) {
    config.qualifier.targetAppearances = options.targetAppearances;
  }
  if (options.provided.has("final-games")) {
    config.final.gamesPerPair = options.finalGames;
  }
  if (options.provided.has("finalists")) config.final.finalists = options.finalists;
  if (options.provided.has("seed")) {
    config.qualifier.seed = `${options.seed}:qualifier`;
    config.final.seed = `${options.seed}:final`;
  }
  for (const [label, value] of [
    ["qualifier.seed", config.qualifier.seed],
    ["final.seed", config.final.seed],
  ]) {
    if (typeof value !== "string" || value.trim() === "" || value.length > 96) {
      throw new Error(`${label} 必须是 1..96 个字符的字符串`);
    }
  }

  assertInteger(config.qualifier.targetAppearances, "targetAppearances", 1, 1000);
  assertInteger(config.final.gamesPerPair, "gamesPerPair", 1, 500);
  assertInteger(config.final.finalists, "finalists", 2, 100);
  assertInteger(config.match.rounds, "rounds", 1, 500);
  assertInteger(config.match.wallPairs, "wallPairs", 0, 40);
  assertInteger(config.match.timeoutMs, "timeoutMs", 100, 30000);
  assertInteger(config.match.faultLimit, "faultLimit", 1, 10);
  assertInteger(config.run.concurrency, "concurrency", 1, 64);
  if (options.saveReplays) config.run.saveReplays = true;

  normalizeMatchConfig({
    seed: "validate",
    rounds: config.match.rounds,
    wallPairs: config.match.wallPairs,
    timeoutMs: config.match.timeoutMs,
    faultLimit: config.match.faultLimit,
  });

  if (!["all", "qualifier"].includes(options.stage)) {
    throw new Error("--stage 只能是 all 或 qualifier");
  }
  if (options.limit !== null) {
    assertInteger(options.limit, "limit", 1, Number.MAX_SAFE_INTEGER);
  }

  return config;
}

function makeAgent(bot, playerId, config) {
  if (bot.kind === "http") {
    return new HttpAgent({
      baseUrl: bot.url,
      playerId,
      timeoutMs: config.match.timeoutMs,
    });
  }
  return createLocalAgent({
    playerId,
    bot: createPracticeBot(bot.bot ?? bot.id),
  });
}

async function preflight(bots, config) {
  const failures = [];
  for (const bot of bots) {
    let agent = null;
    try {
      agent = makeAgent(bot, 0, config);
      const hello = await agent.hello({ matchId: "preflight" });
      if (hello?.protocol !== PROTOCOL_VERSION) {
        throw new Error(`协议不匹配：期望 ${PROTOCOL_VERSION}，收到 ${String(hello?.protocol)}`);
      }
      if (Number(hello?.playerId) !== 0) {
        throw new Error(`playerId 不匹配：期望 0，收到 ${String(hello?.playerId)}`);
      }
      if (typeof hello?.name !== "string" || hello.name.trim() === "") {
        throw new Error("hello 缺少非空 name");
      }
    } catch (error) {
      failures.push({
        id: bot.id,
        message: error instanceof Error ? error.message : String(error),
      });
    } finally {
      await agent?.close?.();
    }
  }
  return failures;
}

function timestamp() {
  const now = new Date();
  const pad = (value) => String(value).padStart(2, "0");
  return (
    `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-` +
    `${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}-` +
    `${String(now.getMilliseconds()).padStart(3, "0")}`
  );
}

async function runOne(match, config) {
  const startedAt = Date.now();
  try {
    const agents = [makeAgent(match.a, 0, config), makeAgent(match.b, 1, config)];
    const { result, replay } = await runMatch({
      agents,
      config: {
        seed: match.seed,
        rounds: config.match.rounds,
        wallPairs: config.match.wallPairs,
        timeoutMs: config.match.timeoutMs,
        faultLimit: config.match.faultLimit,
      },
      matchId: match.matchId,
    });
    return {
      match,
      result: {
        ...result,
        faultCounts: result.faultCounts ?? replay?.faultCounts ?? [0, 0],
      },
      replay,
      durationMs: Date.now() - startedAt,
    };
  } catch (error) {
    return {
      match,
      result: {
        winner: null,
        scores: null,
        reason: "crash",
        faultCounts: [0, 0],
        error: error instanceof Error ? error.message : String(error),
      },
      replay: null,
      durationMs: Date.now() - startedAt,
    };
  }
}

async function executeStage({
  matches,
  stage,
  config,
  stats,
  runDir,
  stop,
}) {
  const total = matches.length;
  const results = new Array(total);
  let cursor = 0;
  let completed = 0;
  const progressEvery = Math.max(1, Math.floor(total / 50));
  const resultStream = createWriteStream(
    path.join(runDir, `${stage}-results.jsonl`),
    { flags: "w" },
  );
  const replayRoot = path.join(runDir, "replays", stage);
  if (config.run.saveReplays) await mkdir(replayRoot, { recursive: true });

  const worker = async () => {
    while (!stop()) {
      const index = cursor;
      cursor += 1;
      if (index >= total) return;

      const settled = await runOne(matches[index], config);
      const { match, result, replay } = settled;

      if (result.reason !== "handshake") {
        for (let playerId = 0; playerId < 2; playerId += 1) {
          const bot = playerId === 0 ? match.a : match.b;
          const observedName = replay?.players?.[playerId]?.name;
          const entry = stats.get(bot.id);
          if (entry && observedName) entry.name = observedName;
        }
      }

      const entry = applyMatch(stats, match, result);
      entry.aName = stats.get(match.a.id)?.name ?? match.a.id;
      entry.bName = stats.get(match.b.id)?.name ?? match.b.id;
      entry.durationMs = settled.durationMs;
      if (result.error) entry.error = result.error;

      if (config.run.saveReplays && replay) {
        const file = path.join(
          replayRoot,
          `${String(index).padStart(5, "0")}.json`,
        );
        await writeFile(file, `${JSON.stringify(replay)}\n`, "utf8");
        entry.replayFile = path.relative(runDir, file).split(path.sep).join("/");
      }

      results[index] = entry;
      resultStream.write(`${JSON.stringify(entry)}\n`);
      completed += 1;

      if (completed === total || completed % progressEvery === 0) {
        const percent = ((completed / total) * 100).toFixed(1);
        console.log(`[${stage}] ${completed}/${total} (${percent}%)`);
      }
    }
  };

  const workerCount = Math.min(config.run.concurrency, Math.max(1, total));
  await Promise.all(Array.from({ length: workerCount }, worker));
  await new Promise((resolve, reject) => {
    resultStream.end();
    resultStream.on("finish", resolve);
    resultStream.on("error", reject);
  });

  return {
    total,
    completed,
    stopped: stop(),
    results: results.filter(Boolean),
  };
}

function buildPairRecords(finalSchedule, finalResults, entrants) {
  const records = new Map(
    finalSchedule.pairs.map((pair) => [
      pair.pairIndex,
      {
        pairIndex: pair.pairIndex,
        a: pair.a,
        b: pair.b,
        firstWins: 0,
        secondWins: 0,
        draws: 0,
        played: 0,
      },
    ]),
  );

  for (const entry of finalResults) {
    const record = records.get(entry.pairIndex);
    if (!record) continue;
    record.played += 1;
    if (entry.winner === null) {
      record.draws += 1;
    } else {
      const winnerId = entry.winner === 0 ? entry.a : entry.b;
      if (winnerId === record.a) record.firstWins += 1;
      else record.secondWins += 1;
    }
  }

  return [...records.values()].map((record) => ({
    ...record,
    aName: entrants.find((bot) => bot.id === record.a)?.name ?? record.a,
    bName: entrants.find((bot) => bot.id === record.b)?.name ?? record.b,
  }));
}

function renderStandings(stats) {
  const rows = rankStats(stats).map(
    (entry) =>
      `| ${entry.rank} | ${entry.name}（${entry.id}） | ${entry.played} | ${entry.wins} | ` +
      `${entry.draws} | ${entry.losses} | ${entry.points} | ${entry.scoreDiff} | ${entry.faults} |`,
  );
  return [
    "| 排名 | bot | 出场 | 胜 | 平 | 负 | 积分 | 净格子 | 犯规 |",
    "|---:|---|---:|---:|---:|---:|---:|---:|---:|",
    ...rows,
  ].join("\n");
}

function renderMarkdown(summary) {
  const lines = [
    "# 《涂色》单挑赛结果",
    "",
    `- 运行 id：\`${summary.runId}\``,
    `- 开始：${summary.startedAt}`,
    `- 结束：${summary.finishedAt ?? "未完成"}`,
    `- 协议：\`${summary.versions.protocol}\` · 规则：\`${summary.versions.rules}\` · 引擎：\`${summary.versions.engine}\``,
    `- 阶段：${summary.stage === "qualifier" ? "仅海选" : "海选 + 决赛"}`,
    `- 单场：${summary.config.match.rounds} 回合 · ${summary.config.match.wallPairs} 对墙 · ` +
      `超时 ${summary.config.match.timeoutMs}ms · 犯规上限 ${summary.config.match.faultLimit}`,
    `- 完整：${summary.complete ? "是" : "否（中断或 --limit 限制）"}`,
    "",
  ];

  if (summary.qualifier.ran) {
    lines.push("## 海选排名", "");
    lines.push(
      `随机轮盘，每人目标出场 ${summary.qualifier.targetAppearances} 次，共 ${summary.qualifier.played} 场。`,
      "",
    );
    lines.push(renderStandings(summary.qualifier.standings), "");
    lines.push("晋级决赛：", "");
    lines.push(
      summary.qualifier.advanced
        .map((entry, index) => `${index + 1}. ${entry.name}（${entry.id}）`)
        .join("\n"),
      "",
    );
  } else {
    lines.push("## 海选排名", "", "参赛 bot 不超过晋级人数，跳过海选。", "");
  }

  if (summary.final.ran) {
    lines.push("## 决赛排名", "");
    lines.push(
      `两两全组合，每对 ${summary.final.gamesPerPair} 场并逐场交换阵营，共 ${summary.final.played} 场。`,
      "",
    );
    lines.push(renderStandings(summary.final.standings), "");
    lines.push("## 决赛对阵", "");
    lines.push(
      "| A | B | 场次 | A 胜 | B 胜 | 平 |",
      "|---|---|---:|---:|---:|---:|",
      ...summary.final.pairs.map(
        (pair) =>
          `| ${pair.aName}（${pair.a}） | ${pair.bName}（${pair.b}） | ${pair.played} | ` +
          `${pair.firstWins} | ${pair.secondWins} | ${pair.draws} |`,
      ),
      "",
    );
  }

  return `${lines.join("\n")}\n`;
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    usage();
    return;
  }

  const rawBots = await readJson(path.resolve(options.botsPath));
  const bots = normalizeBots(rawBots, path.resolve(options.botsPath));
  const rawConfig = await readJson(path.resolve(options.configPath));
  const config = loadConfig(rawConfig, options);

  const runId = timestamp();
  const runDir = path.resolve(
    options.outDir ?? path.join(HERE, "results", runId),
  );
  await mkdir(runDir, { recursive: true });

  const summary = {
    runId,
    startedAt: new Date().toISOString(),
    finishedAt: null,
    complete: false,
    stage: options.stage,
    versions: {
      protocol: PROTOCOL_VERSION,
      rules: RULES_VERSION,
      engine: ENGINE_VERSION,
    },
    config: {
      ...config,
      limit: options.limit,
    },
    bots: bots.map((bot) => ({ id: bot.id, name: bot.name, kind: bot.kind })),
    qualifier: {
      ran: false,
      targetAppearances: config.qualifier.targetAppearances,
      played: 0,
      appearances: {},
      standings: [],
      advanced: [],
    },
    final: {
      ran: false,
      gamesPerPair: config.final.gamesPerPair,
      played: 0,
      standings: [],
      pairs: [],
    },
  };

  const needsQualifier = bots.length > config.final.finalists;
  const qualifierSchedule = needsQualifier
    ? buildQualifierSchedule(bots, {
        targetAppearances: config.qualifier.targetAppearances,
        seed: config.qualifier.seed,
      })
    : null;

  const qualifierMatches = qualifierSchedule
    ? options.limit
      ? qualifierSchedule.matches.slice(0, options.limit)
      : qualifierSchedule.matches
    : [];

  let entrants = bots;
  let qualifierStats = null;
  let qualifierTagged = null;

  if (needsQualifier && qualifierSchedule) {
    qualifierStats = createStats(bots);
    qualifierTagged = qualifierMatches.map((match) => ({
      ...match,
      stage: "qualifier",
    }));
    summary.qualifier.ran = true;
    summary.qualifier.scheduled = qualifierSchedule.matches.length;
    summary.qualifier.plannedAppearances = qualifierSchedule.appearances;
    summary.qualifier.plannedOverQuota = qualifierSchedule.overQuota;

    await writeJson(path.join(runDir, "qualifier-schedule.json"), {
      stage: "qualifier",
      targetAppearances: qualifierSchedule.targetAppearances,
      plannedAppearances: qualifierSchedule.appearances,
      plannedOverQuota: qualifierSchedule.overQuota,
      matches: qualifierMatches.map((match) => ({
        index: match.index,
        a: match.a.id,
        b: match.b.id,
        seed: match.seed,
      })),
    });
  }

  const finalSchedulePreview =
    options.stage === "all" && !needsQualifier
      ? buildFinalSchedule(bots, {
          gamesPerPair: config.final.gamesPerPair,
          seed: config.final.seed,
        })
      : null;

  const estimatedFinalMatches = needsQualifier
    ? Math.min(bots.length, config.final.finalists)
    : bots.length;
  const estimatedFinalPairs =
    (estimatedFinalMatches * (estimatedFinalMatches - 1)) / 2;

  console.log("《涂色》单挑赛");
  console.log(
    `参赛 ${bots.length} 个 bot · 海选 ${needsQualifier ? `开启（每人 ${config.qualifier.targetAppearances} 场，预计 ${qualifierSchedule.matches.length} 场）` : "跳过"}`,
  );
  if (options.stage === "qualifier") {
    console.log(
      needsQualifier
        ? "阶段：只跑海选，不进入决赛"
        : "阶段：只跑海选；参赛 bot 不超过晋级人数，没有海选可跑",
    );
  } else {
    console.log(
      `决赛 ${estimatedFinalMatches} 人 · ${estimatedFinalPairs} 对 · 每对 ${config.final.gamesPerPair} 场 · 预计 ${estimatedFinalPairs * config.final.gamesPerPair} 场`,
    );
  }
  console.log(`结果目录 ${runDir}`);

  if (options.dryRun) {
    await writeJson(path.join(runDir, "summary.json"), summary);
    if (finalSchedulePreview) {
      await writeJson(path.join(runDir, "final-schedule.json"), {
        stage: "final",
        gamesPerPair: finalSchedulePreview.gamesPerPair,
        pairs: finalSchedulePreview.pairs,
        matches: finalSchedulePreview.matches.map((match) => ({
          index: match.index,
          pairIndex: match.pairIndex,
          gameIndex: match.gameIndex,
          a: match.a.id,
          b: match.b.id,
          seed: match.seed,
        })),
      });
    }
    console.log("dry-run 完成：已生成赛程，未运行任何对局。");
    return;
  }

  if (!options.allowHandshakeFailure) {
    console.log("预检 bot 服务 ...");
    const failures = await preflight(bots, config);
    if (failures.length > 0) {
      for (const failure of failures) {
        console.error(`[预检失败] ${failure.id}: ${failure.message}`);
      }
      throw new Error("预检失败，未开始对局；修复后重试或加 --allow-handshake-failure");
    }
  }

  let stopRequested = false;
  const stop = () => stopRequested;
  for (const signal of ["SIGINT", "SIGTERM"]) {
    process.on(signal, () => {
      if (stopRequested) process.exit(1);
      stopRequested = true;
      console.log("\n收到中断信号：不再开始新对局，正在写出已完成结果 ...");
    });
  }

  await writeJson(path.join(runDir, "run.json"), {
    runId,
    startedAt: summary.startedAt,
    stage: options.stage,
    versions: summary.versions,
    config: summary.config,
    bots: summary.bots,
  });

  if (qualifierStats && qualifierTagged) {
    const executed = await executeStage({
      matches: qualifierTagged,
      stage: "qualifier",
      config,
      stats: qualifierStats,
      runDir,
      stop,
    });
    summary.qualifier.played = executed.completed;
    summary.qualifier.appearances = Object.fromEntries(
      rankStats(qualifierStats).map((entry) => [entry.id, entry.played]),
    );
    summary.qualifier.standings = rankStats(qualifierStats);
    summary.qualifier.advanced = selectFinalists(
      summary.qualifier.standings,
      config.final.finalists,
    );

    entrants = summary.qualifier.advanced.map((entry) => {
      const original = bots.find((bot) => bot.id === entry.id);
      return { ...original, name: entry.name };
    });

    if (stopRequested) {
      console.log("海选已中断，跳过决赛。");
    }
  }

  if (!stopRequested && options.stage === "all") {
    if (entrants.length < 2) {
      throw new Error("决赛人数不足 2 人");
    }
    const finalSchedule = buildFinalSchedule(entrants, {
      gamesPerPair: config.final.gamesPerPair,
      seed: config.final.seed,
    });
    const finalMatches = options.limit
      ? finalSchedule.matches.slice(0, options.limit)
      : finalSchedule.matches;

    await writeJson(path.join(runDir, "final-schedule.json"), {
      stage: "final",
      gamesPerPair: finalSchedule.gamesPerPair,
      pairs: finalSchedule.pairs,
      matches: finalMatches.map((match) => ({
        index: match.index,
        pairIndex: match.pairIndex,
        gameIndex: match.gameIndex,
        a: match.a.id,
        b: match.b.id,
        seed: match.seed,
      })),
    });

    const finalStats = createStats(entrants);
    summary.final.ran = true;
    summary.final.scheduled = finalSchedule.matches.length;
    const executed = await executeStage({
      matches: finalMatches,
      stage: "final",
      config,
      stats: finalStats,
      runDir,
      stop,
    });
    summary.final.played = executed.completed;
    summary.final.standings = rankStats(finalStats);
    summary.final.pairs = buildPairRecords(
      finalSchedule,
      executed.results,
      entrants,
    );
  }

  summary.finishedAt = new Date().toISOString();
  summary.complete =
    !stopRequested &&
    options.limit === null &&
    (summary.qualifier.ran ? summary.qualifier.played === summary.qualifier.scheduled : true) &&
    (summary.final.ran ? summary.final.played === summary.final.scheduled : true);

  await writeJson(path.join(runDir, "summary.json"), summary);
  await writeFile(path.join(runDir, "standings.md"), renderMarkdown(summary), "utf8");

  if (summary.final.ran && summary.final.standings.length > 0) {
    console.log("\n决赛排名：");
    for (const entry of summary.final.standings) {
      console.log(
        `  ${String(entry.rank).padStart(2)}. ${entry.name}（${entry.id}） ` +
          `${entry.points} 分 · ${entry.wins} 胜 ${entry.draws} 平 ${entry.losses} 负`,
      );
    }
  } else if (summary.qualifier.ran) {
    console.log("\n海选排名：");
    for (const entry of summary.qualifier.standings) {
      console.log(
        `  ${String(entry.rank).padStart(2)}. ${entry.name}（${entry.id}） ` +
          `${entry.points} 分 · ${entry.wins} 胜 ${entry.draws} 平 ${entry.losses} 负`,
      );
    }
  }

  console.log(`\n结果已写入 ${runDir}`);
}

main().catch((error) => {
  console.error(`[tournament] ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
});
