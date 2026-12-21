import { apiJson, apiStream, fileToDataUrl } from "./api.js";
import { renderMarkdownMath } from "./math_render.js";
import { bindMathPreview, configureMathStudio, openMathStudio } from "./math_input.js";

const state = {
  mode: "study",              // study | solve | bank | paper
  sessions: [],
  activeSession: null,
  wbTab: "question",          // question | work | practice
  editingQuestion: false,
  practiceMatches: [],
  variantStreaming: false,
  variantLive: null,          // { stage, meta, reasoning, contentLen, startedAt, elapsedSec }
  streaming: false,
  streamAbort: null,
  streamingMsg: null,         // { reasoning, content, meta }
  draftQuestionText: "",
  draftQuestionImage: "",
  draftWorkText: "",
  draftWorkImage: "",
  bank: {
    questions: [],
    chapters: [],
    collections: [],
    collectionId: null,
    stats: { total: 0, starred: 0, mistakes: 0, mastered: 0 },
    filter: "all",
    chapter: "",
    query: "",
    expandedSolutions: new Set(),
    selectedIds: new Set(),
  },
  paper: {
    initialized: false,
    title: "高中数学专项训练卷",
    subtitle: "共 8 题 · 离线智能组卷",
    questions: [],
    style: "split",           // student | split | review
    layout: "a4",             // a4 | a3_2col
    showHeaderInfo: true,
    showMetaTags: true,
    showImages: true,
    blankLevel: "md",         // sm | md | lg
    extraBlanks: {},          // { [qid]: pxDelta }
    composer: {
      filter: "all",
      collectionId: "",
      chapter: "",
      count: 8,
      diffMin: 1,
      diffMax: 5,
      prioritizeMistakes: true,
      shuffle: false,
    },
  },
  assigningQuestionId: null,
  selectedColColor: "#D97757",
  treeDock: {
    collapsed: localStorage.getItem("ai4edu_tree_dock_collapsed") === "1",
    data: null,
    openFolders: new Set(),
    search: "",
    autoOpenedOnce: false,
  },
  importPaper: {
    color: "#D97757",
    parsed: [],
    ocrBusy: false,
  },
  engine: null,
  download: null,
  settings: {},
};

const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => Array.from(document.querySelectorAll(sel));

let toastTimer = null;
function showToast(msg, ms = 2800) {
  const el = $("#toast");
  el.textContent = msg;
  el.classList.remove("hidden");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.add("hidden"), ms);
}

function escapeHtml(s) {
  return String(s || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/* ==================== Engine & Telemetry ==================== */

async function refreshEngine() {
  try {
    const data = await apiJson("/api/engine/status");
    state.engine = data.engine;
    state.settings = data.settings || {};
    state.download = data.download || null;
    renderTopbarEngine();
    syncDownloadWidgets();
  } catch {
    // ignore transient poll errors
  }
}

function formatEta(sec) {
  if (!sec || sec <= 0) return "--";
  if (sec < 60) return `${sec}秒`;
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  if (m < 60) return `${m}分${s}秒`;
  return `${Math.floor(m / 60)}时${m % 60}分`;
}

function syncDownloadWidgets() {
  const dl = state.download;
  if (!dl) return;
  const bar = $("#dl-progress-fill");
  const info = $("#dl-progress-info");
  if (bar) bar.style.width = `${dl.progress_pct || 0}%`;
  if (info) {
    const doneG = ((dl.bytes_done || 0) / (1024 ** 3)).toFixed(2);
    const totalG = ((dl.total_bytes || 0) / (1024 ** 3)).toFixed(2);
    if (dl.state === "probing") {
      info.textContent = "正在自动测速选择最快的国内镜像源（魔搭 / HF-Mirror / HF）...";
    } else if (dl.state === "downloading") {
      info.textContent = `下载中 ${dl.progress_pct}%（${doneG}/${totalG} GiB）· ${dl.speed_mbs} MiB/s · 剩余约 ${formatEta(dl.eta_sec)} · 线路：${dl.active_source_label || dl.active_source_id}`;
    } else if (dl.state === "paused") {
      info.textContent = `已暂停 ${dl.progress_pct}%（${doneG}/${totalG} GiB），支持跨源断点续传`;
    } else if (dl.state === "completed") {
      info.textContent = "✅ MiniCPM5-15B-LCO 已完整就绪！";
    } else if (dl.state === "error") {
      info.textContent = `下载中断：${dl.error}（可切换线路或点击继续断点续传）`;
    }
  }
}

function renderTopbarEngine() {
  if (!state.engine) return;
  const llm = state.engine.llm;
  const weights = state.engine.weights;

  const toggle = $("#toggle-les");
  toggle.checked = Boolean(llm.les_enabled);

  const dot = $("#engine-dot");
  dot.className = "status-dot " + (llm.state || "stopped");

  const label = $("#engine-label");
  const metrics = $("#engine-metrics");
  const btn = $("#btn-engine-action");

  if (state.settings?.math_font) {
    document.body.dataset.mathFont = state.settings.math_font;
  }

  if (llm.state === "ready") {
    label.textContent = llm.les_enabled ? "MiniCPM5 · LES 1.0" : "MiniCPM5 · 全驻";
    const tpsStr = llm.decode_tps > 0 ? ` · ${llm.decode_tps} tok/s` : "";
    const memStr = llm.mem_summary || `${llm.rss_gib.toFixed(2)} GB`;
    metrics.textContent = `${memStr}${tpsStr}`;
    btn.textContent = "停止本地模型";
  } else if (llm.state === "starting") {
    label.textContent = llm.les_enabled ? "正在加载 LES 1.0..." : "正在加载 MiniCPM5...";
    metrics.textContent = llm.rss_gib > 0 ? `${llm.rss_gib.toFixed(2)} GB` : "";
    btn.textContent = "停止";
  } else if (state.settings.provider_mode === "demo") {
    label.textContent = "演示模式（非真实模型）";
    metrics.textContent = "";
    btn.textContent = "启动本地模型";
  } else if (state.settings.provider_mode === "cloud" && state.settings.cloud_base_url) {
    label.textContent = `云端 API (${state.settings.cloud_model || "custom"})`;
    metrics.textContent = "";
    btn.textContent = "启动本地模型";
  } else {
    const pct = weights?.minicpm?.progress_pct ?? 0;
    label.textContent = weights?.minicpm?.ready ? "未启动（提问时自动拉起）" : `未加载（权重 ${pct}%）`;
    metrics.textContent = weights?.ocr_model?.ready && weights?.ocr_mmproj?.ready ? "OCR就绪" : "";
    btn.textContent = "启动本地模型";
  }
}

async function handleToggleLes(checked) {
  showToast(checked ? "正在切换至 LES 1.0 低运存流式模式..." : "正在切换至标准全驻高速模式...");
  try {
    const data = await apiJson("/api/engine/toggle-les", {
      method: "POST",
      body: JSON.stringify({ les_enabled: checked }),
    });
    state.engine = data.engine;
    state.settings = data.settings;
    renderTopbarEngine();
    if (data.engine.llm.error) showToast(data.engine.llm.error, 4000);
    else showToast(checked ? "已启用 LES 1.0 流式预取模式" : "已切换为全驻高速模式");
  } catch (err) {
    showToast(err.message, 3500);
    refreshEngine();
  }
}

async function handleEngineStartStop() {
  const st = state.engine?.llm?.state;
  if (st === "ready" || st === "starting") {
    await apiJson("/api/engine/stop", { method: "POST", body: JSON.stringify({ target: "llm" }) });
    showToast("已停止本地 MiniCPM5 服务");
    await refreshEngine();
    return;
  }
  showToast("正在启动 MiniCPM5 llama-server（Metal 加速）...", 4000);
  try {
    const data = await apiJson("/api/engine/start", {
      method: "POST",
      body: JSON.stringify({ les_enabled: $("#toggle-les").checked }),
    });
    state.engine = data.engine;
    renderTopbarEngine();
    if (data.engine.llm.state === "ready") {
      showToast(`MiniCPM5 启动成功！当前运存 ${data.engine.llm.rss_gib} GB`);
    } else if (data.engine.llm.error) {
      showToast(data.engine.llm.error, 4500);
    }
  } catch (err) {
    showToast(err.message, 4000);
  }
}

/* ==================== Sidebar & Sessions ==================== */

async function loadSessions() {
  const data = await apiJson("/api/sessions");
  state.sessions = data.sessions || [];
  renderSidebarSessions();
}

async function loadBank() {
  const params = new URLSearchParams();
  if (state.bank.filter !== "all") params.set("filter", state.bank.filter);
  if (state.bank.chapter) params.set("chapter", state.bank.chapter);
  if (state.bank.collectionId) params.set("collection_id", String(state.bank.collectionId));
  if (state.bank.query) params.set("q", state.bank.query);
  const [data, treeRes] = await Promise.all([
    apiJson(`/api/bank/questions?${params.toString()}`),
    apiJson("/api/bank/tree").catch(() => null),
  ]);
  state.bank.questions = data.questions || [];
  state.bank.chapters = data.chapters || [];
  state.bank.collections = data.collections || [];
  state.bank.stats = data.stats || state.bank.stats;
  if (treeRes?.tree) {
    state.treeDock.data = treeRes.tree;
    if (!state.treeDock.autoOpenedOnce && treeRes.tree.collections?.length) {
      state.treeDock.openFolders.add(`col:${treeRes.tree.collections[0].id}`);
      state.treeDock.autoOpenedOnce = true;
    }
    renderTreeDock();
  }
}

async function loadBankTree() {
  const res = await apiJson("/api/bank/tree").catch(() => null);
  if (res?.tree) {
    state.treeDock.data = res.tree;
    renderTreeDock();
  }
}

function renderSidebarSessions() {
  const list = $("#session-list");
  if (!state.sessions.length) {
    list.innerHTML = `<div class="muted-text" style="padding:10px 8px;">暂无练习记录，从新题或题库开始吧。</div>`;
    return;
  }
  list.innerHTML = state.sessions
    .map((s) => {
      const active = state.activeSession && state.activeSession.id === s.id ? "active" : "";
      const badge = s.mode === "solve" ? "解答" : "学习";
      return `
        <div class="session-item ${active}" data-sid="${s.id}">
          <span class="session-badge">${badge}</span>
          <span class="session-item-title">${escapeHtml(s.title)}</span>
          <button class="session-del" data-del-sid="${s.id}" title="删除">✕</button>
        </div>
      `;
    })
    .join("");

  list.querySelectorAll(".session-item").forEach((el) => {
    el.addEventListener("click", async (e) => {
      if (e.target.closest("[data-del-sid]")) return;
      const sid = Number(el.dataset.sid);
      const data = await apiJson(`/api/sessions/${sid}`);
      state.activeSession = data.session;
      state.mode = data.session.mode === "solve" ? "solve" : "study";
      state.wbTab = data.session.stage === "practice" ? "practice" : data.session.stage === "grade" ? "work" : "question";
      state.draftWorkText = data.session.student_work || "";
      state.draftWorkImage = data.session.student_work_image || "";
      state.practiceMatches = [];
      if (data.session.practice_ids?.length) {
        const res = await apiJson("/api/study/practice", {
          method: "POST",
          body: JSON.stringify({ session_id: sid, generate_variant: false }),
        }).catch(() => null);
        if (res?.matches) state.practiceMatches = res.matches;
      }
      updateModeNav();
      renderWorkspace();
      renderSidebarSessions();
    });
  });

  list.querySelectorAll("[data-del-sid]").forEach((btn) => {
    btn.addEventListener("click", async (e) => {
      e.stopPropagation();
      const sid = Number(btn.dataset.delSid);
      await apiJson(`/api/sessions/${sid}`, { method: "DELETE" });
      if (state.activeSession?.id === sid) state.activeSession = null;
      await loadSessions();
      renderWorkspace();
    });
  });
}

function updateModeNav() {
  $$(".mode-item").forEach((el) => el.classList.toggle("active", el.dataset.mode === state.mode));
  const titles = {
    study: "学习模式 · 讲批练闭环",
    solve: "解答模式 · 直接详解",
    bank: "题库模式 · 收藏与高频错题",
    paper: "一键出卷 · 智能组卷与高清打印",
  };
  $("#topbar-title").textContent = titles[state.mode] || titles.study;

  const stepper = $("#study-stepper");
  if (state.mode === "study" && state.activeSession) {
    stepper.classList.remove("hidden");
    const order = ["confirm", "hint", "grade", "practice"];
    const curIdx = Math.max(0, order.indexOf(state.activeSession.stage || "confirm"));
    stepper.querySelectorAll(".step-pill").forEach((pill) => {
      const idx = order.indexOf(pill.dataset.step);
      pill.classList.remove("done", "current");
      if (idx < curIdx) pill.classList.add("done");
      else if (idx === curIdx) pill.classList.add("current");
    });
  } else {
    stepper.classList.add("hidden");
  }
}

/* ==================== Main Workspace Router ==================== */

function renderWorkspace() {
  updateModeNav();
  renderTreeDock();
  const root = $("#workspace-root");
  if (state.mode === "bank") {
    renderBankMode(root);
    return;
  }
  if (state.mode === "paper") {
    renderPaperMode(root);
    return;
  }
  if (!state.activeSession) {
    renderLanding(root);
    return;
  }
  renderActiveSession(root);
}

/* ==================== Landing (New Question Composer) ==================== */

function renderLanding(root) {
  const isStudy = state.mode === "study";
  const samples = state.bank.questions.slice(0, 3);
  const w = state.engine?.weights;
  const dl = state.download;
  const needsMinicpm = w && !w.minicpm?.ready;

  root.innerHTML = `
    <div class="landing-wrap">
      <div class="landing-hero">
        <h1>${isStudy ? "今天想攻克哪道高中数学题？" : "需要快速核对哪道题的规范解答？"}</h1>
        <p>${
          isStudy
            ? "上传题目照片（离线 Xiaomi-OCR-0 识别）或输入题干，先确认公式再按「提示 → 批改 → 巩固」循序攻克。"
            : "解答模式会直接给出符合高考评分标准的完整步骤与答案，并支持一键标错收录到题库。"
        }</p>
      </div>

      ${
        needsMinicpm
          ? `<div class="setup-banner">
              <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;">
                <div>
                  <strong>首次使用引导：下载 MiniCPM5-15B 离线推理引擎（8.56 GiB）</strong>
                  <div class="muted-text">Xiaomi-OCR-0 拍照识题已内置就绪，可先直接使用；下载期间支持魔搭国内直连、跨源断点续传与本地导入。</div>
                </div>
                <div style="display:flex;gap:8px;align-items:center;">
                  <button id="banner-open-dl" class="btn-primary" style="padding:6px 13px;font-size:12.5px;">
                    ${dl?.state === "downloading" ? `查看下载进度 (${dl.progress_pct}%)` : "一键国内极速下载 / 导入"}
                  </button>
                </div>
              </div>
              ${
                dl && (dl.state === "downloading" || dl.state === "probing" || dl.progress_pct > 0)
                  ? `<div class="dl-bar-track"><div id="dl-progress-fill" class="dl-bar-fill" style="width:${dl.progress_pct || 0}%"></div></div>
                     <div id="dl-progress-info" class="muted-text">进度 ${dl.progress_pct || 0}%</div>`
                  : ""
              }
            </div>`
          : ""
      }

      <div class="composer-card">
        <textarea id="landing-textarea" class="composer-textarea" placeholder="输入题目文字，或点击下方「∑ 公式输入 / ✏️ 手写公式」（快捷键 Cmd/Ctrl+M），也可拍照上传题图...">${escapeHtml(state.draftQuestionText)}</textarea>
        <div id="landing-math-preview" class="live-math-preview hidden" style="margin:0 14px 10px;"></div>

        ${
          state.draftQuestionImage
            ? `<div class="composer-img-preview">
                <img src="${state.draftQuestionImage}" alt="已上传题目图" />
                <div style="flex:1">
                  <div style="font-weight:600;font-size:13px;">已附带题目图片</div>
                  <div class="muted-text" id="landing-ocr-msg">可通过 Xiaomi-OCR-0 离线提取文字与 LaTeX 公式</div>
                </div>
                <button class="btn-secondary-sm" id="btn-rerun-ocr">重新 OCR</button>
                <button class="icon-btn" id="btn-clear-img" title="移除图片">✕</button>
              </div>`
            : ""
        }

        <div class="composer-bar">
          <div class="composer-tools">
            <label class="file-chip">
              <span>📷 拍照 / 上传题图</span>
              <input type="file" id="landing-file" accept="image/*" />
            </label>
            <button type="button" id="btn-landing-math" class="math-trigger-chip" title="2D 可视化公式面板 (Cmd/Ctrl+M)">∑ 公式输入</button>
            <button type="button" id="btn-landing-draw" class="math-trigger-chip" title="手写公式画板（本地 Xiaomi-OCR-0）">✏️ 手写公式</button>
            <button type="button" id="btn-landing-import-paper" class="math-trigger-chip" title="批量导入一整张试卷并生成右侧题库目录">📄 整卷导入</button>
          </div>
          <div style="display:flex;gap:8px;align-items:center;">
            <button id="btn-start-session" class="btn-primary">
              ${isStudy ? "进入识题确认 →" : "直接生成完整解答 →"}
            </button>
          </div>
        </div>
      </div>

      <div class="quick-samples">
        <div class="quick-samples-title">或直接挑选一道离线高频母题试炼（本地已预置 ${state.bank.stats.total} 道高中数学题）</div>
        <div class="sample-grid">
          ${samples
            .map(
              (q) => `
            <button class="sample-card" data-sample-qid="${q.id}">
              <span class="sample-card-tag">${escapeHtml(q.chapter)} · 难度 ${"★".repeat(q.difficulty)}</span>
              <div class="sample-card-title">${escapeHtml(q.title)}</div>
              <div class="sample-card-snippet">${escapeHtml(q.content.replace(/\$/g, ""))}</div>
            </button>
          `
            )
            .join("")}
        </div>
      </div>
    </div>
  `;

  const ta = $("#landing-textarea");
  ta.addEventListener("input", () => { state.draftQuestionText = ta.value; });
  bindMathPreview(ta, $("#landing-math-preview"), {
    onChange: (v) => { state.draftQuestionText = v; },
  });
  $("#btn-landing-math")?.addEventListener("click", () => {
    openMathStudio(ta, { initialTab: "visual", onAfterInsert: (v) => { state.draftQuestionText = v; } });
  });
  $("#btn-landing-draw")?.addEventListener("click", () => {
    openMathStudio(ta, { initialTab: "draw", onAfterInsert: (v) => { state.draftQuestionText = v; } });
  });
  $("#btn-landing-import-paper")?.addEventListener("click", openImportPaperModal);
  $("#banner-open-dl")?.addEventListener("click", openSettingsModal);
  syncDownloadWidgets();

  $("#landing-file").addEventListener("change", async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    state.draftQuestionImage = await fileToDataUrl(file);
    renderLanding(root);
    await triggerOcrForLanding();
  });

  $("#btn-rerun-ocr")?.addEventListener("click", triggerOcrForLanding);
  $("#btn-clear-img")?.addEventListener("click", () => {
    state.draftQuestionImage = "";
    renderLanding(root);
  });

  $("#btn-start-session").addEventListener("click", async () => {
    const text = ta.value.trim();
    if (!text) {
      showToast("请先输入题干或上传图片识别");
      return;
    }
    await startNewSession({
      mode: state.mode,
      question_text: text,
      question_image: state.draftQuestionImage,
    });
  });

  root.querySelectorAll("[data-sample-qid]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const qid = Number(btn.dataset.sampleQid);
      const q = state.bank.questions.find((x) => x.id === qid);
      if (!q) return;
      await startNewSession({
        mode: state.mode,
        question_id: q.id,
        title: q.title,
        question_text: q.content,
      });
    });
  });
}

async function triggerOcrForLanding() {
  const msgEl = $("#landing-ocr-msg");
  if (msgEl) msgEl.textContent = "正在调用本地 Xiaomi-OCR-0 识别公式与文字...";
  try {
    const res = await apiJson("/api/ocr", {
      method: "POST",
      body: JSON.stringify({ image_data: state.draftQuestionImage }),
    });
    state.draftQuestionText = res.text || "";
    const ta = $("#landing-textarea");
    if (ta) {
      ta.value = state.draftQuestionText;
      ta.dispatchEvent(new Event("input", { bubbles: true }));
    }
    if (msgEl) msgEl.textContent = `识别完成（${res.elapsed_sec}s · ${res.engine}），请检查公式无误后继续。`;
    showToast("Xiaomi-OCR-0 识题完成！");
  } catch (err) {
    if (msgEl) msgEl.textContent = `OCR 提示：${err.message}`;
    showToast(err.message, 4000);
  }
}

async function startNewSession({ mode, question_text, title = "", question_id = null, question_image = "" }) {
  const data = await apiJson("/api/sessions", {
    method: "POST",
    body: JSON.stringify({ mode, question_text, title, question_id, question_image }),
  });
  state.activeSession = data.session;
  state.mode = mode;
  state.wbTab = "question";
  state.editingQuestion = false;
  state.draftQuestionText = "";
  state.draftQuestionImage = "";
  state.draftWorkText = "";
  state.draftWorkImage = "";
  state.practiceMatches = [];
  await loadSessions();
  renderWorkspace();

  if (mode === "solve") {
    await triggerDirectSolve(false);
  }
}

/* ==================== Active Study / Solve Split-Screen View ==================== */

function renderActiveSession(root) {
  const s = state.activeSession;
  const isStudy = state.mode === "study";

  root.innerHTML = `
    <div class="split-view">
      <!-- Left/Center: Claude Socratic / Solution Stream -->
      <section class="chat-pane">
        <div id="chat-scroll" class="chat-scroll">
          ${renderChatMessages(s)}
        </div>

        <div class="chat-controls">
          ${
            isStudy
              ? `<div class="hint-bar">
                  <div class="hint-buttons">
                    <button class="hint-chip ${s.hint_level >= 1 ? "unlocked" : ""}" data-hint-lvl="1" ${state.streaming ? "disabled" : ""}>L1 破题方向</button>
                    <button class="hint-chip ${s.hint_level >= 2 ? "unlocked" : ""}" data-hint-lvl="2" ${state.streaming ? "disabled" : ""}>L2 关键切入点</button>
                    <button class="hint-chip ${s.hint_level >= 3 ? "unlocked" : ""}" data-hint-lvl="3" ${state.streaming ? "disabled" : ""}>L3 半步拆解</button>
                  </div>
                  <button class="btn-ghost" id="btn-escalate-solve" ${state.streaming ? "disabled" : ""} style="font-size:12px;">
                    实在卡壳？转入解答模式（自动入错题）
                  </button>
                </div>`
              : `<div class="hint-bar">
                  <span class="muted-text">解答模式 · 完整过程仅供核对与复盘</span>
                  <div style="display:flex;gap:6px;">
                    <button class="btn-secondary-sm" id="btn-save-collection">📁 加入合集</button>
                    <button class="btn-secondary-sm" id="btn-save-mistake">标为错题入库</button>
                    <button class="btn-secondary-sm" id="btn-save-star">收藏原题</button>
                  </div>
                </div>`
          }

          <div id="chat-math-preview" class="live-math-preview hidden" style="margin:0 0 8px;"></div>
          <div class="chat-input-row">
            <button type="button" id="btn-chat-math" class="math-trigger-chip" style="padding:5px 8px;flex-shrink:0;" title="可视化符号输入 (Cmd/Ctrl+M)">∑</button>
            <button type="button" id="btn-chat-draw" class="math-trigger-chip" style="padding:5px 8px;flex-shrink:0;" title="手写公式识别">✏️</button>
            <textarea id="chat-followup" rows="1" placeholder="${
              isStudy ? "有疑问可以直接追问导师（点左侧 ∑ 或 Cmd/Ctrl+M 可输入公式）..." : "对解答哪一步不理解？继续追问..."
            }"></textarea>
            ${
              state.streaming
                ? `<button id="btn-abort-stream" class="btn-secondary-sm" style="color:var(--red);border-color:rgba(193,67,58,0.35);">■ 停止生成</button>`
                : `<button id="btn-send-followup" class="btn-primary">发送</button>`
            }
          </div>
        </div>
      </section>

      <!-- Right: Claude Artifacts Sticky Workbench -->
      <aside class="workbench-pane">
        <div class="workbench-tabs">
          <button class="wb-tab ${state.wbTab === "question" ? "active" : ""}" data-wb-tab="question">① 原题确认</button>
          ${isStudy ? `<button class="wb-tab ${state.wbTab === "work" ? "active" : ""}" data-wb-tab="work">② 我的作答（批）</button>` : ""}
          ${isStudy ? `<button class="wb-tab ${state.wbTab === "practice" ? "active" : ""}" data-wb-tab="practice">③ 巩固练习（练）</button>` : ""}
        </div>
        <div class="workbench-body" id="workbench-body">
          ${renderWorkbenchBody(s, isStudy)}
        </div>
      </aside>
    </div>
  `;

  bindActiveSessionEvents(root);
  const sc = $("#chat-scroll");
  if (sc) sc.scrollTop = sc.scrollHeight;
}

function renderChatMessages(s) {
  const msgs = [...(s.messages || [])];
  if (!msgs.length && !state.streamingMsg) {
    return `
      <div class="chat-msg">
        <div class="assistant-block">
          <div class="assistant-head">
            <span class="assistant-avatar">Σ</span>
            <span>AI4Edu 高中数学导师</span>
          </div>
          <div class="assistant-content md-body">
            <p>题目已载入右侧 <strong>① 原题确认</strong> 工作台。</p>
            <p>请先快速核对题干与公式是否准确（若有 OCR 识错的符号可直接点「修改题干」微调）。确认无误后：</p>
            <ul>
              <li>需要启发：点击下方 <strong>L1 破题方向</strong> 逐步解锁提示（绝不直接剧透答案）；</li>
              <li>已有思路：直接切到右侧 <strong>② 我的作答</strong> 上传手写草稿或输入步骤，我会帮你逐行批改！</li>
            </ul>
          </div>
        </div>
      </div>
    `;
  }

  let html = msgs
    .map((m) => {
      if (m.role === "user") {
        return `<div class="chat-msg user"><div class="user-bubble">${renderMarkdownMath(m.content)}</div></div>`;
      }
      const hasContent = Boolean((m.content || "").trim());
      const reasoningHtml = m.reasoning
        ? `<details class="reasoning-box" ${hasContent ? "" : "open"}><summary>查看思考推理过程</summary><div style="margin-top:6px;white-space:pre-wrap;">${escapeHtml(m.reasoning)}</div></details>`
        : "";
      const bodyHtml = hasContent
        ? renderMarkdownMath(m.content)
        : `<div class="muted-text" style="padding:6px 0;">（本次思考阶段已达 token 上限，正文未及输出，可再次点击按钮重试或在右上角设置中切换思考深度）</div>`;
      const provCls = m.provider === "local" ? "local" : m.provider === "cloud" ? "cloud" : m.provider === "demo" ? "demo" : "";
      const srcBadge = m.model_label
        ? `<span class="source-badge ${provCls}">${escapeHtml(m.model_label)}</span>`
        : "";
      const truncBanner = m.truncated
        ? `<div class="muted-text" style="margin-top:8px;padding:7px 10px;border-radius:8px;background:var(--amber-soft);color:var(--amber);display:flex;align-items:center;justify-content:space-between;gap:8px;">
            <span>本次解答达到长度上限被截断</span>
            <button class="btn-secondary-sm" data-continue-gen="1">继续接着写 →</button>
          </div>`
        : "";
      return `
        <div class="chat-msg">
          <div class="assistant-block">
            <div class="assistant-head">
              <span class="assistant-avatar">Σ</span>
              <span>AI4Edu 导师</span>
              ${srcBadge}
            </div>
            ${reasoningHtml}
            <div class="assistant-content">${bodyHtml}${truncBanner}</div>
          </div>
        </div>
      `;
    })
    .join("");

  if (state.streamingMsg) {
    const r = state.streamingMsg.reasoning
      ? `<details class="reasoning-box" open><summary>正在推理思考...</summary><div style="margin-top:6px;white-space:pre-wrap;">${escapeHtml(state.streamingMsg.reasoning)}</div></details>`
      : "";
    html += `
      <div class="chat-msg">
        <div class="assistant-block">
          <div class="assistant-head">
            <span class="assistant-avatar">Σ</span>
            <span>AI4Edu 导师 · ${escapeHtml(state.streamingMsg.meta || "生成中...")}</span>
          </div>
          ${r}
          <div class="assistant-content">${renderMarkdownMath(state.streamingMsg.content || "...")}</div>
        </div>
      </div>
    `;
  }
  return html;
}

function renderWorkbenchBody(s, isStudy) {
  if (state.wbTab === "question") {
    return `
      <div class="wb-card">
        <div class="wb-card-head">
          <span>原题题干（支持微调 OCR 识别误差）</span>
          <button class="btn-ghost" id="btn-toggle-edit-q" style="padding:3px 8px;font-size:12px;">
            ${state.editingQuestion ? "取消" : "✎ 修改题干"}
          </button>
        </div>
        ${s.question_image ? `<img class="wb-img" src="${s.question_image}" alt="原题图片" />` : ""}
        ${
          state.editingQuestion
            ? `<div style="display:flex;gap:6px;margin-bottom:7px;flex-wrap:wrap;">
                 <button type="button" id="btn-editq-math" class="math-trigger-chip">∑ 插入/编辑公式</button>
                 <button type="button" id="btn-editq-draw" class="math-trigger-chip">✏️ 手写替换</button>
                 <span class="muted-text" style="align-self:center;">点击下方预览中的任意公式即可直接可视化修改</span>
               </div>
               <textarea id="wb-edit-q-ta" class="wb-textarea">${escapeHtml(s.question_text)}</textarea>
               <div id="wb-edit-q-preview" class="live-math-preview hidden"></div>
               <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:10px;">
                 <button id="btn-save-q-text" class="btn-primary">保存修改</button>
               </div>`
            : `<div>${renderMarkdownMath(s.question_text)}</div>`
        }
      </div>

      ${
        isStudy
          ? (() => {
              const lvl = Number(s.hint_level || 0);
              if (lvl >= 3) {
                return `<div class="wb-card" style="display:flex;flex-direction:column;gap:10px;">
                  <div class="wb-card-head" style="margin:0;"><span>下一步操作（已完成三级提示）</span></div>
                  <div style="display:flex;gap:8px;flex-wrap:wrap;">
                    <button class="btn-primary" id="wb-btn-goto-work">去提交我的作答批改 →</button>
                    <button class="btn-secondary" id="wb-btn-escalate-solve" ${state.streaming ? "disabled" : ""}>实在卡壳，转入解答模式</button>
                  </div>
                </div>`;
              }
              const nextLvl = lvl + 1;
              const nextLabels = {
                1: "确认题干，获取 L1 提示",
                2: "尚无思路，尝试 L2 关键切入",
                3: "仍需帮助，尝试 L3 半步拆解",
              };
              const workLabel = lvl === 0 ? "我已会做，直接交作答批改 →" : "已有思路，去交作答批改 →";
              return `<div class="wb-card" style="display:flex;flex-direction:column;gap:10px;">
                <div class="wb-card-head" style="margin:0;"><span>下一步操作</span></div>
                <div style="display:flex;gap:8px;flex-wrap:wrap;">
                  <button class="btn-primary" id="wb-btn-next-hint" data-next-lvl="${nextLvl}" ${state.streaming ? "disabled" : ""}>${nextLabels[nextLvl]}</button>
                  <button class="btn-secondary" id="wb-btn-goto-work">${workLabel}</button>
                </div>
              </div>`;
            })()
          : ""
      }
    `;
  }

  if (state.wbTab === "work") {
    const gr = s.grade_result && s.grade_result.verdict ? s.grade_result : null;
    const vMap = { correct: "完全正确", partial: "部分正确", wrong: "仍需订正" };
    return `
      <div class="wb-card">
        <div class="wb-card-head">
          <span>上传手写草稿照片或输入解题步骤</span>
          <label class="file-chip" style="padding:3px 9px;font-size:12px;">
            <span>📷 拍手写稿（OCR）</span>
            <input type="file" id="wb-work-file" accept="image/*" />
          </label>
        </div>
        ${state.draftWorkImage ? `<img class="wb-img" src="${state.draftWorkImage}" alt="手写作答" />` : ""}
        <div style="display:flex;gap:6px;margin-bottom:7px;flex-wrap:wrap;">
          <button type="button" id="btn-work-math" class="math-trigger-chip">∑ 公式输入</button>
          <button type="button" id="btn-work-draw" class="math-trigger-chip">✏️ 手写画板</button>
        </div>
        <textarea id="wb-work-ta" class="wb-textarea" placeholder="在此写下你的解题关键步骤与结论（支持上方「∑ 公式输入 / ✏️ 手写画板」或拍照识别）...">${escapeHtml(state.draftWorkText)}</textarea>
        <div id="wb-work-preview" class="live-math-preview hidden"></div>
        <div style="display:flex;justify-content:space-between;align-items:center;margin-top:10px;">
          <span class="muted-text" id="wb-work-ocr-msg">由 MiniCPM5 直接推理诊断（支持一题多解）</span>
          <button id="btn-submit-grade" class="btn-primary" ${state.streaming ? "disabled" : ""}>提交批改</button>
        </div>
      </div>

      ${
        gr
          ? `<div class="verdict-card ${gr.verdict}">
              <div class="verdict-top">
                <span>批改结论：${vMap[gr.verdict] || gr.verdict}</span>
                <span>${gr.score ?? "--"} / 100 分</span>
              </div>
              <div style="font-size:13px;">${escapeHtml(gr.summary || "")}</div>
              ${
                gr.error_tags?.length
                  ? `<div class="tag-row">${gr.error_tags.map((t) => `<span class="tag err">${escapeHtml(t)}</span>`).join("")}</div>`
                  : ""
              }
              <div style="margin-top:12px;">
                <button id="btn-goto-practice" class="btn-subtle-accent">进入第 4 步：匹配同类巩固题 →</button>
              </div>
            </div>`
          : ""
      }
    `;
  }

  // Practice Tab (Step 4)
  const vl = state.variantLive;
  return `
    <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">
      <div class="muted-text">优先从本地离线题库匹配最相似高考母题</div>
      <div style="display:flex;gap:6px;">
        <button id="btn-refresh-practice" class="btn-secondary-sm" ${state.variantStreaming ? "disabled" : ""}>重新检索题库</button>
        <button id="btn-gen-variant" class="btn-subtle-accent" style="padding:5px 10px;font-size:12px;" ${state.variantStreaming ? "disabled" : ""}>
          ${state.variantStreaming ? `⏳ 正在命题 (${vl?.elapsedSec ?? 0}s)...` : "✦ 让 MiniCPM5 出变式题"}
        </button>
      </div>
    </div>

    ${
      state.variantStreaming && vl
        ? `<div class="variant-live-card" id="variant-live-card">
            <div class="variant-live-head">
              <span><span class="variant-live-dot"></span><span id="variant-live-stage">${escapeHtml(vl.stage)}</span></span>
              <span id="variant-live-timer" style="font-family:var(--font-mono);font-size:12px;">${vl.elapsedSec}s</span>
            </div>
            <div class="muted-text" id="variant-live-meta">${escapeHtml(vl.meta || "MiniCPM5 正在构思同类变式并内部验算...")}</div>
            <details class="reasoning-box" open style="background:rgba(255,255,255,0.65);">
              <summary>查看实时命题与验算思考</summary>
              <div id="variant-live-reasoning" class="variant-live-preview" style="margin-top:6px;">${escapeHtml(vl.reasoning || "正在启动推理...")}</div>
            </details>
          </div>`
        : ""
    }

    ${
      state.practiceMatches.length
        ? state.practiceMatches
            .map(
              (m) => `
          <div class="practice-item" ${m._justGenerated ? 'style="border-color:rgba(217,119,87,0.45);background:#FFFDF9;"' : ""}>
            <div class="practice-item-head">
              <strong>${escapeHtml(m.title)}</strong>
              <span class="tag kp">${m._justGenerated ? "✦ 刚生成 · 已入库" : m.similarity ? `相似度 ${Math.round(m.similarity * 100)}%` : escapeHtml(m.source || "变式题")}</span>
            </div>
            <div>${renderMarkdownMath(m.content)}</div>
            <div class="tag-row">
              <span class="tag">${escapeHtml(m.chapter)}</span>
              ${(m.knowledge_points || []).map((k) => `<span class="tag">${escapeHtml(k)}</span>`).join("")}
            </div>
            <div style="display:flex;justify-content:flex-end;margin-top:4px;">
              <button class="btn-primary" data-start-practice-id="${m.id}" style="padding:6px 12px;font-size:12.5px;">开始练这道同类题 →</button>
            </div>
          </div>
        `
            )
            .join("")
        : `<div class="wb-card"><p class="muted-text" style="margin:0;">点击上方「重新检索题库」即可从本地题库召回最相似的巩固练习题。</p></div>`
    }
  `;
}

function bindActiveSessionEvents(root) {
  // Tabs
  root.querySelectorAll("[data-wb-tab]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      state.wbTab = btn.dataset.wbTab;
      if (state.wbTab === "practice" && !state.practiceMatches.length) {
        await fetchPracticeMatches(false);
      }
      renderWorkspace();
    });
  });

  // Hint buttons
  root.querySelectorAll("[data-hint-lvl]").forEach((btn) => {
    btn.addEventListener("click", () => triggerHint(Number(btn.dataset.hintLvl)));
  });

  $("#wb-btn-next-hint")?.addEventListener("click", (e) => {
    const nextLvl = Number(e.currentTarget.dataset.nextLvl || 1);
    triggerHint(nextLvl);
  });
  $("#wb-btn-escalate-solve")?.addEventListener("click", () => triggerDirectSolve(true));
  $("#wb-btn-goto-work")?.addEventListener("click", () => {
    state.wbTab = "work";
    renderWorkspace();
  });

  // Edit OCR question text
  $("#btn-toggle-edit-q")?.addEventListener("click", () => {
    state.editingQuestion = !state.editingQuestion;
    renderWorkspace();
  });

  const editQTa = $("#wb-edit-q-ta");
  if (editQTa) {
    bindMathPreview(editQTa, $("#wb-edit-q-preview"));
    $("#btn-editq-math")?.addEventListener("click", () => openMathStudio(editQTa, { initialTab: "visual" }));
    $("#btn-editq-draw")?.addEventListener("click", () => openMathStudio(editQTa, { initialTab: "draw" }));
  }

  $("#btn-save-q-text")?.addEventListener("click", async () => {
    const newText = $("#wb-edit-q-ta").value.trim();
    if (!newText) return;
    const res = await apiJson(`/api/sessions/${state.activeSession.id}`, {
      method: "PATCH",
      body: JSON.stringify({ question_text: newText }),
    });
    state.activeSession = res.session;
    state.editingQuestion = false;
    showToast("已更新题干内容");
    renderWorkspace();
  });

  // Chat follow-up visual math input & live preview
  const chatInput = $("#chat-followup");
  if (chatInput) {
    bindMathPreview(chatInput, $("#chat-math-preview"));
    $("#btn-chat-math")?.addEventListener("click", () => openMathStudio(chatInput, { initialTab: "visual" }));
    $("#btn-chat-draw")?.addEventListener("click", () => openMathStudio(chatInput, { initialTab: "draw" }));
  }

  // Work submission & handwritten OCR
  const workTa = $("#wb-work-ta");
  if (workTa) {
    workTa.addEventListener("input", () => { state.draftWorkText = workTa.value; });
    bindMathPreview(workTa, $("#wb-work-preview"), {
      onChange: (v) => { state.draftWorkText = v; },
    });
    $("#btn-work-math")?.addEventListener("click", () => {
      openMathStudio(workTa, { initialTab: "visual", onAfterInsert: (v) => { state.draftWorkText = v; } });
    });
    $("#btn-work-draw")?.addEventListener("click", () => {
      openMathStudio(workTa, { initialTab: "draw", onAfterInsert: (v) => { state.draftWorkText = v; } });
    });
  }

  $("#wb-work-file")?.addEventListener("change", async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    state.draftWorkImage = await fileToDataUrl(file);
    renderWorkspace();
    const statusEl = $("#wb-work-ocr-msg");
    if (statusEl) statusEl.textContent = "正在调用 Xiaomi-OCR-0 识别手写解题步骤...";
    try {
      const res = await apiJson("/api/ocr", {
        method: "POST",
        body: JSON.stringify({ image_data: state.draftWorkImage }),
      });
      state.draftWorkText = res.text || "";
      const ta = $("#wb-work-ta");
      if (ta) {
        ta.value = state.draftWorkText;
        ta.dispatchEvent(new Event("input", { bubbles: true }));
      }
      if (statusEl) statusEl.textContent = `手写识别完成（${res.elapsed_sec}s），可微调后提交批改`;
      showToast("手写作答识别完成！");
    } catch (err) {
      if (statusEl) statusEl.textContent = `OCR 提示：${err.message}`;
      showToast(err.message, 4000);
    }
  });

  $("#btn-submit-grade")?.addEventListener("click", triggerGrade);
  $("#btn-goto-practice")?.addEventListener("click", async () => {
    state.wbTab = "practice";
    await fetchPracticeMatches(false);
    renderWorkspace();
  });

  // Practice actions
  $("#btn-refresh-practice")?.addEventListener("click", async () => {
    await fetchPracticeMatches(false);
    renderWorkspace();
  });
  $("#btn-gen-variant")?.addEventListener("click", () => {
    if (!state.variantStreaming) triggerVariantStream();
  });
  root.querySelectorAll("[data-start-practice-id]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const qid = Number(btn.dataset.startPracticeId);
      const q = state.practiceMatches.find((x) => x.id === qid) || (await apiJson(`/api/bank/questions/${qid}`)).question;
      await startNewSession({ mode: "study", question_id: q.id, title: q.title, question_text: q.content });
    });
  });

  // Escalate from study -> solve
  $("#btn-escalate-solve")?.addEventListener("click", () => triggerDirectSolve(true));

  // Solve mode save to bank buttons
  $("#btn-save-collection")?.addEventListener("click", async () => {
    const qid = await ensureSessionQuestionInBank();
    if (qid) openAssignCollectionsModal(qid);
  });
  $("#btn-save-mistake")?.addEventListener("click", () => saveCurrentSessionToBank({ isMistake: true }));
  $("#btn-save-star")?.addEventListener("click", () => saveCurrentSessionToBank({ isStarred: true }));

  // Chat follow-up + Stop button + Continue truncated answer
  $("#btn-abort-stream")?.addEventListener("click", () => {
    if (state.streamAbort) {
      state.streamAbort.abort();
      showToast("已停止生成");
    }
  });
  root.querySelectorAll("[data-continue-gen]").forEach((btn) => {
    btn.addEventListener("click", () => {
      if (!state.streaming) triggerFollowupChat("请紧接着上一条被截断的地方，直接把剩下的证明/解答步骤和最终答案补全。");
    });
  });

  const input = $("#chat-followup");
  const sendBtn = $("#btn-send-followup");
  const send = () => {
    const text = input.value.trim();
    if (!text || state.streaming) return;
    input.value = "";
    triggerFollowupChat(text);
  };
  sendBtn?.addEventListener("click", send);
  input?.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      send();
    }
  });
}

async function runStreamIntoSession(path, body, afterDone) {
  state.streaming = true;
  state.streamAbort = new AbortController();
  state.streamingMsg = { reasoning: "", content: "", meta: "连接引擎中..." };
  renderWorkspace();

  try {
    await apiStream(path, body, {
      signal: state.streamAbort.signal,
      onMeta: (m) => {
        state.streamingMsg.meta = m.model_label || m.model || m.provider;
        renderChatStreamOnly();
      },
      onReasoning: (t) => {
        state.streamingMsg.reasoning += t;
        renderChatStreamOnly();
      },
      onContent: (t) => {
        state.streamingMsg.content += t;
        renderChatStreamOnly();
      },
      onError: (errMsg) => {
        showToast(errMsg, 5500);
      },
      onDone: (payload) => {
        if (payload.session) state.activeSession = payload.session;
        if (payload.engine) {
          state.engine = payload.engine;
          renderTopbarEngine();
        }
        if (!payload.aborted && afterDone) afterDone(payload);
      },
    });
  } catch (err) {
    if (err.name !== "AbortError") {
      showToast(err.message, 4000);
    }
  } finally {
    state.streaming = false;
    state.streamAbort = null;
    state.streamingMsg = null;
    await loadSessions();
    await loadBank();
    renderWorkspace();
  }
}

function renderChatStreamOnly() {
  const sc = $("#chat-scroll");
  if (!sc || !state.activeSession) return;
  sc.innerHTML = renderChatMessages(state.activeSession);
  sc.scrollTop = sc.scrollHeight;
}

async function triggerHint(level) {
  await runStreamIntoSession("/api/study/hint", {
    session_id: state.activeSession.id,
    level,
    question_text: state.activeSession.question_text,
  });
}

async function triggerFollowupChat(message) {
  await runStreamIntoSession("/api/study/chat", {
    session_id: state.activeSession.id,
    message,
  });
}

async function triggerGrade() {
  const work = (state.draftWorkText || "").trim();
  if (!work) {
    showToast("请先输入或拍照识别你的解题步骤");
    return;
  }
  await runStreamIntoSession(
    "/api/study/grade",
    {
      session_id: state.activeSession.id,
      student_work: work,
      student_work_image: state.draftWorkImage,
    },
    (payload) => {
      if (payload.grade) {
        showToast(`批改完成：${payload.grade.score} 分`);
      }
    }
  );
}

async function triggerDirectSolve(escalateFromStudy) {
  state.mode = "solve";
  await runStreamIntoSession("/api/solve", {
    session_id: state.activeSession.id,
    question_text: state.activeSession.question_text,
    escalate_from_study: escalateFromStudy,
  });
  if (escalateFromStudy) showToast("已转入解答模式，并自动将本题收录至高频错题本");
}

async function triggerVariantStream() {
  if (!state.activeSession || state.variantStreaming) return;
  state.variantStreaming = true;
  const startedAt = Date.now();
  state.variantLive = {
    stage: "正在构思同类变式并验算...",
    meta: "连接本地推理引擎中...",
    reasoning: "",
    contentLen: 0,
    startedAt,
    elapsedSec: 0,
  };
  renderWorkspace();

  const timer = setInterval(() => {
    if (!state.variantLive) return;
    state.variantLive.elapsedSec = Math.floor((Date.now() - startedAt) / 1000);
    const tEl = $("#variant-live-timer");
    if (tEl) tEl.textContent = `${state.variantLive.elapsedSec}s`;
    const btn = $("#btn-gen-variant");
    if (btn) btn.textContent = `⏳ 正在命题 (${state.variantLive.elapsedSec}s)...`;
  }, 500);

  const syncLiveDom = () => {
    if (!state.variantLive) return;
    const stEl = $("#variant-live-stage");
    const mEl = $("#variant-live-meta");
    const rEl = $("#variant-live-reasoning");
    if (stEl) stEl.textContent = state.variantLive.stage;
    if (mEl) mEl.textContent = state.variantLive.meta;
    if (rEl) {
      rEl.textContent = state.variantLive.reasoning || "正在启动推理...";
      rEl.scrollTop = rEl.scrollHeight;
    }
  };

  try {
    await apiStream(
      "/api/study/variant",
      { session_id: state.activeSession.id },
      {
        onMeta: (m) => {
          state.variantLive.meta = `${m.model_label || m.model || m.provider} · 正在构思同类题并校验数值合理性`;
          syncLiveDom();
        },
        onReasoning: (t) => {
          state.variantLive.reasoning += t;
          state.variantLive.stage = "正在构思变式题与内部验算...";
          syncLiveDom();
        },
        onContent: (t) => {
          state.variantLive.contentLen += t.length;
          state.variantLive.stage = `正在生成规范题干与解析（已输出 ${state.variantLive.contentLen} 字）...`;
          syncLiveDom();
        },
        onError: (errMsg) => {
          showToast(errMsg, 5000);
        },
        onDone: (payload) => {
          if (payload.engine) {
            state.engine = payload.engine;
            renderTopbarEngine();
          }
          if (payload.session) state.activeSession = payload.session;
          if (payload.question) {
            const q = { ...payload.question, _justGenerated: true };
            state.practiceMatches = [q, ...state.practiceMatches.filter((x) => x.id !== q.id)];
            showToast(`已生成同类变式题「${q.title}」并自动存入题库！`, 3800);
          }
        },
      }
    );
  } catch (err) {
    showToast(err.message, 4500);
  } finally {
    clearInterval(timer);
    state.variantStreaming = false;
    state.variantLive = null;
    await loadBank();
    renderWorkspace();
  }
}

async function fetchPracticeMatches(generateVariant) {
  try {
    const res = await apiJson("/api/study/practice", {
      method: "POST",
      body: JSON.stringify({
        session_id: state.activeSession.id,
        generate_variant: generateVariant,
      }),
    });
    state.activeSession = res.session;
    state.practiceMatches = res.matches || [];
    if (generateVariant && res.variant) {
      showToast(res.variant.ok ? "AI 变式题生成并已存入本地题库！" : res.variant.error, 4000);
    }
  } catch (err) {
    showToast(err.message, 3500);
  }
}

async function ensureSessionQuestionInBank() {
  const s = state.activeSession;
  if (!s) return null;
  if (s.question_id) return s.question_id;
  const created = await apiJson("/api/bank/questions", {
    method: "POST",
    body: JSON.stringify({
      title: s.title,
      content: s.question_text,
      source: "学习/解答收录",
    }),
  });
  await apiJson(`/api/sessions/${s.id}`, {
    method: "PATCH",
    body: JSON.stringify({ question_id: created.question.id }),
  });
  state.activeSession.question_id = created.question.id;
  await loadBank();
  return created.question.id;
}

async function saveCurrentSessionToBank({ isStarred = false, isMistake = false }) {
  const s = state.activeSession;
  if (!s) return;
  if (s.question_id) {
    const patch = {};
    if (isStarred) patch.is_starred = true;
    if (isMistake) {
      const existing = (await apiJson(`/api/bank/questions/${s.question_id}`)).question;
      patch.mistake_count = (existing.mistake_count || 0) + 1;
      patch.mastery = "wrong";
    }
    await apiJson(`/api/bank/questions/${s.question_id}`, { method: "PATCH", body: JSON.stringify(patch) });
  } else {
    const created = await apiJson("/api/bank/questions", {
      method: "POST",
      body: JSON.stringify({
        title: s.title,
        content: s.question_text,
        is_starred: isStarred,
        mistake_count: isMistake ? 1 : 0,
        mastery: isMistake ? "wrong" : "todo",
        error_tags: isMistake ? ["待复盘"] : [],
      }),
    });
    await apiJson(`/api/sessions/${s.id}`, {
      method: "PATCH",
      body: JSON.stringify({ question_id: created.question.id }),
    });
    state.activeSession.question_id = created.question.id;
  }
  await loadBank();
  showToast(isMistake ? "已标为错题收录到题库" : "已收藏到本地题库");
}

/* ==================== Question Bank Mode ==================== */

function renderBankMode(root) {
  const b = state.bank;
  const selectedCount = b.selectedIds.size;
  root.innerHTML = `
    <div class="bank-wrap">
      <div class="bank-header">
        <div>
          <h2>离线高中数学题库与错题本</h2>
          <div class="bank-stats">
            <span class="stat-chip">总题量<strong>${b.stats.total}</strong></span>
            <span class="stat-chip">我的收藏<strong>${b.stats.starred}</strong></span>
            <span class="stat-chip">高频错题<strong style="color:var(--red)">${b.stats.mistakes}</strong></span>
            <span class="stat-chip">已掌握<strong style="color:var(--green)">${b.stats.mastered}</strong></span>
          </div>
        </div>
        <div class="bank-header-actions">
          <button id="btn-open-import-paper" class="btn-secondary-sm" title="整卷导入（支持多图 OCR / Word .docx / 粘贴文本智能拆题）">📄 整卷导入</button>
          <button id="btn-bank-to-paper" class="btn-secondary-sm" title="将当前筛选出的题目直接排版出卷">⎙ 当前筛选一键出卷 (${b.questions.length})</button>
          <button id="btn-open-add-q" class="btn-primary">+ 录入 / 拍照导入新题</button>
        </div>
      </div>

      ${
        selectedCount > 0
          ? `<div class="bank-select-bar">
              <div><strong>已勾选 ${selectedCount} 道题</strong> · 可直接送入「一键出卷」排版打印或导出 PDF</div>
              <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">
                <button id="btn-select-all-bank" class="btn-secondary-sm">全选当前 (${b.questions.length})</button>
                <button id="btn-clear-bank-select" class="btn-ghost" style="font-size:12px;">清空勾选</button>
                <button id="btn-selected-to-paper" class="btn-primary" style="padding:6px 13px;font-size:12.5px;">⎙ 勾选题目一键出卷 →</button>
              </div>
            </div>`
          : ""
      }

      <div class="bank-toolbar">
        <div class="filter-tabs">
          <button class="filter-tab ${b.filter === "all" ? "active" : ""}" data-bfilter="all">全部题目</button>
          <button class="filter-tab ${b.filter === "starred" ? "active" : ""}" data-bfilter="starred">★ 我的收藏</button>
          <button class="filter-tab ${b.filter === "mistakes" ? "active" : ""}" data-bfilter="mistakes">高频错题</button>
          <button class="filter-tab ${b.filter === "mastered" ? "active" : ""}" data-bfilter="mastered">已掌握</button>
        </div>
        <input id="bank-search" class="search-input" type="search" value="${escapeHtml(b.query)}" placeholder="搜索题干、考点或章节..." />
      </div>

      <div class="collection-bar">
        <span class="collection-bar-label">题库合集</span>
        <button class="collection-pill ${!b.collectionId ? "active" : ""}" data-bcol="">全部合集</button>
        ${(b.collections || [])
          .map(
            (c) => `
          <span class="collection-pill ${b.collectionId === c.id ? "active" : ""}" data-bcol="${c.id}" title="${escapeHtml(c.description || c.name)}">
            <span class="col-dot" style="background:${escapeHtml(c.color || "#D97757")}"></span>
            <span>${escapeHtml(c.name)}</span>
            <span class="col-count">${c.question_count ?? 0}</span>
            ${!c.is_system ? `<button class="col-del-btn" data-del-col="${c.id}" title="删除自定义合集">✕</button>` : ""}
          </span>
        `
          )
          .join("")}
        <button id="btn-open-add-col" class="collection-add-btn">+ 新建自定义合集</button>
      </div>

      <div class="chapter-pills">
        <button class="chapter-pill ${!b.chapter ? "active" : ""}" data-bchap="">全部章节</button>
        ${b.chapters
          .map((ch) => `<button class="chapter-pill ${b.chapter === ch ? "active" : ""}" data-bchap="${escapeHtml(ch)}">${escapeHtml(ch)}</button>`)
          .join("")}
      </div>

      <div class="bank-grid">
        ${
          b.questions.length
            ? b.questions
                .map((q) => {
                  const openSol = b.expandedSolutions.has(q.id);
                  const isSelected = b.selectedIds.has(q.id);
                  return `
                <article class="q-card ${isSelected ? "selected" : ""}">
                  <div class="q-card-top">
                    <div class="q-card-top-left">
                      <input type="checkbox" class="q-select-check" data-select-qid="${q.id}" ${isSelected ? "checked" : ""} title="勾选加入试卷" />
                      <div>
                        <div class="q-card-title">${escapeHtml(q.title)}</div>
                        <div class="muted-text">${escapeHtml(q.chapter)} · ${"★".repeat(q.difficulty)} · ${escapeHtml(q.source)}</div>
                      </div>
                    </div>
                    <button class="star-btn ${q.is_starred ? "starred" : ""}" data-star-id="${q.id}" title="收藏/取消收藏">${q.is_starred ? "★" : "☆"}</button>
                  </div>

                  <div class="q-card-body">${renderMarkdownMath(q.content)}</div>

                  <div class="tag-row">
                    ${(q.collections || [])
                      .map(
                        (c) =>
                          `<span class="tag col-tag"><span class="col-dot" style="background:${escapeHtml(c.color || "#D97757")}"></span>${escapeHtml(c.name)}</span>`
                      )
                      .join("")}
                    ${q.mistake_count > 0 ? `<span class="tag err">错 ${q.mistake_count} 次</span>` : ""}
                    ${(q.error_tags || []).map((t) => `<span class="tag err">${escapeHtml(t)}</span>`).join("")}
                    ${(q.knowledge_points || []).map((k) => `<span class="tag">${escapeHtml(k)}</span>`).join("")}
                  </div>

                  ${
                    openSol
                      ? `<div class="wb-card" style="padding:10px 12px;font-size:13px;">
                          <div><strong>参考答案：</strong>${renderMarkdownMath(q.answer || "无")}</div>
                          ${q.solution ? `<div style="margin-top:6px;">${renderMarkdownMath(q.solution)}</div>` : ""}
                        </div>`
                      : ""
                  }

                  <div class="q-card-actions">
                    <div style="display:flex;gap:4px;align-items:center;">
                      <button class="btn-ghost" data-toggle-sol="${q.id}" style="font-size:12px;">${openSol ? "收起解析" : "查看解析"}</button>
                      <button class="btn-ghost" data-assign-col="${q.id}" style="font-size:12px;">📁 合集</button>
                    </div>
                    <div style="display:flex;gap:6px;">
                      <button class="btn-secondary-sm" data-bank-solve="${q.id}">直接解答</button>
                      <button class="btn-primary" data-bank-study="${q.id}" style="padding:5px 11px;font-size:12.5px;">进入学习模式</button>
                    </div>
                  </div>
                </article>
              `;
                })
                .join("")
            : `<div class="wb-card">当前筛选条件下暂无题目。</div>`
        }
      </div>
    </div>
  `;

  $("#btn-open-add-q").addEventListener("click", () => {
    renderAddQuestionCollectionChecks();
    $("#modal-add-question").classList.remove("hidden");
  });

  $("#btn-open-import-paper")?.addEventListener("click", openImportPaperModal);

  $("#btn-bank-to-paper")?.addEventListener("click", () => {
    if (!b.questions.length) {
      showToast("当前筛选条件下没有题目可出卷");
      return;
    }
    const activeCol = (b.collections || []).find((c) => c.id === b.collectionId);
    let title = "高中数学专项训练卷";
    if (activeCol) title = `高中数学 · ${activeCol.name}`;
    else if (b.chapter) title = `高中数学 · ${b.chapter}专项训练`;
    else if (b.filter === "mistakes") title = "高中数学 · 高频错题巩固卷";
    else if (b.filter === "starred") title = "高中数学 · 精选收藏训练卷";
    loadQuestionsIntoPaper(b.questions, title, b.filter === "mistakes" ? "review" : "split");
  });

  $("#btn-select-all-bank")?.addEventListener("click", () => {
    b.questions.forEach((q) => b.selectedIds.add(q.id));
    renderWorkspace();
  });

  $("#btn-clear-bank-select")?.addEventListener("click", () => {
    b.selectedIds.clear();
    renderWorkspace();
  });

  $("#btn-selected-to-paper")?.addEventListener("click", async () => {
    const ids = Array.from(b.selectedIds);
    if (!ids.length) return;
    // Fetch any selected questions not currently visible in filtered list
    const visibleMap = new Map(b.questions.map((q) => [q.id, q]));
    const picked = [];
    for (const id of ids) {
      if (visibleMap.has(id)) {
        picked.push(visibleMap.get(id));
      } else {
        try {
          const res = await apiJson(`/api/bank/questions/${id}`);
          if (res.question) picked.push(res.question);
        } catch {
          // ignore deleted id
        }
      }
    }
    if (!picked.length) {
      showToast("未找到已勾选的题目");
      return;
    }
    loadQuestionsIntoPaper(picked, "高中数学 · 自选精编训练卷", "split");
  });

  root.querySelectorAll("[data-select-qid]").forEach((chk) => {
    chk.addEventListener("change", () => {
      const qid = Number(chk.dataset.selectQid);
      if (chk.checked) b.selectedIds.add(qid);
      else b.selectedIds.delete(qid);
      renderWorkspace();
    });
  });

  $("#btn-open-add-col").addEventListener("click", () => {
    $("#add-col-name").value = "";
    $("#add-col-desc").value = "";
    $("#modal-add-collection").classList.remove("hidden");
  });

  root.querySelectorAll("[data-bcol]").forEach((el) => {
    el.addEventListener("click", async (e) => {
      if (e.target.closest("[data-del-col]")) return;
      state.bank.collectionId = el.dataset.bcol ? Number(el.dataset.bcol) : null;
      await loadBank();
      renderWorkspace();
    });
  });

  root.querySelectorAll("[data-del-col]").forEach((btn) => {
    btn.addEventListener("click", async (e) => {
      e.stopPropagation();
      const cid = Number(btn.dataset.delCol);
      await apiJson(`/api/bank/collections/${cid}`, { method: "DELETE" });
      if (state.bank.collectionId === cid) state.bank.collectionId = null;
      await loadBank();
      renderWorkspace();
      showToast("已删除该自定义合集（题目仍保留在题库中）");
    });
  });

  root.querySelectorAll("[data-assign-col]").forEach((btn) => {
    btn.addEventListener("click", () => openAssignCollectionsModal(Number(btn.dataset.assignCol)));
  });

  root.querySelectorAll("[data-bfilter]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      state.bank.filter = btn.dataset.bfilter;
      await loadBank();
      renderWorkspace();
    });
  });

  root.querySelectorAll("[data-bchap]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      state.bank.chapter = btn.dataset.bchap;
      await loadBank();
      renderWorkspace();
    });
  });

  let searchTimer = null;
  $("#bank-search").addEventListener("input", (e) => {
    state.bank.query = e.target.value;
    clearTimeout(searchTimer);
    searchTimer = setTimeout(async () => {
      await loadBank();
      renderWorkspace();
    }, 220);
  });

  root.querySelectorAll("[data-star-id]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const qid = Number(btn.dataset.starId);
      const q = state.bank.questions.find((x) => x.id === qid);
      await apiJson(`/api/bank/questions/${qid}`, {
        method: "PATCH",
        body: JSON.stringify({ is_starred: !q.is_starred }),
      });
      await loadBank();
      renderWorkspace();
    });
  });

  root.querySelectorAll("[data-toggle-sol]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const qid = Number(btn.dataset.toggleSol);
      if (state.bank.expandedSolutions.has(qid)) state.bank.expandedSolutions.delete(qid);
      else state.bank.expandedSolutions.add(qid);
      renderWorkspace();
    });
  });

  root.querySelectorAll("[data-bank-study]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const q = state.bank.questions.find((x) => x.id === Number(btn.dataset.bankStudy));
      if (q) await startNewSession({ mode: "study", question_id: q.id, title: q.title, question_text: q.content });
    });
  });

  root.querySelectorAll("[data-bank-solve]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const q = state.bank.questions.find((x) => x.id === Number(btn.dataset.bankSolve));
      if (q) await startNewSession({ mode: "solve", question_id: q.id, title: q.title, question_text: q.content });
    });
  });
}

function renderAddQuestionCollectionChecks() {
  const box = $("#add-q-collections");
  if (!box) return;
  box.innerHTML = (state.bank.collections || [])
    .map(
      (c) => `
    <label class="col-check-item">
      <input type="checkbox" value="${c.id}" ${state.bank.collectionId === c.id ? "checked" : ""} />
      <span class="col-dot" style="background:${escapeHtml(c.color || "#D97757")}"></span>
      <span>${escapeHtml(c.name)}</span>
    </label>
  `
    )
    .join("");
}

async function openAssignCollectionsModal(qid) {
  state.assigningQuestionId = qid;
  const [qRes, cRes] = await Promise.all([
    apiJson(`/api/bank/questions/${qid}`),
    apiJson("/api/bank/collections"),
  ]);
  const q = qRes.question;
  state.bank.collections = cRes.collections || [];
  const existingIds = new Set((q.collections || []).map((c) => c.id));

  $("#assign-col-title").textContent = `归入合集 · ${q.title.slice(0, 18)}`;
  $("#assign-col-list").innerHTML = state.bank.collections
    .map(
      (c) => `
    <label class="col-check-item">
      <input type="checkbox" value="${c.id}" ${existingIds.has(c.id) ? "checked" : ""} />
      <span class="col-dot" style="background:${escapeHtml(c.color || "#D97757")}"></span>
      <span>${escapeHtml(c.name)}</span>
    </label>
  `
    )
    .join("");
  $("#quick-new-col-name").value = "";
  $("#modal-assign-collections").classList.remove("hidden");
}

/* ==================== Exam Paper Builder & Print Workbench ==================== */

function getBlankHeightPx(qid) {
  const baseMap = { sm: 56, md: 108, lg: 172 };
  const base = baseMap[state.paper.blankLevel] || 108;
  const delta = Number(state.paper.extraBlanks[qid] || 0);
  return Math.max(24, Math.min(360, base + delta));
}

function loadQuestionsIntoPaper(questions, title, suggestedStyle = null) {
  const p = state.paper;
  p.initialized = true;
  p.questions = questions.map((q) => ({ ...q }));
  if (title) p.title = title;
  p.subtitle = `共 ${p.questions.length} 题 · AI4Edu 离线组卷`;
  if (suggestedStyle) p.style = suggestedStyle;
  state.mode = "paper";
  renderWorkspace();
  showToast(`已载入 ${p.questions.length} 道题到出卷工作台`);
}

async function composePaperFromBackend(silent = false) {
  const c = state.paper.composer;
  try {
    const res = await apiJson("/api/bank/compose-paper", {
      method: "POST",
      body: JSON.stringify({
        filter: c.filter,
        collection_id: c.collectionId ? Number(c.collectionId) : null,
        chapter: c.chapter || "",
        count: Number(c.count),
        difficulty_min: Number(c.diffMin),
        difficulty_max: Number(c.diffMax),
        prioritize_mistakes: Boolean(c.prioritizeMistakes),
        shuffle: Boolean(c.shuffle),
      }),
    });
    state.paper.initialized = true;
    state.paper.questions = res.questions || [];
    state.paper.title = res.title || "高中数学专项训练卷";
    state.paper.subtitle = res.subtitle || `共 ${state.paper.questions.length} 题 · 离线智能组卷`;
    state.paper.extraBlanks = {};
    if (!silent) {
      if (!state.paper.questions.length) {
        showToast("当前筛选条件下暂无符合的题目，请放宽条件后重试", 3500);
      } else {
        showToast(`已智能组卷：共 ${state.paper.questions.length} 题（可选池 ${res.total_available} 题）`);
      }
    }
    renderWorkspace();
  } catch (err) {
    showToast(`组卷失败：${err.message}`, 3500);
  }
}

function syncDynamicPageStyle() {
  let tag = $("#dynamic-page-style");
  if (!tag) {
    tag = document.createElement("style");
    tag.id = "dynamic-page-style";
    document.head.appendChild(tag);
  }
  const isA3 = state.paper.layout === "a3_2col";
  tag.textContent = isA3
    ? "@page { size: A3 landscape; margin: 11mm 12mm; }"
    : "@page { size: A4 portrait; margin: 14mm 15mm; }";
}

function buildPaperSheetInnerHtml(forExport = false) {
  const p = state.paper;
  const qs = p.questions || [];
  const is2Col = p.layout === "a3_2col";
  const showBlanks = p.style === "student" || p.style === "split";
  const showInlineSol = p.style === "review";
  const showAnswerKey = p.style === "split" && qs.length > 0;

  if (!qs.length) {
    return `
      <div class="paper-empty">
        <div style="font-size:16px;font-weight:600;color:#444;margin-bottom:6px;">当前试卷还没有题目</div>
        <div style="font-size:13px;">点击左侧「⚡ 一键智能抽卷」，或去「题库模式」勾选任意题目直接导入。</div>
      </div>
    `;
  }

  const questionsHtml = qs
    .map((q, idx) => {
      const blankH = getBlankHeightPx(q.id);
      const stars = "★".repeat(Math.max(1, Math.min(5, Number(q.difficulty || 3))));
      const metaChips = [];
      if (p.showMetaTags) {
        if (q.chapter) metaChips.push(`<span class="paper-q-chip">${escapeHtml(q.chapter)}</span>`);
        metaChips.push(`<span class="paper-q-chip">难度 ${stars}</span>`);
        (q.knowledge_points || []).slice(0, 3).forEach((kp) => {
          metaChips.push(`<span class="paper-q-chip">${escapeHtml(kp)}</span>`);
        });
        if (q.mistake_count > 0) {
          metaChips.push(`<span class="paper-q-chip err">曾错 ${q.mistake_count} 次</span>`);
        }
        (q.error_tags || []).slice(0, 2).forEach((et) => {
          metaChips.push(`<span class="paper-q-chip err">${escapeHtml(et)}</span>`);
        });
      }

      const toolsHtml = forExport
        ? ""
        : `
          <div class="paper-q-tools no-print">
            <button class="paper-q-tool-btn" data-pq-up="${idx}" title="上移一题" ${idx === 0 ? "disabled" : ""}>↑</button>
            <button class="paper-q-tool-btn" data-pq-down="${idx}" title="下移一题" ${idx === qs.length - 1 ? "disabled" : ""}>↓</button>
            ${
              showBlanks
                ? `<button class="paper-q-tool-btn" data-pq-blank-plus="${q.id}" title="增加此题答题留白">留白+</button>
                   <button class="paper-q-tool-btn" data-pq-blank-minus="${q.id}" title="减少此题答题留白">留白-</button>`
                : ""
            }
            <button class="paper-q-tool-btn danger" data-pq-remove="${idx}" title="移出试卷">✕</button>
          </div>
        `;

      const imgHtml =
        p.showImages && q.image_data
          ? `<img class="paper-q-img" src="${q.image_data}" alt="题目插图" />`
          : "";

      const blankHtml = showBlanks
        ? `<div class="paper-blank" style="height:${blankH}px;">${forExport ? "" : '<span class="paper-blank-hint">答题留白区</span>'}</div>`
        : "";

      const inlineSolHtml = showInlineSol
        ? `
          <div class="paper-inline-solution">
            <div><strong>【参考答案】</strong>${renderMarkdownMath(q.answer || "（暂无预设参考答案，可在题库中补充或在解答模式生成）")}</div>
            ${q.solution ? `<div style="margin-top:4px;"><strong>【规范解析】</strong>${renderMarkdownMath(q.solution)}</div>` : ""}
          </div>
        `
        : "";

      return `
        <article class="paper-q ${showInlineSol ? "has-solution" : ""}" data-qid="${q.id}">
          ${toolsHtml}
          <div class="paper-q-stem">
            <span class="paper-q-num">${idx + 1}.</span>
            <div class="paper-q-content">${renderMarkdownMath(q.content || "")}</div>
          </div>
          ${metaChips.length ? `<div class="paper-q-meta">${metaChips.join("")}</div>` : ""}
          ${imgHtml}
          ${blankHtml}
          ${inlineSolHtml}
        </article>
      `;
    })
    .join("");

  const answerSectionHtml = showAnswerKey
    ? `
      <section class="paper-answer-section">
        <div class="paper-answer-header">
          <h3>参考答案与解析</h3>
          <div class="paper-subtitle">${escapeHtml(p.title)}（共 ${qs.length} 题）</div>
        </div>
        <div class="paper-body ${is2Col ? "cols-2" : ""}">
          ${qs
            .map(
              (q, idx) => `
            <div class="paper-ans-item">
              <div class="paper-ans-head"><strong>${idx + 1}. 答案：</strong>${renderMarkdownMath(q.answer || "（暂无参考答案）")}</div>
              ${q.solution ? `<div style="margin-top:3px;color:#2c2b29;"><strong>解析：</strong>${renderMarkdownMath(q.solution)}</div>` : ""}
            </div>
          `
            )
            .join("")}
        </div>
      </section>
    `
    : "";

  return `
    <header class="paper-header">
      <h1 id="paper-title-preview" class="paper-title">${escapeHtml(p.title || "高中数学训练卷")}</h1>
      <div id="paper-subtitle-preview" class="paper-subtitle">${escapeHtml(p.subtitle || "")}</div>
      ${
        p.showHeaderInfo
          ? `<div class="paper-student-bar">
              <span>姓名：______________</span>
              <span>班级：__________</span>
              <span>学号：__________</span>
              <span>得分：________</span>
            </div>`
          : ""
      }
    </header>
    <div class="paper-body ${is2Col ? "cols-2" : ""}">
      ${questionsHtml}
    </div>
    ${answerSectionHtml}
  `;
}

function fitWidePaperFormulas(container) {
  if (!container) return;
  container.querySelectorAll(".katex-display").forEach((box) => {
    const kEl = box.querySelector(".katex");
    if (!kEl) return;
    kEl.style.fontSize = "";
    const avail = box.clientWidth;
    const needed = kEl.scrollWidth;
    if (avail > 40 && needed > avail + 2) {
      const ratio = Math.max(0.66, (avail / needed) * 0.96);
      kEl.style.fontSize = `${Math.round(ratio * 100)}%`;
    }
  });
}

function printCurrentPaper() {
  if (!state.paper.questions.length) {
    showToast("请先抽卷或从题库选择题目后再打印");
    return;
  }
  syncDynamicPageStyle();
  fitWidePaperFormulas(document.querySelector(".paper-sheet"));
  const prevTitle = document.title;
  document.title = (state.paper.title || "AI4Edu_数学试卷").trim();
  window.print();
  setTimeout(() => {
    document.title = prevTitle;
  }, 600);
}

async function exportOfflinePaperHtml() {
  const p = state.paper;
  if (!p.questions.length) {
    showToast("请先抽卷或从题库选择题目后再导出");
    return;
  }
  showToast("正在打包离线 KaTeX 字体与高清版式...", 2500);
  let katexCss = "";
  try {
    const res = await fetch("/api/paper/katex-inline.css");
    if (res.ok) katexCss = await res.text();
  } catch {
    // Fallback to clean text styling if inline CSS unavailable
  }

  const isA3 = p.layout === "a3_2col";
  const pageRule = isA3
    ? "@page { size: A3 landscape; margin: 11mm 12mm; }"
    : "@page { size: A4 portrait; margin: 14mm 15mm; }";
  const sheetHtml = buildPaperSheetInnerHtml(true);
  const safeTitle = (p.title || "AI4Edu_数学试卷").replace(/[\\/:*?"<>|]+/g, "_").trim() || "AI4Edu_paper";

  const standaloneCss = `
    ${pageRule}
    * { box-sizing: border-box; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
    body { margin: 0; padding: 24px 16px 48px; background: #EAE6DC; color: #141413; font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", sans-serif; }
    .export-toolbar { max-width: ${isA3 ? "290mm" : "210mm"}; margin: 0 auto 14px; display: flex; align-items: center; justify-content: space-between; gap: 12px; background: #fff; border: 1px solid #ddd6c8; border-radius: 10px; padding: 10px 14px; font-size: 13px; }
    .export-print-btn { background: #D97757; color: #fff; border: none; border-radius: 8px; padding: 7px 14px; font-size: 13px; font-weight: 600; cursor: pointer; }
    .paper-sheet { width: ${isA3 ? "290mm" : "210mm"}; min-height: ${isA3 ? "205mm" : "297mm"}; margin: 0 auto; background: #fff; padding: ${isA3 ? "13mm 15mm" : "16mm 17mm"}; border-radius: 4px; box-shadow: 0 10px 28px rgba(0,0,0,0.12); font-family: "Songti SC", "STSong", "Noto Serif SC", "SimSun", Georgia, serif; font-size: ${isA3 ? "10pt" : "10.8pt"}; line-height: ${isA3 ? "1.66" : "1.72"}; }
    .paper-header { text-align: center; border-bottom: 1.5px solid #222; padding-bottom: 9px; margin-bottom: 14px; }
    .paper-title { margin: 0; font-size: 17pt; font-weight: 700; letter-spacing: 0.06em; color: #111; }
    .paper-subtitle { margin-top: 4px; font-size: 9.8pt; color: #444; font-family: -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif; }
    .paper-student-bar { margin-top: 10px; display: flex; justify-content: center; flex-wrap: wrap; gap: 18px; font-size: 10pt; color: #222; }
    .paper-body.cols-2 { column-count: 2; column-gap: 12mm; column-rule: 1px dashed #c8c4bc; }
    .paper-q { break-inside: avoid; page-break-inside: avoid; margin-bottom: 12px; }
    .paper-q.has-solution { break-inside: auto; page-break-inside: auto; }
    .paper-q-stem { display: flex; align-items: flex-start; gap: 6px; break-inside: avoid; page-break-inside: avoid; break-after: avoid; page-break-after: avoid; }
    .paper-q-num { font-weight: 700; min-width: 22px; flex-shrink: 0; font-family: Georgia, "Times New Roman", serif; }
    .paper-q-content { flex: 1; min-width: 0; overflow-wrap: anywhere; word-break: break-word; }
    .paper-q-content p { margin: 0 0 4px; }
    .paper-q-content p:last-child { margin-bottom: 0; }
    .katex-display { margin: 6px 0 !important; max-width: 100%; overflow-x: auto; overflow-y: hidden; }
    .katex-display > .katex { white-space: normal; max-width: 100%; }
    .paper-body.cols-2 .katex-display { font-size: 0.88em; }
    .paper-q-meta { margin-top: 3px; margin-left: 28px; display: flex; flex-wrap: wrap; gap: 6px; font-family: -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif; font-size: 8.5pt; color: #666; }
    .paper-q-chip { padding: 0 6px; border-radius: 4px; border: 0.75px solid #d5d1c8; background: #faf9f6; }
    .paper-q-chip.err { border-color: #e4b5b0; background: #fdf3f2; color: #a43429; }
    .paper-q-img { margin: 6px 0 6px 28px; max-width: min(100%, 110mm); max-height: 62mm; object-fit: contain; border: 0.5px solid #ddd; border-radius: 3px; display: block; break-inside: avoid; page-break-inside: avoid; }
    .paper-blank { margin: 6px 0 4px 28px; border-bottom: 0.75px dashed #d6d3cb; break-inside: avoid; page-break-inside: avoid; }
    .paper-inline-solution { margin: 8px 0 2px 28px; padding: 8px 11px; border-left: 2.5px solid #444; background: #f8f7f3; border-radius: 0 4px 4px 0; font-size: 9.8pt; line-height: 1.65; overflow-wrap: anywhere; word-break: break-word; }
    .paper-inline-solution p { margin: 3px 0; orphans: 3; widows: 3; }
    .paper-answer-section { break-before: page; page-break-before: always; margin-top: 22px; padding-top: 14px; border-top: 2px dashed #bbb; }
    .paper-answer-header { text-align: center; margin-bottom: 14px; padding-bottom: 8px; border-bottom: 1.5px solid #222; }
    .paper-answer-header h3 { margin: 0; font-size: 14pt; font-weight: 700; letter-spacing: 0.08em; }
    .paper-ans-item { break-inside: auto; page-break-inside: auto; margin-bottom: 11px; font-size: 9.8pt; line-height: 1.65; overflow-wrap: anywhere; word-break: break-word; }
    .paper-ans-head { break-after: avoid; page-break-after: avoid; }
    .paper-ans-item p { orphans: 3; widows: 3; }
    @media print {
      body { background: #fff !important; padding: 0 !important; }
      .export-toolbar { display: none !important; }
      .paper-sheet { width: 100% !important; min-height: 0 !important; margin: 0 !important; padding: 0 !important; box-shadow: none !important; border-radius: 0 !important; }
      .katex-display { overflow: visible !important; }
      .paper-answer-section { margin-top: 0 !important; padding-top: 0 !important; border-top: none !important; }
    }
  `;

  const fitScript = `<script>function fitWide(){document.querySelectorAll('.katex-display').forEach(function(b){var k=b.querySelector('.katex');if(!k)return;k.style.fontSize='';var a=b.clientWidth,n=k.scrollWidth;if(a>40&&n>a+2){k.style.fontSize=Math.round(Math.max(0.66,(a/n)*0.96)*100)+'%';}});}window.addEventListener('load',fitWide);window.addEventListener('beforeprint',fitWide);</script>`;

  const fullHtml = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${escapeHtml(p.title || "AI4Edu 数学试卷")}</title>
  <style>${katexCss}</style>
  <style>${standaloneCss}</style>
</head>
<body>
  <div class="export-toolbar">
    <div><strong>${escapeHtml(p.title)}</strong> · 离线自包含试卷（已内嵌 KaTeX 数学字体，断网可完美打开打印）</div>
    <button class="export-print-btn" onclick="fitWide();window.print()">🖨 打印 / 另存为 PDF</button>
  </div>
  <main class="paper-sheet">${sheetHtml}</main>
  ${fitScript}
</body>
</html>`;

  const blob = new Blob([fullHtml], { type: "text/html;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `${safeTitle}.html`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
  showToast(`已导出独立离线试卷：${safeTitle}.html（任意浏览器打开即可打印/转 PDF）`, 3800);
}

function renderPaperMode(root) {
  const p = state.paper;
  const c = p.composer;
  const b = state.bank;
  const isA3 = p.layout === "a3_2col";
  const showBlanks = p.style === "student" || p.style === "split";

  syncDynamicPageStyle();

  const styleLabels = {
    student: "学生做题卷",
    split: "题答分离卷",
    review: "错题精讲本",
  };

  root.innerHTML = `
    <div class="paper-workspace">
      <aside class="paper-controls no-print">
        <div class="paper-panel">
          <div class="paper-panel-title">
            <span>⚡ 智能组卷（本地题库）</span>
            <span class="muted-text">库内 ${b.stats.total || 0} 题</span>
          </div>

          <div class="paper-grid-2">
            <div class="paper-field">
              <label>题目范围</label>
              <select id="paper-src-filter">
                <option value="all" ${c.filter === "all" ? "selected" : ""}>全部题目</option>
                <option value="mistakes" ${c.filter === "mistakes" ? "selected" : ""}>高频错题</option>
                <option value="starred" ${c.filter === "starred" ? "selected" : ""}>我的收藏</option>
                <option value="mastered" ${c.filter === "mastered" ? "selected" : ""}>已掌握复习</option>
              </select>
            </div>
            <div class="paper-field">
              <label>抽题数量</label>
              <select id="paper-src-count">
                <option value="5" ${Number(c.count) === 5 ? "selected" : ""}>5 题（小测）</option>
                <option value="8" ${Number(c.count) === 8 ? "selected" : ""}>8 题（标准卷）</option>
                <option value="12" ${Number(c.count) === 12 ? "selected" : ""}>12 题（强化卷）</option>
                <option value="20" ${Number(c.count) === 20 ? "selected" : ""}>20 题（大综合）</option>
                <option value="0" ${Number(c.count) === 0 ? "selected" : ""}>全部导出</option>
              </select>
            </div>
          </div>

          <div class="paper-field">
            <label>指定题库合集</label>
            <select id="paper-src-col">
              <option value="" ${!c.collectionId ? "selected" : ""}>不限合集</option>
              ${(b.collections || [])
                .map(
                  (col) =>
                    `<option value="${col.id}" ${String(c.collectionId) === String(col.id) ? "selected" : ""}>${escapeHtml(col.name)}（${col.question_count ?? 0} 题）</option>`
                )
                .join("")}
            </select>
          </div>

          <div class="paper-grid-2">
            <div class="paper-field">
              <label>指定章节</label>
              <select id="paper-src-chap">
                <option value="" ${!c.chapter ? "selected" : ""}>全部章节</option>
                ${(b.chapters || [])
                  .map((ch) => `<option value="${escapeHtml(ch)}" ${c.chapter === ch ? "selected" : ""}>${escapeHtml(ch)}</option>`)
                  .join("")}
              </select>
            </div>
            <div class="paper-field">
              <label>难度区间</label>
              <select id="paper-src-diff">
                <option value="1-5" ${c.diffMin === 1 && c.diffMax === 5 ? "selected" : ""}>全部难度 (★~★★★★★)</option>
                <option value="1-3" ${c.diffMin === 1 && c.diffMax === 3 ? "selected" : ""}>基础巩固 (★~★★★)</option>
                <option value="3-4" ${c.diffMin === 3 && c.diffMax === 4 ? "selected" : ""}>中档提分 (★★★~★★★★)</option>
                <option value="4-5" ${c.diffMin === 4 && c.diffMax === 5 ? "selected" : ""}>压轴拔高 (★★★★~★★★★★)</option>
              </select>
            </div>
          </div>

          <div class="paper-checks">
            <label class="paper-check-item">
              <input type="checkbox" id="paper-chk-mistakes" ${c.prioritizeMistakes ? "checked" : ""} />
              <span>优先抽错题</span>
            </label>
            <label class="paper-check-item">
              <input type="checkbox" id="paper-chk-shuffle" ${c.shuffle ? "checked" : ""} />
              <span>随机打乱抽题</span>
            </label>
          </div>

          <button id="btn-compose-paper" class="btn-primary" style="width:100%;">⚡ 一键智能抽卷</button>
        </div>

        <div class="paper-panel">
          <div class="paper-panel-title">✎ 卷面与版式设置</div>

          <div class="paper-field">
            <label>试卷主标题</label>
            <input type="text" id="paper-input-title" value="${escapeHtml(p.title)}" placeholder="输入试卷名称..." />
          </div>
          <div class="paper-field">
            <label>副标题 / 考试说明</label>
            <input type="text" id="paper-input-subtitle" value="${escapeHtml(p.subtitle)}" placeholder="例如：满分 100 分 · 建议用时 45 分钟" />
          </div>

          <div class="paper-field">
            <label>试卷类型</label>
            <div class="paper-seg-group">
              <button class="paper-seg-btn ${p.style === "student" ? "active" : ""}" data-pstyle="student">学生做题卷</button>
              <button class="paper-seg-btn ${p.style === "split" ? "active" : ""}" data-pstyle="split">题答分离卷</button>
              <button class="paper-seg-btn ${p.style === "review" ? "active" : ""}" data-pstyle="review">错题精讲本</button>
            </div>
          </div>

          <div class="paper-field">
            <label>纸张版式</label>
            <div class="paper-seg-group cols-2">
              <button class="paper-seg-btn ${p.layout === "a4" ? "active" : ""}" data-playout="a4">A4 竖排单栏</button>
              <button class="paper-seg-btn ${p.layout === "a3_2col" ? "active" : ""}" data-playout="a3_2col">A3 横排双栏</button>
            </div>
          </div>

          ${
            showBlanks
              ? `<div class="paper-field">
                  <label>统一答题留白</label>
                  <div class="paper-seg-group">
                    <button class="paper-seg-btn ${p.blankLevel === "sm" ? "active" : ""}" data-pblank="sm">紧凑</button>
                    <button class="paper-seg-btn ${p.blankLevel === "md" ? "active" : ""}" data-pblank="md">适中</button>
                    <button class="paper-seg-btn ${p.blankLevel === "lg" ? "active" : ""}" data-pblank="lg">宽敞</button>
                  </div>
                </div>`
              : ""
          }

          <div class="paper-checks">
            <label class="paper-check-item">
              <input type="checkbox" id="paper-opt-header" ${p.showHeaderInfo ? "checked" : ""} />
              <span>姓名/得分栏</span>
            </label>
            <label class="paper-check-item">
              <input type="checkbox" id="paper-opt-meta" ${p.showMetaTags ? "checked" : ""} />
              <span>考点与难度</span>
            </label>
            <label class="paper-check-item">
              <input type="checkbox" id="paper-opt-img" ${p.showImages ? "checked" : ""} />
              <span>附带原题图</span>
            </label>
          </div>
        </div>

        <div class="paper-panel">
          <div class="paper-panel-title">⎙ 打印与导出</div>
          <div class="paper-export-actions">
            <button id="btn-paper-print" class="btn-primary" style="width:100%;">🖨 打印 / 另存为高清 PDF</button>
            <button id="btn-paper-export-html" class="btn-secondary-sm" style="width:100%;padding:8px 10px;">⬇ 导出独立离线 HTML 试卷</button>
            <button id="btn-paper-go-bank" class="btn-ghost" style="width:100%;font-size:12px;">去题库手动勾选加题 →</button>
          </div>
          <div class="muted-text" style="line-height:1.5;">
            提示：在系统打印弹窗中选择「存储为 PDF」即可输出矢量高清公式卷；若要拷去打印店或微信发给同学，推荐导出独立离线 HTML（内嵌数学字体，断网可打开）。
          </div>
        </div>
      </aside>

      <section class="paper-desk">
        <div class="paper-desk-hint no-print ${isA3 ? "wide" : ""}">
          <div><strong>实时印前预览</strong> · 共 ${p.questions.length} 题 · ${isA3 ? "A3 双栏" : "A4 单栏"} · ${styleLabels[p.style]}</div>
          <div class="muted-text">鼠标悬停单题可上/下调序、增减留白或移出试卷</div>
        </div>

        <article class="paper-sheet ${isA3 ? "layout-a3" : "layout-a4"}">
          ${buildPaperSheetInnerHtml(false)}
        </article>
      </section>
    </div>
  `;

  // Wire Composer Controls
  $("#paper-src-filter").addEventListener("change", (e) => { c.filter = e.target.value; });
  $("#paper-src-count").addEventListener("change", (e) => { c.count = Number(e.target.value); });
  $("#paper-src-col").addEventListener("change", (e) => { c.collectionId = e.target.value; });
  $("#paper-src-chap").addEventListener("change", (e) => { c.chapter = e.target.value; });
  $("#paper-src-diff").addEventListener("change", (e) => {
    const [mn, mx] = e.target.value.split("-").map(Number);
    c.diffMin = mn || 1;
    c.diffMax = mx || 5;
  });
  $("#paper-chk-mistakes").addEventListener("change", (e) => { c.prioritizeMistakes = e.target.checked; });
  $("#paper-chk-shuffle").addEventListener("change", (e) => { c.shuffle = e.target.checked; });
  $("#btn-compose-paper").addEventListener("click", () => composePaperFromBackend(false));

  // Wire Layout & Metadata Controls (live title/subtitle update without losing focus)
  $("#paper-input-title").addEventListener("input", (e) => {
    p.title = e.target.value;
    const prev = $("#paper-title-preview");
    if (prev) prev.textContent = p.title || "高中数学训练卷";
  });
  $("#paper-input-subtitle").addEventListener("input", (e) => {
    p.subtitle = e.target.value;
    const prev = $("#paper-subtitle-preview");
    if (prev) prev.textContent = p.subtitle || "";
  });

  root.querySelectorAll("[data-pstyle]").forEach((btn) => {
    btn.addEventListener("click", () => {
      p.style = btn.dataset.pstyle;
      renderPaperMode(root);
    });
  });

  root.querySelectorAll("[data-playout]").forEach((btn) => {
    btn.addEventListener("click", () => {
      p.layout = btn.dataset.playout;
      renderPaperMode(root);
    });
  });

  root.querySelectorAll("[data-pblank]").forEach((btn) => {
    btn.addEventListener("click", () => {
      p.blankLevel = btn.dataset.pblank;
      p.extraBlanks = {};
      renderPaperMode(root);
    });
  });

  $("#paper-opt-header").addEventListener("change", (e) => {
    p.showHeaderInfo = e.target.checked;
    renderPaperMode(root);
  });
  $("#paper-opt-meta").addEventListener("change", (e) => {
    p.showMetaTags = e.target.checked;
    renderPaperMode(root);
  });
  $("#paper-opt-img").addEventListener("change", (e) => {
    p.showImages = e.target.checked;
    renderPaperMode(root);
  });

  // Wire Export Actions
  $("#btn-paper-print").addEventListener("click", printCurrentPaper);
  $("#btn-paper-export-html").addEventListener("click", exportOfflinePaperHtml);
  $("#btn-paper-go-bank").addEventListener("click", async () => {
    state.mode = "bank";
    await loadBank();
    renderWorkspace();
  });

  // Wire Per-Question Hover Tools (Reorder / Blank Adjust / Remove)
  root.querySelectorAll("[data-pq-up]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const idx = Number(btn.dataset.pqUp);
      if (idx > 0) {
        const arr = p.questions;
        [arr[idx - 1], arr[idx]] = [arr[idx], arr[idx - 1]];
        renderPaperMode(root);
      }
    });
  });

  root.querySelectorAll("[data-pq-down]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const idx = Number(btn.dataset.pqDown);
      if (idx < p.questions.length - 1) {
        const arr = p.questions;
        [arr[idx], arr[idx + 1]] = [arr[idx + 1], arr[idx]];
        renderPaperMode(root);
      }
    });
  });

  root.querySelectorAll("[data-pq-blank-plus]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const qid = Number(btn.dataset.pqBlankPlus);
      p.extraBlanks[qid] = Number(p.extraBlanks[qid] || 0) + 40;
      renderPaperMode(root);
    });
  });

  root.querySelectorAll("[data-pq-blank-minus]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const qid = Number(btn.dataset.pqBlankMinus);
      p.extraBlanks[qid] = Number(p.extraBlanks[qid] || 0) - 40;
      renderPaperMode(root);
    });
  });

  root.querySelectorAll("[data-pq-remove]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const idx = Number(btn.dataset.pqRemove);
      p.questions.splice(idx, 1);
      renderPaperMode(root);
      showToast("已从当前试卷移出该题");
    });
  });

  requestAnimationFrame(() => fitWidePaperFormulas(root.querySelector(".paper-sheet")));
}

/* ==================== Settings Modal ==================== */

async function openSettingsModal() {
  const [_, storageRes] = await Promise.all([
    refreshEngine(),
    apiJson("/api/storage/info").catch(() => ({ storage: null })),
  ]);
  const s = state.settings;
  const w = state.engine?.weights || {};
  const llm = state.engine?.llm || {};
  const stg = storageRes?.storage || null;

  const fmtBytes = (b) => {
    const n = Number(b || 0);
    if (n >= 1024 ** 3) return `${(n / 1024 ** 3).toFixed(2)} GB`;
    if (n >= 1024 ** 2) return `${(n / 1024 ** 2).toFixed(1)} MB`;
    if (n >= 1024) return `${(n / 1024).toFixed(0)} KB`;
    return `${n} B`;
  };

  const fmtPct = (obj) =>
    obj?.ready
      ? "✅ 已就绪 (100%)"
      : obj?.corrupted
        ? "⚠️ 文件损坏（点下方按钮自动清理重下）"
        : `⏳ 未完成 (${obj?.progress_pct ?? 0}%)`;

  $("#settings-modal-body").innerHTML = `
    <div class="form-row">
      <label>本地模型权重与引擎状态</label>
      <div class="weight-row"><span>llama.cpp-omni (llama-server + Metal)</span><strong>${w.llama_server_bin ? "✅ 已编译" : "❌ 缺失"}</strong></div>
      <div class="weight-row"><span>MiniCPM5-15B-A2.5B-Q4_K_M-LCO (8.56 GiB)</span><strong>${fmtPct(w.minicpm)}</strong></div>
      <div class="weight-row"><span>Xiaomi-OCR-0 Q8_0 (795 MiB)</span><strong>${fmtPct(w.ocr_model)}</strong></div>
      <div class="weight-row"><span>Xiaomi-OCR-0 Vision mmproj F16 (195 MiB)</span><strong>${fmtPct(w.ocr_mmproj)}</strong></div>
      <div class="muted-text">当前状态：${llm.state || "stopped"} · ${llm.mem_summary || `运存 ${llm.rss_gib ?? 0} GB`} · 解码速度 ${llm.decode_tps ?? 0} tok/s · 本机内存 ${w.system_ram_gb || "--"} GB${w.auto_les_recommended ? "（推荐开启 LES 1.0）" : ""}</div>
      <div class="muted-text">说明：全驻模式下 macOS 将 8.56GB 权重映射在系统文件缓存（不计入进程 RSS）；8GB/12GB 设备请开启 LES 1.0。</div>
    </div>

    ${
      !w.minicpm?.ready
        ? `<div class="dl-box">
            <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">
              <strong style="font-size:13.5px;">MiniCPM5 国内多源极速下载（支持跨源断点续传）</strong>
              <select id="set-dl-source" style="padding:4px 8px;border-radius:7px;border:1px solid var(--border-strong);font-size:12px;">
                <option value="auto" ${(s.download_source || "auto") === "auto" ? "selected" : ""}>自动测速择优（魔搭优先）</option>
                <option value="modelscope" ${s.download_source === "modelscope" ? "selected" : ""}>魔搭 ModelScope（国内官方直连）</option>
                <option value="hf_mirror" ${s.download_source === "hf_mirror" ? "selected" : ""}>HF-Mirror（国内镜像）</option>
                <option value="huggingface" ${s.download_source === "huggingface" ? "selected" : ""}>Hugging Face（海外原站）</option>
              </select>
            </div>
            <div class="dl-bar-track"><div id="dl-progress-fill" class="dl-bar-fill" style="width:${state.download?.progress_pct || 0}%"></div></div>
            <div id="dl-progress-info" class="muted-text">当前进度：${state.download?.progress_pct || 0}%</div>
            <div style="display:flex;gap:8px;flex-wrap:wrap;">
              <button id="btn-dl-start" class="btn-primary" style="padding:6px 12px;font-size:12.5px;">
                ${state.download?.state === "downloading" ? "下载进行中..." : "开始 / 继续下载"}
              </button>
              <button id="btn-dl-pause" class="btn-secondary-sm">暂停</button>
            </div>
            <div style="display:flex;gap:8px;margin-top:4px;">
              <input id="input-import-gguf" type="text" style="flex:1;padding:6px 9px;border-radius:7px;border:1px solid var(--border-strong);font-size:12.5px;" placeholder="已有本地 MiniCPM5-LCO.gguf？粘贴完整路径直接导入..." />
              <button id="btn-import-gguf" class="btn-secondary-sm">导入本地文件</button>
            </div>
          </div>`
        : ""
    }

    <div class="form-grid-2">
      <div class="form-row">
        <label>推理后端策略</label>
        <select id="set-provider-mode">
          <option value="auto" ${s.provider_mode === "auto" ? "selected" : ""}>自动（未启动时自动拉起本地 MiniCPM5）</option>
          <option value="local" ${s.provider_mode === "local" ? "selected" : ""}>仅使用本地离线引擎</option>
          <option value="cloud" ${s.provider_mode === "cloud" ? "selected" : ""}>云端 OpenAI 兼容 API</option>
          <option value="demo" ${s.provider_mode === "demo" ? "selected" : ""}>手动切换为离线演示模板（非真实模型）</option>
        </select>
      </div>
      <div class="form-row">
        <label>思考深度</label>
        <select id="set-thinking-mode">
          <option value="fast" ${s.thinking_mode === "fast" ? "selected" : ""}>快速模式（关闭长思考）</option>
          <option value="balanced" ${s.thinking_mode === "balanced" ? "selected" : ""}>均衡模式（推荐，提示精炼）</option>
          <option value="deep" ${s.thinking_mode === "deep" ? "selected" : ""}>深度竞赛推理（不限思考预算）</option>
        </select>
      </div>
    </div>

    <div class="form-row">
      <label>数学公式字体风格（KaTeX 出版级渲染）</label>
      <select id="set-math-font">
        <option value="katex" ${(s.math_font || "katex") === "katex" ? "selected" : ""}>LaTeX 经典教科书体（KaTeX Computer Modern · 推荐）</option>
        <option value="stix" ${s.math_font === "stix" ? "selected" : ""}>学术衬线体（STIX Two / Times）</option>
        <option value="sans" ${s.math_font === "sans" ? "selected" : ""}>现代无衬线体（PingFang / Helvetica）</option>
      </select>
    </div>

    <div class="form-grid-2">
      <div class="form-row">
        <label>LES 1.0 共享专家槽位数（--moe-slot-bank）</label>
        <input id="set-slot-bank" type="number" min="16" max="864" value="${escapeHtml(s.les_slot_bank || "108")}" />
        <span class="muted-text">默认 108（约 3GB 低运存），越大越快但占用越多运存（上限 864）</span>
      </div>
      <div class="form-row">
        <label>上下文长度（-c）</label>
        <input id="set-ctx-size" type="number" min="2048" max="65536" step="1024" value="${escapeHtml(s.ctx_size || "8192")}" />
      </div>
    </div>

    <div class="form-row">
      <label>可选：云端 OpenAI 兼容 API（仅用于对比测试，本地离线可留空）</label>
      <input id="set-cloud-url" type="text" value="${escapeHtml(s.cloud_base_url || "")}" placeholder="https://api.openai.com/v1" />
    </div>
    <div class="form-grid-2">
      <div class="form-row">
        <label>API Key</label>
        <input id="set-cloud-key" type="password" value="${escapeHtml(s.cloud_api_key || "")}" placeholder="sk-..." />
      </div>
      <div class="form-row">
        <label>模型名</label>
        <input id="set-cloud-model" type="text" value="${escapeHtml(s.cloud_model || "")}" placeholder="例如 deepseek-chat" />
      </div>
    </div>

    ${
      stg
        ? `<div class="dl-box" style="margin-top:4px;">
            <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">
              <strong style="font-size:13.5px;">本地存储与卸载前清理</strong>
              <span class="muted-text" style="font-family:var(--font-mono);">总占用 ${fmtBytes(stg.total_bytes)}</span>
            </div>
            <div class="muted-text">
              已下载 MiniCPM5：<strong>${fmtBytes(stg.model_bytes)}</strong>${stg.minicpm_is_symlink ? "（本地软链导入）" : ""} ·
              题库与错题本：<strong>${fmtBytes(stg.db_bytes)}</strong> ·
              运行日志：<strong>${fmtBytes(stg.logs_bytes)}</strong>
            </div>
            <div class="muted-text" style="word-break:break-all;">数据目录：<code>${escapeHtml(stg.data_dir)}</code></div>
            <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:2px;">
              <button id="btn-open-data-dir" class="btn-secondary-sm">📂 在访达中打开目录</button>
              <button id="btn-delete-minicpm" class="btn-secondary-sm" style="color:var(--amber);border-color:rgba(183,110,28,0.35);">删除已下载模型（保留题库）</button>
              <button id="btn-wipe-all-data" class="btn-secondary-sm" style="color:var(--red);border-color:rgba(193,67,58,0.35);">卸载前清空全部数据</button>
            </div>
          </div>`
        : ""
    }
  `;

  $("#modal-settings").classList.remove("hidden");
  syncDownloadWidgets();

  $("#set-dl-source")?.addEventListener("change", async (e) => {
    const src = e.target.value;
    await apiJson("/api/settings", { method: "POST", body: JSON.stringify({ download_source: src }) });
    if (state.download?.state === "downloading" || state.download?.state === "probing") {
      const res = await apiJson("/api/models/download/start", { method: "POST", body: JSON.stringify({ source: src }) });
      state.download = res.download;
      syncDownloadWidgets();
      showToast("已切换下载源并继续断点续传");
    }
  });

  $("#btn-dl-start")?.addEventListener("click", async () => {
    const src = $("#set-dl-source")?.value || "auto";
    const res = await apiJson("/api/models/download/start", {
      method: "POST",
      body: JSON.stringify({ source: src }),
    });
    state.download = res.download;
    syncDownloadWidgets();
    showToast("已启动多源断点续传下载（下载期间自动防息屏）");
  });

  $("#btn-dl-pause")?.addEventListener("click", async () => {
    const res = await apiJson("/api/models/download/pause", { method: "POST", body: JSON.stringify({}) });
    state.download = res.download;
    syncDownloadWidgets();
    showToast("已暂停下载，进度已保存");
  });

  $("#btn-import-gguf")?.addEventListener("click", async () => {
    const p = $("#input-import-gguf")?.value.trim();
    if (!p) {
      showToast("请粘贴本地 .gguf 文件路径");
      return;
    }
    try {
      await apiJson("/api/models/import", { method: "POST", body: JSON.stringify({ path: p, copy: false }) });
      await refreshEngine();
      openSettingsModal();
      renderWorkspace();
      showToast("本地 MiniCPM5 模型导入成功！");
    } catch (err) {
      showToast(err.message, 4500);
    }
  });

  $("#btn-open-data-dir")?.addEventListener("click", async () => {
    try {
      await apiJson("/api/storage/open-dir", { method: "POST", body: JSON.stringify({}) });
      showToast("已在访达中打开数据目录");
    } catch (err) {
      showToast(err.message, 3500);
    }
  });

  $("#btn-delete-minicpm")?.addEventListener("click", async () => {
    if (!window.confirm("确定删除本地已下载的 MiniCPM5 权重文件以释放磁盘空间吗？\n（你的题库、合集和错题本将被保留，以后随时可重新下载）")) {
      return;
    }
    try {
      const res = await apiJson("/api/storage/delete-models", { method: "POST", body: JSON.stringify({}) });
      await refreshEngine();
      openSettingsModal();
      renderWorkspace();
      const gb = ((res.result?.freed_bytes || 0) / 1024 ** 3).toFixed(2);
      showToast(`已清理本地模型，释放 ${gb} GB 空间`, 4000);
    } catch (err) {
      showToast(err.message, 4000);
    }
  });

  $("#btn-wipe-all-data")?.addEventListener("click", async () => {
    if (!window.confirm("确定清空全部本地数据（包含已下载模型、运行日志、自建题库与练习记录）吗？\n清空后可直接退出并将 AI4Edu 拖入废纸篓完成彻底卸载！")) {
      return;
    }
    try {
      const res = await apiJson("/api/storage/wipe-all", { method: "POST", body: JSON.stringify({ include_db: true }) });
      state.activeSession = null;
      await Promise.all([refreshEngine(), loadSessions(), loadBank()]);
      openSettingsModal();
      renderWorkspace();
      renderSidebarSessions();
      const gb = ((res.freed_bytes || 0) / 1024 ** 3).toFixed(2);
      showToast(`已清空全部本地数据（释放 ${gb} GB），现在可直接将 App 拖入废纸篓卸载`, 5500);
    } catch (err) {
      showToast(err.message, 4000);
    }
  });
}

/* ==================== Global Init & Event Wiring ==================== */

function initGlobalListeners() {
  $("#btn-collapse-sidebar").addEventListener("click", () => {
    $("#sidebar").classList.add("collapsed");
    $("#btn-expand-sidebar").classList.remove("hidden");
  });
  $("#btn-expand-sidebar").addEventListener("click", () => {
    $("#sidebar").classList.remove("collapsed");
    $("#btn-expand-sidebar").classList.add("hidden");
  });

  $("#btn-new-session").addEventListener("click", () => {
    state.activeSession = null;
    if (state.mode === "bank" || state.mode === "paper") state.mode = "study";
    renderWorkspace();
    renderSidebarSessions();
  });

  $$(".mode-item").forEach((btn) => {
    btn.addEventListener("click", async () => {
      state.mode = btn.dataset.mode;
      if (state.mode === "bank") {
        await loadBank();
      } else if (state.mode === "paper") {
        if (!state.bank.collections.length || !state.bank.chapters.length) {
          await loadBank();
        }
        if (!state.paper.initialized && !state.paper.questions.length) {
          await composePaperFromBackend(true);
          return;
        }
      } else if (state.activeSession && state.activeSession.mode !== state.mode) {
        state.activeSession = null;
      }
      renderWorkspace();
      renderSidebarSessions();
    });
  });

  $("#toggle-les").addEventListener("change", (e) => handleToggleLes(e.target.checked));
  $("#btn-engine-action").addEventListener("click", handleEngineStartStop);
  $("#engine-pill").addEventListener("click", openSettingsModal);
  $("#btn-open-settings").addEventListener("click", openSettingsModal);

  $$("[data-close-modal]").forEach((btn) => {
    btn.addEventListener("click", () => $(`#${btn.dataset.closeModal}`).classList.add("hidden"));
  });

  $("#btn-save-settings").addEventListener("click", async () => {
    await apiJson("/api/settings", {
      method: "POST",
      body: JSON.stringify({
        provider_mode: $("#set-provider-mode").value,
        thinking_mode: $("#set-thinking-mode").value,
        math_font: $("#set-math-font").value,
        les_slot_bank: $("#set-slot-bank").value,
        ctx_size: $("#set-ctx-size").value,
        cloud_base_url: $("#set-cloud-url").value.trim(),
        cloud_api_key: $("#set-cloud-key").value.trim(),
        cloud_model: $("#set-cloud-model").value.trim(),
      }),
    });
    document.body.dataset.mathFont = $("#set-math-font").value;
    $("#modal-settings").classList.add("hidden");
    await refreshEngine();
    renderWorkspace();
    showToast("引擎与字体配置已保存");
  });

  // Configure Mathematica Math Studio toast + bind Add Question Modal math inputs
  configureMathStudio({ onToast: showToast });
  const addQContent = $("#add-q-content");
  const addQAns = $("#add-q-answer");
  bindMathPreview(addQContent, $("#add-q-content-preview"));
  $("#btn-addq-math")?.addEventListener("click", () => openMathStudio(addQContent, { initialTab: "visual" }));
  $("#btn-addq-draw")?.addEventListener("click", () => openMathStudio(addQContent, { initialTab: "draw" }));
  $("#btn-addq-ans-math")?.addEventListener("click", () => openMathStudio(addQAns, { initialTab: "visual" }));

  // Add Question Modal OCR + Submit
  $("#add-q-file").addEventListener("change", async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const status = $("#add-q-ocr-status");
    status.textContent = "正在调用 Xiaomi-OCR-0 离线识别...";
    try {
      const dataUrl = await fileToDataUrl(file);
      const res = await apiJson("/api/ocr", { method: "POST", body: JSON.stringify({ image_data: dataUrl }) });
      $("#add-q-content").value = res.text || "";
      $("#add-q-content").dispatchEvent(new Event("input", { bubbles: true }));
      status.textContent = `识别完成（${res.elapsed_sec}s）`;
    } catch (err) {
      status.textContent = `识别失败：${err.message}`;
    }
  });

  $("#btn-submit-question").addEventListener("click", async () => {
    const content = $("#add-q-content").value.trim();
    if (!content) {
      showToast("请先输入或识别题干");
      return;
    }
    const kps = $("#add-q-kp").value.split(/[,，]/).map((x) => x.trim()).filter(Boolean);
    const colIds = Array.from(document.querySelectorAll("#add-q-collections input:checked")).map((el) => Number(el.value));
    await apiJson("/api/bank/questions", {
      method: "POST",
      body: JSON.stringify({
        title: $("#add-q-title").value.trim() || content.slice(0, 22),
        chapter: $("#add-q-chapter").value,
        content,
        knowledge_points: kps,
        collection_ids: colIds,
        answer: $("#add-q-answer").value.trim(),
        source: "用户自建",
      }),
    });
    $("#add-q-title").value = "";
    $("#add-q-content").value = "";
    $("#add-q-kp").value = "";
    $("#add-q-answer").value = "";
    $("#modal-add-question").classList.add("hidden");
    await loadBank();
    renderWorkspace();
    showToast("题目已保存到本地离线题库！");
  });

  // Custom Collection Modal
  $("#col-color-picker").querySelectorAll(".swatch").forEach((sw) => {
    sw.addEventListener("click", () => {
      $("#col-color-picker").querySelectorAll(".swatch").forEach((x) => x.classList.remove("active"));
      sw.classList.add("active");
      state.selectedColColor = sw.dataset.color;
    });
  });

  $("#btn-submit-collection").addEventListener("click", async () => {
    const name = $("#add-col-name").value.trim();
    const description = $("#add-col-desc").value.trim();
    if (!name) {
      showToast("请输入合集名称");
      return;
    }
    try {
      const res = await apiJson("/api/bank/collections", {
        method: "POST",
        body: JSON.stringify({ name, description, color: state.selectedColColor }),
      });
      state.bank.collections = res.collections || [];
      state.bank.collectionId = res.collection.id;
      $("#modal-add-collection").classList.add("hidden");
      await loadBank();
      renderWorkspace();
      showToast(`已创建自定义合集「${name}」`);
    } catch (err) {
      showToast(err.message, 3500);
    }
  });

  // Assign Question to Collections Modal
  $("#btn-quick-new-col").addEventListener("click", async () => {
    const name = $("#quick-new-col-name").value.trim();
    if (!name) return;
    try {
      const res = await apiJson("/api/bank/collections", {
        method: "POST",
        body: JSON.stringify({ name, color: "#D97757" }),
      });
      const c = res.collection;
      const list = $("#assign-col-list");
      list.insertAdjacentHTML(
        "beforeend",
        `<label class="col-check-item">
          <input type="checkbox" value="${c.id}" checked />
          <span class="col-dot" style="background:${escapeHtml(c.color)}"></span>
          <span>${escapeHtml(c.name)}</span>
        </label>`
      );
      $("#quick-new-col-name").value = "";
      showToast(`已新建合集「${name}」并勾选`);
    } catch (err) {
      showToast(err.message, 3500);
    }
  });

  $("#btn-save-assign-cols").addEventListener("click", async () => {
    const qid = state.assigningQuestionId;
    if (!qid) return;
    const colIds = Array.from(document.querySelectorAll("#assign-col-list input:checked")).map((el) => Number(el.value));
    await apiJson(`/api/bank/questions/${qid}/collections`, {
      method: "POST",
      body: JSON.stringify({ collection_ids: colIds }),
    });
    $("#modal-assign-collections").classList.add("hidden");
    await loadBank();
    renderWorkspace();
    showToast("已更新题目的合集归属");
  });

  initTreeDockAndImportListeners();
}

/* ==================== Collapsible Right-Side Tree Dock (Study & Solve) ==================== */

function setTreeDockCollapsed(collapsed) {
  state.treeDock.collapsed = Boolean(collapsed);
  try {
    localStorage.setItem("ai4edu_tree_dock_collapsed", state.treeDock.collapsed ? "1" : "0");
  } catch {
    // ignore storage errors
  }
  renderTreeDock();
}

function renderTreeDock() {
  const dock = $("#bank-tree-dock");
  if (!dock) return;

  const visible = state.mode === "study" || state.mode === "solve";
  dock.classList.toggle("hidden", !visible);
  if (!visible) return;

  const isCollapsed = state.treeDock.collapsed;
  dock.classList.toggle("collapsed", isCollapsed);
  $("#tree-dock-rail")?.classList.toggle("hidden", !isCollapsed);
  $("#tree-dock-inner")?.classList.toggle("hidden", isCollapsed);
  if (isCollapsed) return;

  const listEl = $("#tree-dock-list");
  if (!listEl) return;
  const tree = state.treeDock.data;
  if (!tree) {
    listEl.innerHTML = `<div class="muted-text" style="padding:12px 6px;">正在加载题库目录...</div>`;
    return;
  }

  const query = (state.treeDock.search || "").trim().toLowerCase();
  const activeQid = state.activeSession?.question_id || null;

  const renderFolder = ({ key, name, color, count, questions, isCustom = false }) => {
    const filteredQs = query
      ? (questions || []).filter(
          (q) =>
            (q.snippet || "").toLowerCase().includes(query) ||
            (q.title || "").toLowerCase().includes(query) ||
            (q.chapter || "").toLowerCase().includes(query) ||
            name.toLowerCase().includes(query)
        )
      : questions || [];

    if (query && !filteredQs.length && !name.toLowerCase().includes(query)) {
      return "";
    }

    const isOpen = query ? true : state.treeDock.openFolders.has(key);
    const itemsHtml = isOpen
      ? `<div class="tree-children">
          ${
            filteredQs.length
              ? filteredQs
                  .map((q, idx) => {
                    const dotCls =
                      q.mastery === "mastered" ? "mastered" : q.mistake_count > 0 || q.mastery === "wrong" ? "wrong" : "";
                    const isActive = activeQid === q.id;
                    return `
                      <button type="button" class="tree-q-item ${isActive ? "active" : ""}" data-tree-qid="${q.id}" title="${escapeHtml(q.title)}&#10;点击在当前「${state.mode === "solve" ? "解答模式" : "学习模式"}」打开">
                        <div class="tree-q-top">
                          <span class="tree-q-dot ${dotCls}"></span>
                          <span class="tree-q-idx">${idx + 1}.</span>
                          <span>${escapeHtml(q.chapter)}</span>
                          ${q.mistake_count > 0 ? `<span style="color:var(--red);margin-left:auto;">错${q.mistake_count}</span>` : ""}
                        </div>
                        <div class="tree-q-snippet">${escapeHtml(q.snippet || q.title)}</div>
                      </button>
                    `;
                  })
                  .join("")
              : `<div class="muted-text" style="padding:4px 6px;font-size:11.5px;">该目录暂无题目</div>`
          }
        </div>`
      : "";

    return `
      <div class="tree-folder">
        <button type="button" class="tree-folder-head" data-tree-folder="${escapeHtml(key)}">
          <span class="tree-chevron ${isOpen ? "open" : ""}">▸</span>
          <span class="col-dot" style="background:${escapeHtml(color || "#D97757")}"></span>
          <span class="tree-folder-name">${escapeHtml(name)}</span>
          ${isCustom ? `<span class="tree-custom-badge">自定义</span>` : ""}
          <span class="tree-folder-count">${query ? filteredQs.length : count}</span>
        </button>
        ${itemsHtml}
      </div>
    `;
  };

  const colsHtml = (tree.collections || [])
    .map((c) =>
      renderFolder({
        key: `col:${c.id}`,
        name: c.name,
        color: c.color,
        count: c.count,
        questions: c.questions,
        isCustom: !c.is_system,
      })
    )
    .filter(Boolean)
    .join("");

  const quickHtml = (tree.quick_groups || [])
    .map((g) =>
      renderFolder({
        key: `quick:${g.id}`,
        name: g.name,
        color: g.color,
        count: g.count,
        questions: g.questions,
      })
    )
    .filter(Boolean)
    .join("");

  const chapHtml = (tree.chapters || [])
    .map((ch) =>
      renderFolder({
        key: `chap:${ch.name}`,
        name: ch.name,
        color: "#8D887D",
        count: ch.count,
        questions: ch.questions,
      })
    )
    .filter(Boolean)
    .join("");

  const combined = `
    ${
      colsHtml
        ? `<div class="tree-group-caption"><span>题库合集 / 模考卷</span><span>${(tree.collections || []).length}</span></div>${colsHtml}`
        : ""
    }
    ${quickHtml ? `<div class="tree-group-caption"><span>快捷复习</span></div>${quickHtml}` : ""}
    ${chapHtml ? `<div class="tree-group-caption"><span>按章节目录</span><span>${tree.total_questions || 0}题</span></div>${chapHtml}` : ""}
  `.trim();

  listEl.innerHTML = combined || `<div class="muted-text" style="padding:14px 8px;">未找到匹配的目录或题目</div>`;

  listEl.querySelectorAll("[data-tree-folder]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const key = btn.dataset.treeFolder;
      if (state.treeDock.openFolders.has(key)) state.treeDock.openFolders.delete(key);
      else state.treeDock.openFolders.add(key);
      renderTreeDock();
    });
  });

  listEl.querySelectorAll("[data-tree-qid]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const qid = Number(btn.dataset.treeQid);
      if (!qid) return;
      try {
        const res = await apiJson(`/api/bank/questions/${qid}`);
        const q = res.question;
        if (!q) return;
        const targetMode = state.mode === "solve" ? "solve" : "study";
        await startNewSession({
          mode: targetMode,
          question_id: q.id,
          title: q.title,
          question_text: q.content,
        });
      } catch (err) {
        showToast(`载入题目失败：${err.message}`, 3200);
      }
    });
  });
}

/* ==================== Whole Exam Paper Import Modal ==================== */

const IMPORT_CHAPTERS = [
  "函数与导数",
  "数列",
  "三角函数与解三角形",
  "平面向量与不等式",
  "解析几何",
  "概率与统计",
  "立体几何与复数",
  "综合练习",
];

function openImportPaperModal() {
  state.importPaper.parsed = [];
  $("#imp-paper-name").value = "";
  $("#imp-paper-raw").value = "";
  $("#imp-paper-images").value = "";
  $("#imp-paper-file").value = "";
  $("#imp-status").textContent = "支持自动识别题号、保留 (1)(2) 小问，并自动匹配文末或行内参考答案";
  $("#imp-preview-section").classList.add("hidden");
  $("#imp-parsed-list").innerHTML = "";
  $("#btn-imp-commit").disabled = true;
  $("#modal-import-paper").classList.remove("hidden");
}

function updateImportCommitState() {
  const checkedCount = state.importPaper.parsed.filter((q) => q.checked && (q.content || "").trim()).length;
  const ansCount = state.importPaper.parsed.filter((q) => q.checked && ((q.answer || "").trim() || (q.solution || "").trim())).length;
  const summary = $("#imp-preview-summary");
  if (summary) {
    summary.textContent = `已拆出 ${state.importPaper.parsed.length} 道题（已选 ${checkedCount} 题 · 其中 ${ansCount} 题含答案/解析）`;
  }
  const btn = $("#btn-imp-commit");
  if (btn) {
    btn.disabled = checkedCount === 0;
    btn.textContent = checkedCount > 0 ? `一键批量入库 ${checkedCount} 题并生成合集` : "一键批量入库并生成合集";
  }
}

function renderImportParsedList() {
  const listEl = $("#imp-parsed-list");
  const secEl = $("#imp-preview-section");
  if (!listEl || !secEl) return;

  const items = state.importPaper.parsed;
  if (!items.length) {
    secEl.classList.add("hidden");
    listEl.innerHTML = "";
    updateImportCommitState();
    return;
  }

  secEl.classList.remove("hidden");
  listEl.innerHTML = items
    .map(
      (q, idx) => `
      <div class="imp-q-card ${q.checked ? "" : "unchecked"}" data-imp-idx="${idx}">
        <div class="imp-q-head">
          <input type="checkbox" class="q-select-check" data-imp-chk="${idx}" ${q.checked ? "checked" : ""} />
          <strong style="font-size:12px;color:var(--accent);">#${idx + 1}</strong>
          <input type="text" class="imp-q-title-in" data-imp-title="${idx}" value="${escapeHtml(q.title)}" />
          <select class="imp-q-chap-sel" data-imp-chap="${idx}">
            ${IMPORT_CHAPTERS.map((ch) => `<option value="${ch}" ${q.chapter === ch ? "selected" : ""}>${ch}</option>`).join("")}
          </select>
          <button type="button" class="btn-ghost" data-imp-edit="${idx}" style="font-size:11.5px;padding:3px 7px;">${q.editing ? "完成编辑" : "✎ 编辑"}</button>
          ${idx > 0 ? `<button type="button" class="btn-ghost" data-imp-merge="${idx}" style="font-size:11.5px;padding:3px 7px;" title="合并到上一题（修正大题被误拆）">↑ 合并到上一题</button>` : ""}
          <button type="button" class="btn-ghost" data-imp-del="${idx}" style="font-size:11.5px;padding:3px 6px;color:var(--red);" title="移除此题">✕</button>
        </div>

        ${
          q.editing
            ? `<textarea class="imp-q-edit-area" data-imp-content="${idx}" placeholder="题干内容...">${escapeHtml(q.content)}</textarea>
               <input type="text" class="imp-q-title-in" data-imp-ans="${idx}" value="${escapeHtml(q.answer || "")}" placeholder="参考答案（可选）" />`
            : `<div class="imp-q-preview">${renderMarkdownMath(q.content)}</div>
               ${
                 q.answer || q.solution
                   ? `<div class="muted-text" style="display:flex;gap:10px;flex-wrap:wrap;">
                        ${q.answer ? `<span><strong>已匹配答案：</strong>${escapeHtml(q.answer.slice(0, 60))}</span>` : ""}
                        ${q.solution ? `<span>含解析 (${q.solution.length} 字)</span>` : ""}
                      </div>`
                   : ""
               }`
        }
      </div>
    `
    )
    .join("");

  listEl.querySelectorAll("[data-imp-chk]").forEach((el) => {
    el.addEventListener("change", () => {
      const idx = Number(el.dataset.impChk);
      state.importPaper.parsed[idx].checked = el.checked;
      el.closest(".imp-q-card")?.classList.toggle("unchecked", !el.checked);
      updateImportCommitState();
    });
  });

  listEl.querySelectorAll("[data-imp-title]").forEach((el) => {
    el.addEventListener("input", () => {
      state.importPaper.parsed[Number(el.dataset.impTitle)].title = el.value;
    });
  });

  listEl.querySelectorAll("[data-imp-chap]").forEach((el) => {
    el.addEventListener("change", () => {
      state.importPaper.parsed[Number(el.dataset.impChap)].chapter = el.value;
    });
  });

  listEl.querySelectorAll("[data-imp-content]").forEach((el) => {
    el.addEventListener("input", () => {
      state.importPaper.parsed[Number(el.dataset.impContent)].content = el.value;
      updateImportCommitState();
    });
  });

  listEl.querySelectorAll("[data-imp-ans]").forEach((el) => {
    el.addEventListener("input", () => {
      state.importPaper.parsed[Number(el.dataset.impAns)].answer = el.value;
      updateImportCommitState();
    });
  });

  listEl.querySelectorAll("[data-imp-edit]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const idx = Number(btn.dataset.impEdit);
      state.importPaper.parsed[idx].editing = !state.importPaper.parsed[idx].editing;
      renderImportParsedList();
    });
  });

  listEl.querySelectorAll("[data-imp-merge]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const idx = Number(btn.dataset.impMerge);
      if (idx <= 0) return;
      const cur = state.importPaper.parsed[idx];
      const prev = state.importPaper.parsed[idx - 1];
      prev.content = `${prev.content}\n${cur.content}`.trim();
      if (!prev.answer && cur.answer) prev.answer = cur.answer;
      if (cur.solution) prev.solution = `${prev.solution || ""}\n${cur.solution}`.trim();
      state.importPaper.parsed.splice(idx, 1);
      renderImportParsedList();
      showToast("已合并到上一题");
    });
  });

  listEl.querySelectorAll("[data-imp-del]").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.importPaper.parsed.splice(Number(btn.dataset.impDel), 1);
      renderImportParsedList();
    });
  });

  updateImportCommitState();
}

async function parseImportedPaper(extraPayload = {}) {
  const rawText = $("#imp-paper-raw").value.trim();
  const paperName = $("#imp-paper-name").value.trim();
  const statusEl = $("#imp-status");
  if (!rawText && !extraPayload.file_base64) {
    showToast("请先粘贴试卷文字、上传 Word/TXT 或多图 OCR 识别");
    return;
  }
  if (statusEl) statusEl.textContent = "正在智能识别题号、章节与参考答案...";
  try {
    const res = await apiJson("/api/bank/parse-paper", {
      method: "POST",
      body: JSON.stringify({
        text: rawText,
        paper_name: paperName,
        ...extraPayload,
      }),
    });
    if (res.raw_text && !rawText) {
      $("#imp-paper-raw").value = res.raw_text;
    }
    if (res.paper_name && !paperName) {
      $("#imp-paper-name").value = res.paper_name;
    }
    state.importPaper.parsed = (res.questions || []).map((q) => ({
      ...q,
      checked: true,
      editing: false,
    }));
    renderImportParsedList();
    if (statusEl) {
      statusEl.textContent = `拆题完成：共识别 ${state.importPaper.parsed.length} 道题（${res.answer_count || 0} 题自动匹配到答案/解析），可微调后一键入库`;
    }
    if (!state.importPaper.parsed.length) {
      showToast("未能识别出题目，请检查文本格式", 3200);
    }
  } catch (err) {
    if (statusEl) statusEl.textContent = `拆题失败：${err.message}`;
    showToast(err.message, 3600);
  }
}

function initTreeDockAndImportListeners() {
  // Collapsible right-side Tree Dock
  $("#btn-collapse-tree-dock")?.addEventListener("click", () => setTreeDockCollapsed(true));
  $("#tree-dock-rail")?.addEventListener("click", () => setTreeDockCollapsed(false));
  $("#btn-dock-import-paper")?.addEventListener("click", openImportPaperModal);
  $("#tree-dock-search")?.addEventListener("input", (e) => {
    state.treeDock.search = e.target.value || "";
    renderTreeDock();
  });

  // Whole Exam Paper Import Modal
  $("#imp-color-picker")?.querySelectorAll(".swatch").forEach((sw) => {
    sw.addEventListener("click", () => {
      $("#imp-color-picker").querySelectorAll(".swatch").forEach((x) => x.classList.remove("active"));
      sw.classList.add("active");
      state.importPaper.color = sw.dataset.color;
    });
  });

  $("#btn-imp-parse")?.addEventListener("click", () => parseImportedPaper());

  // Multi-image OCR batch scan for whole paper
  $("#imp-paper-images")?.addEventListener("change", async (e) => {
    const files = Array.from(e.target.files || []).sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
    if (!files.length || state.importPaper.ocrBusy) return;
    state.importPaper.ocrBusy = true;
    const statusEl = $("#imp-status");
    const chunks = [];
    const existing = $("#imp-paper-raw").value.trim();
    if (existing) chunks.push(existing);

    try {
      for (let i = 0; i < files.length; i++) {
        if (statusEl) {
          statusEl.textContent = `正在调用本地 Xiaomi-OCR-0 识别第 ${i + 1} / ${files.length} 页（${files[i].name}）...`;
        }
        const dataUrl = await fileToDataUrl(files[i]);
        const res = await apiJson("/api/ocr", {
          method: "POST",
          body: JSON.stringify({ image_data: dataUrl }),
        });
        if (res.text && res.text.trim()) {
          chunks.push(res.text.trim());
          $("#imp-paper-raw").value = chunks.join("\n\n");
        }
      }
      if (!$("#imp-paper-name").value.trim() && files[0]?.name) {
        const stem = files[0].name.replace(/\.[^.]+$/, "").replace(/[-_（(]?\d+[）)]?$/, "");
        if (stem.length >= 2) $("#imp-paper-name").value = stem.slice(0, 32);
      }
      await parseImportedPaper();
    } catch (err) {
      if (statusEl) statusEl.textContent = `多图识别失败：${err.message}`;
      showToast(`多图 OCR 失败：${err.message}`, 3600);
    } finally {
      state.importPaper.ocrBusy = false;
      e.target.value = "";
    }
  });

  // Word (.docx) / TXT / MD file upload
  $("#imp-paper-file")?.addEventListener("change", async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const statusEl = $("#imp-status");
    if (statusEl) statusEl.textContent = `正在解析文件「${file.name}」...`;
    try {
      const dataUrl = await fileToDataUrl(file);
      $("#imp-paper-raw").value = "";
      await parseImportedPaper({ file_name: file.name, file_base64: dataUrl });
    } catch (err) {
      if (statusEl) statusEl.textContent = `读取文件失败：${err.message}`;
      showToast(err.message, 3600);
    } finally {
      e.target.value = "";
    }
  });

  $("#btn-imp-toggle-all")?.addEventListener("click", () => {
    const allChecked = state.importPaper.parsed.every((q) => q.checked);
    state.importPaper.parsed.forEach((q) => { q.checked = !allChecked; });
    renderImportParsedList();
  });

  $("#btn-imp-commit")?.addEventListener("click", async () => {
    const colName = $("#imp-paper-name").value.trim() || "自定义导入试卷";
    const selected = state.importPaper.parsed.filter((q) => q.checked && (q.content || "").trim());
    if (!selected.length) {
      showToast("请至少勾选 1 道题目");
      return;
    }
    const btn = $("#btn-imp-commit");
    btn.disabled = true;
    btn.textContent = "正在批量入库...";
    try {
      const res = await apiJson("/api/bank/import-paper", {
        method: "POST",
        body: JSON.stringify({
          collection_name: colName,
          color: state.importPaper.color,
          questions: selected,
        }),
      });
      $("#modal-import-paper").classList.add("hidden");
      if (res.tree) state.treeDock.data = res.tree;
      if (res.collection?.id) {
        state.treeDock.openFolders.add(`col:${res.collection.id}`);
        state.treeDock.collapsed = false;
      }
      await loadBank();
      renderWorkspace();
      showToast(`已成功导入 ${res.imported_count} 道题到「${res.collection?.name || colName}」，右侧目录已更新！`, 4000);
    } catch (err) {
      showToast(`导入失败：${err.message}`, 3600);
    } finally {
      updateImportCommitState();
    }
  });
}

async function boot() {
  initGlobalListeners();
  window.addEventListener("katex-ready", () => {
    renderWorkspace();
  });
  await Promise.all([refreshEngine(), loadSessions(), loadBank()]);
  renderWorkspace();
  setInterval(refreshEngine, 4500);
}

boot();
