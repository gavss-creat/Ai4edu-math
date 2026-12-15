"""Offline similar-question retrieval using Chinese + math token TF-IDF and knowledge tag overlap."""

import math
import re
from collections import Counter
from typing import Any, Optional

from db import list_questions

# Domain terms that carry high discriminative signal in high school mathematics
MATH_TERMS = [
    "导数", "切线", "单调", "极值", "最值", "恒成立", "零点", "隐零点", "放缩", "洛必达", "参变分离",
    "数列", "等差", "等比", "递推", "错位相减", "裂项相消", "通项", "前n项和", "数学归纳法",
    "三角函数", "正弦定理", "余弦定理", "解三角形", "周期", "对称轴", "辅助角", "倍角",
    "不等式", "基本不等式", "均值不等式", "柯西", "绝对值",
    "向量", "数量积", "夹角", "投影", "共线", "垂直",
    "概率", "期望", "方差", "二项分布", "正态分布", "条件概率", "全概率", "贝叶斯", "独立性检验", "排列", "组合",
    "椭圆", "双曲线", "抛物线", "离心率", "焦点", "准线", "弦长", "韦达定理", "直线", "圆", "轨迹",
    "立体几何", "外接球", "内切球", "二面角", "线面角", "体积", "表面积", "空间向量",
    "复数", "集合", "充要条件", "函数", "奇函数", "偶函数", "对数", "指数", "幂函数",
]


def tokenize(text: str) -> list[str]:
    text = text.lower()
    tokens: list[str] = []

    # 1. Explicit math keywords (weighted higher via repetition)
    for term in MATH_TERMS:
        if term in text:
            tokens.extend([term, term])

    # 2. LaTeX commands & math tokens (e.g. \frac, \sin, \ln, e^x, a_n)
    tokens.extend(re.findall(r"\\[a-z]+|[a-z]+\d*|\^|\b(?:sin|cos|tan|ln|log|exp|lim)\b", text))

    # 3. Chinese character bigrams
    zh = "".join(re.findall(r"[\u4e00-\u9fff]+", text))
    for i in range(len(zh) - 1):
        tokens.append(zh[i : i + 2])

    return tokens


def find_similar_questions(
    query_text: str,
    knowledge_points: Optional[list[str]] = None,
    chapter: str = "",
    exclude_id: Optional[int] = None,
    top_k: int = 3,
) -> list[dict[str, Any]]:
    questions = list_questions()
    candidates = [q for q in questions if q["id"] != exclude_id]
    if not candidates:
        return []

    query_kp = set(knowledge_points or [])
    q_tokens = tokenize(query_text + " " + " ".join(query_kp) + " " + chapter)
    q_tf = Counter(q_tokens)

    # Build document token counters & IDF
    doc_tfs: list[Counter] = []
    df: Counter = Counter()
    for item in candidates:
        doc_str = " ".join(
            [
                item["title"],
                item["chapter"],
                " ".join(item["knowledge_points"]),
                item["content"],
            ]
        )
        c = Counter(tokenize(doc_str))
        doc_tfs.append(c)
        for tok in c:
            df[tok] += 1

    n_docs = len(candidates) + 1
    idf = {tok: math.log((n_docs + 1) / (freq + 1)) + 1.0 for tok, freq in df.items()}

    def cosine(tf_a: Counter, tf_b: Counter) -> float:
        if not tf_a or not tf_b:
            return 0.0
        dot = 0.0
        for k, va in tf_a.items():
            vb = tf_b.get(k)
            if vb:
                w = idf.get(k, 1.0)
                dot += (va * w) * (vb * w)
        norm_a = math.sqrt(sum((v * idf.get(k, 1.0)) ** 2 for k, v in tf_a.items()))
        norm_b = math.sqrt(sum((v * idf.get(k, 1.0)) ** 2 for k, v in tf_b.items()))
        return dot / (norm_a * norm_b) if norm_a and norm_b else 0.0

    scored: list[tuple[float, dict[str, Any]]] = []
    for item, d_tf in zip(candidates, doc_tfs):
        sim = cosine(q_tf, d_tf)
        item_kp = set(item["knowledge_points"])
        kp_bonus = 0.25 * (len(query_kp & item_kp) / max(len(query_kp | item_kp), 1)) if query_kp else 0.0
        chapter_bonus = 0.15 if (chapter and item["chapter"] == chapter) else 0.0
        score = sim + kp_bonus + chapter_bonus
        result = dict(item)
        result["similarity"] = round(min(score, 0.99), 3)
        scored.append((score, result))

    scored.sort(key=lambda pair: pair[0], reverse=True)
    return [item for score, item in scored[:top_k] if score > 0.04] or [item for _, item in scored[:top_k]]
