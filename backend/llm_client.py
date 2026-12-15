"""Unified LLM & OCR client supporting local llama-server, custom OpenAI API, and offline demo fallback."""

import json
import re
import time
import urllib.request
from typing import Any, Generator, Optional

from config import LLM_PORT, OCR_PORT
from db import get_question, get_settings
from engine_manager import engine_manager
from prompts import OCR_PROMPT


def _stream_openai_chat(
    base_url: str,
    model: str,
    messages: list[dict[str, Any]],
    api_key: str = "",
    temperature: float = 0.7,
    top_p: float = 0.9,
    max_tokens: int = 2048,
    extra_body: Optional[dict[str, Any]] = None,
) -> Generator[dict[str, Any], None, None]:
    url = base_url.rstrip("/") + "/chat/completions"
    payload: dict[str, Any] = {
        "model": model,
        "messages": messages,
        "temperature": temperature,
        "top_p": top_p,
        "max_tokens": max_tokens,
        "stream": True,
    }
    if extra_body:
        payload.update(extra_body)

    headers = {"Content-Type": "application/json"}
    if api_key:
        headers["Authorization"] = f"Bearer {api_key}"

    req = urllib.request.Request(url, data=json.dumps(payload).encode("utf-8"), headers=headers)
    t0 = time.time()
    token_chunks = 0
    with urllib.request.urlopen(req, timeout=240) as resp:
        for raw_line in resp:
            line = raw_line.decode("utf-8", errors="ignore").strip()
            if not line or not line.startswith("data:"):
                continue
            data_str = line[5:].strip()
            if data_str == "[DONE]":
                break
            try:
                chunk = json.loads(data_str)
            except json.JSONDecodeError:
                continue

            if "timings" in chunk and isinstance(chunk["timings"], dict):
                engine_manager.record_timings(
                    decode_tps=float(chunk["timings"].get("predicted_per_second", 0.0)),
                    prompt_tps=float(chunk["timings"].get("prompt_per_second", 0.0)),
                )

            choices = chunk.get("choices") or []
            if not choices:
                continue
            finish_reason = choices[0].get("finish_reason")
            delta = choices[0].get("delta") or {}
            reasoning = delta.get("reasoning_content") or ""
            content = delta.get("content") or ""
            if reasoning:
                token_chunks += 1
                yield {"type": "reasoning", "text": reasoning}
            if content:
                token_chunks += 1
                yield {"type": "content", "text": content}
            if finish_reason == "length":
                yield {"type": "truncated", "reason": "length"}

    elapsed = max(time.time() - t0, 0.001)
    if token_chunks > 0 and engine_manager.get_status()["llm"]["decode_tps"] == 0.0:
        engine_manager.record_timings(decode_tps=token_chunks / elapsed)


def resolve_backend(auto_start_local: bool = True) -> tuple[str, dict[str, Any]]:
    """Determine active LLM provider: local | cloud | demo | unavailable.

    Never silently falls back to demo data unless provider_mode is explicitly set to 'demo'.
    When local weights are ready and mode is auto/local, can auto-start llama-server (Option A).
    """
    settings = get_settings()
    mode = settings.get("provider_mode", "auto")
    status = engine_manager.get_status()
    les_enabled = settings.get("les_enabled") == "true"
    slot_bank = int(settings.get("les_slot_bank", "108"))
    ctx_size = int(settings.get("ctx_size", "8192"))

    def _local_cfg(st: dict[str, Any]) -> dict[str, Any]:
        is_les = bool(st["llm"]["les_enabled"])
        return {
            "base_url": f"http://127.0.0.1:{LLM_PORT}/v1",
            "model": "MiniCPM5-15B-A2.5B",
            "model_label": "MiniCPM5 · LES 1.0" if is_les else "MiniCPM5 · 全驻高速",
            "api_key": "",
        }

    if mode == "demo":
        return "demo", {"model": "Offline-Demo-Simulator", "model_label": "演示模板 · 非模型生成"}

    if mode == "cloud":
        if settings.get("cloud_base_url"):
            m = settings.get("cloud_model") or "gpt-4o-mini"
            return "cloud", {
                "base_url": settings["cloud_base_url"],
                "model": m,
                "model_label": f"云端 API · {m}",
                "api_key": settings.get("cloud_api_key", ""),
            }
        return "unavailable", {"error": "当前设置为「云端 API」模式，但尚未填写云端 API 地址。请在左侧「模型引擎与设置」中配置。"}

    # mode in ("auto", "local")
    if status["llm"]["state"] == "ready":
        return "local", _local_cfg(status)

    # Option A: if local weights are 100% downloaded, auto-start llama-server (~1.1s on Apple Silicon)
    if auto_start_local and status["weights"]["llama_server_bin"] and status["weights"]["minicpm"]["ready"]:
        return "auto_start_local", {
            "les_enabled": les_enabled,
            "les_slot_bank": slot_bank,
            "ctx_size": ctx_size,
        }

    if mode == "auto" and settings.get("cloud_base_url"):
        m = settings.get("cloud_model") or "gpt-4o-mini"
        return "cloud", {
            "base_url": settings["cloud_base_url"],
            "model": m,
            "model_label": f"云端 API · {m}",
            "api_key": settings.get("cloud_api_key", ""),
        }

    pct = status["weights"]["minicpm"]["progress_pct"]
    return "unavailable", {
        "error": (
            f"本地 MiniCPM5-15B-A2.5B 尚未加载（权重进度 {pct}%）。"
            "下载完成后会自动拉起本地引擎；若仅想离线体验界面流程，可在左侧「模型引擎与设置」中手动切换为「内置离线演示模式」。"
        )
    }


def _demo_stream_text(text: str, reasoning: str = "") -> Generator[dict[str, Any], None, None]:
    if reasoning:
        for i in range(0, len(reasoning), 18):
            yield {"type": "reasoning", "text": reasoning[i : i + 18]}
            time.sleep(0.015)
    for i in range(0, len(text), 14):
        yield {"type": "content", "text": text[i : i + 14]}
        time.sleep(0.015)


def stream_chat(
    messages: list[dict[str, Any]],
    task_kind: str = "chat",
    question_id: Optional[int] = None,
    hint_level: int = 1,
    student_work: str = "",
) -> Generator[dict[str, Any], None, None]:
    provider, cfg = resolve_backend(auto_start_local=True)
    settings = get_settings()
    thinking_mode = settings.get("thinking_mode", "balanced")

    # Option A: transparently auto-start local MiniCPM5 if weights are ready
    if provider == "auto_start_local":
        mode_str = "LES 1.0" if cfg["les_enabled"] else "全驻高速"
        yield {"type": "meta", "provider": "local", "model": "MiniCPM5-15B-A2.5B", "model_label": f"正在自动启动本地 MiniCPM5（{mode_str}）..."}
        started = engine_manager.start_llm(
            les_enabled=cfg["les_enabled"],
            les_slot_bank=cfg["les_slot_bank"],
            ctx_size=cfg["ctx_size"],
            wait_ready=True,
        )
        if started["llm"]["state"] == "ready":
            provider = "local"
            is_les = bool(started["llm"]["les_enabled"])
            cfg = {
                "base_url": f"http://127.0.0.1:{LLM_PORT}/v1",
                "model": "MiniCPM5-15B-A2.5B",
                "model_label": "MiniCPM5 · LES 1.0" if is_les else "MiniCPM5 · 全驻高速",
                "api_key": "",
            }
        else:
            yield {
                "type": "error",
                "error": started["llm"].get("error") or "自动启动本地 MiniCPM5 失败，请点击右上角「启动本地模型」或查看 data/logs/minicpm_server.log。",
            }
            return

    if provider == "unavailable":
        yield {"type": "error", "error": cfg.get("error", "未加载模型")}
        return

    if provider in ("local", "cloud"):
        extra: dict[str, Any] = {}
        max_toks = 2048
        if provider == "local":
            extra["min_p"] = 0.0
            if thinking_mode == "fast":
                extra["chat_template_kwargs"] = {"enable_thinking": False}
                extra["thinking_budget_tokens"] = 0
                if task_kind == "hint":
                    max_toks = {1: 260, 2: 380, 3: 560}.get(hint_level, 380)
                else:
                    max_toks = 2048
            elif thinking_mode == "balanced":
                # Keep hints concise; give Solve mode full breathing room so hard Gaokao proofs finish inside <think>
                if task_kind == "hint":
                    think_map = {1: 1024, 2: 1280, 3: 1536}
                    total_map = {1: 1600, 2: 2048, 3: 2560}
                    extra["thinking_budget_tokens"] = think_map.get(hint_level, 1280)
                    max_toks = total_map.get(hint_level, 2048)
                elif task_kind == "chat":
                    extra["thinking_budget_tokens"] = 1280
                    max_toks = 3072
                elif task_kind == "solve":
                    # No premature 2048 cutoff on full proofs; let MiniCPM5 finish thinking cleanly
                    max_toks = 10240
                else:
                    # grade / variant
                    extra["thinking_budget_tokens"] = 2560
                    max_toks = 6144
            else:  # deep
                max_toks = 4096 if task_kind == "hint" else 12288
        temp = 0.65 if task_kind == "hint" else (0.7 if thinking_mode == "fast" else 0.9)
        top_p = 0.85 if task_kind == "hint" else (0.8 if thinking_mode == "fast" else 0.95)
        yield {"type": "meta", "provider": provider, "model": cfg["model"], "model_label": cfg["model_label"]}
        try:
            yield from _stream_openai_chat(
                base_url=cfg["base_url"],
                model=cfg["model"],
                messages=messages,
                api_key=cfg["api_key"],
                temperature=temp,
                top_p=top_p,
                max_tokens=max_toks,
                extra_body=extra,
            )
            return
        except Exception as exc:
            yield {"type": "error", "error": f"模型推理调用失败（{exc}）。请检查本地引擎状态或右上角重新启动。"}
            return

    # Explicit offline demo mode (only when user manually sets provider_mode = "demo")
    yield {"type": "meta", "provider": "demo", "model": "Offline-Demo-Simulator", "model_label": "演示模板 · 非模型生成"}
    q = get_question(question_id) if question_id else None

    if task_kind == "hint":
        if q and q.get("hints") and 1 <= hint_level <= len(q["hints"]):
            body = (
                f"### 第 {hint_level} 级提示\n\n"
                f"{q['hints'][hint_level - 1]}\n\n"
                f"> 动手试着把这一步写下来；写完后可在右侧工作台提交作答，让我帮你逐行批改。"
            )
        else:
            levels = {
                1: "### 第 1 级提示（破题方向）\n\n先圈出题干中的**核心已知条件与隐含定义域**，判断本题属于函数导数、数列、三角还是解析几何模块。思考：题干中哪一个表达式最适合作为突破口？",
                2: "### 第 2 级提示（关键切入点）\n\n试着写出第一步核心等价变形（例如：求导找驻点、对 $S_n$ 与 $S_{n-1}$ 作差、正弦定理边化角或联立方程写出韦达定理），不要急着跳跃步骤。",
                3: "### 第 3 级提示（半步拆解）\n\n把推导拆成“确定分界条件 → 分类检验端点/取等条件 → 整理最终结论”三小步，特别留意符号与边界是否可取等号。",
            }
            body = levels.get(hint_level, levels[1])
        yield from _demo_stream_text(body)
        return

    if task_kind == "grade":
        work = (student_work or "").strip()
        is_likely_good = len(work) >= 24 and any(k in work for k in ["=", "≥", "≤", "\\", "解", "所以", "故", "答"])
        if q and q.get("answer"):
            verdict = "correct" if (is_likely_good and any(tok in work for tok in re.findall(r"[-\d]+|x\s*\+\s*y", q["answer"]))) else ("partial" if is_likely_good else "wrong")
        else:
            verdict = "partial" if is_likely_good else "wrong"

        if verdict == "correct":
            meta_json = {"verdict": "correct", "score": 95, "error_tags": [], "summary": "核心推导方向正确，结论与标准答案一致！"}
            review = (
                "### 判定与得分\n**完全正确 · 95 / 100 分**\n\n"
                "### 逐行诊断\n- 关键切入与变形步骤清晰，最终结论准确。\n- 建议在正式考试中把定义域/取等条件的说明再写完整一行，避免过程分被扣。\n\n"
                "接下来可以点击右侧 **进入巩固练习**，做 1 道同类母题彻底拿下这类题型。"
            )
        elif verdict == "partial":
            meta_json = {"verdict": "partial", "score": 68, "error_tags": ["分类讨论漏解"], "summary": "思路方向正确，但关键步骤/边界讨论还不够完整。"}
            sol_hint = f"\n\n参考核对答案：**{q['answer']}**" if q else ""
            review = (
                "### 判定与得分\n**部分正确 · 68 / 100 分**\n\n"
                "### 逐行诊断\n- 你的切入方向是对的，已经写出了核心表达式。\n- 扣分点在于**边界/分类讨论或最后一步化简**缺少严谨验证。{sol_hint}\n\n"
                "### 订正建议\n对照检查关键分界点是否完整覆盖，确认后可点击右侧 **进入巩固练习**。"
            ).format(sol_hint=sol_hint)
        else:
            meta_json = {"verdict": "wrong", "score": 30, "error_tags": ["思路卡壳", "计算失误"], "summary": "当前作答较简略或关键变形存在偏差，建议先补齐核心推导。"}
            sol = f"\n\n### 关键订正参考\n{q['solution']}" if q else "\n\n### 订正建议\n建议先回看第 2~3 级提示，把核心公式与中间变形补全后再重新提交。"
            review = f"### 判定与得分\n**仍需订正 · 30 / 100 分**\n\n### 逐行诊断\n- 目前提交的步骤尚未形成完整的因果推导链，关键结论与题意不符。{sol}"

        full_text = f"```json\n{json.dumps(meta_json, ensure_ascii=False, indent=2)}\n```\n\n{review}"
        yield from _demo_stream_text(full_text, reasoning="（演示模式）正在核对参考解并逐行检查学生作答步骤...")
        return

    if task_kind == "solve":
        if q:
            body = (
                f"### 考点与思路拆解\n本题属于 **{q['chapter']}**，核心考查：{'、'.join(q['knowledge_points'])}。\n\n"
                f"### 规范解答过程\n{q['solution']}\n\n"
                f"### 最终答案\n**{q['answer']}**\n\n"
                f"### 易错提醒\n注意先写定义域/首项或边界验证，并复核最后一步符号。"
            )
        else:
            body = (
                "### 提示（当前为离线演示模式）\n\n"
                "本地 `MiniCPM5-15B-A2.5B` 尚未启动，暂无法对自由输入的新题进行真实推理求解。\n\n"
                "- 如果你想立刻体验完整流程，可以从左侧 **题库模式** 任选一道预置高中数学真题测试；\n"
                "- 等 `MiniCPM5` 权重下载完毕后，点击顶部 **启动本地引擎**（支持标准全驻 / LES 1.0 切换），即可对任意新题进行竞赛级离线解题。"
            )
        yield from _demo_stream_text(body)
        return

    # General study chat fallback
    yield from _demo_stream_text(
        "很好的思考！当前处于**离线演示引擎**（本地 `MiniCPM5-15B-A2.5B` 尚未启动）。\n\n"
        "你可以先点击左侧或上方的 **L1 / L2 / L3 阶梯提示** 按钮查看分步引导，或在右侧工作台提交你的解题步骤体验完整「讲-批-练」闭环；"
        "等 `MiniCPM5` 启动后，这里的每一次追问都会由真模型实时流式引导。"
    )


def run_ocr(image_data_url: str, release_after: bool = False) -> dict[str, Any]:
    """Run Xiaomi-OCR-0 via local llama-server (--mmproj)."""
    ok, err = engine_manager.ensure_ocr_ready()
    if not ok:
        return {"ok": False, "error": err, "engine": "Xiaomi-OCR-0"}

    if not image_data_url.startswith("data:image/"):
        image_data_url = f"data:image/png;base64,{image_data_url}"

    payload = {
        "model": "Xiaomi-OCR-0",
        "messages": [
            {
                "role": "user",
                "content": [
                    {"type": "image_url", "image_url": {"url": image_data_url}},
                    {"type": "text", "text": OCR_PROMPT},
                ],
            }
        ],
        "temperature": 0.0,
        "max_tokens": 1024,
    }
    req = urllib.request.Request(
        f"http://127.0.0.1:{OCR_PORT}/v1/chat/completions",
        data=json.dumps(payload).encode("utf-8"),
        headers={"Content-Type": "application/json"},
    )
    t0 = time.time()
    try:
        with urllib.request.urlopen(req, timeout=120) as resp:
            body = json.loads(resp.read().decode("utf-8"))
        text = (body["choices"][0]["message"].get("content") or "").strip()
        elapsed = round(time.time() - t0, 2)
        tps = round(float(body.get("timings", {}).get("predicted_per_second", 0.0)), 1)
        return {
            "ok": True,
            "text": text,
            "engine": "Xiaomi-OCR-0 (Q8_0 + F16 mmproj)",
            "elapsed_sec": elapsed,
            "decode_tps": tps,
        }
    except Exception as exc:
        return {"ok": False, "error": f"Xiaomi-OCR-0 推理失败: {exc}", "engine": "Xiaomi-OCR-0"}
    finally:
        if release_after:
            engine_manager.stop_ocr()


def _fix_json_latex_escapes(s: str) -> str:
    """Escape LaTeX commands inside JSON strings so json.loads doesn't fail on \\frac, \\boxed, \\times, etc."""
    s = re.sub(
        r'(?<!\\)\\(?=(?:frac|forall|beta|big|Big|boxed|binom|right|rightarrow|rho|times|text|tan|theta|triangle|to\b|neq|ne\b|notin))',
        r'\\\\',
        s,
    )
    s = re.sub(r'(?<!\\)\\(?!["\\/bfnrtu])', r'\\\\', s)
    return s


def parse_grade_json(full_text: str) -> tuple[dict[str, Any], str]:
    """Extract structured JSON header from grading response and return (meta, clean_markdown).
    Fails CLOSED (score=0, verdict='wrong') if JSON is missing/invalid so prompt-injection refusals
    never accidentally receive a default passing score.
    """
    fail_meta = {
        "verdict": "wrong",
        "score": 0,
        "error_tags": ["无效作答"],
        "summary": "未检测到有效评分结果（已按 0 分处理，请查看下方详细点评）",
    }
    match = re.search(r"```json\s*(\{[\s\S]*?\})\s*```", full_text)
    if not match:
        return fail_meta, full_text

    raw_snippet = match.group(1)
    meta = None
    for cand in (raw_snippet, _fix_json_latex_escapes(raw_snippet)):
        try:
            parsed = json.loads(cand)
            if isinstance(parsed, dict):
                meta = parsed
                break
        except Exception:
            continue

    clean_md = (full_text[: match.start()] + full_text[match.end() :]).strip()
    if meta is None:
        return fail_meta, clean_md or full_text

    verdict = str(meta.get("verdict") or "wrong").strip().lower()
    if verdict not in ("correct", "partial", "wrong"):
        verdict = "wrong"

    try:
        score = int(round(float(meta.get("score", 0))))
    except Exception:
        score = 0
    score = max(0, min(100, score))

    # Enforce verdict/score consistency so a "wrong" verdict can never show a passing score
    if verdict == "wrong" and score >= 60:
        score = 0
    elif verdict == "correct" and score < 60:
        verdict = "wrong" if score < 10 else "partial"

    tags = meta.get("error_tags")
    if not isinstance(tags, list):
        tags = []
    tags = [str(t).strip() for t in tags if str(t).strip()][:3]
    if verdict == "correct":
        tags = []

    summary = str(meta.get("summary") or "已完成批改").strip()
    normalized = {
        "verdict": verdict,
        "score": score,
        "error_tags": tags,
        "summary": summary,
    }
    return normalized, clean_md


def parse_variant_json(raw: str) -> tuple[Optional[dict[str, Any]], str]:
    """Parse LLM-generated variant JSON resiliently (handles unescaped LaTeX commands like \\frac, \\boxed, \\times)."""
    match = re.search(r"```json\s*(\{[\s\S]*?\})\s*```", raw) or re.search(r"(\{[\s\S]*\})", raw)
    if not match:
        return None, "变式题 JSON 解析失败，请重试"
    snippet = match.group(1)

    def _fix_latex_escapes(s: str) -> str:
        # 1. Escape LaTeX commands that collide with JSON escapes (\frac, \boxed, \beta, \right, \times, \text, \to, \neq, \notin)
        s = re.sub(r'(?<!\\)\\(?=(?:frac|forall|beta|big|Big|boxed|binom|right|rightarrow|rho|times|text|tan|theta|triangle|to\b|neq|ne\b|notin))', r'\\\\', s)
        # 2. Escape all other backslashes that are not valid JSON escapes
        s = re.sub(r'(?<!\\)\\(?!["\\/bfnrtu])', r'\\\\', s)
        return s

    last_err = ""
    # Prefer fixed candidate first when raw snippet contains unescaped LaTeX collisions like \frac or \boxed
    has_latex_collision = bool(re.search(r'(?<!\\)\\(?:frac|boxed|beta|right|times|text|tan|theta|triangle|neq)', snippet))
    candidates = (_fix_latex_escapes(snippet), snippet) if has_latex_collision else (snippet, _fix_latex_escapes(snippet))
    for candidate in candidates:
        try:
            data = json.loads(candidate)
            if isinstance(data, dict) and data.get("content"):
                data["source"] = "MiniCPM5 AI 变式题"
                return data, ""
        except Exception as exc:
            last_err = str(exc)
    return None, f"变式题解析失败（{last_err}），请重试"


def generate_variant_question(question_text: str, chapter: str = "高中数学") -> dict[str, Any]:
    """Ask MiniCPM5 to synthesize a clean variant practice problem (or fallback gracefully)."""
    provider, cfg = resolve_backend()
    if provider == "demo":
        return {
            "ok": False,
            "error": "当前处于演示模式，暂不能生成 AI 新变式题；已优先从本地真题库为你匹配了最相似母题。",
        }
    from prompts import VARIANT_SYSTEM_PROMPT

    chunks = []
    for ev in stream_chat(
        messages=[
            {"role": "system", "content": VARIANT_SYSTEM_PROMPT},
            {"role": "user", "content": f"所属章节：{chapter}\n原题：\n{question_text}\n请编制 1 道同类巩固变式题并严格输出 JSON。"},
        ],
        task_kind="variant",
    ):
        if ev.get("type") == "error":
            return {"ok": False, "error": ev.get("error", "模型调用失败")}
        if ev.get("type") == "content":
            chunks.append(ev["text"])
    data, err = parse_variant_json("".join(chunks))
    if not data:
        return {"ok": False, "error": err}
    return {"ok": True, "question": data}
