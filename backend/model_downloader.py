"""Chinese-first multi-source resumable model downloader with atomic commit & GGUF validation."""

import ctypes
import json
import os
import shutil
import subprocess
import sys
import threading
import time
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import Any, Optional

from config import EXPECTED_SIZES, get_minicpm_model_path

CHUNK_SIZE = 4 * 1024 * 1024  # 4 MiB chunks
READ_BLOCK = 128 * 1024       # 128 KiB buffer

MINICPM_MIRRORS = [
    {
        "id": "modelscope",
        "label": "魔搭 ModelScope（国内官方直连）",
        "url": "https://modelscope.cn/models/OpenBMB/MiniCPM5-15B-A2.5B-Q4_K_M-LCO-GGUF/resolve/master/MiniCPM5-15B-A2_5B-Q4_K_M-LCO.gguf",
    },
    {
        "id": "hf_mirror",
        "label": "HF-Mirror（国内镜像）",
        "url": "https://hf-mirror.com/openbmb/MiniCPM5-15B-A2.5B-Q4_K_M-LCO-GGUF/resolve/main/MiniCPM5-15B-A2_5B-Q4_K_M-LCO.gguf",
    },
    {
        "id": "huggingface",
        "label": "Hugging Face（海外原站）",
        "url": "https://huggingface.co/openbmb/MiniCPM5-15B-A2.5B-Q4_K_M-LCO-GGUF/resolve/main/MiniCPM5-15B-A2_5B-Q4_K_M-LCO.gguf",
    },
]


def is_valid_gguf_file(path: Path, expected_bytes: int) -> bool:
    """Verify file exists, matches expected size, and starts with valid GGUF magic header."""
    if not path.exists() or not path.is_file():
        return False
    if path.stat().st_size < int(expected_bytes * 0.995):
        return False
    try:
        with open(path, "rb") as f:
            return f.read(4) == b"GGUF"
    except Exception:
        return False


def _probe_mirror(mirror: dict[str, str], timeout: float = 4.5) -> tuple[dict[str, str], float]:
    """Download first 256 KiB via HTTP Range and verify it starts with GGUF magic."""
    t0 = time.time()
    try:
        req = urllib.request.Request(
            mirror["url"],
            headers={"Range": "bytes=0-262143", "User-Agent": "ai4edu-downloader/2.1"},
        )
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            status = getattr(resp, "status", 200)
            if status not in (200, 206):
                return mirror, 0.0
            data = resp.read(262144)
        elapsed = max(time.time() - t0, 0.01)
        if len(data) < 65536 or data[:4] != b"GGUF":
            return mirror, 0.0
        return mirror, (len(data) / (1024 * 1024)) / elapsed
    except Exception:
        return mirror, 0.0


class ModelDownloader:
    """Downloads MiniCPM5-15B-LCO into a .downloading temp file, then atomically commits after GGUF validation."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._thread: Optional[threading.Thread] = None
        self._stop_event = threading.Event()
        self._caffeinate_proc: Optional[subprocess.Popen] = None

        self._state = "idle"  # idle | probing | downloading | paused | completed | error
        self._preferred_source = "auto"
        self._active_source_label = ""
        self._active_source_id = ""
        self._bytes_done = 0
        self._total_bytes = EXPECTED_SIZES["minicpm"]
        self._speed_mbs = 0.0
        self._eta_sec = 0
        self._error = ""
        self._started_at = 0.0
        self._session_bytes = 0

    def get_status(self) -> dict[str, Any]:
        target = get_minicpm_model_path()
        tmp_path = Path(str(target) + ".downloading")
        parts_file = Path(str(target) + ".parts.json")
        total = self._total_bytes

        if self._state not in ("probing", "downloading"):
            if is_valid_gguf_file(target, total) and not parts_file.exists():
                self._state = "completed"
                self._bytes_done = total
            elif parts_file.exists() and (tmp_path.exists() or target.exists()):
                try:
                    meta = json.loads(parts_file.read_text())
                    cs = int(meta.get("chunk_size", CHUNK_SIZE))
                    self._bytes_done = min(len(meta.get("completed", [])) * cs, total)
                except Exception:
                    self._bytes_done = 0
            else:
                if self._state == "completed":
                    self._state = "idle"
                self._bytes_done = 0

        pct = 100.0 if self._state == "completed" else round(min((self._bytes_done / max(total, 1)) * 100.0, 99.9), 1)
        return {
            "state": self._state,
            "preferred_source": self._preferred_source,
            "active_source_id": self._active_source_id,
            "active_source_label": self._active_source_label,
            "bytes_done": self._bytes_done,
            "total_bytes": total,
            "progress_pct": pct,
            "speed_mbs": round(self._speed_mbs, 2),
            "eta_sec": int(self._eta_sec),
            "target_path": str(target),
            "error": self._error,
            "mirrors": [{"id": m["id"], "label": m["label"]} for m in MINICPM_MIRRORS],
        }

    def start(self, source: str = "auto", workers: int = 6) -> dict[str, Any]:
        req_source = source or "auto"
        # If switching mirrors while an existing download is active, stop the old thread cleanly first
        if self._thread and self._thread.is_alive():
            if req_source == self._preferred_source:
                return self.get_status()
            self._stop_event.set()
            self._thread.join(timeout=8)

        # If model is already valid & complete on disk, return completed immediately
        target = get_minicpm_model_path()
        parts_file = Path(str(target) + ".parts.json")
        total = EXPECTED_SIZES["minicpm"]
        if is_valid_gguf_file(target, total) and not parts_file.exists():
            with self._lock:
                self._state = "completed"
                self._bytes_done = total
                self._error = ""
            return self.get_status()

        # Pre-check available disk space on target drive before allocating/downloading
        target.parent.mkdir(parents=True, exist_ok=True)
        tmp_path = Path(str(target) + ".downloading")
        already_alloc = 0
        if tmp_path.exists():
            try:
                already_alloc = tmp_path.stat().st_size
            except OSError:
                already_alloc = 0
        need_bytes = max(total - already_alloc, 0) + int(1.5 * 1024 ** 3)
        try:
            free_bytes = shutil.disk_usage(target.parent).free
            if free_bytes < need_bytes:
                free_gb = free_bytes / (1024 ** 3)
                need_gb = need_bytes / (1024 ** 3)
                with self._lock:
                    self._state = "error"
                    self._error = f"目标磁盘剩余空间不足（当前可用 {free_gb:.1f} GiB，下载模型至少需 {need_gb:.1f} GiB），请清理磁盘空间后重试。"
                return self.get_status()
        except OSError:
            pass

        with self._lock:
            self._stop_event.clear()
            self._preferred_source = req_source
            self._error = ""
            self._state = "probing"
            self._speed_mbs = 0.0
            self._eta_sec = 0
            self._thread = threading.Thread(
                target=self._run, args=(self._preferred_source, workers), daemon=True
            )
            self._thread.start()
        return self.get_status()

    def pause(self) -> dict[str, Any]:
        self._stop_event.set()
        if self._state in ("probing", "downloading"):
            self._state = "paused"
            self._speed_mbs = 0.0
        self._stop_caffeinate()
        return self.get_status()

    def import_local_file(self, src_path_str: str, copy_file: bool = False) -> dict[str, Any]:
        src = Path(src_path_str).expanduser().resolve()
        if not src.is_file():
            return {"ok": False, "error": f"找不到文件：{src}"}
        with open(src, "rb") as f:
            magic = f.read(4)
        if magic != b"GGUF":
            return {"ok": False, "error": "所选文件不是有效的 GGUF 模型文件（文件头非 GGUF）"}
        if src.stat().st_size < 4 * 1024 ** 3:
            return {"ok": False, "error": "文件体积过小，请确认选择的是完整的 MiniCPM5-15B LCO GGUF 文件"}

        self.pause()
        dest = get_minicpm_model_path()
        dest.parent.mkdir(parents=True, exist_ok=True)
        for extra in (Path(str(dest) + ".parts.json"), Path(str(dest) + ".downloading")):
            if extra.exists():
                extra.unlink()
        if dest.exists() or dest.is_symlink():
            if dest.resolve() == src:
                self._state = "completed"
                return {"ok": True, "path": str(dest)}
            dest.unlink()

        if copy_file:
            shutil.copy2(src, dest)
        else:
            try:
                os.symlink(src, dest)
            except OSError:
                # Windows without Developer Mode blocks symlinks -> try hardlink on same drive, else copy
                try:
                    os.link(src, dest)
                except OSError:
                    shutil.copy2(src, dest)

        self._state = "completed"
        self._bytes_done = dest.stat().st_size
        self._error = ""
        return {"ok": True, "path": str(dest)}

    def _start_caffeinate(self) -> None:
        try:
            if sys.platform == "win32":
                # ES_CONTINUOUS | ES_SYSTEM_REQUIRED: prevent idle sleep while downloading
                ctypes.windll.kernel32.SetThreadExecutionState(0x80000001)
            elif shutil.which("caffeinate"):
                self._caffeinate_proc = subprocess.Popen(["caffeinate", "-i"])
        except Exception:
            self._caffeinate_proc = None

    def _stop_caffeinate(self) -> None:
        try:
            if sys.platform == "win32":
                ctypes.windll.kernel32.SetThreadExecutionState(0x80000000)
        except Exception:
            pass
        if self._caffeinate_proc and self._caffeinate_proc.poll() is None:
            self._caffeinate_proc.terminate()
            self._caffeinate_proc = None

    def _rank_mirrors(self, preferred: str) -> list[dict[str, str]]:
        if preferred != "auto":
            chosen = [m for m in MINICPM_MIRRORS if m["id"] == preferred]
            others = [m for m in MINICPM_MIRRORS if m["id"] != preferred]
            return chosen + others

        with ThreadPoolExecutor(max_workers=len(MINICPM_MIRRORS)) as ex:
            results = list(ex.map(_probe_mirror, MINICPM_MIRRORS))
        scored = []
        for idx, (m, mbs) in enumerate(results):
            bonus = 0.25 if m["id"] == "modelscope" and mbs > 0 else 0.0
            scored.append((mbs + bonus, -idx, m))
        scored.sort(key=lambda x: (x[0], x[1]), reverse=True)
        return [item[2] for item in scored]

    def _run(self, preferred: str, workers: int) -> None:
        self._start_caffeinate()
        try:
            target = get_minicpm_model_path()
            target.parent.mkdir(parents=True, exist_ok=True)
            tmp_path = Path(str(target) + ".downloading")
            meta_path = Path(str(target) + ".parts.json")
            total_size = EXPECTED_SIZES["minicpm"]
            self._total_bytes = total_size

            # If a valid final file already exists, done immediately
            if is_valid_gguf_file(target, total_size) and not meta_path.exists():
                self._state = "completed"
                self._bytes_done = total_size
                return

            # Auto-clean any broken/all-zero sparse file left from earlier interrupted runs
            if target.exists() and not is_valid_gguf_file(target, total_size):
                if meta_path.exists() and not tmp_path.exists():
                    # Migrate legacy in-place partial file to .downloading safely
                    os.replace(target, tmp_path)
                else:
                    target.unlink()

            ordered_mirrors = self._rank_mirrors(preferred)
            if self._stop_event.is_set():
                self._state = "paused"
                return

            self._active_source_id = ordered_mirrors[0]["id"]
            self._active_source_label = ordered_mirrors[0]["label"]
            self._state = "downloading"

            chunks = []
            for idx, start in enumerate(range(0, total_size, CHUNK_SIZE)):
                end = min(start + CHUNK_SIZE - 1, total_size - 1)
                chunks.append((idx, start, end))

            completed: set[int] = set()
            if meta_path.exists() and tmp_path.exists() and tmp_path.stat().st_size == total_size:
                try:
                    st = json.loads(meta_path.read_text())
                    if st.get("total_size") == total_size and st.get("chunk_size") == CHUNK_SIZE:
                        completed = set(st.get("completed", []))
                except Exception:
                    completed = set()

            def save_meta() -> None:
                tmp_meta = Path(str(meta_path) + ".tmp")
                tmp_meta.write_text(
                    json.dumps({"total_size": total_size, "chunk_size": CHUNK_SIZE, "completed": sorted(completed)})
                )
                os.replace(tmp_meta, meta_path)

            # Write manifest BEFORE allocating .downloading file so state is never ambiguous
            save_meta()
            if not tmp_path.exists() or tmp_path.stat().st_size != total_size:
                with open(tmp_path, "wb") as f:
                    f.truncate(total_size)

            self._bytes_done = sum(end - start + 1 for idx, start, end in chunks if idx in completed)
            self._started_at = time.time()
            self._session_bytes = 0
            io_lock = threading.Lock()
            mirror_idx_ref = [0]

            def fetch_chunk(idx: int, start: int, end: int) -> None:
                expected = end - start + 1
                last_err = ""
                # When user explicitly picks a mirror, try it 3 times before failing over to alternates
                if preferred != "auto":
                    schedule = [ordered_mirrors[0]] * 3 + ordered_mirrors[1:] * 2
                else:
                    schedule = ordered_mirrors * 4

                for attempt, m in enumerate(schedule):
                    if self._stop_event.is_set():
                        return
                    try:
                        req = urllib.request.Request(
                            m["url"],
                            headers={"Range": f"bytes={start}-{end}", "User-Agent": "ai4edu-downloader/2.2"},
                        )
                        with urllib.request.urlopen(req, timeout=45) as resp:
                            status = getattr(resp, "status", 200)
                            ctype = (resp.headers.get("Content-Type") or "").lower()
                            if "text/html" in ctype or "text/markdown" in ctype:
                                raise IOError(f"服务器返回了非模型文件 ({ctype})")
                            if status != 206:
                                raise IOError(f"服务器未返回 HTTP 206 分片响应（实际 {status}）")
                            buf = bytearray()
                            while not self._stop_event.is_set():
                                part = resp.read(READ_BLOCK)
                                if not part:
                                    break
                                buf.extend(part)
                        if self._stop_event.is_set():
                            return
                        if len(buf) != expected:
                            raise IOError(f"分片长度不匹配 ({len(buf)}/{expected})")
                        if idx == 0 and bytes(buf[:4]) != b"GGUF":
                            raise IOError(f"首片魔数校验失败（期望 GGUF，实际 {bytes(buf[:4])!r}）")

                        with io_lock:
                            with open(tmp_path, "r+b") as f:
                                f.seek(start)
                                f.write(buf)
                            completed.add(idx)
                            self._bytes_done += expected
                            self._session_bytes += expected
                            self._active_source_id = m["id"]
                            self._active_source_label = m["label"]
                            elapsed = max(time.time() - self._started_at, 0.2)
                            self._speed_mbs = (self._session_bytes / (1024 * 1024)) / elapsed
                            remaining = max(total_size - self._bytes_done, 0)
                            self._eta_sec = (
                                int(remaining / max(self._speed_mbs * 1024 * 1024, 1.0))
                                if self._speed_mbs > 0.01
                                else 0
                            )
                            if len(completed) % 4 == 0 or len(completed) == len(chunks):
                                save_meta()
                        return
                    except Exception as exc:
                        last_err = f"[{m['id']}] {exc}"
                        time.sleep(min(1.5 * (attempt + 1), 6.0))
                raise RuntimeError(f"分片 {idx} 多源下载均失败：{last_err}")

            pending = [c for c in chunks if c[0] not in completed]
            with ThreadPoolExecutor(max_workers=workers) as ex:
                futs = [ex.submit(fetch_chunk, i, s, e) for i, s, e in pending]
                for fut in futs:
                    fut.result()

            if self._stop_event.is_set():
                save_meta()
                self._state = "paused"
                self._speed_mbs = 0.0
                return

            # Final strict verification before atomic commit to final .gguf path
            if len(completed) != len(chunks) or not is_valid_gguf_file(tmp_path, total_size):
                raise RuntimeError("下载校验失败：临时文件不完整或 GGUF 文件头损坏，请点击重试")

            os.replace(tmp_path, target)
            if meta_path.exists():
                meta_path.unlink()
            self._state = "completed"
            self._bytes_done = total_size
            self._speed_mbs = 0.0
            self._eta_sec = 0
        except Exception as exc:
            self._state = "error"
            self._speed_mbs = 0.0
            self._error = str(exc)
        finally:
            self._stop_caffeinate()


model_downloader = ModelDownloader()
