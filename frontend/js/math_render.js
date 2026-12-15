/**
 * Offline-capable Markdown + LaTeX formula renderer for High School Mathematics.
 * Uses KaTeX automatically if present on window.katex; otherwise renders clean HTML math 100% offline.
 */

const SYMBOLS = {
  "\\alpha": "α", "\\beta": "β", "\\gamma": "γ", "\\delta": "δ", "\\Delta": "Δ",
  "\\theta": "θ", "\\lambda": "λ", "\\mu": "μ", "\\pi": "π", "\\sigma": "σ",
  "\\varphi": "φ", "\\phi": "ϕ", "\\omega": "ω", "\\Omega": "Ω", "\\Sigma": "Σ",
  "\\infty": "∞", "\\le": "≤", "\\leq": "≤", "\\leqslant": "≤", "\\ge": "≥", "\\geq": "≥", "\\geqslant": "≥",
  "\\ne": "≠", "\\neq": "≠", "\\approx": "≈", "\\equiv": "≡", "\\pm": "±",
  "\\times": "×", "\\cdot": "·", "\\div": "÷", "\\in": "∈", "\\notin": "∉",
  "\\subset": "⊂", "\\subseteq": "⊆", "\\cup": "∪", "\\cap": "∩", "\\emptyset": "∅",
  "\\Rightarrow": "⇒", "\\Leftarrow": "⇐", "\\Leftrightarrow": "⇔", "\\to": "→", "\\rightarrow": "→",
  "\\Longrightarrow": "⟹", "\\Longleftarrow": "⟸", "\\Longleftrightarrow": "⟺", "\\longrightarrow": "⟶",
  "\\perp": "⊥", "\\parallel": "∥", "\\angle": "∠", "\\triangle": "△", "\\circ": "°",
  "\\forall": "∀", "\\exists": "∃", "\\cdots": "⋯", "\\dots": "…", "\\ldots": "…",
  "\\sum": "∑", "\\prod": "∏", "\\int": "∫", "\\partial": "∂",
  "\\{": "{", "\\}": "}", "\\%": "%", "\\,": " ", "\\;": " ", "\\:": " ", "\\quad": "  ", "\\qquad": "    ",
  "\\left": "", "\\right": "", "\\Big": "", "\\big": "", "\\bigl": "", "\\bigr": "", "\\Bigl": "", "\\Bigr": "", "\\biggl": "", "\\biggr": "",
};

const FUNCTIONS = ["sin", "cos", "tan", "cot", "ln", "log", "exp", "lim", "min", "max"];

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function readGroup(src, idx) {
  while (idx < src.length && src[idx] === " ") idx++;
  if (idx >= src.length) return ["", idx];
  if (src[idx] === "{") {
    let depth = 0;
    const start = idx + 1;
    for (let i = idx; i < src.length; i++) {
      if (src[i] === "{") depth++;
      else if (src[i] === "}") {
        depth--;
        if (depth === 0) return [src.slice(start, i), i + 1];
      }
    }
    return [src.slice(start), src.length];
  }
  if (src[idx] === "\\") {
    const m = /^\\[a-zA-Z]+/.exec(src.slice(idx));
    if (m) return [m[0], idx + m[0].length];
  }
  return [src[idx], idx + 1];
}

function renderLatexOffline(tex) {
  let out = "";
  let i = 0;
  const s = tex.trim();

  while (i < s.length) {
    const ch = s[i];

    if (ch === "\\") {
      // Special commands with arguments
      if (s.startsWith("\\frac", i)) {
        const [num, n1] = readGroup(s, i + 5);
        const [den, n2] = readGroup(s, n1);
        out += `<span class="math-frac"><span class="num">${renderLatexOffline(num)}</span><span class="den">${renderLatexOffline(den)}</span></span>`;
        i = n2;
        continue;
      }
      if (s.startsWith("\\sqrt", i)) {
        const [rad, n1] = readGroup(s, i + 5);
        out += `<span class="math-sqrt">√<span class="rad">${renderLatexOffline(rad)}</span></span>`;
        i = n1;
        continue;
      }
      if (s.startsWith("\\mathbb", i)) {
        const [arg, n1] = readGroup(s, i + 7);
        const bb = { R: "ℝ", N: "ℕ", Z: "ℤ", Q: "ℚ", C: "ℂ" }[arg.trim()] || escapeHtml(arg);
        out += `<strong>${bb}</strong>`;
        i = n1;
        continue;
      }
      if (s.startsWith("\\overrightarrow", i) || s.startsWith("\\vec", i)) {
        const len = s.startsWith("\\overrightarrow", i) ? 15 : 4;
        const [arg, n1] = readGroup(s, i + len);
        out += `<span class="math-vec">${renderLatexOffline(arg)}</span>`;
        i = n1;
        continue;
      }
      if (s.startsWith("\\boxed", i)) {
        const [arg, n1] = readGroup(s, i + 6);
        out += `<span class="math-boxed">${renderLatexOffline(arg)}</span>`;
        i = n1;
        continue;
      }
      if (s.startsWith("\\text", i) || s.startsWith("\\mathrm", i)) {
        const len = s.startsWith("\\mathrm", i) ? 7 : 5;
        const [arg, n1] = readGroup(s, i + len);
        out += `<span>${escapeHtml(arg)}</span>`;
        i = n1;
        continue;
      }

      // Named math functions
      let matchedFn = false;
      for (const fn of FUNCTIONS) {
        if (s.startsWith("\\" + fn, i) && !/[a-zA-Z]/.test(s[i + fn.length + 1] || "")) {
          out += `<span style="font-style:normal">${fn}</span>`;
          i += fn.length + 1;
          matchedFn = true;
          break;
        }
      }
      if (matchedFn) continue;

      // Known symbols
      const m = /^\\([a-zA-Z]+|[^a-zA-Z])/.exec(s.slice(i));
      if (m) {
        const cmd = m[0];
        if (cmd in SYMBOLS) {
          out += SYMBOLS[cmd];
        } else {
          out += escapeHtml(cmd.slice(1));
        }
        i += cmd.length;
        continue;
      }
    }

    if (ch === "^") {
      const [sup, n1] = readGroup(s, i + 1);
      out += `<sup>${renderLatexOffline(sup)}</sup>`;
      i = n1;
      continue;
    }

    if (ch === "_") {
      const [sub, n1] = readGroup(s, i + 1);
      out += `<sub>${renderLatexOffline(sub)}</sub>`;
      i = n1;
      continue;
    }

    if (ch === "{" || ch === "}") {
      i++;
      continue;
    }

    out += escapeHtml(ch);
    i++;
  }

  return out;
}

export function renderMath(tex, display = false) {
  if (window.katex && typeof window.katex.renderToString === "function") {
    try {
      return window.katex.renderToString(tex, {
        displayMode: display,
        throwOnError: false,
        output: "html",
      });
    } catch {
      // fallback to offline renderer
    }
  }
  const html = renderLatexOffline(tex);
  return display
    ? `<span class="math-display">${html}</span>`
    : `<span class="math-inline">${html}</span>`;
}

export function renderMarkdownMath(rawText) {
  if (!rawText) return "";
  const placeholders = [];
  const hold = (html) => {
    const id = `@@MATH_${placeholders.length}@@`;
    placeholders.push(html);
    return id;
  };

  let text = String(rawText);

  // 1. Protect fenced code blocks
  text = text.replace(/```(\w*)\n([\s\S]*?)```/g, (_, _lang, code) =>
    hold(`<pre style="background:#F4F1EA;padding:10px 12px;border-radius:8px;overflow:auto;font-size:12.5px"><code>${escapeHtml(code.trim())}</code></pre>`)
  );

  // 2. Display math $$...$$ and \[...\]
  text = text.replace(/\$\$([\s\S]+?)\$\$/g, (_, tex) => hold(renderMath(tex, true)));
  text = text.replace(/\\\[([\s\S]+?)\\\]/g, (_, tex) => hold(renderMath(tex, true)));

  // 3. Inline math $...$ and \(...\)
  text = text.replace(/\\\((.+?)\\\)/g, (_, tex) => hold(renderMath(tex, false)));
  text = text.replace(/\$([^$\n]+?)\$/g, (_, tex) => hold(renderMath(tex, false)));

  // 4. Escape HTML for prose
  text = escapeHtml(text);

  // 5. Inline markdown formatting
  text = text.replace(/`([^`]+)`/g, "<code>$1</code>");
  text = text.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
  text = text.replace(/\*([^*]+)\*/g, "<em>$1</em>");

  // 6. Block-level markdown
  const lines = text.split("\n");
  const htmlLines = [];
  let inUl = false;

  const closeList = () => {
    if (inUl) {
      htmlLines.push("</ul>");
      inUl = false;
    }
  };

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) {
      closeList();
      continue;
    }
    if (trimmed.startsWith("### ")) {
      closeList();
      htmlLines.push(`<h4>${trimmed.slice(4)}</h4>`);
    } else if (trimmed.startsWith("## ")) {
      closeList();
      htmlLines.push(`<h3>${trimmed.slice(3)}</h3>`);
    } else if (trimmed.startsWith("&gt; ")) {
      closeList();
      htmlLines.push(`<blockquote>${trimmed.slice(5)}</blockquote>`);
    } else if (/^[-*•]\s+/.test(trimmed)) {
      if (!inUl) {
        htmlLines.push("<ul>");
        inUl = true;
      }
      htmlLines.push(`<li>${trimmed.replace(/^[-*•]\s+/, "")}</li>`);
    } else {
      closeList();
      htmlLines.push(`<p>${trimmed}</p>`);
    }
  }
  closeList();

  let html = htmlLines.join("\n");
  placeholders.forEach((snippet, idx) => {
    html = html.replace(`@@MATH_${idx}@@`, snippet);
  });
  return `<div class="md-body">${html}</div>`;
}

/**
 * Render mixed Chinese + LaTeX text with clickable formula spans carrying exact
 * source offsets [start, end] so clicking any formula opens visual 2D editing.
 */
export function renderInteractiveMathPreview(rawText) {
  const src = String(rawText || "");
  if (!src.trim()) return "";

  const tokenRe = /\$\$([\s\S]+?)\$\$|\\\[([\s\S]+?)\\\]|\\\((.+?)\\\)|\$([^$\n]+?)\$/g;
  let out = "";
  let lastIdx = 0;
  let match;
  let mathCount = 0;

  while ((match = tokenRe.exec(src)) !== null) {
    const start = match.index;
    const end = start + match[0].length;
    if (start > lastIdx) {
      out += escapeHtml(src.slice(lastIdx, start)).replace(/\n/g, "<br/>");
    }
    const isDisplay = match[1] !== undefined || match[2] !== undefined;
    const tex = (match[1] ?? match[2] ?? match[3] ?? match[4] ?? "").trim();
    const rendered = renderMath(tex, isDisplay);
    mathCount += 1;
    out += `<span class="editable-math ${isDisplay ? "is-display" : ""}" data-math-start="${start}" data-math-end="${end}" data-math-display="${isDisplay ? "1" : "0"}" title="点击可视化编辑此公式">${rendered}</span>`;
    lastIdx = end;
  }

  if (lastIdx < src.length) {
    out += escapeHtml(src.slice(lastIdx)).replace(/\n/g, "<br/>");
  }

  return `<div class="live-math-preview-body" data-math-count="${mathCount}">${out}</div>`;
}
