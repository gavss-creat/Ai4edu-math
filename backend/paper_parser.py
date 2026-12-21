"""Offline whole-exam-paper parser (zero external Python dependencies).

Supports:
- Plain text / Markdown / LaTeX exam papers (from paste or multi-page Xiaomi-OCR-0)
- .docx files via stdlib zipfile + ElementTree (extracts paragraphs + Office Math text runs)
- Intelligent Gaokao question splitting (preserves sub-questions (1)/(2) and A/B/C/D options)
- Inline or trailing Answer Key extraction & alignment by question number
- Automatic high-school math chapter, knowledge point, and difficulty inference
"""

import io
import re
import xml.etree.ElementTree as ET
import zipfile
from typing import Any

CHAPTER_RULES: list[tuple[str, list[str]]] = [
    (
        "函数与导数",
        [
            "导数", "切线", "极值", "单调", "零点", "恒成立", "f'(x)", "f(x)", "ln", "e^x",
            "奇函数", "偶函数", "定义域", "值域", "反函数", "指对", "隐零点",
        ],
    ),
    (
        "数列",
        [
            "数列", "等差", "等比", "通项", "前 n 项和", "前n项和", "S_n", "a_n", "a_{n", "S_{n",
            "递推", "错位相减", "裂项", "公比", "公差",
        ],
    ),
    (
        "三角函数与解三角形",
        [
            "三角", "正弦", "余弦", "正切", "sin", "cos", "tan", "三角形", "△", "\\triangle",
            "内角", "外接圆", "最小正周期", "振幅", "相位",
        ],
    ),
    (
        "解析几何",
        [
            "椭圆", "双曲线", "抛物线", "圆锥曲线", "离心率", "准线", "焦点", "渐近线",
            "弦长", "直线与圆", "圆心", "斜率", "轨迹方程", "动点",
        ],
    ),
    (
        "立体几何与复数",
        [
            "棱柱", "棱锥", "四面体", "正方体", "长方体", "球", "二面角", "线面角", "异面直线",
            "三视图", "体积", "表面积", "复数", "虚数", "共轭复数", "复平面",
        ],
    ),
    (
        "概率与统计",
        [
            "概率", "期望", "方差", "正态分布", "二项分布", "超几何", "分布列", "频率分布",
            "直方图", "回归", "独立性检验", "列联表", "抽样", "中位数", "百分位数", "排列", "组合",
        ],
    ),
    (
        "平面向量与不等式",
        [
            "向量", "\\overrightarrow", "\\vec", "数量积", "夹角", "基本不等式", "均值不等式",
            "线性规划", "集合", "充分", "必要", "全称", "特称", "充要条件",
        ],
    ),
]

KP_KEYWORDS: list[tuple[str, str]] = [
    ("导数", "导数综合"),
    ("切线", "切线方程"),
    ("极值", "极值与最值"),
    ("恒成立", "恒成立求参"),
    ("零点", "函数零点"),
    ("等差", "等差数列"),
    ("等比", "等比数列"),
    ("前n项和", "数列求和"),
    ("前 n 项和", "数列求和"),
    ("正弦", "正弦定理"),
    ("余弦", "余弦定理"),
    ("椭圆", "椭圆"),
    ("双曲线", "双曲线"),
    ("抛物线", "抛物线"),
    ("离心率", "离心率"),
    ("二面角", "二面角"),
    ("线面", "线面位置关系"),
    ("复数", "复数运算"),
    ("概率", "概率计算"),
    ("分布列", "分布列与期望"),
    ("正态分布", "正态分布"),
    ("向量", "平面向量"),
    ("集合", "集合运算"),
    ("基本不等式", "基本不等式"),
    ("排列", "排列组合"),
    ("组合", "排列组合"),
]


def extract_text_from_docx_bytes(raw_bytes: bytes) -> str:
    """Extract readable plain text + inline math runs from a .docx binary using Python stdlib only."""
    try:
        with zipfile.ZipFile(io.BytesIO(raw_bytes)) as zf:
            if "word/document.xml" not in zf.namelist():
                raise ValueError("不是有效的 .docx 文档（缺少 word/document.xml）")
            xml_bytes = zf.read("word/document.xml")
    except zipfile.BadZipFile as exc:
        raise ValueError("无法读取 .docx 文件，请确认文件未加密且格式正确") from exc

    root = ET.fromstring(xml_bytes)
    lines: list[str] = []

    def _local(tag: str) -> str:
        return tag.rsplit("}", 1)[-1] if "}" in tag else tag

    # Walk every paragraph <w:p> in document order
    for elem in root.iter():
        if _local(elem.tag) != "p":
            continue
        buf: list[str] = []
        for node in elem.iter():
            name = _local(node.tag)
            if name == "t" and node.text:
                buf.append(node.text)
            elif name == "tab":
                buf.append("  ")
            elif name == "br":
                buf.append("\n")
        line = "".join(buf).strip()
        if line:
            lines.append(line)

    return "\n".join(lines)


def clean_stem_snippet(content: str, max_len: int = 48) -> str:
    """Create a clean, compact one-line preview snippet of a question stem for tree docks."""
    s = str(content or "")
    s = re.sub(r"\$\$|\$|\\\(|\\\)|\\\[|\\\]", "", s)
    s = s.replace("\\{", "{").replace("\\}", "}")
    sym_map = {
        "\\cdot": "·",
        "\\times": "×",
        "\\div": "÷",
        "\\pm": "±",
        "\\le": "≤",
        "\\leq": "≤",
        "\\ge": "≥",
        "\\geq": "≥",
        "\\ne": "≠",
        "\\neq": "≠",
        "\\in": "∈",
        "\\notin": "∉",
        "\\cap": "∩",
        "\\cup": "∪",
        "\\subseteq": "⊆",
        "\\subset": "⊂",
        "\\varnothing": "∅",
        "\\emptyset": "∅",
        "\\infty": "∞",
        "\\to": "→",
        "\\rightarrow": "→",
        "\\Rightarrow": "⇒",
        "\\Leftrightarrow": "⇔",
        "\\forall": "∀",
        "\\exists": "∃",
        "\\pi": "π",
        "\\alpha": "α",
        "\\beta": "β",
        "\\theta": "θ",
        "\\lambda": "λ",
        "\\Delta": "Δ",
        "\\triangle": "△",
        "\\angle": "∠",
        "\\perp": "⊥",
        "\\parallel": "∥",
        "\\sqrt": "√",
    }
    s = re.sub(
        r"\\([a-zA-Z]+)",
        lambda m: sym_map.get("\\" + m.group(1), " " if m.group(1) in ("frac", "left", "right", "text", "mathrm", "mathbb", "overrightarrow", "vec", "quad", "qquad") else m.group(1)),
        s,
    )
    s = re.sub(r"\\[,;:!]", " ", s)
    s = re.sub(r"\s+", " ", s).strip()
    if len(s) > max_len:
        return s[:max_len].rstrip() + "…"
    return s


def infer_chapter_and_kps(text: str) -> tuple[str, list[str]]:
    lower = text.lower()
    best_chap = "综合练习"
    best_score = 0
    for chap, keywords in CHAPTER_RULES:
        score = sum(1 for kw in keywords if kw.lower() in lower)
        if score > best_score:
            best_score = score
            best_chap = chap

    kps: list[str] = []
    for kw, label in KP_KEYWORDS:
        if kw.lower() in lower and label not in kps:
            kps.append(label)
        if len(kps) >= 3:
            break
    if not kps and best_chap != "综合练习":
        kps.append(best_chap)
    return best_chap, kps


def infer_difficulty(text: str, section_hint: str, num: int) -> int:
    if any(k in text for k in ("隐零点", "恒成立", "证明", "压轴", "定点", "定值", "存在性")):
        return 4 if len(text) < 220 else 5
    if section_hint == "解答题":
        return 4 if num >= 18 else 3
    if section_hint == "多选题":
        return 4
    if section_hint == "填空题":
        return 3
    if section_hint == "选择题":
        return 2 if num <= 5 else (3 if num <= 7 else 4)
    return 3


_SECTION_HEADER_RE = re.compile(
    r"^\s*(?:#{1,4}\s*)?(?:[一二三四五六七八九十]+)[、.．\s]+([^\n]{2,60})$"
)

_ANSWER_SECTION_RE = re.compile(
    r"^\s*(?:#{1,4}\s*)?(?:【?\s*)?(?:参考答案与解析|参考答案|答案与解析|试题解析|标准答案)(?:\s*】)?\s*$",
    re.MULTILINE,
)

# Top-level question start at line start: "1.", "1．", "1、", "1)", "第1题", "【例1】", "【题1】"
# Deliberately excludes "(1)" / "（1）" so sub-questions inside big problems stay together!
_QUESTION_START_RE = re.compile(
    r"^\s*(?:#{1,4}\s*)?(?:第\s*(\d{1,2})\s*题[：:、.．\s]*|【\s*(?:例|题|变式)\s*(\d{1,2})\s*】[：:、.．\s]*|(\d{1,2})\s*(?:[\.．、\)]|(?:\s+[\u4e00-\u9fff（(【$])))"
)

_BOILERPLATE_RE = re.compile(
    r"^\s*(?:绝密\s*[★*]\s*启用前|注意事项|本试卷共|考试时间|满分\s*\d+|姓名[:：]|准考证号|一、\s*选择|二、\s*选择|三、\s*填空|四、\s*解答)"
)


def _extract_trailing_answers(ans_text: str) -> dict[int, tuple[str, str]]:
    """Parse a trailing Answer Key section into {question_num: (answer, solution)}."""
    results: dict[int, tuple[str, str]] = {}
    if not ans_text.strip():
        return results

    # Handle compact single-line choice keys like "1.A 2.B 3.C 4.D" or "1-5: ABCDA"
    compact_matches = list(re.finditer(r"(?:^|\s)(\d{1,2})\s*[\.．、:：]\s*([A-D]{1,4})(?=\s|$|[;,，；])", ans_text))
    if len(compact_matches) >= 3:
        for m in compact_matches:
            results[int(m.group(1))] = (m.group(2).strip(), "")

    # Also parse detailed multi-line numbered answer blocks
    lines = ans_text.splitlines()
    cur_num: int | None = None
    cur_buf: list[str] = []

    def _flush() -> None:
        nonlocal cur_num, cur_buf
        if cur_num is None:
            return
        body = "\n".join(cur_buf).strip()
        if not body:
            return
        ans_part = ""
        sol_part = ""
        m_ans = re.search(r"(?:【答案】|答案[:：])\s*([^\n]+)", body)
        m_sol = re.search(r"(?:【解析】|解析[:：]|解[:：])\s*([\s\S]+)", body)
        if m_ans:
            ans_part = m_ans.group(1).strip()
            sol_part = m_sol.group(1).strip() if m_sol else ""
        else:
            first_line = body.splitlines()[0].strip()
            if len(first_line) <= 45:
                ans_part = first_line
                rest = "\n".join(body.splitlines()[1:]).strip()
                sol_part = rest
            else:
                sol_part = body
        prev_ans, prev_sol = results.get(cur_num, ("", ""))
        results[cur_num] = (ans_part or prev_ans, sol_part or prev_sol)

    for ln in lines:
        m = re.match(r"^\s*(?:第\s*(\d{1,2})\s*题|(\d{1,2})\s*[\.．、\)])\s*(.*)$", ln)
        if m:
            num = int(m.group(1) or m.group(2))
            if 1 <= num <= 40:
                _flush()
                cur_num = num
                cur_buf = [m.group(3)] if m.group(3).strip() else []
                continue
        if cur_num is not None:
            cur_buf.append(ln)
    _flush()
    return results


def _split_inline_answer(block: str) -> tuple[str, str, str]:
    """Extract inline 【答案】 / 【解析】 if embedded inside a single question block."""
    answer = ""
    solution = ""
    stem = block

    m_block = re.search(r"\n\s*(?:【答案】|答案[:：]|参考答案[:：])", stem)
    if m_block:
        tail = stem[m_block.start() :].strip()
        stem = stem[: m_block.start()].strip()
        m_sol = re.search(r"(?:【解析】|【详解】|解析[:：]|详解[:：])\s*([\s\S]+)", tail)
        if m_sol:
            solution = m_sol.group(1).strip()
            ans_head = tail[: m_sol.start()]
        else:
            ans_head = tail
        answer = re.sub(r"^(?:【答案】|答案[:：]|参考答案[:：])\s*", "", ans_head).strip()
    else:
        m_sol_only = re.search(r"\n\s*(?:【解析】|【详解】|解析[:：]|详解[:：])\s*([\s\S]+)", stem)
        if m_sol_only:
            solution = m_sol_only.group(1).strip()
            stem = stem[: m_sol_only.start()].strip()

    return stem.strip(), answer.strip(), solution.strip()


def _detect_section_kind(header_text: str) -> str:
    if "多选" in header_text or "多项选择" in header_text:
        return "多选题"
    if "单选" in header_text or "选择" in header_text:
        return "选择题"
    if "填空" in header_text:
        return "填空题"
    if "解答" in header_text or "证明" in header_text or "计算" in header_text:
        return "解答题"
    return ""


def parse_exam_paper(raw_text: str, default_paper_name: str = "") -> dict[str, Any]:
    """Split a full math exam paper into structured question objects ready for preview & batch import."""
    text = str(raw_text or "").replace("\r\n", "\n").replace("\r", "\n").strip()
    if not text:
        return {"paper_name": default_paper_name or "自定义导入试卷", "questions": [], "answer_count": 0}

    # 1. Separate trailing Answer Key section if present in the latter half of the paper
    ans_map: dict[int, tuple[str, str]] = {}
    body_text = text
    for m in _ANSWER_SECTION_RE.finditer(text):
        if m.start() >= len(text) * 0.28:
            body_text = text[: m.start()].strip()
            ans_map = _extract_trailing_answers(text[m.end() :])
            break

    lines = body_text.splitlines()

    # 2. Guess paper title from the first clean non-question header line
    paper_name = (default_paper_name or "").strip()
    if not paper_name:
        for ln in lines[:8]:
            clean_ln = re.sub(r"^#+\s*", "", ln).strip()
            if not clean_ln or len(clean_ln) < 4:
                continue
            if "绝密" in clean_ln or "注意事项" in clean_ln or _QUESTION_START_RE.match(ln):
                continue
            if _SECTION_HEADER_RE.match(ln):
                break
            paper_name = clean_ln[:36]
            break
    if not paper_name:
        paper_name = "导入数学试卷"

    # 3. Walk lines and split into top-level questions
    raw_items: list[dict[str, Any]] = []
    cur_section = ""
    cur_num: int | None = None
    cur_lines: list[str] = []

    def _flush_question() -> None:
        nonlocal cur_num, cur_lines
        if cur_num is None:
            return
        full_block = "\n".join(cur_lines).strip()
        if len(full_block) >= 6:
            raw_items.append({"num": cur_num, "section": cur_section, "raw": full_block})
        cur_num = None
        cur_lines = []

    for ln in lines:
        stripped = ln.strip()
        if not stripped:
            if cur_num is not None:
                cur_lines.append("")
            continue

        # Check section headers like "一、单项选择题：本题共8小题..."
        m_sec = _SECTION_HEADER_RE.match(stripped)
        if m_sec:
            sec_kind = _detect_section_kind(m_sec.group(1))
            if sec_kind or "本题共" in stripped or "每小题" in stripped:
                _flush_question()
                if sec_kind:
                    cur_section = sec_kind
                continue

        # Skip boilerplate before question 1 starts
        if cur_num is None and _BOILERPLATE_RE.match(stripped):
            continue

        # Check if line begins a new top-level numbered question
        m_q = _QUESTION_START_RE.match(stripped)
        if m_q:
            num = int(m_q.group(1) or m_q.group(2) or m_q.group(3))
            # Guard against years like "2024." or absurd numbers, and keep sequence sensible
            is_reasonable = 1 <= num <= 40
            if is_reasonable and cur_num is not None:
                # If num <= cur_num, only accept if it looks like a restarted section (num == 1)
                # or a fresh block after substantial text
                if num < cur_num and num != 1:
                    is_reasonable = False
                elif num == cur_num:
                    is_reasonable = False
            if is_reasonable:
                _flush_question()
                cur_num = num
                # Strip leading question number prefix from first line cleanly
                first_body = stripped[m_q.end() :].strip()
                # If the regex consumed a leading char like Chinese/$/( via lookahead-less group, restore it
                # Actually check exact prefix:
                prefix_removed = re.sub(
                    r"^(?:#{1,4}\s*)?(?:第\s*\d{1,2}\s*题[：:、.．\s]*|【\s*(?:例|题|变式)\s*\d{1,2}\s*】[：:、.．\s]*|\d{1,2}\s*[\.．、\)]\s*)",
                    "",
                    stripped,
                ).strip()
                if prefix_removed == stripped:
                    prefix_removed = re.sub(r"^\d{1,2}\s+", "", stripped).strip()
                cur_lines = [prefix_removed] if prefix_removed else []
                continue

        if cur_num is not None:
            cur_lines.append(ln.rstrip())

    _flush_question()

    # Fallback: if no numbered pattern matched, split by blank-line separated paragraphs or treat as 1 question
    if not raw_items:
        chunks = [c.strip() for c in re.split(r"\n\s*\n+", body_text) if len(c.strip()) >= 12]
        if len(chunks) >= 2:
            for idx, ch in enumerate(chunks, start=1):
                raw_items.append({"num": idx, "section": "", "raw": ch})
        elif body_text:
            raw_items.append({"num": 1, "section": "", "raw": body_text})

    # 4. Assemble normalized question dicts
    parsed_questions: list[dict[str, Any]] = []
    matched_answers = 0
    for idx, item in enumerate(raw_items, start=1):
        stem, inline_ans, inline_sol = _split_inline_answer(item["raw"])
        if not stem:
            continue
        q_num = item["num"]
        trail_ans, trail_sol = ans_map.get(q_num, ("", ""))
        answer = inline_ans or trail_ans
        solution = inline_sol or trail_sol
        if answer or solution:
            matched_answers += 1

        chapter, kps = infer_chapter_and_kps(stem)
        difficulty = infer_difficulty(stem, item["section"], q_num)
        snippet = clean_stem_snippet(stem, max_len=24)
        sec_prefix = f"第{q_num}题"
        if item["section"]:
            title = f"{sec_prefix} ({item['section'][:2]}) · {snippet[:14]}"
        else:
            title = f"{sec_prefix} · {snippet[:18]}"

        parsed_questions.append(
            {
                "order": idx,
                "orig_num": q_num,
                "section": item["section"],
                "title": title,
                "content": stem,
                "chapter": chapter,
                "knowledge_points": kps,
                "difficulty": difficulty,
                "answer": answer,
                "solution": solution,
                "source": paper_name,
            }
        )

    return {
        "paper_name": paper_name,
        "questions": parsed_questions,
        "answer_count": matched_answers,
        "raw_text_length": len(text),
    }
