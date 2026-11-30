#!/usr/bin/env node
/**
 * Run a local 1v1 match without the browser and print a compact play-by-play.
 *
 * Usage:
 *   node tools/demo.mjs
 *   node tools/demo.mjs --seed arena-7 --rounds 30 --a greedy --b random
 *   node tools/demo.mjs --save replays/demo.json
 */
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { runMatch } from "../src/referee/match.mjs";
import { createLocalAgent, createPracticeBot } from "../src/bots/index.mjs";
import { renderAscii } from "../src/engine/game.mjs";

function usage() {
  console.log(`涂色 · 本地对局演示

用法:
  node tools/demo.mjs [选项]

选项:
  --seed <字符串>       地图种子（默认 demo-001）
  --rounds <1..500>     总回合数（默认 500）
  --wall-pairs <0..40>  请求的墙对数（默认 8）
  --a <random|greedy>   A 方 bot（默认 random）
  --b <random|greedy>   B 方 bot（默认 greedy）
  --save <路径>         把完整 replay JSON 写到文件
  --quiet               不打印逐回合日志
  -h, --help            显示帮助`);
}

function parseArgs(argv) {
  const options = {
    seed: "demo-001",
    rounds: 500,
    wallPairs: 8,
    a: "random",
    b: "greedy",
    save: null,
    quiet: false,
    help: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "-h" || arg === "--help") {
      options.help = true;
      continue;
    }
    if (arg === "--quiet") {
      options.quiet = true;
      continue;
    }
    const value = argv[i + 1];
    if (value === undefined || value.startsWith("--")) {
      throw new Error(`选项 ${arg} 缺少值`);
    }
    if (arg === "--seed") options.seed = value;
    else if (arg === "--rounds") options.rounds = Number(value);
    else if (arg === "--wall-pairs") options.wallPairs = Number(value);
    else if (arg === "--a") options.a = value;
    else if (arg === "--b") options.b = value;
    else if (arg === "--save") options.save = value;
    else throw new Error(`未知选项 ${arg}`);
    i += 1;
  }
  return options;
}

function checkBot(id) {
  if (id !== "random" && id !== "greedy") {
    throw new Error(`未知 bot "${id}"，可选 random 或 greedy`);
  }
}

function reasonLabel(entry) {
  if (entry.moved) return "moved";
  if (entry.reason === "wait") return "wait";
  if (entry.valid === false) return `invalid:${entry.invalidReason ?? "unknown"}`;
  return entry.reason;
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    usage();
    return;
  }

  checkBot(options.a);
  checkBot(options.b);
  if (!Number.isInteger(options.rounds) || options.rounds < 1 || options.rounds > 500) {
    throw new Error("--rounds 必须是 1..500 的整数");
  }
  if (
    !Number.isInteger(options.wallPairs) ||
    options.wallPairs < 0 ||
    options.wallPairs > 40
  ) {
    throw new Error("--wall-pairs 必须是 0..40 的整数");
  }

  const matchId = `demo-${Date.now().toString(36)}`;
  const agents = [
    createLocalAgent({ playerId: 0, bot: createPracticeBot(options.a) }),
    createLocalAgent({ playerId: 1, bot: createPracticeBot(options.b) }),
  ];

  if (!options.quiet) {
    console.log(
      `对局 ${matchId} · seed=${options.seed} · ${options.rounds} 回合 · ` +
        `${options.wallPairs} 对墙 · A=${options.a} · B=${options.b}`,
    );
  }

  const { replay, result } = await runMatch({
    agents,
    config: {
      seed: options.seed,
      rounds: options.rounds,
      wallPairs: options.wallPairs,
      timeoutMs: 1000,
      faultLimit: 3,
    },
    matchId,
    onEvent(event) {
      if (options.quiet) return;
      if (event.type === "match_start") {
        console.log(`墙数 ${event.state.map?.wallCount ?? "?"}`);
        return;
      }
      if (event.type !== "round") return;
      const actions = event.actions
        .map((entry) => `${entry.player === 0 ? "A" : "B"}:${entry.action}`)
        .join(" ");
      const reasons = event.actions
        .filter((entry) => !entry.moved)
        .map((entry) => `${entry.player === 0 ? "A" : "B"}:${reasonLabel(entry)}`)
        .join(" ");
      const captures = event.captures
        .map((capture) => `${capture.player === 0 ? "A" : "B"}+${capture.count}`)
        .join(" ");
      const faults = event.faults.length > 0 ? ` faults=${event.faults.length}` : "";
      console.log(
        `R${String(event.round).padStart(2, "0")} ` +
          `${actions}${reasons ? ` (${reasons})` : ""}` +
          `${captures ? ` capture:${captures}` : ""}` +
          ` score=${event.scores.join(":")}${faults}`,
      );
    },
    onLog(message) {
      if (!options.quiet) console.log(`[referee] ${message}`);
    },
  });

  if (replay.finalState) {
    console.log("\n最终棋盘（小写 = 颜色，大写 = 方块位置）：");
    console.log(
      renderAscii({
        ...replay.finalState,
        width: 12,
        height: 12,
      }),
    );
  }

  const winner =
    result.winner === null
      ? "平局"
      : `胜者 ${result.winner === 0 ? "A" : "B"}（${replay.players[result.winner].name}）`;
  console.log(`\n结果：${winner} · 比分 ${result.scores?.join(":") ?? "n/a"} · 原因 ${result.reason}`);
  console.log(`记录：${replay.events.length} 个事件 · 协议 ${replay.protocol} · 引擎 ${replay.engineVersion}`);

  if (options.save) {
    const target = path.resolve(options.save);
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, `${JSON.stringify(replay, null, 2)}\n`, "utf8");
    console.log(`完整 replay 已写入 ${target}`);
  }
}

main().catch((error) => {
  console.error(`[demo] ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
});
