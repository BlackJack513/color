/* Static replay spectator for Tu Se 1v1. No external dependencies. */
(() => {
  "use strict";

  const BOARD = 12;
  const REASON_TEXT = {
    board_full: "所有可涂色格已被涂满，立即结算。",
    rounds: "打满设定回合后，按双方占格数结算。",
    draw: "双方格数相同，本局平局。",
    faults: "一方技术犯规达到上限，对局提前结束。",
    handshake: "一方握手失败，对局按 walkover 处理。",
    unknown: "对局因未知原因结束。"
  };

  const state = {
    manifest: null,
    replay: null,
    match: null,
    frames: [],
    cursor: 0,
    playing: false,
    timer: null,
    loadToken: 0,
    cells: [],
    logButtons: []
  };

  const el = {};

  function cacheElements() {
    [
      "matchList", "matchCount", "playerNameA", "playerNameB", "scoreA", "scoreB",
      "roundLabel", "roundTotal", "board", "prevBtn", "playBtn", "nextBtn",
      "timeline", "speedSelect", "resultCard", "resultEyebrow", "resultTitle",
      "resultCopy", "resultScores", "log", "logCount", "errorBox"
    ].forEach((id) => { el[id] = document.getElementById(id); });
  }

  function padRound(value) {
    return String(value).padStart(3, "0");
  }

  function showError(message) {
    if (!el.errorBox) return;
    el.errorBox.textContent = message;
    el.errorBox.hidden = false;
  }

  function hideError() {
    if (!el.errorBox) return;
    el.errorBox.hidden = true;
    el.errorBox.textContent = "";
  }

  function createBoard() {
    if (!el.board) return;
    el.board.textContent = "";
    el.board.setAttribute("role", "grid");
    state.cells = [];
    for (let index = 0; index < BOARD * BOARD; index += 1) {
      const cell = document.createElement("div");
      cell.className = "cell";
      cell.setAttribute("role", "gridcell");
      cell.dataset.index = String(index);
      el.board.append(cell);
      state.cells.push(cell);
    }
  }

  function playerMeta(id) {
    const found = (state.replay?.players || []).find((player) => player.id === id);
    if (found && found.name) return found.name;
    return id === 0 ? "蓝方 AI" : "橙方 AI";
  }

  function formatScore(value) {
    return Number.isFinite(value) ? String(value) : "–";
  }

  function scoreOf(frame, id) {
    const player = (frame.players || []).find((entry) => entry.id === id);
    if (player && Number.isFinite(player.score)) return player.score;
    if (Array.isArray(frame.scores) && Number.isFinite(frame.scores[id])) return frame.scores[id];
    return null;
  }

  function totalRounds() {
    if (state.replay && Number.isFinite(state.replay.totalRounds)) return state.replay.totalRounds;
    return Math.max(0, state.frames.length - 1);
  }

  function actionText(action) {
    if (!action) return "–";
    const requested = action.action || action.requested || "WAIT";
    return action.moved ? requested : requested + "×";
  }

  function actionTitle(action) {
    if (!action) return "无动作";
    const reason = action.reason || "unknown";
    return "玩家 " + (action.player === 0 ? "A" : "B") + "：" + reason;
  }

  function renderMatchList() {
    if (!el.matchList) return;
    el.matchList.textContent = "";
    const matches = state.manifest?.matches || [];
    if (!matches.length) {
      const note = document.createElement("p");
      note.className = "side-note";
      note.textContent = "回放目录为空。请先运行生成脚本。";
      el.matchList.append(note);
      if (el.matchCount) el.matchCount.textContent = "0";
      return;
    }

    if (el.matchCount) el.matchCount.textContent = String(matches.length).padStart(2, "0");

    matches.forEach((match) => {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "match-button";
      button.dataset.slug = match.slug;
      button.setAttribute("aria-pressed", match.slug === state.match?.slug ? "true" : "false");

      const title = document.createElement("strong");
      title.textContent = match.title || match.slug;

      const details = document.createElement("small");
      const scores = Array.isArray(match.result?.scores) ? match.result.scores.join(" : ") : "–";
      details.textContent = "seed " + (match.seed || "?") + " · " + scores;

      button.append(title, details);
      button.addEventListener("click", () => { loadMatch(match.slug); });
      el.matchList.append(button);
    });

    markActiveMatch();
  }

  function markActiveMatch() {
    if (!el.matchList) return;
    el.matchList.querySelectorAll(".match-button").forEach((button) => {
      const active = button.dataset.slug === state.match?.slug;
      button.classList.toggle("is-active", active);
      button.setAttribute("aria-pressed", active ? "true" : "false");
    });
  }

  function buildFrames(replay) {
    const initial = replay.initialState;
    if (!initial || !Array.isArray(initial.grid)) {
      throw new Error("回放缺少 initialState.grid，无法播放。");
    }
    const rounds = (replay.events || []).filter((event) => event.type === "round");
    const initialFrame = {
      round: 0,
      grid: initial.grid,
      players: initial.players || [],
      scores: (initial.players || []).map((player) => player.score),
      actions: [],
      captures: [],
      faults: []
    };
    return [initialFrame, ...rounds];
  }

  function clearLog() {
    if (!el.log) return;
    el.log.textContent = "";
    state.logButtons = [];
  }

  function buildLog() {
    clearLog();
    if (!el.log) return;
    const frames = state.frames;
    if (el.logCount) el.logCount.textContent = String(Math.max(0, frames.length - 1));

    for (let index = 1; index < frames.length; index += 1) {
      const frame = frames[index];
      const actions = frame.actions || [];
      const actionA = actions.find((action) => action.player === 0);
      const actionB = actions.find((action) => action.player === 1);
      const captures = frame.captures || [];
      const captureA = captures.find((capture) => capture.player === 0)?.count || 0;
      const captureB = captures.find((capture) => capture.player === 1)?.count || 0;

      const button = document.createElement("button");
      button.type = "button";
      button.className = "log-item";
      button.dataset.index = String(index);

      const round = document.createElement("span");
      round.className = "log-round";
      round.textContent = "R" + padRound(frame.round || index);

      const a = document.createElement("span");
      a.className = "log-a";
      a.textContent = "A " + actionText(actionA);

      const b = document.createElement("span");
      b.className = "log-b";
      b.textContent = "B " + actionText(actionB);

      button.append(round, a, document.createTextNode(" · "), b);
      button.title = actionTitle(actionA) + " / " + actionTitle(actionB);

      if (captureA + captureB > 0) {
        const capture = document.createElement("span");
        capture.className = "log-capture";
        capture.textContent = " · +" + captureA + "/" + captureB;
        button.append(capture);
      }

      button.addEventListener("click", () => {
        stopPlayback();
        renderFrame(index, true);
      });

      el.log.append(button);
      state.logButtons.push(button);
    }
  }

  function captureSet(frame) {
    const result = new Set();
    (frame.captures || []).forEach((capture) => {
      (capture.cells || []).forEach((index) => result.add(index));
    });
    return result;
  }

  function renderBoard(frame) {
    if (!state.cells.length) return;
    const captured = captureSet(frame);
    const unitCells = new Map();
    (frame.players || []).forEach((player) => {
      if (!Array.isArray(player.pos) || player.pos.length !== 2) return;
      const index = player.pos[0] * BOARD + player.pos[1];
      unitCells.set(index, player.id === 0 ? "A" : "B");
    });

    for (let index = 0; index < state.cells.length; index += 1) {
      const cell = state.cells[index];
      const owner = frame.grid[index];
      const row = Math.floor(index / BOARD);
      const col = index % BOARD;
      let type = "empty";
      let label = "空地";
      if (owner === -2) { type = "wall"; label = "墙"; }
      else if (owner === 0) { type = "a"; label = "蓝方颜色"; }
      else if (owner === 1) { type = "b"; label = "橙方颜色"; }

      cell.className = "cell " + type;
      cell.removeAttribute("data-unit");
      if (unitCells.has(index)) {
        const unit = unitCells.get(index);
        cell.classList.add("unit");
        cell.dataset.unit = unit;
        label += "，" + (unit === "A" ? "蓝方小方块" : "橙方小方块");
      }
      if (captured.has(index)) {
        cell.classList.add("captured");
        window.setTimeout(() => cell.classList.remove("captured"), 540);
      }
      cell.setAttribute("aria-label", "第" + (row + 1) + "行第" + (col + 1) + "列，" + label);
    }
  }

  function renderScoreboard(frame) {
    const a = scoreOf(frame, 0);
    const b = scoreOf(frame, 1);
    if (el.scoreA) el.scoreA.textContent = formatScore(a);
    if (el.scoreB) el.scoreB.textContent = formatScore(b);
    if (el.playerNameA) el.playerNameA.textContent = playerMeta(0);
    if (el.playerNameB) el.playerNameB.textContent = playerMeta(1);
  }

  function renderLogActive(index) {
    state.logButtons.forEach((button) => {
      button.classList.toggle("is-active", Number(button.dataset.index) === index);
    });
    const active = state.logButtons[index - 1];
    if (active && el.log) {
      const top = active.offsetTop;
      const bottom = top + active.offsetHeight;
      if (top < el.log.scrollTop || bottom > el.log.scrollTop + el.log.clientHeight) {
        el.log.scrollTop = Math.max(0, top - 10);
      }
    }
  }

  function renderControls() {
    const last = state.frames.length - 1;
    if (el.timeline) {
      el.timeline.max = String(last);
      el.timeline.value = String(state.cursor);
    }
    if (el.prevBtn) el.prevBtn.disabled = state.cursor <= 0;
    if (el.nextBtn) el.nextBtn.disabled = state.cursor >= last;
    if (el.playBtn) {
      el.playBtn.textContent = state.playing ? "暂停" : (state.cursor >= last ? "重播" : "播放");
      el.playBtn.classList.toggle("is-playing", state.playing);
      el.playBtn.setAttribute("aria-label", state.playing ? "暂停回放" : "播放回放");
    }
  }

  function renderResult(show) {
    if (!el.resultCard) return;
    el.resultCard.hidden = !show;
    if (!show || !state.replay?.result) return;

    const result = state.replay.result;
    const reason = result.reason || "unknown";
    const winner = result.winner;
    const scores = Array.isArray(result.scores) ? result.scores : null;
    let title = "平局";
    if (winner === 0) title = "蓝方获胜";
    if (winner === 1) title = "橙方获胜";
    if (reason === "board_full") title += " · 棋盘填满";
    if (reason === "faults") title += " · 技术犯规";
    if (reason === "handshake") title += " · 握手失败";

    if (el.resultEyebrow) {
      const labels = { board_full: "BOARD FULL", rounds: "FINAL", draw: "DRAW", faults: "FAULT", handshake: "WALKOVER", unknown: "FINAL" };
      el.resultEyebrow.textContent = labels[reason] || "FINAL";
    }
    if (el.resultTitle) el.resultTitle.textContent = title;
    if (el.resultCopy) el.resultCopy.textContent = REASON_TEXT[reason] || REASON_TEXT.unknown;
    if (el.resultScores) el.resultScores.textContent = scores ? (formatScore(scores[0]) + " : " + formatScore(scores[1])) : "";
  }

  function renderFrame(index, scrollLog) {
    if (!state.frames.length) return;
    const clamped = Math.max(0, Math.min(state.frames.length - 1, index));
    state.cursor = clamped;
    const frame = state.frames[clamped];
    const last = state.frames.length - 1;

    renderBoard(frame);
    renderScoreboard(frame);
    if (el.roundLabel) el.roundLabel.textContent = String(frame.round || 0);
    if (el.roundTotal) el.roundTotal.textContent = String(totalRounds());
    renderControls();
    renderLogActive(clamped);
    renderResult(clamped === last);
    if (scrollLog) renderLogActive(clamped);
  }

  function stopPlayback() {
    if (state.timer) {
      window.clearTimeout(state.timer);
      state.timer = null;
    }
    state.playing = false;
    renderControls();
  }

  function tick() {
    if (!state.playing) return;
    if (state.cursor >= state.frames.length - 1) {
      stopPlayback();
      renderResult(true);
      return;
    }
    renderFrame(state.cursor + 1, false);
    if (state.cursor >= state.frames.length - 1) {
      stopPlayback();
      return;
    }
    const delay = Number(el.speedSelect?.value || 520);
    state.timer = window.setTimeout(tick, delay);
  }

  function startPlayback() {
    if (!state.frames.length) return;
    if (state.cursor >= state.frames.length - 1) {
      renderFrame(0, false);
    }
    state.playing = true;
    renderControls();
    const delay = Number(el.speedSelect?.value || 520);
    state.timer = window.setTimeout(tick, delay);
  }

  function togglePlayback() {
    if (state.playing) stopPlayback();
    else startPlayback();
  }

  function goRelative(delta) {
    stopPlayback();
    renderFrame(state.cursor + delta, false);
  }

  function bindControls() {
    el.prevBtn?.addEventListener("click", () => goRelative(-1));
    el.nextBtn?.addEventListener("click", () => goRelative(1));
    el.playBtn?.addEventListener("click", togglePlayback);
    el.timeline?.addEventListener("input", (event) => {
      const target = Number(event.target.value);
      stopPlayback();
      renderFrame(target, false);
    });
    el.speedSelect?.addEventListener("change", () => {
      if (!state.playing) return;
      stopPlayback();
      startPlayback();
    });
    document.addEventListener("keydown", (event) => {
      const target = event.target;
      if (target && typeof target.closest === "function" && target.closest("button, input, select, textarea, a")) return;
      if (event.key === "ArrowLeft") { event.preventDefault(); goRelative(-1); }
      if (event.key === "ArrowRight") { event.preventDefault(); goRelative(1); }
      if (event.key === " ") { event.preventDefault(); togglePlayback(); }
    });
  }

  function matchFromHash() {
    const raw = window.location.hash.replace(/^#/, "");
    if (!raw) return null;
    const slug = decodeURIComponent(raw.split("/")[0]);
    return (state.manifest?.matches || []).find((match) => match.slug === slug) || null;
  }

  async function loadMatch(slug) {
    const match = (state.manifest?.matches || []).find((entry) => entry.slug === slug) || (state.manifest?.matches || [])[0];
    if (!match) return;
    stopPlayback();
    const token = ++state.loadToken;
    hideError();
    state.match = match;
    markActiveMatch();
    if (window.location.hash !== "#" + match.slug) {
      window.history.replaceState(null, "", "#" + match.slug);
    }

    try {
      const response = await fetch("replays/" + encodeURIComponent(match.file), { cache: "no-store" });
      if (!response.ok) throw new Error("HTTP " + response.status + " 加载回放失败。");
      const replay = await response.json();
      if (token !== state.loadToken) return;
      if (!Array.isArray(replay.events) || !replay.initialState) throw new Error("回放格式不完整。");
      state.replay = replay;
      state.frames = buildFrames(replay);
      state.cursor = 0;
      buildLog();
      renderFrame(0, false);
      document.title = "涂色 · " + (match.title || "观战席");
    } catch (error) {
      if (token !== state.loadToken) return;
      showError("无法加载回放：" + (error instanceof Error ? error.message : String(error)) + "。请通过静态服务器访问本页，不要直接双击 HTML 文件。");
    }
  }

  async function boot() {
    cacheElements();
    createBoard();
    bindControls();
    try {
      const response = await fetch("replays/manifest.json", { cache: "no-store" });
      if (!response.ok) throw new Error("HTTP " + response.status);
      const manifest = await response.json();
      if (!Array.isArray(manifest.matches) || manifest.matches.length === 0) {
        throw new Error("manifest.matches 为空。");
      }
      state.manifest = manifest;
      renderMatchList();
      const selected = matchFromHash() || manifest.matches[0];
      await loadMatch(selected.slug);
    } catch (error) {
      showError("无法加载观战目录：" + (error instanceof Error ? error.message : String(error)) + "。请在项目根运行本地静态服务器，或通过 GitHub Pages 访问。");
      if (el.matchCount) el.matchCount.textContent = "0";
    }
  }

  window.addEventListener("hashchange", () => {
    const match = matchFromHash();
    if (match && match.slug !== state.match?.slug) loadMatch(match.slug);
  });

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", boot, { once: true });
  } else {
    boot();
  }
})();
