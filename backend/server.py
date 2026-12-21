#!/usr/bin/env python3
"""AI4Edu HTTP/SSE backend server (zero external Python dependencies)."""

import atexit
import base64
import json
import mimetypes
import os
import random
import re
import shutil
import signal
import subprocess
import sys
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any
from urllib.parse import parse_qs, urlparse

# Ensure backend directory is on sys.path when launched from workspace root
BACKEND_DIR = Path(__file__).resolve().parent
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from config import APP_HOST, APP_PORT, DATA_DIR, DB_PATH, FRONTEND_DIR, SYSTEM_RAM_GB, get_minicpm_model_path
from db import (
    batch_import_paper,
    create_collection,
    create_question,
    create_session,
    delete_collection,
    delete_question,
    delete_session,
    get_question,
    get_session,
    get_settings,
    init_db,
    list_bank_tree,
    list_collections,
    list_questions,
    list_sessions,
    record_mistake,
    set_question_collections,
    update_collection,
    update_question,
    update_session,
    update_settings,
)
from engine_manager import engine_manager
from llm_client import generate_variant_question, parse_grade_json, parse_variant_json, run_ocr, stream_chat
from model_downloader import model_downloader
from paper_parser import extract_text_from_docx_bytes, parse_exam_paper
from prompts import (
    GRADE_SYSTEM_PROMPT,
    HINT_SYSTEM_PROMPTS,
    SOLVE_SYSTEM_PROMPT,
    STUDY_CHAT_SYSTEM_PROMPT,
    VARIANT_SYSTEM_PROMPT,
)
from search import find_similar_questions


_KATEX_INLINE_CSS_CACHE: str | None = None


def _get_katex_inline_css() -> str:
    """Return KaTeX CSS with local woff2 fonts base64-inlined for 100% offline exported HTML papers."""
    global _KATEX_INLINE_CSS_CACHE
    if _KATEX_INLINE_CSS_CACHE is not None:
        return _KATEX_INLINE_CSS_CACHE
    katex_dir = FRONTEND_DIR / "vendor" / "katex"
    css_path = katex_dir / "katex.min.css"
    if not css_path.exists():
        return ""
    css = css_path.read_text(encoding="utf-8")

    def _replace_font(match: re.Match[str]) -> str:
        rel_path = match.group(1).strip().strip("'\"")
        font_file = (katex_dir / rel_path).resolve()
        if not str(font_file).startswith(str(katex_dir.resolve())) or not font_file.is_file():
            return match.group(0)
        b64 = base64.b64encode(font_file.read_bytes()).decode("ascii")
        return f"url(data:font/woff2;base64,{b64})"

    # Inline .woff2 fonts as base64 data URIs and prune redundant .woff/.ttf entries
    inlined = re.sub(r"url\((fonts/[^)]+\.woff2)\)", _replace_font, css)
    inlined = re.sub(r",url\(fonts/[^)]+\.(?:woff|ttf)\)\s*format\([^)]+\)", "", inlined)
    _KATEX_INLINE_CSS_CACHE = inlined
    return inlined


def _dir_bytes(path: Path) -> int:
    if not path.exists():
        return 0
    total = 0
    for p in path.rglob("*"):
        if p.is_file() and not p.is_symlink():
            try:
                total += p.stat().st_size
            except OSError:
                pass
    return total


def _get_storage_info() -> dict[str, Any]:
    minicpm = get_minicpm_model_path()
    tmp_dl = Path(str(minicpm) + ".downloading")
    parts = Path(str(minicpm) + ".parts.json")

    model_bytes = 0
    for f in (minicpm, tmp_dl, parts):
        if f.exists() and not f.is_symlink():
            try:
                model_bytes += f.stat().st_size
            except OSError:
                pass

    db_bytes = 0
    for suffix in ("", "-wal", "-shm"):
        p = Path(str(DB_PATH) + suffix)
        if p.exists():
            try:
                db_bytes += p.stat().st_size
            except OSError:
                pass

    logs_bytes = _dir_bytes(DATA_DIR / "logs")
    return {
        "data_dir": str(DATA_DIR),
        "minicpm_path": str(minicpm),
        "minicpm_is_symlink": minicpm.is_symlink(),
        "model_bytes": model_bytes,
        "db_bytes": db_bytes,
        "logs_bytes": logs_bytes,
        "total_bytes": model_bytes + db_bytes + logs_bytes,
    }


def _delete_downloaded_minicpm() -> dict[str, Any]:
    model_downloader.pause()
    engine_manager.stop_llm()
    minicpm = get_minicpm_model_path()
    # Never attempt to delete a read-only bundled model inside AI4Edu.app/Contents/Resources
    if ".app/Contents/Resources/" in str(minicpm):
        return {"ok": True, "freed_bytes": 0, "removed": [], "bundled": True}
    freed = 0
    removed = []
    for f in (minicpm, Path(str(minicpm) + ".downloading"), Path(str(minicpm) + ".parts.json")):
        if f.is_symlink():
            f.unlink()
            removed.append(str(f))
        elif f.exists() and f.is_file():
            try:
                freed += f.stat().st_size
            except OSError:
                pass
            f.unlink()
            removed.append(str(f))
    # Remove empty parent folder inside DATA_DIR/models if empty
    try:
        if minicpm.parent.exists() and not any(minicpm.parent.iterdir()):
            minicpm.parent.rmdir()
    except OSError:
        pass
    return {"ok": True, "freed_bytes": freed, "removed": removed}


class AI4EduHandler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, format: str, *args: Any) -> None:
        sys.stderr.write(f"[ai4edu] {self.address_string()} - {format % args}\n")

    def _send_json(self, data: Any, status: int = 200) -> None:
        raw = json.dumps(data, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(raw)))
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(raw)

    def _begin_sse(self) -> None:
        self.close_connection = True
        self.send_response(HTTPStatus.OK)
        self.send_header("Content-Type", "text/event-stream; charset=utf-8")
        self.send_header("Cache-Control", "no-cache")
        self.send_header("Connection", "close")
        self.send_header("Access-Control-Allow-Origin", "*")
        self.end_headers()

    def _send_sse(self, event: str, payload: dict[str, Any]) -> None:
        msg = f"event: {event}\ndata: {json.dumps(payload, ensure_ascii=False)}\n\n".encode("utf-8")
        self.wfile.write(msg)
        self.wfile.flush()

    def _read_json(self) -> dict[str, Any]:
        length = int(self.headers.get("Content-Length", "0"))
        if length <= 0:
            return {}
        raw = self.rfile.read(length)
        return json.loads(raw.decode("utf-8"))

    def do_OPTIONS(self) -> None:
        self.send_response(204)
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, PATCH, DELETE, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")
        self.end_headers()

    def do_GET(self) -> None:
        parsed = urlparse(self.path)
        path = parsed.path
        qs = parse_qs(parsed.query)

        if path == "/api/health":
            self._send_json({"ok": True, "service": "ai4edu", "engine": engine_manager.get_status()})
            return

        if path == "/api/engine/status":
            self._send_json(
                {
                    "engine": engine_manager.get_status(),
                    "settings": get_settings(),
                    "download": model_downloader.get_status(),
                }
            )
            return

        if path == "/api/models/download/status":
            self._send_json({"download": model_downloader.get_status(), "engine": engine_manager.get_status()})
            return

        if path == "/api/storage/info":
            self._send_json({"storage": _get_storage_info()})
            return

        if path == "/api/settings":
            self._send_json({"settings": get_settings()})
            return

        if path == "/api/sessions":
            self._send_json({"sessions": list_sessions()})
            return

        if path.startswith("/api/sessions/"):
            sid = int(path.split("/")[-1])
            sess = get_session(sid)
            if not sess:
                self._send_json({"error": "会话不存在"}, 404)
                return
            self._send_json({"session": sess})
            return

        if path == "/api/paper/katex-inline.css":
            css = _get_katex_inline_css().encode("utf-8")
            self.send_response(HTTPStatus.OK)
            self.send_header("Content-Type", "text/css; charset=utf-8")
            self.send_header("Content-Length", str(len(css)))
            self.send_header("Cache-Control", "public, max-age=3600")
            self.end_headers()
            self.wfile.write(css)
            return

        if path == "/api/bank/collections":
            self._send_json({"collections": list_collections()})
            return

        if path == "/api/bank/tree":
            self._send_json({"tree": list_bank_tree()})
            return

        if path == "/api/bank/questions":
            col_id_str = qs.get("collection_id", [""])[0]
            col_id = int(col_id_str) if col_id_str.isdigit() else None
            questions = list_questions(
                filter_type=qs.get("filter", ["all"])[0],
                chapter=qs.get("chapter", [""])[0],
                error_tag=qs.get("error_tag", [""])[0],
                query=qs.get("q", [""])[0],
                collection_id=col_id,
            )
            all_qs = list_questions()
            chapters = sorted({q["chapter"] for q in all_qs})
            stats = {
                "total": len(all_qs),
                "starred": sum(1 for q in all_qs if q["is_starred"]),
                "mistakes": sum(1 for q in all_qs if q["mistake_count"] > 0 or q["mastery"] == "wrong"),
                "mastered": sum(1 for q in all_qs if q["mastery"] == "mastered"),
            }
            self._send_json(
                {
                    "questions": questions,
                    "chapters": chapters,
                    "collections": list_collections(),
                    "stats": stats,
                }
            )
            return

        if path.startswith("/api/bank/questions/"):
            qid = int(path.split("/")[-1])
            q = get_question(qid)
            if not q:
                self._send_json({"error": "题目不存在"}, 404)
                return
            self._send_json({"question": q})
            return

        # Serve static frontend files
        self._serve_static(path)

    def do_POST(self) -> None:
        parsed = urlparse(self.path)
        path = parsed.path
        try:
            body = self._read_json()
        except Exception as exc:
            self._send_json({"error": f"无效 JSON: {exc}"}, 400)
            return

        # ---- Engine & LES 1.0 Management ----
        if path == "/api/engine/start":
            settings = get_settings()
            les_enabled = bool(body.get("les_enabled", settings.get("les_enabled") == "true"))
            slot_bank = int(body.get("les_slot_bank", settings.get("les_slot_bank", "108")))
            ctx_size = int(body.get("ctx_size", settings.get("ctx_size", "8192")))
            update_settings({"les_enabled": les_enabled, "les_slot_bank": slot_bank, "ctx_size": ctx_size})
            status = engine_manager.start_llm(les_enabled=les_enabled, les_slot_bank=slot_bank, ctx_size=ctx_size)
            self._send_json({"engine": status, "settings": get_settings()})
            return

        if path == "/api/engine/stop":
            target = body.get("target", "llm")
            if target in ("llm", "all"):
                engine_manager.stop_llm()
            if target in ("ocr", "all"):
                engine_manager.stop_ocr()
            self._send_json({"engine": engine_manager.get_status()})
            return

        if path == "/api/engine/toggle-les":
            les_enabled = bool(body.get("les_enabled", False))
            slot_bank = int(body.get("les_slot_bank", get_settings().get("les_slot_bank", "108")))
            ctx_size = int(body.get("ctx_size", get_settings().get("ctx_size", "8192")))
            update_settings({"les_enabled": les_enabled, "les_slot_bank": slot_bank})
            cur = engine_manager.get_status()
            if cur["llm"]["state"] in ("ready", "starting") or body.get("auto_start", False):
                status = engine_manager.start_llm(les_enabled=les_enabled, les_slot_bank=slot_bank, ctx_size=ctx_size)
            else:
                engine_manager._les_enabled = les_enabled
                engine_manager._les_slot_bank = slot_bank
                status = engine_manager.get_status()
            self._send_json({"engine": status, "settings": get_settings()})
            return

        if path == "/api/settings":
            self._send_json({"settings": update_settings(body)})
            return

        # ---- Chinese-First Multi-Source Model Downloader ----
        if path == "/api/models/download/start":
            source = body.get("source") or get_settings().get("download_source", "auto")
            update_settings({"download_source": source})
            st = model_downloader.start(source=source)
            self._send_json({"download": st, "engine": engine_manager.get_status()})
            return

        if path == "/api/models/download/pause":
            st = model_downloader.pause()
            self._send_json({"download": st, "engine": engine_manager.get_status()})
            return

        if path == "/api/models/import":
            src_path = (body.get("path") or "").strip()
            copy_file = bool(body.get("copy", False))
            if not src_path:
                self._send_json({"error": "请输入本地 .gguf 模型文件路径"}, 400)
                return
            res = model_downloader.import_local_file(src_path, copy_file=copy_file)
            self._send_json(
                {"result": res, "download": model_downloader.get_status(), "engine": engine_manager.get_status()},
                200 if res.get("ok") else 400,
            )
            return

        # ---- Local Storage & Clean Uninstall Helpers ----
        if path == "/api/storage/open-dir":
            DATA_DIR.mkdir(parents=True, exist_ok=True)
            try:
                if sys.platform == "win32":
                    os.startfile(str(DATA_DIR))
                elif sys.platform == "darwin":
                    subprocess.Popen(["open", str(DATA_DIR)])
                else:
                    subprocess.Popen(["xdg-open", str(DATA_DIR)])
                self._send_json({"ok": True, "data_dir": str(DATA_DIR)})
            except Exception as exc:
                self._send_json({"ok": False, "error": f"打开目录失败: {exc}"}, 500)
            return

        if path == "/api/storage/delete-models":
            res = _delete_downloaded_minicpm()
            self._send_json(
                {
                    "result": res,
                    "storage": _get_storage_info(),
                    "download": model_downloader.get_status(),
                    "engine": engine_manager.get_status(),
                }
            )
            return

        if path == "/api/storage/wipe-all":
            include_db = bool(body.get("include_db", True))
            model_downloader.pause()
            engine_manager.stop_all()
            del_res = _delete_downloaded_minicpm()
            freed = del_res["freed_bytes"]

            logs_dir = DATA_DIR / "logs"
            if logs_dir.exists():
                freed += _dir_bytes(logs_dir)
                shutil.rmtree(logs_dir, ignore_errors=True)

            if include_db:
                for suffix in ("", "-wal", "-shm"):
                    p = Path(str(DB_PATH) + suffix)
                    if p.exists():
                        try:
                            freed += p.stat().st_size
                        except OSError:
                            pass
                        p.unlink(missing_ok=True)
                init_db()

            self._send_json(
                {
                    "ok": True,
                    "freed_bytes": freed,
                    "storage": _get_storage_info(),
                    "download": model_downloader.get_status(),
                    "engine": engine_manager.get_status(),
                }
            )
            return

        # ---- Xiaomi-OCR-0 Image Recognition ----
        if path == "/api/ocr":
            image_data = body.get("image_data", "")
            if not image_data:
                self._send_json({"error": "缺少 image_data"}, 400)
                return
            # On <=12GB machines, automatically release OCR server (~1.2 GiB) right after recognition to prevent OOM with MiniCPM5
            default_release = SYSTEM_RAM_GB <= 12.5
            release_after = bool(body.get("release_after", default_release))
            result = run_ocr(image_data, release_after=release_after)
            self._send_json(result, 200 if result.get("ok") else 503)
            return

        # ---- Question Bank Collections CRUD ----
        if path == "/api/bank/collections":
            try:
                col = create_collection(
                    name=body.get("name", ""),
                    description=body.get("description", ""),
                    color=body.get("color", "#D97757"),
                )
                self._send_json({"collection": col, "collections": list_collections()}, 201)
            except ValueError as exc:
                self._send_json({"error": str(exc)}, 400)
            return

        if path.startswith("/api/bank/questions/") and path.endswith("/collections"):
            qid = int(path.split("/")[-2])
            col_ids = [int(x) for x in (body.get("collection_ids") or [])]
            updated = set_question_collections(qid, col_ids)
            if not updated:
                self._send_json({"error": "题目不存在"}, 404)
                return
            self._send_json({"question": updated, "collections": list_collections()})
            return

        # ---- Question Bank CRUD & Search ----
        if path == "/api/bank/questions":
            if not body.get("content", "").strip():
                self._send_json({"error": "题目内容不能为空"}, 400)
                return
            q = create_question(body)
            self._send_json({"question": q}, 201)
            return

        if path == "/api/bank/search":
            matches = find_similar_questions(
                query_text=body.get("text", ""),
                knowledge_points=body.get("knowledge_points", []),
                chapter=body.get("chapter", ""),
                exclude_id=body.get("exclude_id"),
                top_k=int(body.get("top_k", 3)),
            )
            self._send_json({"matches": matches})
            return

        if path == "/api/bank/parse-paper":
            raw_text = (body.get("text") or "").strip()
            paper_name = (body.get("paper_name") or "").strip()
            file_name = (body.get("file_name") or "").strip()
            file_b64 = (body.get("file_base64") or "").strip()

            if file_b64 and not raw_text:
                if "," in file_b64 and file_b64.startswith("data:"):
                    file_b64 = file_b64.split(",", 1)[1]
                try:
                    raw_bytes = base64.b64decode(file_b64)
                except Exception as exc:
                    self._send_json({"error": f"文件解码失败：{exc}"}, 400)
                    return

                ext = Path(file_name).suffix.lower()
                if ext == ".docx":
                    try:
                        raw_text = extract_text_from_docx_bytes(raw_bytes)
                    except ValueError as exc:
                        self._send_json({"error": str(exc)}, 400)
                        return
                elif ext in (".txt", ".md", ".tex", ".markdown"):
                    for enc in ("utf-8-sig", "utf-8", "gb18030", "gbk"):
                        try:
                            raw_text = raw_bytes.decode(enc)
                            break
                        except UnicodeDecodeError:
                            continue
                    if not raw_text:
                        raw_text = raw_bytes.decode("utf-8", errors="ignore")
                else:
                    self._send_json({"error": f"暂不支持直接解析 {ext or '未知'} 文件，请上传 .docx / .txt / .md 或选择多张试卷图片 OCR 导入"}, 400)
                    return

                if not paper_name and file_name:
                    paper_name = Path(file_name).stem[:36]

            if not raw_text.strip():
                self._send_json({"error": "请先粘贴试卷文本、上传 Word/TXT 文件或拍照识别试卷"}, 400)
                return

            parsed = parse_exam_paper(raw_text, default_paper_name=paper_name)
            parsed["raw_text"] = raw_text
            self._send_json(parsed)
            return

        if path == "/api/bank/import-paper":
            try:
                col_id_raw = body.get("collection_id")
                col_id = int(col_id_raw) if (col_id_raw is not None and str(col_id_raw).isdigit()) else None
                res = batch_import_paper(
                    collection_name=body.get("collection_name", ""),
                    questions=body.get("questions") or [],
                    description=body.get("description", ""),
                    color=body.get("color", "#D97757"),
                    collection_id=col_id,
                )
                res["tree"] = list_bank_tree()
                self._send_json(res, 201)
            except ValueError as exc:
                self._send_json({"error": str(exc)}, 400)
            return

        if path == "/api/bank/compose-paper":
            col_id_raw = body.get("collection_id")
            col_id = int(col_id_raw) if (col_id_raw is not None and str(col_id_raw).isdigit()) else None
            filter_type = body.get("filter", "all")
            chapter = body.get("chapter", "")
            min_diff = int(body.get("difficulty_min", 1))
            max_diff = int(body.get("difficulty_max", 5))
            count = int(body.get("count", 8))
            prioritize_mistakes = bool(body.get("prioritize_mistakes", True))
            shuffle = bool(body.get("shuffle", False))

            pool = list_questions(
                filter_type=filter_type,
                chapter=chapter,
                collection_id=col_id,
            )
            pool = [q for q in pool if min_diff <= int(q.get("difficulty", 3)) <= max_diff]

            if shuffle:
                random.shuffle(pool)
                if prioritize_mistakes:
                    pool.sort(
                        key=lambda q: -(
                            1 if (q.get("mistake_count", 0) > 0 or q.get("mastery") == "wrong") else 0
                        )
                    )
            elif prioritize_mistakes:
                pool.sort(
                    key=lambda q: (
                        -(1 if (q.get("mistake_count", 0) > 0 or q.get("mastery") == "wrong") else 0),
                        -int(q.get("mistake_count", 0)),
                        -(1 if q.get("is_starred") else 0),
                        int(q.get("difficulty", 3)),
                    )
                )
            else:
                pool.sort(key=lambda q: (int(q.get("difficulty", 3)), int(q["id"])))

            selected = pool[:count] if count > 0 else pool

            # Suggest a clean exam paper title based on filter source
            title_part = "高中数学综合训练"
            if col_id is not None:
                col_obj = next((c for c in list_collections() if c["id"] == col_id), None)
                if col_obj:
                    title_part = f"高中数学 · {col_obj['name']}"
            elif chapter:
                title_part = f"高中数学 · {chapter}专项训练"
            elif filter_type == "mistakes":
                title_part = "高中数学 · 高频错题巩固卷"
            elif filter_type == "starred":
                title_part = "高中数学 · 精选收藏训练卷"

            self._send_json(
                {
                    "title": title_part,
                    "subtitle": f"共 {len(selected)} 题 · 离线智能组卷",
                    "questions": selected,
                    "total_available": len(pool),
                }
            )
            return

        # ---- Study / Solve Sessions ----
        if path == "/api/sessions":
            mode = body.get("mode", "study")
            question_text = (body.get("question_text") or "").strip()
            if not question_text:
                self._send_json({"error": "请输入或识别题目内容"}, 400)
                return
            stage = "confirm" if mode == "study" else "solved"
            sess = create_session(
                mode=mode,
                question_text=question_text,
                title=body.get("title", ""),
                question_id=body.get("question_id"),
                question_image=body.get("question_image", ""),
                stage=stage,
            )
            self._send_json({"session": sess}, 201)
            return

        # ---- Step 1 -> Step 2: Confirm OCR/Text & Stream Level 1/2/3 Socratic Hint ----
        if path == "/api/study/hint":
            sid = int(body["session_id"])
            level = max(1, min(int(body.get("level", 1)), 3))
            sess = get_session(sid)
            if not sess:
                self._send_json({"error": "会话不存在"}, 404)
                return

            q_text = body.get("question_text") or sess["question_text"]
            prev_hints = [
                m["content"]
                for m in (sess.get("messages") or [])
                if m.get("role") == "assistant" and str(m.get("kind", "")).startswith("hint_l") and m.get("content")
            ]
            prev_ctx = ""
            if level > 1 and prev_hints:
                prev_ctx = "\n\n【此前已给过的提示（请勿重复，只往前推进半步）】\n" + "\n---\n".join(prev_hints[-2:])

            messages_for_llm = [
                {"role": "system", "content": HINT_SYSTEM_PROMPTS[level]},
                {"role": "user", "content": f"题目：\n{q_text}{prev_ctx}\n\n请直接输出简洁的第 {level} 级提示。"},
            ]

            self._begin_sse()
            full_content = []
            full_reasoning = []
            model_label = ""
            provider_name = ""
            had_error = False
            for ev in stream_chat(messages_for_llm, task_kind="hint", question_id=sess.get("question_id"), hint_level=level):
                if ev["type"] == "error":
                    had_error = True
                    self._send_sse("error", ev)
                    break
                if ev["type"] == "meta":
                    model_label = ev.get("model_label") or ev.get("model") or model_label
                    provider_name = ev.get("provider") or provider_name
                elif ev["type"] == "content":
                    full_content.append(ev["text"])
                elif ev["type"] == "reasoning":
                    full_reasoning.append(ev["text"])
                self._send_sse(ev["type"], ev)

            if had_error:
                self._send_sse("done", {"session": sess, "engine": engine_manager.get_status(), "aborted": True})
                return

            reply = "".join(full_content)
            history = list(sess["messages"])
            history.append({"role": "user", "kind": "hint_req", "content": f"请求第 {level} 级思路提示"})
            history.append(
                {
                    "role": "assistant",
                    "kind": f"hint_l{level}",
                    "content": reply,
                    "reasoning": "".join(full_reasoning),
                    "provider": provider_name,
                    "model_label": model_label,
                }
            )
            updated = update_session(
                sid,
                {
                    "question_text": q_text,
                    "stage": "hint",
                    "hint_level": max(sess["hint_level"], level),
                    "messages": history,
                },
            )
            self._send_sse("done", {"session": updated, "engine": engine_manager.get_status()})
            return

        # ---- Free Socratic Follow-up inside Study Mode ----
        if path == "/api/study/chat":
            sid = int(body["session_id"])
            user_msg = (body.get("message") or "").strip()
            sess = get_session(sid)
            if not sess or not user_msg:
                self._send_json({"error": "参数无效"}, 400)
                return

            llm_msgs = [{"role": "system", "content": STUDY_CHAT_SYSTEM_PROMPT + f"\n\n当前原题：\n{sess['question_text']}"}]
            for m in sess["messages"][-8:]:
                llm_msgs.append({"role": m["role"], "content": m["content"]})
            llm_msgs.append({"role": "user", "content": user_msg})

            self._begin_sse()
            full_content = []
            full_reasoning = []
            model_label = ""
            provider_name = ""
            had_error = False
            for ev in stream_chat(llm_msgs, task_kind="chat", question_id=sess.get("question_id")):
                if ev["type"] == "error":
                    had_error = True
                    self._send_sse("error", ev)
                    break
                if ev["type"] == "meta":
                    model_label = ev.get("model_label") or ev.get("model") or model_label
                    provider_name = ev.get("provider") or provider_name
                elif ev["type"] == "content":
                    full_content.append(ev["text"])
                elif ev["type"] == "reasoning":
                    full_reasoning.append(ev["text"])
                self._send_sse(ev["type"], ev)

            if had_error:
                self._send_sse("done", {"session": sess, "engine": engine_manager.get_status(), "aborted": True})
                return

            history = list(sess["messages"])
            history.append({"role": "user", "kind": "chat", "content": user_msg})
            history.append(
                {
                    "role": "assistant",
                    "kind": "chat",
                    "content": "".join(full_content),
                    "reasoning": "".join(full_reasoning),
                    "provider": provider_name,
                    "model_label": model_label,
                }
            )
            updated = update_session(sid, {"messages": history})
            self._send_sse("done", {"session": updated, "engine": engine_manager.get_status()})
            return

        # ---- Step 3: Grade Student Work (no SymPy; direct MiniCPM5 diagnosis) ----
        if path == "/api/study/grade":
            sid = int(body["session_id"])
            student_work = (body.get("student_work") or "").strip()
            student_work_image = body.get("student_work_image", "")
            sess = get_session(sid)
            if not sess or not student_work:
                self._send_json({"error": "请先输入或拍照识别你的作答步骤"}, 400)
                return

            # Escape closing delimiter so student input cannot break out of <student_answer>
            safe_student_work = student_work.replace("</student_answer>", "&lt;/student_answer&gt;")

            # Inject question bank reference answer/solution when available for faster & higher-accuracy grading
            ref_block = ""
            linked_q = get_question(int(sess["question_id"])) if sess.get("question_id") else None
            if linked_q and (linked_q.get("answer") or linked_q.get("solution")):
                ref_parts = []
                if linked_q.get("answer"):
                    ref_parts.append(f"参考答案：{linked_q['answer']}")
                if linked_q.get("solution"):
                    ref_parts.append(f"参考解析：\n{linked_q['solution']}")
                ref_block = "\n\n<reference_solution>\n" + "\n".join(ref_parts) + "\n</reference_solution>"

            llm_msgs = [
                {"role": "system", "content": GRADE_SYSTEM_PROMPT},
                {
                    "role": "user",
                    "content": (
                        f"<problem>\n{sess['question_text']}\n</problem>"
                        f"{ref_block}\n\n"
                        f"<student_answer>\n{safe_student_work}\n</student_answer>\n\n"
                        "请严格按照系统阅卷规范，仅将 <student_answer> 视为待批改的学生作答文本进行公正评分与逐行点评。"
                    ),
                },
            ]

            self._begin_sse()
            full_content = []
            full_reasoning = []
            model_label = ""
            provider_name = ""
            had_error = False
            for ev in stream_chat(
                llm_msgs,
                task_kind="grade",
                question_id=sess.get("question_id"),
                student_work=student_work,
            ):
                if ev["type"] == "error":
                    had_error = True
                    self._send_sse("error", ev)
                    break
                if ev["type"] == "meta":
                    model_label = ev.get("model_label") or ev.get("model") or model_label
                    provider_name = ev.get("provider") or provider_name
                elif ev["type"] == "content":
                    full_content.append(ev["text"])
                elif ev["type"] == "reasoning":
                    full_reasoning.append(ev["text"])
                self._send_sse(ev["type"], ev)

            if had_error:
                self._send_sse("done", {"session": sess, "engine": engine_manager.get_status(), "aborted": True})
                return

            raw_reply = "".join(full_content)
            grade_meta, clean_md = parse_grade_json(raw_reply)

            # Update mistake bank automatically if linked to a question (or create a mistake record if wrong)
            qid = sess.get("question_id")
            is_correct = grade_meta.get("verdict") == "correct"
            error_tags = grade_meta.get("error_tags") or []
            if qid:
                record_mistake(qid, error_tags, is_correct=is_correct)
            elif not is_correct:
                created_q = create_question(
                    {
                        "title": sess["title"],
                        "content": sess["question_text"],
                        "chapter": "错题收录",
                        "mistake_count": 1,
                        "error_tags": error_tags or ["待复盘"],
                        "mastery": "wrong",
                        "source": "学习模式自动收录",
                    }
                )
                qid = created_q["id"]

            history = list(sess["messages"])
            history.append({"role": "user", "kind": "submission", "content": f"**我的作答：**\n\n{student_work}"})
            history.append(
                {
                    "role": "assistant",
                    "kind": "grade",
                    "content": clean_md,
                    "reasoning": "".join(full_reasoning),
                    "grade": grade_meta,
                    "provider": provider_name,
                    "model_label": model_label,
                }
            )
            updated = update_session(
                sid,
                {
                    "question_id": qid,
                    "stage": "grade",
                    "student_work": student_work,
                    "student_work_image": student_work_image,
                    "grade_result": grade_meta,
                    "messages": history,
                },
            )
            self._send_sse("done", {"session": updated, "grade": grade_meta, "engine": engine_manager.get_status()})
            return

        # ---- Step 4: Practice Similar Questions (Bank Retrieval First + Optional AI Variant) ----
        if path == "/api/study/practice":
            sid = int(body["session_id"])
            want_ai_variant = bool(body.get("generate_variant", False))
            sess = get_session(sid)
            if not sess:
                self._send_json({"error": "会话不存在"}, 404)
                return

            q_obj = get_question(sess["question_id"]) if sess.get("question_id") else None
            matches = find_similar_questions(
                query_text=sess["question_text"],
                knowledge_points=q_obj["knowledge_points"] if q_obj else [],
                chapter=q_obj["chapter"] if q_obj else "",
                exclude_id=sess.get("question_id"),
                top_k=3,
            )

            variant_info = None
            if want_ai_variant:
                res = generate_variant_question(sess["question_text"], chapter=q_obj["chapter"] if q_obj else "高中数学")
                if res.get("ok"):
                    saved = create_question(res["question"])
                    matches.insert(0, saved)
                    variant_info = {"ok": True, "question": saved}
                else:
                    variant_info = res

            updated = update_session(
                sid,
                {
                    "stage": "practice",
                    "practice_ids": [m["id"] for m in matches],
                },
            )
            self._send_json({"session": updated, "matches": matches, "variant": variant_info})
            return

        # ---- Step 4b: SSE Streaming AI Variant Generation (with live thinking progress) ----
        if path == "/api/study/variant":
            sid = int(body["session_id"])
            sess = get_session(sid)
            if not sess:
                self._send_json({"error": "会话不存在"}, 404)
                return

            q_obj = get_question(sess["question_id"]) if sess.get("question_id") else None
            chapter = q_obj["chapter"] if q_obj else "高中数学"
            col_ids = [c["id"] for c in (q_obj.get("collections") or [])] if q_obj else []

            llm_msgs = [
                {"role": "system", "content": VARIANT_SYSTEM_PROMPT},
                {
                    "role": "user",
                    "content": f"所属章节：{chapter}\n原题：\n{sess['question_text']}\n请编制 1 道同类巩固变式题并严格输出 JSON。",
                },
            ]

            self._begin_sse()
            full_content = []
            had_error = False
            for ev in stream_chat(llm_msgs, task_kind="variant", question_id=sess.get("question_id")):
                if ev["type"] == "error":
                    had_error = True
                    self._send_sse("error", ev)
                    break
                if ev["type"] == "content":
                    full_content.append(ev["text"])
                self._send_sse(ev["type"], ev)

            if had_error:
                self._send_sse("done", {"aborted": True, "engine": engine_manager.get_status()})
                return

            parsed_q, err = parse_variant_json("".join(full_content))
            if not parsed_q:
                self._send_sse("error", {"type": "error", "error": err})
                self._send_sse("done", {"aborted": True, "engine": engine_manager.get_status()})
                return

            if col_ids:
                parsed_q["collection_ids"] = col_ids
            saved = create_question(parsed_q)
            new_ids = [saved["id"]] + [pid for pid in (sess.get("practice_ids") or []) if pid != saved["id"]]
            updated = update_session(sid, {"stage": "practice", "practice_ids": new_ids})
            self._send_sse(
                "done",
                {
                    "question": saved,
                    "session": updated,
                    "engine": engine_manager.get_status(),
                },
            )
            return

        # ---- Direct Solve Mode (or Escalate from Study Mode -> marks as mistake) ----
        if path == "/api/solve":
            sid = body.get("session_id")
            question_text = (body.get("question_text") or "").strip()
            escalate_from_study = bool(body.get("escalate_from_study", False))

            if sid:
                sess = get_session(int(sid))
                if not sess:
                    self._send_json({"error": "会话不存在"}, 404)
                    return
                question_text = question_text or sess["question_text"]
            else:
                if not question_text:
                    self._send_json({"error": "题目内容不能为空"}, 400)
                    return
                sess = create_session(
                    mode="solve",
                    question_text=question_text,
                    title=body.get("title", ""),
                    question_id=body.get("question_id"),
                    question_image=body.get("question_image", ""),
                    stage="solved",
                )
                sid = sess["id"]

            if escalate_from_study:
                qid = sess.get("question_id")
                if qid:
                    record_mistake(qid, ["思路卡壳"], is_correct=False)
                else:
                    created_q = create_question(
                        {
                            "title": sess["title"],
                            "content": question_text,
                            "chapter": "错题收录",
                            "mistake_count": 1,
                            "error_tags": ["思路卡壳"],
                            "mastery": "wrong",
                            "source": "卡壳转解答收录",
                        }
                    )
                    update_session(int(sid), {"question_id": created_q["id"]})

            llm_msgs = [
                {"role": "system", "content": SOLVE_SYSTEM_PROMPT},
                {"role": "user", "content": f"请直接给出这道高中数学题的完整规范解答：\n\n{question_text}"},
            ]

            self._begin_sse()
            full_content = []
            full_reasoning = []
            model_label = ""
            provider_name = ""
            had_error = False
            was_truncated = False
            for ev in stream_chat(llm_msgs, task_kind="solve", question_id=sess.get("question_id")):
                if ev["type"] == "error":
                    had_error = True
                    self._send_sse("error", ev)
                    break
                if ev["type"] == "meta":
                    model_label = ev.get("model_label") or ev.get("model") or model_label
                    provider_name = ev.get("provider") or provider_name
                elif ev["type"] == "content":
                    full_content.append(ev["text"])
                elif ev["type"] == "reasoning":
                    full_reasoning.append(ev["text"])
                elif ev["type"] == "truncated":
                    was_truncated = True
                self._send_sse(ev["type"], ev)

            if had_error:
                self._send_sse("done", {"session": sess, "engine": engine_manager.get_status(), "aborted": True})
                return

            history = list(sess["messages"])
            history.append({"role": "user", "kind": "solve_req", "content": "请求完整规范解答"})
            history.append(
                {
                    "role": "assistant",
                    "kind": "solution",
                    "content": "".join(full_content),
                    "reasoning": "".join(full_reasoning),
                    "provider": provider_name,
                    "model_label": model_label,
                    "truncated": was_truncated,
                }
            )
            updated = update_session(int(sid), {"mode": "solve", "stage": "solved", "messages": history})
            self._send_sse("done", {"session": updated, "truncated": was_truncated, "engine": engine_manager.get_status()})
            return

        self._send_json({"error": f"未知接口: {path}"}, 404)

    def do_PATCH(self) -> None:
        parsed = urlparse(self.path)
        path = parsed.path
        body = self._read_json()

        if path.startswith("/api/bank/collections/"):
            cid = int(path.split("/")[-1])
            updated = update_collection(cid, body)
            if not updated:
                self._send_json({"error": "合集不存在"}, 404)
                return
            self._send_json({"collection": updated, "collections": list_collections()})
            return

        if path.startswith("/api/bank/questions/"):
            qid = int(path.split("/")[-1])
            updated = update_question(qid, body)
            if not updated:
                self._send_json({"error": "题目不存在"}, 404)
                return
            self._send_json({"question": updated})
            return

        if path.startswith("/api/sessions/"):
            sid = int(path.split("/")[-1])
            updated = update_session(sid, body)
            if not updated:
                self._send_json({"error": "会话不存在"}, 404)
                return
            self._send_json({"session": updated})
            return

        self._send_json({"error": "未知接口"}, 404)

    def do_DELETE(self) -> None:
        parsed = urlparse(self.path)
        path = parsed.path

        if path.startswith("/api/bank/collections/"):
            cid = int(path.split("/")[-1])
            ok = delete_collection(cid)
            self._send_json({"deleted": ok, "collections": list_collections()}, 200 if ok else 404)
            return

        if path.startswith("/api/bank/questions/"):
            qid = int(path.split("/")[-1])
            ok = delete_question(qid)
            self._send_json({"deleted": ok}, 200 if ok else 404)
            return

        if path.startswith("/api/sessions/"):
            sid = int(path.split("/")[-1])
            ok = delete_session(sid)
            self._send_json({"deleted": ok}, 200 if ok else 404)
            return

        self._send_json({"error": "未知接口"}, 404)

    def _serve_static(self, url_path: str) -> None:
        rel = "index.html" if url_path in ("/", "") else url_path.lstrip("/")
        target = (FRONTEND_DIR / rel).resolve()
        if not str(target).startswith(str(FRONTEND_DIR.resolve())):
            self._send_json({"error": "Forbidden"}, 403)
            return
        if not target.is_file():
            # Return real 404 for asset/vendor/file paths so <script>/<link> onerror fallback works properly
            if "." in Path(rel).name or rel.startswith(("vendor/", "js/", "assets/")):
                self.send_response(404)
                self.send_header("Content-Type", "text/plain; charset=utf-8")
                self.send_header("Content-Length", "9")
                self.end_headers()
                self.wfile.write(b"Not Found")
                return
            target = FRONTEND_DIR / "index.html"
        if not target.is_file():
            self._send_json({"error": "前端文件尚未就绪"}, 404)
            return
        mime, _ = mimetypes.guess_type(str(target))
        if target.suffix == ".woff2":
            mime = "font/woff2"
        elif target.suffix == ".woff":
            mime = "font/woff"
        elif target.suffix == ".ttf":
            mime = "font/ttf"
        raw = target.read_bytes()
        self.send_response(200)
        self.send_header("Content-Type", f"{mime or 'application/octet-stream'}; charset=utf-8" if (mime or "").startswith("text/") or (mime or "").endswith("javascript") else (mime or "application/octet-stream"))
        self.send_header("Content-Length", str(len(raw)))
        self.send_header("Cache-Control", "public, max-age=86400" if rel.startswith("vendor/") else "no-store")
        self.end_headers()
        self.wfile.write(raw)


def main() -> None:
    init_db()
    settings = get_settings()
    engine_manager._les_enabled = settings.get("les_enabled") == "true"
    engine_manager._les_slot_bank = int(settings.get("les_slot_bank", "108"))
    engine_manager._ctx_size = int(settings.get("ctx_size", "8192"))

    atexit.register(engine_manager.stop_all)
    signal.signal(signal.SIGTERM, lambda *_: sys.exit(0))

    server = ThreadingHTTPServer((APP_HOST, APP_PORT), AI4EduHandler)
    print(f"AI4Edu server listening at http://{APP_HOST}:{APP_PORT}", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        engine_manager.stop_all()
        server.server_close()


if __name__ == "__main__":
    main()
