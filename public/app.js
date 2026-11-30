const $ = (id) => document.getElementById(id);

const PLAYER_LETTERS = ["A", "B"];
const PLAYER_DEFAULT_NAMES = ["A 方", "B 方"];
const ARROWS = {
  UP: "↑",
  DOWN: "↓",
  LEFT: "←",
  RIGHT: "→",
  WAIT: "·",
};
const COLLISION_REASONS = new Set(["same_target", "swap", "blocked"]);
const FAULT_LABELS = {
  timeout: "超时",
  transport: "网络错误",
  protocol: "协议错误",
  http: "HTTP 错误",
  invalid_action: "非法动作",
  agent_error: "AI 异常",
};
const RESULT_REASONS = {
  rounds: "打满全部回合，按最终格数判定。",
  board_full: "所有可涂色格都已上色，对局立即结算。",
  draw: "打满全部回合，双方格数相同。",
  faults: "技术犯规达到上限，对局提前结束。",
  handshake: "握手阶段至少一方失败，对局未进入正式回合。",
  unknown: "对局结束。",
  error: "对局异常中止。",
};

const app = {
  status: "idle",
  gameMode: "ai",
  matchId: null,
  seed: null,
  config: null,
  matchMeta: null,
  playersMeta: null,
  totalRounds: 500,
  faultLimit: 3,
  initialState: null,
  timeline: [],
  events: [],
  cursor: 0,
  followLive: true,
  playing: false,
  playTimer: null,
  source: null,
  replay: null,
  result: null,
  faultCounts: [0, 0],
  errorMessage: null,
  starting: false,
  humanPending: false,
  recovering: false,
  recoverTimer: null,
  toastTimer: null,
  health: null,
  boardCells: [],
  logEntries: [],
  lastRenderedCursor: -1,
  el: {},
};

function init() {
  cacheElements();
  buildBoard();
  bindEvents();
  setMode(0, "local");
  setMode(1, "local");
  setGameMode("ai");
  setIdleView();
  fetchHealth();
}

function cacheElements() {
  const ids = [
    "serverPill",
    "rulesBtn",
    "protocolBtn",
    "closeRulesBtn",
    "dialogOkBtn",
    "rulesDialog",
    "matchForm",
    "seed",
    "seedBtn",
    "rounds",
    "wallPairs",
    "timeout",
    "faultLimit",
    "timeoutField",
    "faultLimitField",
    "bot0",
    "bot1",
    "url0",
    "url1",
    "urlField0",
    "urlField1",
    "hint0",
    "hint1",
    "aiPlayerConfig0",
    "aiPlayerConfig1",
    "humanConfig",
    "modeHint",
    "startBtn",
    "startLabel",
    "formError",
    "scoreboard",
    "playerCard0",
    "playerCard1",
    "playerName0",
    "playerName1",
    "playerKind0",
    "playerKind1",
    "playerScore0",
    "playerScore1",
    "playerBar0",
    "playerBar1",
    "roundNumber",
    "totalRounds",
    "roundState",
    "board",
    "boardEmpty",
    "metaSeed",
    "metaWalls",
    "metaTimeout",
    "metaProtocol",
    "resultCard",
    "resultEyebrow",
    "resultTitle",
    "resultDetail",
    "resultScore",
    "boardNote",
    "prevBtn",
    "playBtn",
    "playIcon",
    "nextBtn",
    "timeline",
    "timelineLabel",
    "timelineHint",
    "latestBtn",
    "copyBtn",
    "downloadBtn",
    "logList",
    "logCount",
    "summaryContent",
    "toast",
  ];
  for (const id of ids) app.el[id] = $(id);
}

function buildBoard() {
  const fragment = document.createDocumentFragment();
  for (let index = 0; index < 144; index += 1) {
    const cell = document.createElement("div");
    cell.className = "cell";
    cell.dataset.index = String(index);
    cell.setAttribute("role", "gridcell");
    fragment.appendChild(cell);
    app.boardCells.push(cell);
  }
  app.el.board.appendChild(fragment);
}

function bindEvents() {
  app.el.matchForm.addEventListener("submit", startMatch);
  app.el.seedBtn.addEventListener("click", () => {
    app.el.seed.value = randomSeed();
    clearFormError();
  });

  document.querySelectorAll(".segment[data-player]").forEach((button) => {
    button.addEventListener("click", () => {
      setMode(Number(button.dataset.player), button.dataset.mode);
    });
  });

  document.querySelectorAll("[data-game-mode]").forEach((button) => {
    button.addEventListener("click", () => {
      setGameMode(button.dataset.gameMode);
    });
  });

  for (const id of ["rounds", "wallPairs", "timeout", "faultLimit", "seed"]) {
    app.el[id].addEventListener("input", () => {
      clearFormError();
      if (app.status === "idle") syncIdleMeta();
    });
  }

  app.el.bot1.addEventListener("change", () => {
    if (app.gameMode === "human" && app.status === "idle") {
      setPlayerMeta(idlePlayers());
      renderSummary();
    }
  });

  app.el.rulesBtn.addEventListener("click", openRules);
  app.el.protocolBtn.addEventListener("click", openRules);
  app.el.closeRulesBtn.addEventListener("click", closeRules);
  app.el.dialogOkBtn.addEventListener("click", closeRules);
  app.el.rulesDialog.addEventListener("click", (event) => {
    if (event.target === app.el.rulesDialog) closeRules();
  });

  app.el.prevBtn.addEventListener("click", () => step(-1));
  app.el.nextBtn.addEventListener("click", () => step(1));
  app.el.playBtn.addEventListener("click", togglePlayback);
  app.el.timeline.addEventListener("input", (event) => {
    stopPlayback();
    app.cursor = Number(event.target.value);
    app.followLive = app.status === "running" && app.cursor === maxTimelineIndex();
    render();
  });
  app.el.latestBtn.addEventListener("click", goLatest);
  app.el.copyBtn.addEventListener("click", copyReplay);
  app.el.downloadBtn.addEventListener("click", downloadReplay);

  document.addEventListener("keydown", (event) => {
    if (event.defaultPrevented || isTypingTarget(event.target)) return;
    if (app.el.rulesDialog.open) return;
    if (
      app.gameMode === "human" &&
      app.status === "running" &&
      !event.repeat
    ) {
      const key = event.key.toLowerCase();
      const moves = { w: "UP", s: "DOWN", a: "LEFT", d: "RIGHT" };
      if (moves[key]) {
        event.preventDefault();
        sendHumanMove(moves[key]);
        return;
      }
      if (event.code === "Space") {
        event.preventDefault();
        sendHumanMove("WAIT");
        return;
      }
    }
    if (event.key === "ArrowLeft") {
      event.preventDefault();
      step(-1);
    } else if (event.key === "ArrowRight") {
      event.preventDefault();
      step(1);
    } else if (event.key === " ") {
      event.preventDefault();
      togglePlayback();
    } else if (event.key.toLowerCase() === "l") {
      goLatest();
    }
  });

  window.addEventListener("beforeunload", closeStream);
}

function isTypingTarget(target) {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName.toLowerCase();
  return (
    tag === "input" ||
    tag === "select" ||
    tag === "textarea" ||
    target.isContentEditable
  );
}

function randomSeed() {
  try {
    const values = new Uint32Array(2);
    crypto.getRandomValues(values);
    return `tu-se-${values[0].toString(36)}-${values[1].toString(16).slice(0, 6)}`;
  } catch {
    return `tu-se-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
  }
}

async function fetchHealth() {
  try {
    const response = await fetch("/api/health", { cache: "no-store" });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const data = await response.json();
    app.health = data;
    setPill("online", `沙盒在线 · ${data.engineVersion ?? "v1"}`);
    app.el.metaProtocol.textContent = data.protocol ?? "tuse-1.0";
  } catch {
    setPill("offline", "沙盒离线");
  }
}

function setPill(state, text) {
  app.el.serverPill.classList.toggle("is-online", state === "online");
  app.el.serverPill.classList.toggle("is-offline", state === "offline");
  app.el.serverPill.innerHTML = `<span class="pill-dot"></span>${escapeHtml(text)}`;
}

function setMode(playerId, mode) {
  const section = app.el[`aiPlayerConfig${playerId}`];
  if (!section) return;
  section.dataset.mode = mode;
  section.querySelectorAll(".segment").forEach((button) => {
    button.classList.toggle("is-active", button.dataset.mode === mode);
  });
  const botField = section.querySelector("select")?.closest(".field");
  const urlField = section.querySelector(".url-field");
  const hint = section.querySelector(".field-hint");
  if (botField) botField.hidden = mode !== "local";
  if (urlField) urlField.hidden = mode !== "http";
  if (hint) {
    hint.textContent =
      mode === "local"
        ? "本地进程内运行，不会产生网络请求。"
        : "裁判会以 HTTP 调用该地址，需实现 /api/hello 与 /api/turn。";
  }
  clearFormError();
}

function setGameMode(mode) {
  app.gameMode = mode === "human" ? "human" : "ai";
  const human = app.gameMode === "human";

  document.querySelectorAll("[data-game-mode]").forEach((button) => {
    button.classList.toggle("is-active", button.dataset.gameMode === app.gameMode);
  });

  app.el.aiPlayerConfig0.hidden = human;
  app.el.humanConfig.hidden = !human;
  app.el.timeoutField.hidden = human;
  app.el.faultLimitField.hidden = human;
  const bModes = app.el.aiPlayerConfig1.querySelector(".segmented");
  if (bModes) bModes.hidden = human;
  if (human) setMode(1, "local");

  app.el.modeHint.textContent = human
    ? "你控制 A 方，每按一次走一步，Bot 同步走一步。"
    : "双方由 AI 驱动，自动对弈。";
  app.el.hint1.textContent = human
    ? "Bot 与你同步行动：你走一步，它走一步。"
    : "本地进程内运行，不会产生网络请求。";

  if (app.status === "idle" && !app.matchId) {
    setPlayerMeta(idlePlayers());
    setPlayerScores(null);
    app.el.boardNote.textContent = human
      ? "人机对战 · WASD 移动，空格等待；每次按键与你同步结算一步。"
      : "双方同时提交行动。A 方从左上出发，B 方从右下出发。";
    setBoardEmpty(
      "等待开局",
      human
        ? "选择 Bot，然后开始人机对战；用 WASD 控制 A 方。"
        : "选择双方玩家，然后开始一场 12×12 的同步回合对局。",
    );
  }

  clearFormError();
  updateStartButton();
  renderRound(app.timeline[app.cursor] ?? null);
  renderSummary();
}

function readForm() {
  const rounds = readIntInput("rounds", 1, 500, "回合数");
  const wallPairs = readIntInput("wallPairs", 0, 40, "墙的对数");
  const timeoutMs = readIntInput("timeout", 100, 30000, "单步超时");
  const faultLimit = readIntInput("faultLimit", 1, 10, "技术犯规上限");
  const seed = app.el.seed.value.trim();
  if (seed.length > 128) throw new Error("随机种子不能超过 128 个字符");

  const players = [readPlayer(0), readPlayer(1)];
  return {
    config: { seed, rounds, wallPairs, timeoutMs, faultLimit },
    players,
  };
}

function readIntInput(id, min, max, label) {
  const value = Number(app.el[id].value.trim());
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new Error(`${label}必须是 ${min} 到 ${max} 之间的整数`);
  }
  return value;
}

function readPlayer(playerId) {
  const section = document.querySelector(
    `.player-config[data-player="${playerId}"]`,
  );
  const mode = section?.dataset.mode ?? "local";
  if (mode === "local") {
    return {
      kind: "local",
      bot: app.el[`bot${playerId}`].value,
    };
  }
  const rawUrl = app.el[`url${playerId}`].value.trim();
  if (!rawUrl) throw new Error(`${PLAYER_LETTERS[playerId]} 方缺少外部 AI 地址`);
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error(`${PLAYER_LETTERS[playerId]} 方的 AI 地址不是合法 URL`);
  }
  if (!["http:", "https:"].includes(parsed.protocol)) {
    throw new Error(`${PLAYER_LETTERS[playerId]} 方的地址必须使用 http:// 或 https://`);
  }
  if (parsed.username || parsed.password) {
    throw new Error(`${PLAYER_LETTERS[playerId]} 方的地址不能包含用户名或密码`);
  }
  return { kind: "http", url: rawUrl };
}

async function startMatch(event) {
  event.preventDefault();
  if (app.starting) return;
  if (
    app.gameMode === "ai" &&
    (app.status === "running" || app.status === "creating")
  ) {
    return;
  }
  clearFormError();

  if (app.gameMode === "human") {
    await startHumanMatch();
    return;
  }

  let payload;
  try {
    payload = readForm();
  } catch (error) {
    showFormError(error.message);
    return;
  }

  app.starting = true;
  setStartBusy(true);
  try {
    const response = await fetch("/api/matches", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
    });
    const data = await readJsonResponse(response);
    if (!response.ok) throw new Error(data.error ?? `HTTP ${response.status}`);
    prepareForMatch(data);
  } catch (error) {
    app.starting = false;
    setStartBusy(false);
    showFormError(`创建对局失败：${error.message}`);
    setRoundState("创建失败", "error");
  }
}

function readHumanForm() {
  const rounds = readIntInput("rounds", 1, 500, "回合数");
  const wallPairs = readIntInput("wallPairs", 0, 40, "墙的对数");
  const seed = app.el.seed.value.trim();
  if (seed.length > 128) throw new Error("随机种子不能超过 128 个字符");
  return {
    config: { seed, rounds, wallPairs },
    bot: app.el.bot1.value,
    humanPlayer: 0,
  };
}

async function startHumanMatch() {
  let payload;
  try {
    payload = readHumanForm();
  } catch (error) {
    showFormError(error.message);
    return;
  }

  app.starting = true;
  updateStartButton();
  try {
    const response = await fetch("/api/human-matches", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
    });
    const data = await readJsonResponse(response);
    if (!response.ok) throw new Error(data.error ?? `HTTP ${response.status}`);
    prepareHumanMatch(data);
  } catch (error) {
    showFormError(`创建人机对局失败：${error.message}`);
    setRoundState("创建失败", "error");
  } finally {
    app.starting = false;
    updateStartButton();
  }
}

async function readJsonResponse(response) {
  const text = await response.text();
  if (!text) return {};
  try {
    return JSON.parse(text);
  } catch {
    throw new Error("服务端返回了非 JSON 内容");
  }
}

function prepareForMatch(data) {
  closeStream();
  stopPlayback();
  disposeRecoverTimer();

  app.matchId = data.id;
  app.config = data.config;
  app.seed = data.config.seed;
  app.totalRounds = data.config.rounds;
  app.faultLimit = data.config.faultLimit;
  app.status = "creating";
  app.starting = false;
  app.humanPending = false;
  app.replay = null;
  app.result = null;
  app.errorMessage = null;
  app.initialState = null;
  app.events = [];
  app.timeline = [];
  app.cursor = 0;
  app.followLive = true;
  app.faultCounts = [0, 0];
  app.lastRenderedCursor = -1;
  app.playersMeta = null;

  app.el.seed.value = data.config.seed;
  app.el.roundNumber.textContent = "0";
  app.el.totalRounds.textContent = String(data.config.rounds);
  app.el.metaSeed.textContent = data.config.seed;
  app.el.metaWalls.textContent = `${data.config.wallPairs} 对`;
  app.el.metaTimeout.textContent = `${data.config.timeoutMs} ms`;
  app.el.metaProtocol.textContent = app.health?.protocol ?? "tuse-1.0";
  app.el.boardNote.textContent = "同步回合：双方同时提交行动。";
  app.el.logCount.textContent = "0";
  setPlayerMeta([
    { id: 0, name: PLAYER_DEFAULT_NAMES[0], kind: readPlayerKind(0) },
    { id: 1, name: PLAYER_DEFAULT_NAMES[1], kind: readPlayerKind(1) },
  ]);
  setPlayerScores(null);
  setResult(null);
  renderBoard(null);
  setRoundState("启动中");
  setBoardEmpty("裁判启动中", "正在生成地图并与双方握手，请稍候。");
  renderLogAll([]);
  renderSummary();
  renderTransport();
  setStartBusy(true);
  connectStream(data.id);
}

function prepareHumanMatch(data) {
  const event = data.event;
  if (!event || !event.state) throw new Error("人机对局缺少初始局面");

  closeStream();
  stopPlayback();
  disposeRecoverTimer();

  app.matchId = data.id;
  app.config = data.config;
  app.seed = data.config.seed;
  app.totalRounds = data.config.rounds;
  app.faultLimit = data.config.faultLimit ?? null;
  app.status = "creating";
  app.starting = false;
  app.replay = null;
  app.result = null;
  app.errorMessage = null;
  app.initialState = null;
  app.events = [];
  app.timeline = [];
  app.cursor = 0;
  app.followLive = true;
  app.faultCounts = [0, 0];
  app.lastRenderedCursor = -1;
  app.playersMeta = null;
  app.humanPending = false;

  app.el.seed.value = data.config.seed;
  app.el.roundNumber.textContent = "0";
  app.el.totalRounds.textContent = String(data.config.rounds);
  app.el.metaSeed.textContent = data.config.seed;
  app.el.metaWalls.textContent = mapLabel(event.state.map);
  app.el.metaTimeout.textContent = "不限时";
  app.el.metaProtocol.textContent =
    event.protocol ?? app.health?.protocol ?? "tuse-1.0";
  app.el.logCount.textContent = "0";
  setPlayerMeta(event.players);
  setPlayerScores(event.state.players);
  setResult(null);
  renderBoard(null);
  setRoundState("启动中");
  setBoardEmpty("人机对战启动中", "正在生成地图并准备 Bot。");
  renderLogAll([]);
  renderSummary();
  renderTransport();

  onMatchStart(event);
  setRoundState("你的回合", "live");
  app.el.boardNote.textContent =
    "人机对战 · WASD 移动，空格等待；每次按键与你同步结算一步。";
  updateStartButton();
  showToast("人机对战开始：WASD 移动，空格等待。");
}

async function sendHumanMove(action) {
  if (
    app.gameMode !== "human" ||
    app.status !== "running" ||
    !app.matchId ||
    app.humanPending
  ) {
    return;
  }
  const matchId = app.matchId;
  app.humanPending = true;
  setRoundState("BOT 行动中", "live");
  renderTransport();

  try {
    const response = await fetch(
      `/api/human-matches/${encodeURIComponent(matchId)}/move`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action }),
      },
    );
    const data = await readJsonResponse(response);
    if (app.matchId !== matchId) return;
    if (!response.ok) {
      showToast(data.error ?? `HTTP ${response.status}`, { error: true });
      return;
    }

    app.humanPending = false;
    app.followLive = true;
    stopPlayback();
    onRound(data.event);
    if (data.finished) {
      await finishHumanMatch(data.result);
    } else {
      setRoundState("你的回合", "live");
    }
  } catch (error) {
    if (app.matchId === matchId) {
      showToast(`行动失败：${error.message}`, { error: true });
    }
  } finally {
    if (app.matchId === matchId) {
      app.humanPending = false;
      if (app.status === "running") {
        setRoundState("你的回合", "live");
        renderTransport();
      }
      updateStartButton();
    }
  }
}

async function finishHumanMatch(result) {
  if (app.status === "finished" && app.result) return;
  const matchId = app.matchId;
  app.status = "finished";
  app.result = result;
  app.humanPending = false;
  stopPlayback();
  setResult(result);
  setPlayerScores(currentSnapshotPlayers());
  setRoundState(resultTone(result), resultToneClass(result));
  app.el.boardNote.textContent =
    "对局结束 · 可拖动时间轴回看，或复制/下载完整重放。";
  app.el.timelineHint.textContent = "正在加载完整重放…";
  render();
  renderSummary();
  updateStartButton();

  try {
    const response = await fetch(
      `/api/human-matches/${encodeURIComponent(matchId)}`,
      { cache: "no-store" },
    );
    if (response.ok) {
      const data = await response.json();
      if (app.matchId !== matchId) return;
      if (data.replay) {
        loadReplay(data.replay);
        return;
      }
    }
  } catch {
    // Fall back to the locally reconstructed replay.
  }

  if (app.matchId !== matchId) return;
  app.replay = buildFallbackReplay();
  app.el.timelineHint.textContent = "重放已从本地事件重建";
  renderTransport();
  renderSummary();
}

function readPlayerKind(playerId) {
  const section = app.el[`aiPlayerConfig${playerId}`];
  return section?.dataset.mode === "http" ? "http" : "local";
}

function connectStream(matchId) {
  closeStream();
  if (typeof EventSource === "undefined") {
    showFormError("当前浏览器不支持 EventSource，无法接收实时对局。");
    return;
  }
  const source = new EventSource(
    `/api/matches/${encodeURIComponent(matchId)}/events`,
  );
  app.source = source;

  source.onmessage = (event) => {
    if (!event.data) return;
    let parsed;
    try {
      parsed = JSON.parse(event.data);
    } catch {
      return;
    }
    handleEvent(parsed);
  };

  source.onerror = () => {
    if (app.status !== "running" && app.status !== "creating") return;
    if (!app.source || app.source !== source) return;
    app.el.timelineHint.textContent = "连接中断，正在重连…";
    setRoundState("重连中", "error");
    if (source.readyState === EventSource.CLOSED) {
      scheduleRecover();
    }
  };
}

function closeStream() {
  if (app.source) {
    app.source.close();
    app.source = null;
  }
}

function scheduleRecover() {
  if (app.recoverTimer) return;
  app.recoverTimer = setTimeout(recoverMatch, 1200);
}

function disposeRecoverTimer() {
  if (app.recoverTimer) {
    clearTimeout(app.recoverTimer);
    app.recoverTimer = null;
  }
}

async function recoverMatch() {
  app.recoverTimer = null;
  if (app.recovering || !app.matchId) return;
  if (app.status !== "running" && app.status !== "creating") return;
  const matchId = app.matchId;
  app.recovering = true;
  try {
    const response = await fetch(`/api/matches/${encodeURIComponent(matchId)}`, {
      cache: "no-store",
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const data = await response.json();
    if (app.matchId !== matchId) return;
    if (data.replay) {
      closeStream();
      loadReplay(data.replay);
      return;
    }
    if (data.status === "error") {
      onMatchError({
        message: data.error ?? "对局异常",
        matchId,
      });
      return;
    }
    if (data.status === "running") {
      if (!app.source || app.source.readyState === EventSource.CLOSED) {
        connectStream(matchId);
      } else {
        setRoundState("重连中", "error");
      }
    }
  } catch {
    if (app.matchId === matchId && app.status === "running") {
      scheduleRecover();
    }
  } finally {
    app.recovering = false;
  }
}

function handleEvent(event) {
  if (!event || typeof event !== "object") return;
  if (event.matchId && app.matchId && event.matchId !== app.matchId) return;
  switch (event.type) {
    case "match_start":
      onMatchStart(event);
      break;
    case "round":
      onRound(event);
      break;
    case "match_end":
      onMatchEnd(event);
      break;
    case "match_error":
      onMatchError(event);
      break;
    default:
      break;
  }
}

function onMatchStart(event) {
  if (app.initialState && app.timeline.length > 0) return;
  app.status = "running";
  app.starting = false;
  app.result = null;
  app.replay = null;
  app.initialState = event.state;
  app.seed = event.seed;
  app.totalRounds = event.totalRounds;
  app.faultLimit = event.faultLimit;
  app.events = [];
  app.timeline = [{ round: 0, snapshot: event.state, event: null }];
  app.cursor = 0;
  app.followLive = true;
  app.faultCounts = [0, 0];
  app.matchMeta = {
    seed: event.seed,
    totalRounds: event.totalRounds,
    timeoutMs: event.timeoutMs,
    faultLimit: event.faultLimit,
    protocol: event.protocol,
    rulesVersion: event.rulesVersion,
    players: event.players,
  };

  app.el.seed.value = event.seed;
  app.el.roundNumber.textContent = "0";
  app.el.totalRounds.textContent = String(event.totalRounds);
  app.el.metaSeed.textContent = event.seed;
  app.el.metaWalls.textContent = mapLabel(event.state?.map);
  app.el.metaTimeout.textContent =
    app.gameMode === "human" ? "不限时" : `${event.timeoutMs} ms`;
  app.el.metaProtocol.textContent = event.protocol;
  app.el.boardEmpty.hidden = true;
  app.el.logCount.textContent = "0";
  setPlayerMeta(event.players);
  setPlayerScores(event.state.players);
  setResult(null);
  setRoundState(app.gameMode === "human" ? "你的回合" : "对局中", "live");
  renderLogAll([]);
  setStartBusy(true);
  render();
  renderSummary();
}

function onRound(event) {
  if (app.status !== "running" || !app.initialState) return;
  const lastRound = app.timeline.length - 1;
  if (event.round <= lastRound) return;
  if (!Array.isArray(event.grid) || !Array.isArray(event.players)) return;

  app.events.push(event);
  app.timeline.push({
    round: event.round,
    snapshot: { grid: event.grid, players: event.players },
    event,
  });

  for (const fault of event.faults ?? []) {
    const playerId = Number(fault.player);
    if (playerId === 0 || playerId === 1) app.faultCounts[playerId] += 1;
  }

  if (app.followLive) {
    app.cursor = app.timeline.length - 1;
  }

  appendLogEntry(event, app.timeline.length - 1);
  render();
  renderSummary();
  setRoundState(app.gameMode === "human" ? "你的回合" : "对局中", "live");

  if (app.followLive) scrollLogToBottom();
  else app.el.timelineHint.textContent = "有新回合 · 点击回到最新";
}

async function onMatchEnd(event) {
  if (app.status === "finished" && app.result) return;
  const matchId = app.matchId;
  app.status = "finished";
  app.result = event.result;
  app.faultCounts = Array.isArray(event.faultCounts)
    ? event.faultCounts.slice()
    : app.faultCounts;
  closeStream();
  stopPlayback();
  setStartBusy(false);

  if (app.followLive && app.timeline.length > 0) {
    app.cursor = app.timeline.length - 1;
  }

  setResult(event.result);
  setPlayerScores(currentSnapshotPlayers());
  if (app.timeline.length === 0) {
    setBoardEmpty("对局未开始", "握手阶段失败，棋盘没有被激活。");
    setRoundState("握手失败", "error");
  } else {
    setRoundState(resultTone(event.result), resultToneClass(event.result));
  }
  app.el.timelineHint.textContent = "正在加载完整重放…";
  render();
  renderSummary();

  try {
    const data = await waitForReplay(matchId);
    if (app.matchId !== matchId) return;
    if (data?.replay) {
      loadReplay(data.replay);
      return;
    }
    if (data?.status === "error") {
      onMatchError({ message: data.error ?? "读取对局失败", matchId });
      return;
    }
  } catch {
    // Fall through to the locally reconstructed replay.
  }

  if (app.matchId !== matchId) return;
  app.replay = buildFallbackReplay();
  app.el.timelineHint.textContent = "重放已从本地事件重建";
  setResult(app.result);
  renderTransport();
  renderSummary();
  showToast("完整重放暂不可用，已使用本地事件重建。");
}

async function waitForReplay(matchId) {
  for (let attempt = 0; attempt < 18; attempt += 1) {
    try {
      const response = await fetch(
        `/api/matches/${encodeURIComponent(matchId)}`,
        { cache: "no-store" },
      );
      if (response.ok) {
        const data = await response.json();
        if (data.replay || data.status === "error") return data;
      }
    } catch {
      // retry
    }
    await delay(120);
  }
  return null;
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function onMatchError(event) {
  app.status = "error";
  app.errorMessage = event.message ?? "对局异常";
  app.result = { winner: null, scores: null, reason: "error" };
  closeStream();
  stopPlayback();
  setStartBusy(false);
  setResult(app.result);
  setPlayerScores(currentSnapshotPlayers());
  if (app.timeline.length === 0) {
    setBoardEmpty("对局异常", app.errorMessage);
  }
  setRoundState("对局异常", "error");
  app.el.timelineHint.textContent = "对局异常";
  render();
  renderSummary();
  showToast(`对局异常：${app.errorMessage}`, { error: true, duration: 5000 });
}

function loadReplay(replay) {
  if (!replay || !replay.matchId) return;
  if (app.matchId && replay.matchId !== app.matchId) return;

  disposeRecoverTimer();
  closeStream();
  stopPlayback();
  app.matchId = replay.matchId;
  app.replay = replay;
  app.status = "finished";
  app.result = replay.result ?? app.result;
  app.seed = replay.seed;
  app.totalRounds = replay.totalRounds;
  app.config = {
    ...(replay.config ?? {}),
    seed: replay.seed,
    rounds: replay.totalRounds,
  };
  app.totalRounds = replay.totalRounds;
  app.matchMeta = {
    seed: replay.seed,
    totalRounds: replay.totalRounds,
    timeoutMs: replay.config?.timeoutMs,
    faultLimit: replay.config?.faultLimit,
    protocol: replay.protocol,
    rulesVersion: replay.rulesVersion,
    engineVersion: replay.engineVersion,
    players: replay.players,
  };
  app.initialState = replay.initialState ?? null;
  app.events = (replay.events ?? []).filter(
    (event) => event.type === "round" && Array.isArray(event.grid),
  );
  app.faultCounts = Array.isArray(replay.faultCounts)
    ? replay.faultCounts.slice()
    : [0, 0];
  app.timeline = [];

  if (app.initialState) {
    app.timeline.push({
      round: 0,
      snapshot: app.initialState,
      event: null,
    });
  }
  for (const event of app.events) {
    if (!Array.isArray(event.players)) continue;
    app.timeline.push({
      round: event.round,
      snapshot: { grid: event.grid, players: event.players },
      event,
    });
  }

  app.cursor = app.timeline.length > 0 ? app.timeline.length - 1 : 0;
  app.followLive = true;
  app.el.seed.value = replay.seed;
  app.el.roundNumber.textContent = String(app.cursor);
  app.el.totalRounds.textContent = String(replay.totalRounds);
  app.el.metaSeed.textContent = replay.seed;
  app.el.metaWalls.textContent = mapLabel(app.initialState?.map);
  app.el.metaTimeout.textContent =
    app.gameMode === "human"
      ? "不限时"
      : replay.config?.timeoutMs
        ? `${replay.config.timeoutMs} ms`
        : "—";
  app.el.metaProtocol.textContent = replay.protocol ?? "tuse-1.0";
  setPlayerMeta(replay.players);
  setPlayerScores(currentSnapshotPlayers());
  setResult(app.result);
  renderLogAll(app.events);
  setStartBusy(false);
  app.el.timelineHint.textContent =
    app.timeline.length > 0 ? "重放加载完成" : "未进入正式回合";

  if (app.timeline.length === 0) {
    setBoardEmpty(
      "对局未开始",
      app.result?.reason === "handshake"
        ? "至少一方在 hello 握手阶段失败。"
        : "对局没有产生可回放的回合。",
    );
    setRoundState(
      app.result?.reason === "handshake" ? "握手失败" : "无回合",
      "error",
    );
  } else {
    setRoundState(
      resultTone(app.result),
      resultToneClass(app.result),
    );
    setBoardEmpty("等待开局", "等待下一场对局。");
    app.el.boardEmpty.hidden = true;
  }

  render();
  renderSummary();
  renderTransport();
  scrollLogToBottom();
}

function resultTone(result) {
  if (!result) return "已结束";
  if (result.reason === "handshake") return "握手失败";
  if (result.reason === "faults") return "技术判负";
  if (result.reason === "board_full") return "棋盘填满";
  if (result.reason === "draw") return "平局";
  return "已结束";
}

function resultToneClass(result) {
  return result?.reason === "handshake" || result?.reason === "faults"
    ? "error"
    : "done";
}

function currentSnapshotPlayers() {
  const entry = app.timeline[app.cursor];
  if (entry?.snapshot?.players) return entry.snapshot.players;
  if (app.initialState?.players) return app.initialState.players;
  return null;
}

function maxTimelineIndex() {
  return Math.max(0, app.timeline.length - 1);
}

function render() {
  if (app.cursor < 0) app.cursor = 0;
  if (app.cursor > maxTimelineIndex()) app.cursor = maxTimelineIndex();
  const entry = app.timeline[app.cursor] ?? null;
  const snapshot = entry?.snapshot ?? null;

  renderBoard(snapshot, entry?.event);
  setPlayerScores(snapshot?.players ?? null);
  renderRound(entry);
  renderTransport();
  updateActiveLogEntry();
  renderSummary();

  if (!snapshot) {
    app.el.boardNote.textContent =
      "双方同时提交行动。A 方从左上出发，B 方从右下出发。";
  } else if (app.status === "running" && app.followLive) {
    app.el.boardNote.textContent =
      app.gameMode === "human"
        ? "人机对战 · WASD 移动，空格等待；每次按键与你同步结算一步。"
        : "实时对局 · 每步同时结算，包围立即翻转。";
  } else if (app.status === "running") {
    app.el.boardNote.textContent = "正在回看 · 点击「回到最新」可跟随实时对局。";
  } else if (app.status === "finished") {
    app.el.boardNote.textContent = "对局已结束 · 拖动时间轴可回看任意回合。";
  } else if (app.status === "error") {
    app.el.boardNote.textContent = "对局异常 · 请查看右侧错误信息。";
  }
}

function renderBoard(snapshot, roundEvent) {
  if (!snapshot) {
    for (const cell of app.boardCells) {
      cell.className = "cell";
      cell.replaceChildren();
      cell.title = "";
    }
    app.el.boardEmpty.hidden = false;
    return;
  }

  app.el.boardEmpty.hidden = true;
  const grid = snapshot.grid ?? [];
  const occupants = new Map();
  for (const player of snapshot.players ?? []) {
    const [row, col] = player.pos ?? [];
    if (Number.isInteger(row) && Number.isInteger(col)) {
      occupants.set(row * 12 + col, Number(player.id));
    }
  }
  const captured = new Set(
    (roundEvent?.captures ?? []).flatMap((item) => item.cells ?? []),
  );

  for (let index = 0; index < 144; index += 1) {
    const cell = app.boardCells[index];
    const value = grid[index];
    const row = Math.floor(index / 12);
    const col = index % 12;
    cell.className = "cell";
    cell.replaceChildren();

    let label = `第 ${row + 1} 行，第 ${col + 1} 列`;
    if (value === -2) {
      cell.classList.add("wall");
      label += "，墙";
    } else if (value === 0 || value === 1) {
      const playerId = Number(value);
      cell.classList.add(`owner-${playerId}`);
      label += playerId === 0 ? "，蓝方颜色" : "，橙方颜色";
    } else {
      label += "，空地";
    }
    if (captured.has(index)) cell.classList.add("is-captured");

    const occupant = occupants.get(index);
    if (occupant === 0 || occupant === 1) {
      const unit = document.createElement("div");
      unit.className = `unit unit-${occupant}`;
      unit.textContent = PLAYER_LETTERS[occupant];
      cell.appendChild(unit);
      label += `，${occupant === 0 ? "A 方" : "B 方"}在此`;
    }
    cell.title = label;
    cell.setAttribute("aria-label", label);
  }

  if (captured.size > 0) {
    setTimeout(() => {
      for (const cell of app.boardCells) cell.classList.remove("is-captured");
    }, 760);
  }
}

function setPlayerScores(players) {
  let scores = [null, null];
  if (Array.isArray(players)) {
    scores = [0, 1].map((playerId) => {
      const found = players.find((item) => Number(item.id) === playerId);
      return Number.isFinite(found?.score) ? Number(found.score) : null;
    });
  } else if (Array.isArray(app.result?.scores)) {
    scores = app.result.scores.map((value) =>
      Number.isFinite(value) ? Number(value) : null,
    );
  }

  const total = (scores[0] ?? 0) + (scores[1] ?? 0);
  for (let playerId = 0; playerId < 2; playerId += 1) {
    const score = scores[playerId];
    app.el[`playerScore${playerId}`].textContent =
      score === null ? "—" : String(score);
    const percent = total > 0 && score !== null ? (score / total) * 100 : 0;
    app.el[`playerBar${playerId}`].style.width = `${percent}%`;
    app.el[`playerCard${playerId}`].classList.toggle(
      "is-live",
      app.status === "running",
    );
  }
}

function setPlayerMeta(players) {
  const source = Array.isArray(players) ? players : [];
  app.playersMeta = [0, 1].map((playerId) => {
    const found = source.find((item) => Number(item.id) === playerId);
    return {
      id: playerId,
      name: found?.name || PLAYER_DEFAULT_NAMES[playerId],
      kind: found?.kind ?? null,
      version: found?.version ?? null,
      endpoint: found?.endpoint ?? null,
    };
  });

  for (let playerId = 0; playerId < 2; playerId += 1) {
    const meta = app.playersMeta[playerId];
    const nameEl = app.el[`playerName${playerId}`];
    const kindEl = app.el[`playerKind${playerId}`];
    nameEl.textContent = meta.name;
    nameEl.title = meta.version ? `${meta.name} · ${meta.version}` : meta.name;
    kindEl.textContent = kindLabel(meta.kind);
    kindEl.title = meta.endpoint ?? "";
  }
}

function kindLabel(kind) {
  if (kind === "local") return "本地";
  if (kind === "http") return "外部";
  if (kind === "human") return "玩家";
  return "—";
}

function playerName(playerId) {
  return app.playersMeta?.[playerId]?.name ?? PLAYER_DEFAULT_NAMES[playerId];
}

function renderRound(entry) {
  const round = entry?.round ?? 0;
  app.el.roundNumber.textContent = String(round);
  app.el.totalRounds.textContent = String(app.totalRounds ?? 0);

  if (app.status === "idle") {
    setRoundState("待开始");
    return;
  }
  if (app.status === "creating") {
    setRoundState("启动中");
    return;
  }
  if (app.status === "error") {
    setRoundState("对局异常", "error");
    return;
  }
  if (app.status === "running") {
    if (app.gameMode === "human") {
      setRoundState(
        app.humanPending ? "BOT 行动中" : app.followLive ? "你的回合" : "回放中",
        app.followLive ? "live" : "done",
      );
      return;
    }
    setRoundState(app.followLive ? "对局中" : "回放中", app.followLive ? "live" : "done");
    return;
  }
  if (app.cursor < maxTimelineIndex()) {
    setRoundState("回放中", "done");
  } else {
    setRoundState(resultTone(app.result), resultToneClass(app.result));
  }
}

function setRoundState(text, tone = "neutral") {
  const className =
    tone === "live"
      ? "round-state is-live"
      : tone === "done"
        ? "round-state is-done"
        : tone === "error"
          ? "round-state is-error"
          : "round-state";
  app.el.roundState.className = className;
  app.el.roundState.textContent = text;
}

function renderTransport() {
  const max = maxTimelineIndex();
  const hasTimeline = max > 0;
  const canExport = Boolean(
    app.replay || (app.initialState && app.events.length > 0),
  );

  app.el.timeline.max = String(max);
  app.el.timeline.value = String(app.cursor);
  app.el.timeline.disabled = !hasTimeline;
  app.el.prevBtn.disabled = !hasTimeline || app.cursor <= 0;
  app.el.nextBtn.disabled = !hasTimeline || app.cursor >= max;
  app.el.playBtn.disabled = !hasTimeline;
  app.el.latestBtn.disabled = !hasTimeline || app.cursor >= max;
  app.el.copyBtn.disabled = !canExport;
  app.el.downloadBtn.disabled = !canExport;
  app.el.playIcon.textContent = app.playing ? "❚❚" : "▶";
  app.el.playBtn.title = app.playing ? "暂停回放" : "播放回放";
  app.el.playBtn.setAttribute("aria-label", app.el.playBtn.title);

  app.el.timelineLabel.textContent =
    app.cursor === 0 ? "初始局面" : `回合 ${app.cursor} / ${app.totalRounds}`;

  if (app.status === "idle") {
    app.el.timelineHint.textContent = "等待对局";
  } else if (app.status === "creating") {
    app.el.timelineHint.textContent = "裁判启动中";
  } else if (app.status === "running") {
    if (app.gameMode === "human") {
      app.el.timelineHint.textContent = app.followLive
        ? app.humanPending
          ? "BOT 行动中"
          : "你的回合 · WASD 移动"
        : "已暂停跟随 · 按 L 回到最新";
    } else {
      app.el.timelineHint.textContent = app.followLive
        ? "实时跟随"
        : "已暂停跟随 · 点击回到最新";
    }
  } else if (app.status === "error") {
    app.el.timelineHint.textContent = "对局异常";
  } else if (app.timeline.length === 0) {
    app.el.timelineHint.textContent = "未进入正式回合";
  } else if (app.cursor >= max) {
    app.el.timelineHint.textContent = "最终局面";
  } else {
    app.el.timelineHint.textContent = "回放中";
  }
}

function step(delta) {
  if (app.timeline.length <= 1) return;
  stopPlayback();
  const max = maxTimelineIndex();
  const next = Math.max(0, Math.min(max, app.cursor + delta));
  if (next === app.cursor) return;
  app.cursor = next;
  app.followLive = app.status === "running" && app.cursor === max;
  render();
}

function goLatest() {
  if (app.timeline.length === 0) return;
  stopPlayback();
  app.cursor = maxTimelineIndex();
  app.followLive = app.status === "running";
  render();
  if (app.followLive) scrollLogToBottom();
}

function togglePlayback() {
  if (app.timeline.length <= 1) return;
  if (app.playing) {
    stopPlayback();
    renderTransport();
    return;
  }
  if (app.cursor >= maxTimelineIndex()) app.cursor = 0;
  app.followLive = false;
  app.playing = true;
  render();
  app.playTimer = setInterval(() => {
    if (app.cursor >= maxTimelineIndex()) {
      stopPlayback();
      renderTransport();
      return;
    }
    app.cursor += 1;
    render();
    if (app.cursor >= maxTimelineIndex()) {
      stopPlayback();
      renderTransport();
    }
  }, 720);
}

function stopPlayback() {
  if (app.playTimer) {
    clearInterval(app.playTimer);
    app.playTimer = null;
  }
  app.playing = false;
}

function renderLogAll(events) {
  app.el.logList.replaceChildren();
  app.logEntries = [];
  if (!events || events.length === 0) {
    const empty = document.createElement("div");
    empty.className = "log-empty";
    empty.textContent =
      "对局开始后，这里会实时记录每一步、碰撞与包围结算。";
    app.el.logList.appendChild(empty);
    app.el.logCount.textContent = "0";
    return;
  }
  events.forEach((event, index) => {
    appendLogEntry(event, index + 1, { scroll: false });
  });
}

function appendLogEntry(event, timelineIndex, { scroll = true } = {}) {
  const placeholder = app.el.logList.querySelector(".log-empty");
  if (placeholder) placeholder.remove();

  const entry = document.createElement("button");
  entry.type = "button";
  entry.className = "log-entry";
  entry.dataset.index = String(timelineIndex);
  entry.setAttribute("aria-label", `查看第 ${event.round} 回合`);

  const round = document.createElement("div");
  round.className = "log-round";
  round.textContent = `R${String(event.round).padStart(2, "0")}`;

  const body = document.createElement("div");
  body.className = "log-body";

  const actions = document.createElement("div");
  actions.className = "log-actions";
  for (const action of event.actions ?? []) {
    actions.appendChild(createActionChip(action));
  }
  body.appendChild(actions);

  const captureText = (event.captures ?? [])
    .filter((item) => Number(item.count) > 0)
    .map(
      (item) =>
        `${PLAYER_LETTERS[Number(item.player)] ?? "?"} 包围 +${item.count}`,
    )
    .join(" · ");
  if (captureText) {
    const capture = document.createElement("div");
    capture.className = "capture-chip";
    capture.textContent = captureText;
    body.appendChild(capture);
  }

  for (const fault of event.faults ?? []) {
    const line = document.createElement("div");
    line.className = "fault-line";
    const letter = PLAYER_LETTERS[Number(fault.player)] ?? "?";
    line.textContent = `${letter} 技术犯规 · ${faultLabel(fault.type)}`;
    if (fault.message) line.title = String(fault.message);
    body.appendChild(line);
  }

  entry.append(round, body);
  entry.addEventListener("click", () => jumpToLog(timelineIndex));
  app.el.logList.appendChild(entry);
  app.logEntries.push({ element: entry, index: timelineIndex });

  app.el.logCount.textContent = String(app.events.length);
  updateActiveLogEntry();
  if (scroll && app.followLive) scrollLogToBottom();
}

function createActionChip(action) {
  const chip = document.createElement("span");
  chip.className = "action-chip";
  const view = actionView(action);
  if (view.className) chip.classList.add(view.className);

  const who = document.createElement("span");
  who.className = `chip-${Number(action.player) === 0 ? "a" : "b"}`;
  who.textContent = PLAYER_LETTERS[Number(action.player)] ?? "?";

  const label = document.createElement("span");
  label.textContent = view.text;
  chip.append(who, label);

  if (action.moved && Array.isArray(action.from) && Array.isArray(action.to)) {
    chip.title = `(${action.from[0]},${action.from[1]}) → (${action.to[0]},${action.to[1]})`;
  } else if (!action.valid) {
    chip.title = `请求动作：${String(action.requested ?? "?")}`;
  }
  return chip;
}

function actionView(action) {
  const arrow = ARROWS[action.action] ?? "?";
  if (!action.valid) {
    const requested = String(action.requested ?? "?").slice(0, 12);
    return { text: `× 非法 ${requested}`, className: "is-fault" };
  }
  if (action.reason === "moved") {
    return { text: `${arrow} 移动`, className: "" };
  }
  if (action.reason === "wait") {
    return { text: "· 等待", className: "is-wait" };
  }
  if (COLLISION_REASONS.has(action.reason)) {
    const label =
      action.reason === "same_target"
        ? "对撞"
        : action.reason === "swap"
          ? "换位被禁"
          : "被挡住";
    return { text: `${arrow} ${label}`, className: "is-collision" };
  }
  return { text: `${arrow} ${action.reason ?? "行动"}`, className: "" };
}

function faultLabel(type) {
  return FAULT_LABELS[type] ?? type ?? "未知";
}

function jumpToLog(index) {
  if (index < 0 || index >= app.timeline.length) return;
  stopPlayback();
  app.cursor = index;
  app.followLive =
    app.status === "running" && index === maxTimelineIndex();
  render();
}

function updateActiveLogEntry() {
  for (const entry of app.logEntries) {
    entry.element.classList.toggle("is-active", entry.index === app.cursor);
  }
}

function scrollLogToBottom() {
  requestAnimationFrame(() => {
    app.el.logList.scrollTop = app.el.logList.scrollHeight;
  });
}

function setResult(result) {
  if (!result) {
    app.el.resultCard.hidden = true;
    return;
  }
  app.el.resultCard.hidden = false;

  const isError = result.reason === "handshake" || result.reason === "error";
  app.el.resultCard.classList.toggle("is-error", isError);

  let eyebrow = "RESULT";
  if (result.reason === "handshake") eyebrow = "HANDSHAKE";
  else if (result.reason === "faults") eyebrow = "TECHNICAL";
  else if (result.reason === "board_full") eyebrow = "BOARD FULL";
  else if (result.reason === "error") eyebrow = "ERROR";
  app.el.resultEyebrow.textContent = eyebrow;

  let title;
  if (result.winner === 0 || result.winner === 1) {
    title = `${playerName(result.winner)} 获胜`;
  } else if (result.reason === "handshake") {
    title = "对局取消";
  } else if (result.reason === "error") {
    title = "对局异常";
  } else if (result.reason === "draw" || result.reason === "board_full") {
    title = "平局";
  } else if (result.reason === "faults") {
    title = "双方判负";
  } else {
    title = "对局结束";
  }
  app.el.resultTitle.textContent = title;

  let detail = RESULT_REASONS[result.reason] ?? "对局结束。";
  if (result.reason === "handshake" && Array.isArray(result.errors)) {
    const errors = result.errors
      .map(
        (item) =>
          `${PLAYER_LETTERS[Number(item.player)] ?? "?"}：${item.message ?? "握手失败"}`,
      )
      .join("；");
    if (errors) detail = `${detail} ${errors}`;
  }
  if (result.reason === "error" && app.errorMessage) {
    detail = app.errorMessage;
  }
  if (result.reason === "faults" && Array.isArray(result.faultCounts)) {
    detail += ` 犯规数 A ${result.faultCounts[0]} : B ${result.faultCounts[1]}。`;
  }
  app.el.resultDetail.textContent = detail;

  app.el.resultScore.replaceChildren();
  if (Array.isArray(result.scores) && result.scores.length === 2) {
    const a = document.createElement("span");
    a.className = "score-a";
    a.textContent = String(result.scores[0]);
    const divider = document.createElement("span");
    divider.className = "score-divider";
    divider.textContent = ":";
    const b = document.createElement("span");
    b.className = "score-b";
    b.textContent = String(result.scores[1]);
    app.el.resultScore.append(a, divider, b);
  } else {
    const dash = document.createElement("span");
    dash.className = "score-divider";
    dash.textContent = "— : —";
    app.el.resultScore.appendChild(dash);
  }
}

function renderSummary() {
  if (
    app.status === "idle" &&
    !app.matchId &&
    !app.initialState &&
    !app.result
  ) {
    app.el.summaryContent.innerHTML =
      '<div class="summary-placeholder">尚未开始。引擎版本、地图校验与最终比分将显示在这里。</div>';
    return;
  }

  const scores = currentSnapshotPlayers()?.map((player) => player.score) ?? null;
  const completed = Math.max(0, app.timeline.length - 1);
  const viewing = app.cursor === 0 ? "初始局面" : `第 ${app.cursor} 回合`;
  const statusText =
    app.status === "idle"
      ? "待开始"
      : app.status === "creating"
        ? "裁判启动中"
        : app.status === "running"
          ? "对局中"
          : app.status === "error"
            ? "异常"
            : "已结束";

  const map = app.initialState?.map;
  let mapDesc = "—";
  if (map) {
    const wallPairs = map.wallPairs ?? map.requestedWallPairs ?? 0;
    mapDesc = `12×12 · 墙 ${map.wallCount ?? "?"} 格 / ${wallPairs} 对${
      map.fallback ? "（退化）" : ""
    }`;
  } else if (app.config) {
    mapDesc = `12×12 · ${app.config.wallPairs ?? "?"} 对墙`;
  }

  const paceRow =
    app.gameMode === "human"
      ? ["节奏", "你走一步 · Bot 走一步"]
      : [
          "时限 / 犯规",
          `${app.matchMeta?.timeoutMs ?? app.config?.timeoutMs ?? "—"} ms / ${
            app.matchMeta?.faultLimit ?? app.config?.faultLimit ?? "—"
          } 次`,
        ];

  const rows = [
    ["模式", app.gameMode === "human" ? "人机对战" : "AI 对战"],
    ["状态", statusText],
    ["种子", app.seed ?? "—"],
    ["地图", mapDesc],
    ["进度", `${completed} / ${app.totalRounds ?? "?"} 回合`],
    ["查看", viewing],
    paceRow,
    ["协议", app.matchMeta?.protocol ?? app.health?.protocol ?? "tuse-1.0"],
    ["引擎", app.matchMeta?.engineVersion ?? app.health?.engineVersion ?? "—"],
    ["规则", app.matchMeta?.rulesVersion ?? app.health?.rulesVersion ?? "—"],
  ];

  const playerRows = [0, 1].map((playerId) => {
    const meta = app.playersMeta?.[playerId] ?? {
      name: PLAYER_DEFAULT_NAMES[playerId],
      kind: null,
    };
    const score =
      scores && Number.isFinite(scores[playerId]) ? scores[playerId] : "—";
    return `<div class="summary-player">
      <span class="dot dot-${playerId === 0 ? "a" : "b"}"></span>
      <strong title="${escapeHtml(meta.name)}">${escapeHtml(meta.name)}</strong>
      <span>${escapeHtml(kindLabel(meta.kind))} · ${score} 格</span>
    </div>`;
  });

  const rowHtml = rows
    .map(
      ([label, value]) =>
        `<div class="summary-row"><span>${escapeHtml(label)}</span><strong>${escapeHtml(
          String(value),
        )}</strong></div>`,
    )
    .join("");

  let extra = "";
  if (Array.isArray(app.faultCounts) && app.faultCounts.some((n) => n > 0)) {
    extra += `<div class="summary-note">技术犯规：A ${app.faultCounts[0]} · B ${app.faultCounts[1]}${app.matchMeta?.faultLimit ?? app.config?.faultLimit ? `（上限 ${app.matchMeta?.faultLimit ?? app.config?.faultLimit}）` : ""}</div>`;
  }
  if (app.errorMessage) {
    extra += `<div class="summary-note">异常：${escapeHtml(app.errorMessage)}</div>`;
  }
  if (app.result?.reason === "handshake" && Array.isArray(app.result.errors)) {
    const errors = app.result.errors
      .map(
        (item) =>
          `${PLAYER_LETTERS[Number(item.player)] ?? "?"}：${item.message ?? "握手失败"}`,
      )
      .join("；");
    if (errors) extra += `<div class="summary-note">${escapeHtml(errors)}</div>`;
  }
  if (app.replay) {
    extra += '<div class="summary-note">完整重放可复制或下载为 JSON。</div>';
  }

  app.el.summaryContent.innerHTML = `
    <div class="summary-grid">${rowHtml}</div>
    <div class="players-summary">${playerRows.join("")}</div>
    ${extra}
  `;
}

function setBoardEmpty(title, description) {
  const titleEl = app.el.boardEmpty.querySelector("strong");
  const descEl = app.el.boardEmpty.querySelector("p");
  if (titleEl) titleEl.textContent = title;
  if (descEl) descEl.textContent = description;
  app.el.boardEmpty.hidden = false;
}

function setIdleView() {
  app.status = "idle";
  app.matchId = null;
  app.playersMeta = null;
  app.initialState = null;
  app.timeline = [];
  app.events = [];
  app.cursor = 0;
  app.followLive = true;
  app.result = null;
  app.replay = null;
  app.humanPending = false;
  app.faultCounts = [0, 0];
  app.el.roundNumber.textContent = "0";
  app.el.totalRounds.textContent = app.el.rounds.value || "500";
  app.el.resultCard.hidden = true;
  app.el.logCount.textContent = "0";
  app.el.boardNote.textContent =
    app.gameMode === "human"
      ? "人机对战 · WASD 移动，空格等待；每次按键与你同步结算一步。"
      : "双方同时提交行动。A 方从左上出发，B 方从右下出发。";
  app.el.timelineHint.textContent = "等待对局";
  app.el.timelineLabel.textContent = "初始局面";
  setPlayerMeta(idlePlayers());
  setPlayerScores(null);
  setRoundState("待开始");
  setBoardEmpty(
    "等待开局",
    app.gameMode === "human"
      ? "选择 Bot，然后开始人机对战；用 WASD 控制 A 方。"
      : "选择双方玩家，然后开始一场 12×12 的同步回合对局。",
  );
  renderLogAll([]);
  render();
  renderSummary();
  renderTransport();
  setStartBusy(false);
}

function selectedBotName() {
  const option = app.el.bot1?.selectedOptions?.[0];
  return option ? option.textContent.split(" · ")[0] : PLAYER_DEFAULT_NAMES[1];
}

function idlePlayers() {
  if (app.gameMode === "human") {
    return [
      { id: 0, name: "你", kind: "human" },
      { id: 1, name: selectedBotName(), kind: "local" },
    ];
  }
  return [
    { id: 0, name: PLAYER_DEFAULT_NAMES[0], kind: "local" },
    { id: 1, name: PLAYER_DEFAULT_NAMES[1], kind: "local" },
  ];
}

function syncIdleMeta() {
  app.el.totalRounds.textContent = app.el.rounds.value || "500";
  app.el.metaTimeout.textContent = `${app.el.timeout.value || "—"} ms`;
  app.el.metaWalls.textContent = `${app.el.wallPairs.value || "0"} 对`;
  app.el.metaSeed.textContent = app.el.seed.value.trim() || "—";
  renderSummary();
}

function setStartBusy() {
  updateStartButton();
}

function updateStartButton() {
  const human = app.gameMode === "human";
  const blocking =
    app.starting ||
    (!human && (app.status === "running" || app.status === "creating"));
  app.el.startBtn.disabled = blocking;

  if (app.starting) {
    app.el.startLabel.textContent =
      human && app.status === "running" ? "正在重开…" : "正在启动…";
    return;
  }
  if (human) {
    app.el.startLabel.textContent =
      app.status === "running"
        ? "重新开局"
        : app.status === "finished"
          ? "再来一局"
          : "开始人机对战";
  } else {
    app.el.startLabel.textContent = "开始对局";
  }
}

function showFormError(message) {
  app.el.formError.hidden = false;
  app.el.formError.textContent = message;
}

function clearFormError() {
  app.el.formError.hidden = true;
  app.el.formError.textContent = "";
}

function openRules() {
  if (typeof app.el.rulesDialog.showModal === "function") {
    app.el.rulesDialog.showModal();
  } else {
    app.el.rulesDialog.setAttribute("open", "");
  }
}

function closeRules() {
  if (typeof app.el.rulesDialog.close === "function") {
    app.el.rulesDialog.close();
  } else {
    app.el.rulesDialog.removeAttribute("open");
  }
}

function showToast(message, { error = false, duration = 3400 } = {}) {
  if (app.toastTimer) clearTimeout(app.toastTimer);
  app.el.toast.hidden = false;
  app.el.toast.classList.toggle("is-error", error);
  app.el.toast.textContent = message;
  app.toastTimer = setTimeout(() => {
    app.el.toast.hidden = true;
    app.toastTimer = null;
  }, duration);
}

function mapLabel(map) {
  if (!map) return "—";
  const wallPairs = map.wallPairs ?? map.requestedWallPairs ?? 0;
  return `${map.wallCount ?? "?"} 格 / ${wallPairs} 对${map.fallback ? "（退化）" : ""}`;
}

function buildFallbackReplay() {
  return {
    replayVersion: 1,
    matchId: app.matchId,
    protocol: app.matchMeta?.protocol ?? app.health?.protocol ?? "tuse-1.0",
    rulesVersion:
      app.matchMeta?.rulesVersion ?? app.health?.rulesVersion ?? "1.1",
    engineVersion:
      app.matchMeta?.engineVersion ?? app.health?.engineVersion ?? "1.1.0",
    createdAt: new Date().toISOString(),
    seed: app.seed,
    totalRounds: app.totalRounds,
    config: {
      timeoutMs: app.matchMeta?.timeoutMs ?? app.config?.timeoutMs,
      faultLimit: app.matchMeta?.faultLimit ?? app.config?.faultLimit,
      wallPairs: app.matchMeta?.wallPairs ?? app.config?.wallPairs,
    },
    players: app.playersMeta,
    initialState: app.initialState,
    events: app.events.slice(),
    result: app.result,
    faultCounts: app.faultCounts.slice(),
  };
}

async function copyReplay() {
  const replay = app.replay ?? buildFallbackReplay();
  const text = JSON.stringify(replay, null, 2);
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
    } else {
      fallbackCopy(text);
    }
    showToast("重放 JSON 已复制到剪贴板。");
  } catch {
    try {
      fallbackCopy(text);
      showToast("重放 JSON 已复制到剪贴板。");
    } catch {
      showToast("复制失败，请使用下载按钮。", { error: true });
    }
  }
}

function fallbackCopy(text) {
  const area = document.createElement("textarea");
  area.value = text;
  area.setAttribute("readonly", "");
  area.style.position = "fixed";
  area.style.opacity = "0";
  document.body.appendChild(area);
  area.select();
  const ok = document.execCommand("copy");
  area.remove();
  if (!ok) throw new Error("copy failed");
}

function downloadReplay() {
  const replay = app.replay ?? buildFallbackReplay();
  const text = JSON.stringify(replay, null, 2);
  const blob = new Blob([text], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = `tu-se-${String(app.seed ?? "replay").replace(
    /[^\w.-]+/g,
    "_",
  )}.json`;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  showToast("重放 JSON 已开始下载。");
}

function escapeHtml(value) {
  return String(value ?? "").replace(
    /[&<>"']/g,
    (character) =>
      ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&#39;",
      })[character],
  );
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", init, { once: true });
} else {
  init();
}
