/**
 * Mathematica-style 2D Visual Math Input + Offline Handwriting OCR Canvas
 * Powered by local offline MathLive (<math-field>) + KaTeX + Xiaomi-OCR-0.
 */
import { apiJson } from "./api.js";
import { renderInteractiveMathPreview, renderMath } from "./math_render.js";

/* ==================== High-School Math Visual Palette ==================== */
const PALETTE_CATEGORIES = [
  {
    id: "common",
    label: "高频模板",
    items: [
      { label: "\\frac{\\square}{\\square}", insert: "\\frac{#@}{#?}", tip: "分式 (Ctrl+/)" },
      { label: "\\sqrt{\\square}", insert: "\\sqrt{#@}", tip: "平方根 (Ctrl+2)" },
      { label: "\\sqrt[n]{\\square}", insert: "\\sqrt[#?]{#@}", tip: "n 次方根" },
      { label: "x^{\\square}", insert: "#@^{#?}", tip: "上标/幂 (Ctrl+6)" },
      { label: "a_{\\square}", insert: "#@_{#?}", tip: "下标 (Ctrl+-)" },
      { label: "|\\square|", insert: "\\left|#@\\right|", tip: "绝对值" },
      { label: "(\\square)", insert: "\\left(#@\\right)", tip: "自适应括号" },
      { label: "\\overrightarrow{AB}", insert: "\\overrightarrow{#@}", tip: "向量" },
      { label: "f'(x)", insert: "f'(#@)", tip: "导函数" },
      { label: "\\lim_{x\\to a}", insert: "\\lim_{#0 \\to #?}", tip: "极限" },
      { label: "\\int_{a}^{b}", insert: "\\int_{#0}^{#?}", tip: "定积分" },
      { label: "\\sum_{i=1}^{n}", insert: "\\sum_{#0}^{#?}", tip: "求和" },
      { label: "\\begin{cases}a\\\\b\\end{cases}", insert: "\\begin{cases} #0 \\\\ #? \\end{cases}", tip: "分段函数/方程组" },
      { label: "\\mathrm{C}_{n}^{m}", insert: "\\mathrm{C}_{#0}^{#?}", tip: "组合数" },
      { label: "\\log_{a}x", insert: "\\log_{#0}{#?}", tip: "对数" },
      { label: "e^{\\square}", insert: "e^{#@}", tip: "自然指数" },
    ],
  },
  {
    id: "ops",
    label: "关系与运算",
    items: [
      { label: "\\le", insert: "\\le ", tip: "小于等于 (<=)" },
      { label: "\\ge", insert: "\\ge ", tip: "大于等于 (>=)" },
      { label: "\\ne", insert: "\\ne ", tip: "不等于 (!=)" },
      { label: "\\approx", insert: "\\approx ", tip: "约等于" },
      { label: "\\equiv", insert: "\\equiv ", tip: "恒等于" },
      { label: "\\pm", insert: "\\pm ", tip: "正负号 (+-)" },
      { label: "\\times", insert: "\\times ", tip: "乘号" },
      { label: "\\cdot", insert: "\\cdot ", tip: "点乘" },
      { label: "\\div", insert: "\\div ", tip: "除号" },
      { label: "\\infty", insert: "\\infty ", tip: "无穷大 (inf)" },
      { label: "+\\infty", insert: "+\\infty ", tip: "正无穷" },
      { label: "-\\infty", insert: "-\\infty ", tip: "负无穷" },
      { label: "\\to", insert: "\\to ", tip: "趋于/映射 (->)" },
      { label: "\\Rightarrow", insert: "\\Rightarrow ", tip: "推出 (=>)" },
      { label: "\\Leftrightarrow", insert: "\\Leftrightarrow ", tip: "充要 (<=>)" },
      { label: "\\because", insert: "\\because ", tip: "因为" },
      { label: "\\therefore", insert: "\\therefore ", tip: "所以" },
      { label: "\\cdots", insert: "\\cdots ", tip: "省略号" },
    ],
  },
  {
    id: "sets",
    label: "集合与逻辑",
    items: [
      { label: "\\in", insert: "\\in ", tip: "属于" },
      { label: "\\notin", insert: "\\notin ", tip: "不属于" },
      { label: "\\subseteq", insert: "\\subseteq ", tip: "包含于" },
      { label: "\\subsetneq", insert: "\\subsetneq ", tip: "真包含于" },
      { label: "\\cup", insert: "\\cup ", tip: "并集" },
      { label: "\\cap", insert: "\\cap ", tip: "交集" },
      { label: "\\varnothing", insert: "\\varnothing ", tip: "空集" },
      { label: "\\complement_U A", insert: "\\complement_{#0}#?", tip: "补集" },
      { label: "\\forall", insert: "\\forall ", tip: "任意 (forall)" },
      { label: "\\exists", insert: "\\exists ", tip: "存在 (exists)" },
      { label: "\\mathbb{R}", insert: "\\mathbb{R}", tip: "实数集" },
      { label: "\\mathbb{N}", insert: "\\mathbb{N}", tip: "自然数集" },
      { label: "\\mathbb{N}^*", insert: "\\mathbb{N}^*", tip: "正整数集" },
      { label: "\\mathbb{Z}", insert: "\\mathbb{Z}", tip: "整数集" },
      { label: "\\mathbb{Q}", insert: "\\mathbb{Q}", tip: "有理数集" },
      { label: "\\mathbb{C}", insert: "\\mathbb{C}", tip: "复数集" },
    ],
  },
  {
    id: "func",
    label: "函数与数列",
    items: [
      { label: "\\sin", insert: "\\sin ", tip: "正弦" },
      { label: "\\cos", insert: "\\cos ", tip: "余弦" },
      { label: "\\tan", insert: "\\tan ", tip: "正切" },
      { label: "\\ln", insert: "\\ln ", tip: "自然对数" },
      { label: "\\lg", insert: "\\lg ", tip: "常用对数" },
      { label: "f(x)", insert: "f(x)", tip: "函数 f(x)" },
      { label: "a_n", insert: "a_n", tip: "数列通项" },
      { label: "S_n", insert: "S_n", tip: "前 n 项和" },
      { label: "(a,b)", insert: "(#0, #?)", tip: "开区间" },
      { label: "[a,b]", insert: "[#0, #?]", tip: "闭区间" },
      { label: "(0,+\\infty)", insert: "(0, +\\infty)", tip: "正实数区间" },
      { label: "(-\\infty,+\\infty)", insert: "(-\\infty, +\\infty)", tip: "全体实数区间" },
      { label: "\\frac{\\pi}{2}", insert: "\\frac{\\pi}{2}", tip: "π/2" },
      { label: "\\frac{\\pi}{3}", insert: "\\frac{\\pi}{3}", tip: "π/3" },
      { label: "\\frac{\\pi}{4}", insert: "\\frac{\\pi}{4}", tip: "π/4" },
      { label: "\\frac{\\pi}{6}", insert: "\\frac{\\pi}{6}", tip: "π/6" },
    ],
  },
  {
    id: "geom",
    label: "几何与希腊",
    items: [
      { label: "\\alpha", insert: "\\alpha ", tip: "alpha (Esc a Esc)" },
      { label: "\\beta", insert: "\\beta ", tip: "beta (Esc b Esc)" },
      { label: "\\gamma", insert: "\\gamma ", tip: "gamma (Esc g Esc)" },
      { label: "\\theta", insert: "\\theta ", tip: "theta (Esc th Esc)" },
      { label: "\\lambda", insert: "\\lambda ", tip: "lambda (Esc l Esc)" },
      { label: "\\mu", insert: "\\mu ", tip: "mu (Esc m Esc)" },
      { label: "\\pi", insert: "\\pi ", tip: "pi (Esc pi Esc)" },
      { label: "\\omega", insert: "\\omega ", tip: "omega (Esc w Esc)" },
      { label: "\\varphi", insert: "\\varphi ", tip: "varphi" },
      { label: "\\Delta", insert: "\\Delta ", tip: "Delta (Esc D Esc)" },
      { label: "\\angle", insert: "\\angle ", tip: "角" },
      { label: "\\triangle", insert: "\\triangle ", tip: "三角形" },
      { label: "\\perp", insert: "\\perp ", tip: "垂直" },
      { label: "\\parallel", insert: "\\parallel ", tip: "平行" },
      { label: "\\cong", insert: "\\cong ", tip: "全等" },
      { label: "\\sim", insert: "\\sim ", tip: "相似" },
      { label: "^\\circ", insert: "^\\circ", tip: "角度符号" },
      { label: "\\odot", insert: "\\odot ", tip: "圆" },
    ],
  },
];

/* ==================== Mathematica Esc ... Esc Alias Map ==================== */
const ESC_ALIASES = {
  a: "\\alpha",
  alpha: "\\alpha",
  b: "\\beta",
  beta: "\\beta",
  g: "\\gamma",
  gamma: "\\gamma",
  d: "\\delta",
  D: "\\Delta",
  Delta: "\\Delta",
  th: "\\theta",
  theta: "\\theta",
  l: "\\lambda",
  lambda: "\\lambda",
  m: "\\mu",
  pi: "\\pi",
  p: "\\pi",
  w: "\\omega",
  omega: "\\omega",
  phi: "\\varphi",
  inf: "\\infty",
  oo: "\\infty",
  int: "\\int_{#0}^{#?}",
  sum: "\\sum_{#0}^{#?}",
  lim: "\\lim_{#0 \\to #?}",
  frac: "\\frac{#@}{#?}",
  sqrt: "\\sqrt{#@}",
  vec: "\\overrightarrow{#@}",
  cases: "\\begin{cases} #0 \\\\ #? \\end{cases}",
  "<=": "\\le",
  ">=": "\\ge",
  "!=": "\\ne",
  "==": "\\equiv",
  "~=": "\\approx",
  "+-": "\\pm",
  "->": "\\to",
  "=>": "\\Rightarrow",
  "<=>": "\\Leftrightarrow",
  in: "\\in",
  notin: "\\notin",
  sub: "\\subseteq",
  un: "\\cup",
  union: "\\cup",
  inter: "\\cap",
  empty: "\\varnothing",
  fa: "\\forall",
  forall: "\\forall",
  ex: "\\exists",
  exists: "\\exists",
  perp: "\\perp",
  "//": "\\parallel",
  deg: "^\\circ",
  ang: "\\angle",
  tri: "\\triangle",
  R: "\\mathbb{R}",
  N: "\\mathbb{N}",
  Z: "\\mathbb{Z}",
  Q: "\\mathbb{Q}",
  C: "\\mathbb{C}",
  bc: "\\because",
  tf: "\\therefore",
};

/* ==================== Studio State ==================== */
const studio = {
  mounted: false,
  open: false,
  tab: "visual",          // visual | draw
  activeCat: "common",
  displayMode: false,     // false = inline $...$, true = display $$...$$
  showSource: false,
  targetEl: null,
  onAfterInsert: null,
  editRange: null,        // null or { start, end } when editing an existing formula
  escActive: false,
  escBuffer: "",
  // Handwriting canvas state
  strokes: [],            // Array<{ width, points: Array<{x,y}> }>
  currentStroke: null,
  penWidth: 3.4,
  ocrBusy: false,
  lastOcrText: "",
};

let toastFn = (msg) => console.log("[MathStudio]", msg);

export function configureMathStudio({ onToast } = {}) {
  if (typeof onToast === "function") toastFn = onToast;
}

function getEl(id) {
  return document.getElementById(id);
}

function configureMathfieldElement(mf) {
  if (!mf) return;
  try {
    if (window.MathfieldElement) {
      window.MathfieldElement.fontsDirectory = "/vendor/katex/fonts";
      window.MathfieldElement.soundsDirectory = null;
    }
    mf.mathVirtualKeyboardPolicy = "manual";
    mf.smartFence = true;
    mf.smartSuperscript = true;
    mf.removeExtraneousParentheses = false;
    mf.inlineShortcuts = {
      ...(mf.inlineShortcuts || {}),
      ">=": "\\ge",
      "<=": "\\le",
      "!=": "\\ne",
      "->": "\\to",
      "=>": "\\Rightarrow",
      "<=>": "\\Leftrightarrow",
      "+-": "\\pm",
      inf: "\\infty",
      notin: "\\notin",
      empty: "\\varnothing",
      forall: "\\forall",
      exists: "\\exists",
      perp: "\\perp",
      para: "\\parallel",
      deg: "^\\circ",
      ang: "\\angle",
      tri: "\\triangle",
      bc: "\\because",
      tf: "\\therefore",
    };
  } catch {
    // ignore if MathLive not upgraded yet
  }
}

function isMathLiveReady() {
  return Boolean(window.customElements && window.customElements.get("math-field"));
}

function getCurrentLatex() {
  const mf = getEl("ms-mathfield");
  if (mf && isMathLiveReady()) {
    return String(mf.value || "").trim();
  }
  const src = getEl("ms-source-input");
  return src ? src.value.trim() : "";
}

function setCurrentLatex(tex) {
  const clean = String(tex || "");
  const mf = getEl("ms-mathfield");
  if (mf && isMathLiveReady()) {
    mf.value = clean;
  }
  const src = getEl("ms-source-input");
  if (src) src.value = clean;
  updateFallbackPreview();
}

function insertIntoMathfield(snippet) {
  const mf = getEl("ms-mathfield");
  if (mf && isMathLiveReady() && typeof mf.executeCommand === "function") {
    mf.focus();
    mf.executeCommand(["insert", snippet, { insertionMode: "replaceSelection", selectionMode: "placeholder" }]);
    syncSourceFromMathfield();
    return;
  }
  const src = getEl("ms-source-input");
  if (src) {
    const cleaned = snippet.replace(/#@|#0|#\?/g, "");
    const start = src.selectionStart ?? src.value.length;
    const end = src.selectionEnd ?? src.value.length;
    src.value = src.value.slice(0, start) + cleaned + src.value.slice(end);
    src.focus();
    updateFallbackPreview();
  }
}

function syncSourceFromMathfield() {
  const mf = getEl("ms-mathfield");
  const src = getEl("ms-source-input");
  if (mf && src && isMathLiveReady()) {
    src.value = mf.value || "";
  }
}

function updateFallbackPreview() {
  const box = getEl("ms-fallback-preview");
  if (!box) return;
  if (isMathLiveReady()) {
    box.classList.add("hidden");
    return;
  }
  box.classList.remove("hidden");
  const tex = getCurrentLatex();
  box.innerHTML = tex ? renderMath(tex, studio.displayMode) : '<span class="muted-text">实时公式预览</span>';
}

/* ==================== Esc ... Esc Alias Helper ==================== */
function setEscState(active, buf = "") {
  studio.escActive = active;
  studio.escBuffer = buf;
  const pill = getEl("ms-esc-indicator");
  if (!pill) return;
  if (!active) {
    pill.classList.add("hidden");
    return;
  }
  pill.classList.remove("hidden");
  const match = ESC_ALIASES[buf];
  const preview = match
    ? `<span class="ms-esc-match">→ ${renderMath(match.replace(/#@|#0|#\?/g, "\\square"), false)}</span>`
    : '<span class="muted-text">输入如 a / pi / inf / int / <= 再按 Esc</span>';
  pill.innerHTML = `<strong>ESC 速记</strong> <code>${buf || "_"}</code> ${preview}`;
}

function commitEscAlias() {
  const key = studio.escBuffer.trim();
  const mapped = ESC_ALIASES[key];
  setEscState(false, "");
  if (mapped) {
    insertIntoMathfield(mapped);
    return true;
  }
  if (key) {
    toastFn(`未找到 Esc 速记「${key}」（常用：a, pi, th, inf, int, sum, <=, >=, !=, ->, in）`, 2600);
  }
  return false;
}

/* ==================== Render Palette Tabs & Buttons ==================== */
function renderPalette() {
  const tabsEl = getEl("ms-cat-tabs");
  const gridEl = getEl("ms-palette-grid");
  if (!tabsEl || !gridEl) return;

  tabsEl.innerHTML = PALETTE_CATEGORIES.map(
    (cat) => `
      <button type="button" class="ms-cat-tab ${cat.id === studio.activeCat ? "active" : ""}" data-ms-cat="${cat.id}">
        ${cat.label}
      </button>
    `
  ).join("");

  tabsEl.querySelectorAll("[data-ms-cat]").forEach((btn) => {
    btn.addEventListener("click", () => {
      studio.activeCat = btn.dataset.msCat;
      renderPalette();
    });
  });

  const activeObj = PALETTE_CATEGORIES.find((c) => c.id === studio.activeCat) || PALETTE_CATEGORIES[0];
  gridEl.innerHTML = activeObj.items
    .map(
      (item, idx) => `
      <button type="button" class="ms-sym-btn" data-ms-sym-idx="${idx}" title="${item.tip}">
        ${renderMath(item.label, false)}
      </button>
    `
    )
    .join("");

  gridEl.querySelectorAll("[data-ms-sym-idx]").forEach((btn) => {
    btn.addEventListener("mousedown", (e) => e.preventDefault()); // keep math-field focus
    btn.addEventListener("click", () => {
      const item = activeObj.items[Number(btn.dataset.msSymIdx)];
      if (item) insertIntoMathfield(item.insert);
    });
  });
}

/* ==================== Handwriting Canvas (Xiaomi-OCR-0) ==================== */
function resizeDrawCanvas() {
  const canvas = getEl("ms-draw-canvas");
  if (!canvas) return;
  const rect = canvas.getBoundingClientRect();
  if (!rect.width || !rect.height) return;
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const targetW = Math.round(rect.width * dpr);
  const targetH = Math.round(rect.height * dpr);
  if (canvas.width !== targetW || canvas.height !== targetH) {
    canvas.width = targetW;
    canvas.height = targetH;
  }
  redrawCanvas();
}

function redrawCanvas() {
  const canvas = getEl("ms-draw-canvas");
  if (!canvas) return;
  const ctx = canvas.getContext("2d");
  const dpr = canvas.width / Math.max(1, canvas.getBoundingClientRect().width);

  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.fillStyle = "#FFFDF9";
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  // Faint math notebook grid (visual only; stripped to pure white on OCR export)
  const step = Math.round(24 * dpr);
  ctx.strokeStyle = "rgba(180, 173, 158, 0.22)";
  ctx.lineWidth = 1;
  ctx.beginPath();
  for (let x = step; x < canvas.width; x += step) {
    ctx.moveTo(x + 0.5, 0);
    ctx.lineTo(x + 0.5, canvas.height);
  }
  for (let y = step; y < canvas.height; y += step) {
    ctx.moveTo(0, y + 0.5);
    ctx.lineTo(canvas.width, y + 0.5);
  }
  ctx.stroke();

  // Draw all strokes
  ctx.scale(dpr, dpr);
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.strokeStyle = "#181817";

  const drawOne = (st) => {
    if (!st.points.length) return;
    ctx.lineWidth = st.width;
    ctx.beginPath();
    if (st.points.length === 1) {
      ctx.fillStyle = "#181817";
      ctx.arc(st.points[0].x, st.points[0].y, st.width * 0.55, 0, Math.PI * 2);
      ctx.fill();
      return;
    }
    ctx.moveTo(st.points[0].x, st.points[0].y);
    for (let i = 1; i < st.points.length - 1; i++) {
      const midX = (st.points[i].x + st.points[i + 1].x) / 2;
      const midY = (st.points[i].y + st.points[i + 1].y) / 2;
      ctx.quadraticCurveTo(st.points[i].x, st.points[i].y, midX, midY);
    }
    const last = st.points[st.points.length - 1];
    ctx.lineTo(last.x, last.y);
    ctx.stroke();
  };

  for (const st of studio.strokes) drawOne(st);
  if (studio.currentStroke) drawOne(studio.currentStroke);
  ctx.restore();

  const hint = getEl("ms-draw-empty-hint");
  if (hint) {
    hint.classList.toggle("hidden", studio.strokes.length > 0 || Boolean(studio.currentStroke));
  }
}

function exportCanvasForOcr() {
  if (!studio.strokes.length) return null;
  // Compute tight bounding box around strokes + generous white padding for optimal OCR accuracy
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const st of studio.strokes) {
    for (const pt of st.points) {
      if (pt.x < minX) minX = pt.x;
      if (pt.y < minY) minY = pt.y;
      if (pt.x > maxX) maxX = pt.x;
      if (pt.y > maxY) maxY = pt.y;
    }
  }
  const pad = 32;
  const contentW = Math.max(120, maxX - minX);
  const contentH = Math.max(60, maxY - minY);
  const scale = 2; // crisp 2x export
  const out = document.createElement("canvas");
  out.width = Math.round((contentW + pad * 2) * scale);
  out.height = Math.round((contentH + pad * 2) * scale);

  const ctx = out.getContext("2d");
  ctx.fillStyle = "#FFFFFF";
  ctx.fillRect(0, 0, out.width, out.height);
  ctx.scale(scale, scale);
  ctx.translate(pad - minX, pad - minY);
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.strokeStyle = "#000000";

  for (const st of studio.strokes) {
    if (!st.points.length) continue;
    ctx.lineWidth = st.width + 0.6;
    ctx.beginPath();
    if (st.points.length === 1) {
      ctx.fillStyle = "#000000";
      ctx.arc(st.points[0].x, st.points[0].y, st.width * 0.6, 0, Math.PI * 2);
      ctx.fill();
      continue;
    }
    ctx.moveTo(st.points[0].x, st.points[0].y);
    for (let i = 1; i < st.points.length - 1; i++) {
      const midX = (st.points[i].x + st.points[i + 1].x) / 2;
      const midY = (st.points[i].y + st.points[i + 1].y) / 2;
      ctx.quadraticCurveTo(st.points[i].x, st.points[i].y, midX, midY);
    }
    const last = st.points[st.points.length - 1];
    ctx.lineTo(last.x, last.y);
    ctx.stroke();
  }

  return out.toDataURL("image/png");
}

function stripOuterMathDelimiters(text) {
  let s = String(text || "").trim();
  if (s.startsWith("$$") && s.endsWith("$$") && s.length > 4) return s.slice(2, -2).trim();
  if (s.startsWith("\\[") && s.endsWith("\\]") && s.length > 4) return s.slice(2, -2).trim();
  if (s.startsWith("\\(") && s.endsWith("\\)") && s.length > 4) return s.slice(2, -2).trim();
  if (s.startsWith("$") && s.endsWith("$") && s.length > 2 && !s.slice(1, -1).includes("$")) {
    return s.slice(1, -1).trim();
  }
  return s;
}

async function recognizeHandwriting(mode = "to_visual") {
  if (studio.ocrBusy) return;
  const imgData = exportCanvasForOcr();
  if (!imgData) {
    toastFn("请先在画板上手写公式或文字");
    return;
  }
  studio.ocrBusy = true;
  const statusEl = getEl("ms-draw-status");
  const btnVisual = getEl("btn-ms-ocr-visual");
  const btnDirect = getEl("btn-ms-ocr-direct");
  if (statusEl) statusEl.textContent = "正在调用本地 Xiaomi-OCR-0 离线识别手写内容...";
  if (btnVisual) btnVisual.disabled = true;
  if (btnDirect) btnDirect.disabled = true;

  try {
    const res = await apiJson("/api/ocr", {
      method: "POST",
      body: JSON.stringify({ image_data: imgData }),
    });
    const raw = (res.text || "").trim();
    studio.lastOcrText = raw;
    if (!raw) {
      if (statusEl) statusEl.textContent = "未识别到清晰公式，请写大一点或加深笔画重试";
      return;
    }

    if (mode === "direct") {
      insertRawTextIntoTarget(raw);
      closeMathStudio();
      toastFn(`已识别并插入手写内容（${res.elapsed_sec}s）`);
      return;
    }

    // Load into 2D MathLive visual editor so the user can visually tweak any symbol
    const stripped = stripOuterMathDelimiters(raw);
    const hasCjk = /[\u4e00-\u9fff]/.test(stripped);
    if (hasCjk) {
      // Mixed Chinese + math steps -> better to show preview and let user insert directly or inspect
      if (statusEl) {
        statusEl.innerHTML = `识别完成（${res.elapsed_sec}s，含中文混排，建议点「直接插入文本」）：<span style="margin-left:6px;">${renderInteractiveMathPreview(raw)}</span>`;
      }
      toastFn("检测到中文与公式混排，可直接点击「识别并插入文本」", 3200);
      return;
    }

    setCurrentLatex(stripped);
    switchStudioTab("visual");
    if (statusEl) statusEl.textContent = `识别完成（${res.elapsed_sec}s），已送入 2D 公式框`;
    toastFn(`手写识别成功（${res.elapsed_sec}s），可在 2D 公式框微调后按 Enter 插入`);
  } catch (err) {
    if (statusEl) statusEl.textContent = `识别失败：${err.message}`;
    toastFn(`手写识别失败：${err.message}`, 3600);
  } finally {
    studio.ocrBusy = false;
    if (btnVisual) btnVisual.disabled = false;
    if (btnDirect) btnDirect.disabled = false;
  }
}

/* ==================== Insert / Update Target Textarea ==================== */
function insertRawTextIntoTarget(snippet) {
  const el = studio.targetEl;
  if (!el) return;
  const val = el.value || "";
  let nextVal = "";
  let nextCaret = 0;

  if (studio.editRange) {
    const { start, end } = studio.editRange;
    nextVal = val.slice(0, start) + snippet + val.slice(end);
    nextCaret = start + snippet.length;
  } else {
    const start = typeof el.selectionStart === "number" ? el.selectionStart : val.length;
    const end = typeof el.selectionEnd === "number" ? el.selectionEnd : val.length;
    nextVal = val.slice(0, start) + snippet + val.slice(end);
    nextCaret = start + snippet.length;
  }

  el.value = nextVal;
  el.dispatchEvent(new Event("input", { bubbles: true }));
  el.focus();
  try {
    el.setSelectionRange(nextCaret, nextCaret);
  } catch {
    // ignore on inputs that don't support selectionRange
  }
  if (typeof studio.onAfterInsert === "function") {
    studio.onAfterInsert(nextVal);
  }
}

function commitVisualFormula() {
  const tex = getCurrentLatex();
  if (!tex) {
    toastFn("请先输入或点击模板构建公式");
    return;
  }
  const wrapped = studio.displayMode ? `\n$$\n${tex}\n$$\n` : `$${tex}$`;
  insertRawTextIntoTarget(wrapped);
  const wasEdit = Boolean(studio.editRange);
  closeMathStudio();
  toastFn(wasEdit ? "已更新该公式" : "已插入公式");
}

/* ==================== Tabs & Open/Close ==================== */
function switchStudioTab(tab) {
  studio.tab = tab;
  getEl("ms-tab-visual")?.classList.toggle("active", tab === "visual");
  getEl("ms-tab-draw")?.classList.toggle("active", tab === "draw");
  getEl("ms-pane-visual")?.classList.toggle("hidden", tab !== "visual");
  getEl("ms-pane-draw")?.classList.toggle("hidden", tab !== "draw");

  if (tab === "draw") {
    requestAnimationFrame(() => resizeDrawCanvas());
  } else {
    requestAnimationFrame(() => {
      const mf = getEl("ms-mathfield");
      if (mf && isMathLiveReady()) mf.focus();
      else getEl("ms-source-input")?.focus();
    });
  }
}

function mountMathStudio() {
  if (studio.mounted) return;
  const backdrop = getEl("math-studio-backdrop");
  if (!backdrop) return;
  studio.mounted = true;

  // Close actions
  getEl("btn-close-math-studio")?.addEventListener("click", closeMathStudio);
  backdrop.addEventListener("click", (e) => {
    if (e.target === backdrop) closeMathStudio();
  });

  // Tab switch
  getEl("ms-tab-visual")?.addEventListener("click", () => switchStudioTab("visual"));
  getEl("ms-tab-draw")?.addEventListener("click", () => switchStudioTab("draw"));

  // Inline vs Display mode
  getEl("ms-mode-inline")?.addEventListener("click", () => {
    studio.displayMode = false;
    getEl("ms-mode-inline")?.classList.add("active");
    getEl("ms-mode-display")?.classList.remove("active");
    updateFallbackPreview();
  });
  getEl("ms-mode-display")?.addEventListener("click", () => {
    studio.displayMode = true;
    getEl("ms-mode-display")?.classList.add("active");
    getEl("ms-mode-inline")?.classList.remove("active");
    updateFallbackPreview();
  });

  // Toggle LaTeX source drawer (hidden by default so novices never see raw LaTeX)
  getEl("btn-ms-toggle-source")?.addEventListener("click", () => {
    studio.showSource = !studio.showSource;
    getEl("ms-source-wrap")?.classList.toggle("hidden", !studio.showSource);
    getEl("btn-ms-toggle-source").textContent = studio.showSource ? "隐藏 LaTeX 源码" : "LaTeX 源码";
  });

  // Virtual touch keyboard toggle
  getEl("btn-ms-vkbd")?.addEventListener("click", () => {
    const mf = getEl("ms-mathfield");
    if (mf && window.mathVirtualKeyboard) {
      mf.focus();
      if (window.mathVirtualKeyboard.visible) window.mathVirtualKeyboard.hide();
      else window.mathVirtualKeyboard.show();
    } else {
      toastFn("离线虚拟键盘随 MathLive 就绪后可用");
    }
  });

  // Clear formula
  getEl("btn-ms-clear-formula")?.addEventListener("click", () => {
    setCurrentLatex("");
    setEscState(false, "");
    getEl("ms-mathfield")?.focus();
  });

  // Commit formula
  getEl("btn-ms-commit")?.addEventListener("click", commitVisualFormula);

  // Wire <math-field>
  const mf = getEl("ms-mathfield");
  if (mf) {
    configureMathfieldElement(mf);
    mf.addEventListener("input", () => {
      syncSourceFromMathfield();
      updateFallbackPreview();
    });

    // Mathematica-style hotkeys + Esc ... Esc alias mode
    mf.addEventListener(
      "keydown",
      (e) => {
        if (studio.escActive) {
          if (e.key === "Escape" || e.key === "Enter") {
            e.preventDefault();
            e.stopPropagation();
            commitEscAlias();
            return;
          }
          if (e.key === "Backspace") {
            e.preventDefault();
            e.stopPropagation();
            if (!studio.escBuffer) setEscState(false, "");
            else setEscState(true, studio.escBuffer.slice(0, -1));
            return;
          }
          if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
            e.preventDefault();
            e.stopPropagation();
            setEscState(true, studio.escBuffer + e.key);
            return;
          }
          return;
        }

        // Start Mathematica Esc alias mode
        if (e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          setEscState(true, "");
          return;
        }

        // Enter inserts directly (Shift+Enter inserts newline inside cases/matrix)
        if (e.key === "Enter" && !e.shiftKey) {
          e.preventDefault();
          e.stopPropagation();
          commitVisualFormula();
          return;
        }

        // Mathematica hotkeys: Ctrl+/ (fraction), Ctrl+2 (sqrt), Ctrl+6 (superscript), Ctrl+- (subscript)
        if ((e.ctrlKey || e.metaKey) && !e.altKey) {
          if (e.key === "/") {
            e.preventDefault();
            e.stopPropagation();
            insertIntoMathfield("\\frac{#@}{#?}");
          } else if (e.key === "2") {
            e.preventDefault();
            e.stopPropagation();
            insertIntoMathfield("\\sqrt{#@}");
          } else if (e.key === "6") {
            e.preventDefault();
            e.stopPropagation();
            insertIntoMathfield("#@^{#?}");
          } else if (e.key === "-") {
            e.preventDefault();
            e.stopPropagation();
            insertIntoMathfield("#@_{#?}");
          }
        }
      },
      true
    );
  }

  // Two-way sync from optional source textarea
  const srcInput = getEl("ms-source-input");
  srcInput?.addEventListener("input", () => {
    const mfEl = getEl("ms-mathfield");
    if (mfEl && isMathLiveReady()) {
      mfEl.value = srcInput.value;
    }
    updateFallbackPreview();
  });
  srcInput?.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      commitVisualFormula();
    }
  });

  // Wire Handwriting Canvas (Pointer Events -> Mouse + Trackpad + Touch + Apple Pencil)
  const canvas = getEl("ms-draw-canvas");
  if (canvas) {
    const getPos = (e) => {
      const rect = canvas.getBoundingClientRect();
      return { x: e.clientX - rect.left, y: e.clientY - rect.top };
    };

    canvas.addEventListener("pointerdown", (e) => {
      if (e.button !== 0 && e.pointerType === "mouse") return;
      e.preventDefault();
      canvas.setPointerCapture(e.pointerId);
      const pt = getPos(e);
      studio.currentStroke = { width: studio.penWidth, points: [pt] };
      redrawCanvas();
    });

    canvas.addEventListener("pointermove", (e) => {
      if (!studio.currentStroke) return;
      e.preventDefault();
      const pt = getPos(e);
      const pts = studio.currentStroke.points;
      const last = pts[pts.length - 1];
      if (!last || Math.hypot(pt.x - last.x, pt.y - last.y) >= 1.4) {
        pts.push(pt);
        redrawCanvas();
      }
    });

    const endStroke = () => {
      if (!studio.currentStroke) return;
      studio.strokes.push(studio.currentStroke);
      studio.currentStroke = null;
      redrawCanvas();
    };
    canvas.addEventListener("pointerup", endStroke);
    canvas.addEventListener("pointercancel", endStroke);

    window.addEventListener("resize", () => {
      if (studio.open && studio.tab === "draw") resizeDrawCanvas();
    });
  }

  // Pen size buttons
  document.querySelectorAll("[data-ms-pen]").forEach((btn) => {
    btn.addEventListener("click", () => {
      studio.penWidth = Number(btn.dataset.msPen) || 3.4;
      document.querySelectorAll("[data-ms-pen]").forEach((b) => b.classList.toggle("active", b === btn));
    });
  });

  getEl("btn-ms-draw-undo")?.addEventListener("click", () => {
    studio.strokes.pop();
    redrawCanvas();
  });

  getEl("btn-ms-draw-clear")?.addEventListener("click", () => {
    studio.strokes = [];
    studio.currentStroke = null;
    studio.lastOcrText = "";
    const statusEl = getEl("ms-draw-status");
    if (statusEl) statusEl.textContent = "支持鼠标、触控板与手写笔，识别完全离线运行（Xiaomi-OCR-0）";
    redrawCanvas();
  });

  getEl("btn-ms-ocr-visual")?.addEventListener("click", () => recognizeHandwriting("to_visual"));
  getEl("btn-ms-ocr-direct")?.addEventListener("click", () => recognizeHandwriting("direct"));

  // Re-render palette once KaTeX finishes loading if needed
  window.addEventListener("katex-ready", () => renderPalette());
  window.addEventListener("mathlive-ready", () => {
    const mfEl = getEl("ms-mathfield");
    if (mfEl) configureMathfieldElement(mfEl);
    updateFallbackPreview();
  });

  renderPalette();
}

export function openMathStudio(targetEl, options = {}) {
  mountMathStudio();
  const backdrop = getEl("math-studio-backdrop");
  if (!backdrop) return;

  studio.open = true;
  studio.targetEl = targetEl;
  studio.onAfterInsert = options.onAfterInsert || null;
  studio.editRange = options.editRange || null;
  studio.displayMode = Boolean(options.displayMode);

  // Sync mode toggles & commit label
  getEl("ms-mode-inline")?.classList.toggle("active", !studio.displayMode);
  getEl("ms-mode-display")?.classList.toggle("active", studio.displayMode);
  const commitBtn = getEl("btn-ms-commit");
  if (commitBtn) {
    commitBtn.textContent = studio.editRange ? "更新选中公式 (Enter)" : "插入到输入框 (Enter)";
  }
  const titleEl = getEl("ms-studio-title");
  if (titleEl) {
    titleEl.textContent = studio.editRange
      ? "可视化公式编辑（修改已有公式）"
      : "可视化公式与手写输入";
  }

  // If MathLive isn't ready yet, gracefully show source fallback automatically
  const mfReady = isMathLiveReady();
  getEl("ms-mathfield")?.classList.toggle("hidden", !mfReady);
  if (!mfReady) {
    studio.showSource = true;
    getEl("ms-source-wrap")?.classList.remove("hidden");
  } else {
    configureMathfieldElement(getEl("ms-mathfield"));
    getEl("ms-source-wrap")?.classList.toggle("hidden", !studio.showSource);
  }

  setEscState(false, "");
  setCurrentLatex(options.initialLatex || "");
  renderPalette();

  backdrop.classList.remove("hidden");
  switchStudioTab(options.initialTab === "draw" ? "draw" : "visual");
}

export function closeMathStudio() {
  studio.open = false;
  setEscState(false, "");
  if (window.mathVirtualKeyboard && window.mathVirtualKeyboard.visible) {
    try {
      window.mathVirtualKeyboard.hide();
    } catch {
      // ignore
    }
  }
  getEl("math-studio-backdrop")?.classList.add("hidden");
}

/**
 * Attach live clickable KaTeX preview + Cmd/Ctrl+M hotkey to any textarea/input.
 * Clicking any rendered formula opens the Mathematica 2D editor pre-filled with that exact formula.
 */
export function bindMathPreview(textarea, previewBox, { onChange } = {}) {
  if (!textarea || !previewBox) return;

  const refresh = () => {
    const val = textarea.value || "";
    const hasMath = /\$\$[\s\S]+?\$\$|\\\[[\s\S]+?\\\]|\\\(.+?\\\)|\$[^$\n]+?\$/.test(val);
    if (!val.trim() || !hasMath) {
      previewBox.classList.add("hidden");
      previewBox.innerHTML = "";
      return;
    }
    previewBox.classList.remove("hidden");
    previewBox.innerHTML = `
      <div class="live-math-preview-head">
        <span>实时公式预览</span>
        <span class="muted-text">点击任意公式可直接可视化修改</span>
      </div>
      ${renderInteractiveMathPreview(val)}
    `;
  };

  textarea.addEventListener("input", refresh);
  textarea.addEventListener("keydown", (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "m") {
      e.preventDefault();
      openMathStudio(textarea, { onAfterInsert: onChange });
    }
  });

  previewBox.addEventListener("click", (e) => {
    const span = e.target.closest(".editable-math");
    if (!span) return;
    const start = Number(span.dataset.mathStart);
    const end = Number(span.dataset.mathEnd);
    const isDisplay = span.dataset.mathDisplay === "1";
    const rawSeg = (textarea.value || "").slice(start, end);
    const inner = stripOuterMathDelimiters(rawSeg);
    openMathStudio(textarea, {
      initialLatex: inner,
      displayMode: isDisplay,
      editRange: { start, end },
      onAfterInsert: onChange,
    });
  });

  window.addEventListener("katex-ready", refresh);
  refresh();
  return refresh;
}
