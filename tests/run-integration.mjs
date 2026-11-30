import assert from "node:assert/strict";
import http from "node:http";
import { HttpAgent, runMatch } from "../src/referee/match.mjs";
import { createSandboxServer } from "../server.mjs";

let passed = 0;
async function test(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`ok ${passed} - ${name}`);
  } catch (error) {
    console.error(`not ok - ${name}`);
    console.error(error && error.stack ? error.stack : error);
    process.exitCode = 1;
  }
}

async function readBody(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const text = Buffer.concat(chunks).toString("utf8");
  return text ? JSON.parse(text) : {};
}

function json(res, status, body) {
  const payload = JSON.stringify(body);
  res.writeHead(status, { "content-type": "application/json" });
  res.end(payload);
}

async function startFakeAgent(behavior) {
  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? "/", "http://localhost");
      const body = await readBody(req);
      if (req.method !== "POST") {
        json(res, 405, { error: "method" });
        return;
      }
      if (url.pathname === "/api/hello") {
        const hello = behavior.hello ? behavior.hello(body) : {};
        json(res, 200, {
          protocol: "tuse-1.0",
          playerId: body.playerId,
          name: `fake-${body.playerId}`,
          version: "test",
          ...hello,
        });
        return;
      }
      if (url.pathname === "/api/turn") {
        const action = behavior.turn ? behavior.turn(body) : "WAIT";
        json(res, 200, { action });
        return;
      }
      json(res, 404, { error: "not found" });
    } catch (error) {
      json(res, 500, { error: error.message });
    }
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const { port } = server.address();
  return {
    url: `http://127.0.0.1:${port}`,
    async close() {
      server.closeAllConnections?.();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

async function collectSse(url) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const response = await fetch(url, { signal: controller.signal });
    assert.equal(response.status, 200);
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    const events = [];
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let split;
      while ((split = buffer.indexOf("\n\n")) >= 0) {
        const block = buffer.slice(0, split);
        buffer = buffer.slice(split + 2);
        for (const line of block.split("\n")) {
          if (!line.startsWith("data: ")) continue;
          events.push(JSON.parse(line.slice(6)));
        }
      }
    }
    return events;
  } finally {
    clearTimeout(timer);
  }
}

await test("HTTP agents complete a normal match with complete replay", async () => {
  const fake = await startFakeAgent({ turn: () => "WAIT" });
  const agents = [
    new HttpAgent({ baseUrl: fake.url, playerId: 0 }),
    new HttpAgent({ baseUrl: fake.url, playerId: 1 }),
  ];
  try {
    const events = [];
    const { replay, result } = await runMatch({
      agents,
      config: { seed: "it-good", rounds: 4, wallPairs: 4, timeoutMs: 1000, faultLimit: 3 },
      matchId: "it-good",
      onEvent: (event) => events.push(event),
    });

    assert.equal(result.reason, "draw");
    assert.equal(result.winner, null);
    assert.deepEqual(result.scores, [1, 1]);
    assert.deepEqual(replay.faultCounts, [0, 0]);
    assert.ok(replay.initialState);
    assert.ok(replay.finalState);
    assert.equal(replay.events[0].type, "match_start");
    assert.equal(replay.events.filter((event) => event.type === "round").length, 4);
    assert.equal(events.at(-1).type, "match_end");
  } finally {
    await fake.close();
  }
});

await test("invalid actions become WAIT and technical fouls stop the match", async () => {
  const fake = await startFakeAgent({
    turn: (observation) => (observation.you === 0 ? "BANANA" : "WAIT"),
  });
  const agents = [
    new HttpAgent({ baseUrl: fake.url, playerId: 0 }),
    new HttpAgent({ baseUrl: fake.url, playerId: 1 }),
  ];
  try {
    const events = [];
    const { replay, result } = await runMatch({
      agents,
      config: { seed: "it-faults", rounds: 10, wallPairs: 4, timeoutMs: 1000, faultLimit: 2 },
      matchId: "it-faults",
      onEvent: (event) => events.push(event),
    });

    assert.equal(result.reason, "faults");
    assert.equal(result.winner, 1);
    assert.deepEqual(result.faultCounts, [2, 0]);
    assert.deepEqual(replay.faultCounts, [2, 0]);
    assert.equal(replay.events.filter((event) => event.type === "round").length, 2);
    assert.equal(events.at(-1).type, "match_end");
  } finally {
    await fake.close();
  }
});

await test("handshake failure is a walkover without match_start", async () => {
  const fake = await startFakeAgent({
    hello: (request) => (request.playerId === 1 ? { protocol: "tuse-0.0" } : {}),
    turn: () => "WAIT",
  });
  const agents = [
    new HttpAgent({ baseUrl: fake.url, playerId: 0 }),
    new HttpAgent({ baseUrl: fake.url, playerId: 1 }),
  ];
  try {
    const events = [];
    const { replay, result } = await runMatch({
      agents,
      config: { seed: "it-handshake", rounds: 10, wallPairs: 4, timeoutMs: 1000, faultLimit: 3 },
      matchId: "it-handshake",
      onEvent: (event) => events.push(event),
    });

    assert.equal(result.reason, "handshake");
    assert.equal(result.winner, 0);
    assert.equal(result.scores, null);
    assert.equal(replay.initialState, null);
    assert.equal(events.some((event) => event.type === "match_start"), false);
    assert.equal(events.at(-1).type, "match_end");
  } finally {
    await fake.close();
  }
});

await test("sandbox server serves UI/docs, SSE events and replay", async () => {
  const server = createSandboxServer();
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    const health = await fetch(`${baseUrl}/api/health`);
    assert.equal(health.status, 200);

    const index = await fetch(`${baseUrl}/`);
    assert.equal(index.status, 200);
    const indexHtml = await index.text();
    assert.ok(indexHtml.includes("涂色"));
    assert.ok(indexHtml.includes("https://blackjack513.github.io/color/"));

    const docs = await fetch(`${baseUrl}/docs/RULES.md`);
    assert.equal(docs.status, 200);
    assert.ok((await docs.text()).includes("比赛规则与协议"));

    const spectator = await fetch(`${baseUrl}/docs/`);
    assert.equal(spectator.status, 200);
    assert.ok((await spectator.text()).includes("观战席"));

    const spectatorScript = await fetch(`${baseUrl}/docs/spectator.js`);
    assert.equal(spectatorScript.status, 200);
    assert.match(spectatorScript.headers.get("content-type") ?? "", /javascript/);

    const replayManifest = await fetch(`${baseUrl}/docs/replays/manifest.json`);
    assert.equal(replayManifest.status, 200);
    assert.ok(Array.isArray((await replayManifest.json()).matches));

    const created = await fetch(`${baseUrl}/api/matches`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        config: {
          seed: "it-server",
          rounds: 4,
          wallPairs: 4,
          timeoutMs: 1000,
          faultLimit: 3,
        },
        players: [
          { kind: "local", bot: "random" },
          { kind: "local", bot: "greedy" },
        ],
      }),
    });
    assert.equal(created.status, 202);
    const { id } = await created.json();

    const events = await collectSse(`${baseUrl}/api/matches/${id}/events`);
    assert.equal(events[0].type, "match_start");
    assert.equal(events.at(-1).type, "match_end");
    assert.equal(events.filter((event) => event.type === "round").length, 4);

    const record = await (await fetch(`${baseUrl}/api/matches/${id}`)).json();
    assert.equal(record.status, "finished");
    assert.ok(record.replay);
    assert.equal(record.replay.events[0].type, "match_start");
    assert.equal(record.replay.events.filter((event) => event.type === "round").length, 4);
    assert.ok(record.replay.initialState);
    assert.ok(record.replay.finalState);
  } finally {
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
  }
});

await test("human match accepts WASD actions and answers with a bot move each round", async () => {
  const server = createSandboxServer();
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    const created = await fetch(`${baseUrl}/api/human-matches`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        config: { seed: "it-human", rounds: 8, wallPairs: 4 },
        bot: "greedy",
        humanPlayer: 0,
      }),
    });
    assert.equal(created.status, 201);
    const match = await created.json();
    assert.equal(match.kind, "human");
    assert.equal(match.status, "playing");
    assert.equal(match.event.type, "match_start");
    assert.equal(match.event.players[0].kind, "human");
    assert.equal(match.event.players[1].kind, "local");
    assert.equal(match.round, 0);

    const rejected = await fetch(
      `${baseUrl}/api/human-matches/${match.id}/move`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "BANANA" }),
      },
    );
    assert.equal(rejected.status, 422);
    const rejectedBody = await rejected.json();
    assert.equal(rejectedBody.code, "illegal_action");

    const afterRejected = await (
      await fetch(`${baseUrl}/api/human-matches/${match.id}`)
    ).json();
    assert.equal(afterRejected.round, 0);

    const moved = await fetch(
      `${baseUrl}/api/human-matches/${match.id}/move`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "RIGHT" }),
      },
    );
    assert.equal(moved.status, 200);
    const movedBody = await moved.json();
    assert.equal(movedBody.event.type, "round");
    assert.equal(movedBody.event.round, 1);
    assert.equal(movedBody.event.actions.length, 2);
    const humanAction = movedBody.event.actions.find(
      (action) => action.player === 0,
    );
    const botAction = movedBody.event.actions.find(
      (action) => action.player === 1,
    );
    assert.equal(humanAction.action, "RIGHT");
    assert.ok(["UP", "DOWN", "LEFT", "RIGHT", "WAIT"].includes(botAction.action));
    assert.equal(movedBody.finished, false);

    let finalBody = null;
    for (let round = 1; round < 8; round += 1) {
      const response = await fetch(
        `${baseUrl}/api/human-matches/${match.id}/move`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ action: "WAIT" }),
        },
      );
      assert.equal(response.status, 200);
      finalBody = await response.json();
      if (finalBody.finished) break;
    }
    assert.ok(finalBody?.finished);
    assert.equal(finalBody.result.reason, "rounds");
    assert.equal(finalBody.result.scores.length, 2);

    const finished = await (
      await fetch(`${baseUrl}/api/human-matches/${match.id}`)
    ).json();
    assert.equal(finished.status, "finished");
    assert.ok(finished.replay);
    assert.equal(finished.replay.mode, "human");
    assert.equal(finished.replay.players[0].kind, "human");
    assert.equal(
      finished.replay.events.filter((event) => event.type === "round").length,
      8,
    );
    assert.equal(finished.replay.events.at(-1).type, "match_end");
    assert.ok(finished.replay.finalState);

    const afterFinished = await fetch(
      `${baseUrl}/api/human-matches/${match.id}/move`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "WAIT" }),
      },
    );
    assert.equal(afterFinished.status, 409);

    const missing = await fetch(
      `${baseUrl}/api/human-matches/does-not-exist`,
    );
    assert.equal(missing.status, 404);
  } finally {
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
  }
});

console.log(`\n${passed} integration tests passed`);
