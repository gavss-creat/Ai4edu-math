"""Local llama.cpp-omni (llama-server) subprocess manager with LES 1.0 toggle & telemetry."""

import ctypes
import json
import os
import subprocess
import sys
import threading
import time
import urllib.request
from pathlib import Path
from typing import Any, Optional

from config import (
    AUTO_LES_DEFAULT,
    DATA_DIR,
    DEFAULT_CTX_SIZE,
    DEFAULT_LES_SLOT_BANK,
    EXPECTED_SIZES,
    LLAMA_SERVER_BIN,
    LLM_PORT,
    OCR_PORT,
    SYSTEM_RAM_GB,
    get_minicpm_model_path,
    get_ocr_mmproj_path,
    get_ocr_model_path,
)


def _file_status(path: Path, expected_bytes: int) -> dict[str, Any]:
    exists = path.exists()
    size = path.stat().st_size if exists else 0
    parts_file = Path(str(path) + ".parts.json")
    tmp_file = Path(str(path) + ".downloading")
    in_progress = parts_file.exists() or tmp_file.exists()

    magic_ok = False
    if exists and size >= int(expected_bytes * 0.995):
        try:
            with open(path, "rb") as f:
                magic_ok = f.read(4) == b"GGUF"
        except Exception:
            magic_ok = False

    downloaded_bytes = size if magic_ok else 0
    if in_progress and parts_file.exists():
        try:
            meta = json.loads(parts_file.read_text())
            chunk_size = int(meta.get("chunk_size", 4 * 1024 * 1024))
            downloaded_bytes = min(len(meta.get("completed", [])) * chunk_size, expected_bytes)
        except Exception:
            downloaded_bytes = 0

    corrupted = exists and (not in_progress) and (not magic_ok) and size > 0
    ready = exists and (not in_progress) and magic_ok
    pct = 100.0 if ready else round(min((downloaded_bytes / expected_bytes) * 100.0, 99.9), 1)
    return {
        "path": str(path),
        "exists": exists,
        "ready": ready,
        "corrupted": corrupted,
        "in_progress": in_progress,
        "size_bytes": downloaded_bytes,
        "expected_bytes": expected_bytes,
        "progress_pct": pct,
    }


def _tail_error_line(log_path: Path) -> str:
    if not log_path.exists():
        return ""
    try:
        lines = [ln.strip() for ln in log_path.read_text(errors="ignore").splitlines() if ln.strip()]
        for ln in reversed(lines[-20:]):
            if " E " in ln or "error" in ln.lower() or "invalid magic" in ln.lower() or "failed" in ln.lower():
                return ln[-160:]
        return lines[-1][-160:] if lines else ""
    except Exception:
        return ""


def _popen_kwargs() -> dict[str, Any]:
    if sys.platform == "win32":
        return {"creationflags": getattr(subprocess, "CREATE_NO_WINDOW", 0x08000000)}
    return {}


def _get_rss_mib(pid: int) -> float:
    try:
        if sys.platform == "win32":
            class PROCESS_MEMORY_COUNTERS(ctypes.Structure):
                _fields_ = [
                    ("cb", ctypes.c_ulong),
                    ("PageFaultCount", ctypes.c_ulong),
                    ("PeakWorkingSetSize", ctypes.c_size_t),
                    ("WorkingSetSize", ctypes.c_size_t),
                    ("QuotaPeakPagedPoolUsage", ctypes.c_size_t),
                    ("QuotaPagedPoolUsage", ctypes.c_size_t),
                    ("QuotaPeakNonPagedPoolUsage", ctypes.c_size_t),
                    ("QuotaNonPagedPoolUsage", ctypes.c_size_t),
                    ("PagefileUsage", ctypes.c_size_t),
                    ("PeakPagefileUsage", ctypes.c_size_t),
                ]
            PROCESS_QUERY_LIMITED_INFORMATION = 0x1000
            handle = ctypes.windll.kernel32.OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, False, int(pid))
            if not handle:
                return 0.0
            try:
                counters = PROCESS_MEMORY_COUNTERS()
                counters.cb = ctypes.sizeof(PROCESS_MEMORY_COUNTERS)
                if ctypes.windll.psapi.GetProcessMemoryInfo(handle, ctypes.byref(counters), counters.cb):
                    return round(counters.WorkingSetSize / (1024 * 1024), 1)
            finally:
                ctypes.windll.kernel32.CloseHandle(handle)
            return 0.0
        out = subprocess.check_output(["ps", "-o", "rss=", "-p", str(pid)], text=True, timeout=2).strip()
        return round(int(out) / 1024.0, 1) if out else 0.0
    except Exception:
        return 0.0


def _health_ok(port: int) -> bool:
    try:
        with urllib.request.urlopen(f"http://127.0.0.1:{port}/health", timeout=1.5) as resp:
            if resp.status == 200:
                data = json.loads(resp.read().decode("utf-8"))
                return data.get("status") == "ok"
    except Exception:
        return False
    return False


def _parse_les_resident_mib(log_path: Path) -> float:
    """Parse exact MoE slot bank resident MiB printed by llama.cpp-omni on startup."""
    if not log_path.exists():
        return 0.0
    try:
        text = log_path.read_text(errors="ignore")
        import re
        m = re.search(r"MoE experts shared slot bank:.*?([\d.]+)\s*MiB resident", text)
        if m:
            return round(float(m.group(1)), 1)
    except Exception:
        pass
    return 0.0


class EngineManager:
    """Manages MiniCPM5 llama-server (with LES 1.0 switch) and on-demand Xiaomi-OCR-0 llama-server."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._llm_proc: Optional[subprocess.Popen] = None
        self._ocr_proc: Optional[subprocess.Popen] = None
        self._llm_state: str = "stopped"  # stopped | starting | ready | error
        self._ocr_state: str = "stopped"
        self._les_enabled: bool = False
        self._les_slot_bank: int = DEFAULT_LES_SLOT_BANK
        self._ctx_size: int = DEFAULT_CTX_SIZE
        self._last_error: str = ""
        self._ocr_error: str = ""
        self._last_decode_tps: float = 0.0
        self._last_prompt_tps: float = 0.0
        self._last_load_sec: float = 0.0

    def record_timings(self, decode_tps: float = 0.0, prompt_tps: float = 0.0) -> None:
        if decode_tps > 0:
            self._last_decode_tps = round(decode_tps, 1)
        if prompt_tps > 0:
            self._last_prompt_tps = round(prompt_tps, 1)

    def get_weights_status(self) -> dict[str, Any]:
        return {
            "llama_server_bin": LLAMA_SERVER_BIN.exists(),
            "system_ram_gb": SYSTEM_RAM_GB,
            "auto_les_recommended": AUTO_LES_DEFAULT,
            "minicpm": _file_status(get_minicpm_model_path(), EXPECTED_SIZES["minicpm"]),
            "ocr_model": _file_status(get_ocr_model_path(), EXPECTED_SIZES["ocr_model"]),
            "ocr_mmproj": _file_status(get_ocr_mmproj_path(), EXPECTED_SIZES["ocr_mmproj"]),
        }

    def get_status(self) -> dict[str, Any]:
        weights = self.get_weights_status()
        llm_pid = self._llm_proc.pid if (self._llm_proc and self._llm_proc.poll() is None) else None
        ocr_pid = self._ocr_proc.pid if (self._ocr_proc and self._ocr_proc.poll() is None) else None

        if llm_pid is None and self._llm_state in ("starting", "ready"):
            self._llm_state = "stopped"
        elif llm_pid is not None and self._llm_state == "starting" and _health_ok(LLM_PORT):
            self._llm_state = "ready"

        if ocr_pid is None and self._ocr_state in ("starting", "ready"):
            self._ocr_state = "stopped"
        elif ocr_pid is not None and self._ocr_state == "starting" and _health_ok(OCR_PORT):
            self._ocr_state = "ready"

        llm_rss = _get_rss_mib(llm_pid) if llm_pid else 0.0
        ocr_rss = _get_rss_mib(ocr_pid) if ocr_pid else 0.0
        log_path = DATA_DIR / "logs" / "minicpm_server.log"
        les_bank_mib = _parse_les_resident_mib(log_path) if (llm_pid and self._les_enabled) else 0.0

        # Accurate macOS unified memory breakdown:
        # - Full-RAM mode memory-maps the entire 8.56 GiB GGUF in OS clean file cache (not counted in `ps rss`).
        # - LES 1.0 mode only keeps resident shared weights + slot bank cache in RAM (~2.6-3.4 GiB total).
        mmap_gib = 8.56 if (llm_pid and not self._les_enabled) else 0.0
        if llm_pid:
            if self._les_enabled:
                est_active_gib = round((llm_rss + max(les_bank_mib, self._les_slot_bank * 2.1)) / 1024.0, 2)
                mem_summary = f"LES 活跃 ~{est_active_gib:.1f}G (运行 {llm_rss/1024.0:.2f}G)"
            else:
                mem_summary = f"全驻 mmap 8.6G + 运行 {llm_rss/1024.0:.2f}G"
        else:
            mem_summary = ""

        return {
            "llm": {
                "state": self._llm_state,
                "pid": llm_pid,
                "port": LLM_PORT,
                "les_enabled": self._les_enabled,
                "les_slot_bank": self._les_slot_bank,
                "ctx_size": self._ctx_size,
                "rss_mib": llm_rss,
                "rss_gib": round(llm_rss / 1024.0, 2),
                "mmap_gib": mmap_gib,
                "les_bank_mib": les_bank_mib,
                "mem_summary": mem_summary,
                "decode_tps": self._last_decode_tps,
                "prompt_tps": self._last_prompt_tps,
                "load_sec": self._last_load_sec,
                "error": self._last_error,
            },
            "ocr": {
                "state": self._ocr_state,
                "pid": ocr_pid,
                "port": OCR_PORT,
                "rss_mib": ocr_rss,
                "rss_gib": round(ocr_rss / 1024.0, 2),
                "error": self._ocr_error,
            },
            "weights": weights,
        }

    def stop_llm(self) -> None:
        with self._lock:
            self._stop_proc(self._llm_proc)
            self._llm_proc = None
            self._llm_state = "stopped"

    def stop_ocr(self) -> None:
        with self._lock:
            self._stop_proc(self._ocr_proc)
            self._ocr_proc = None
            self._ocr_state = "stopped"

    def stop_all(self) -> None:
        self.stop_llm()
        self.stop_ocr()

    @staticmethod
    def _stop_proc(proc: Optional[subprocess.Popen]) -> None:
        if proc and proc.poll() is None:
            proc.terminate()
            try:
                proc.wait(timeout=8)
            except subprocess.TimeoutExpired:
                proc.kill()

    def start_llm(
        self,
        les_enabled: bool = False,
        les_slot_bank: int = DEFAULT_LES_SLOT_BANK,
        ctx_size: int = DEFAULT_CTX_SIZE,
        wait_ready: bool = True,
    ) -> dict[str, Any]:
        weights = self.get_weights_status()
        if not weights["llama_server_bin"]:
            self._llm_state = "error"
            self._last_error = f"未找到 llama-server 二进制：{LLAMA_SERVER_BIN}"
            return self.get_status()
        if not weights["minicpm"]["ready"]:
            self._les_enabled = les_enabled
            self._les_slot_bank = les_slot_bank
            self._ctx_size = ctx_size
            self._llm_state = "stopped"
            if weights["minicpm"].get("corrupted"):
                self._last_error = "检测到本地 MiniCPM5 权重文件损坏（非有效 GGUF），请在设置中点击「开始 / 继续下载」自动清理并重新下载。"
            else:
                pct = weights["minicpm"]["progress_pct"]
                self._last_error = f"MiniCPM5 权重尚未下载完整（当前 {pct}%），已保存 LES 1.0 配置，下载完成后即可一键启动。"
            return self.get_status()

        # On <=18GB RAM Macs, free idle OCR Metal memory before starting MiniCPM5
        if SYSTEM_RAM_GB <= 18.5:
            self.stop_ocr()

        with self._lock:
            self._stop_proc(self._llm_proc)
            self._llm_proc = None
            self._les_enabled = les_enabled
            self._les_slot_bank = max(16, min(int(les_slot_bank), 864))
            self._ctx_size = int(ctx_size)
            self._last_error = ""
            self._llm_state = "starting"

            cmd = [
                str(LLAMA_SERVER_BIN),
                "-m", str(get_minicpm_model_path()),
                "-a", "MiniCPM5-15B-A2.5B",
                "--host", "127.0.0.1",
                "--port", str(LLM_PORT),
                "-ngl", "99",
                "-fa", "on",
                "--min-p", "0",
                "-c", str(max(self._ctx_size, 16384)),
                "--reasoning-budget-message", "\n思考预算已到，下面直接整理输出简洁清晰的结果：\n",
                "--jinja",
            ]
            if self._les_enabled:
                cmd += ["--moe-slot-bank", str(self._les_slot_bank), "--moe-predictor"]

            log_dir = DATA_DIR / "logs"
            log_dir.mkdir(parents=True, exist_ok=True)
            log_path = log_dir / "minicpm_server.log"
            log_file = open(log_path, "wb")
            t0 = time.time()
            self._llm_proc = subprocess.Popen(cmd, stdout=log_file, stderr=subprocess.STDOUT, **_popen_kwargs())

        if wait_ready:
            deadline = time.time() + 120
            while time.time() < deadline:
                if self._llm_proc and self._llm_proc.poll() is not None:
                    self._llm_state = "error"
                    detail = _tail_error_line(DATA_DIR / "logs" / "minicpm_server.log")
                    self._last_error = f"llama-server 异常退出（code={self._llm_proc.returncode}）：{detail or str(DATA_DIR / 'logs' / 'minicpm_server.log')}"
                    break
                if _health_ok(LLM_PORT):
                    self._llm_state = "ready"
                    self._last_load_sec = round(time.time() - t0, 2)
                    break
                time.sleep(0.5)
            else:
                self._llm_state = "error"
                self._last_error = "llama-server 启动超时（120s）"

        return self.get_status()

    def ensure_ocr_ready(self) -> tuple[bool, str]:
        weights = self.get_weights_status()
        if not weights["llama_server_bin"]:
            return False, "llama-server 未编译"
        if not (weights["ocr_model"]["ready"] and weights["ocr_mmproj"]["ready"]):
            p_m = weights["ocr_model"]["progress_pct"]
            p_v = weights["ocr_mmproj"]["progress_pct"]
            return False, f"Xiaomi-OCR-0 权重未就绪（主权重 {p_m}%，视觉编码器 {p_v}%）"

        if self._ocr_proc and self._ocr_proc.poll() is None and _health_ok(OCR_PORT):
            self._ocr_state = "ready"
            return True, ""

        with self._lock:
            self._stop_proc(self._ocr_proc)
            self._ocr_state = "starting"
            self._ocr_error = ""
            cmd = [
                str(LLAMA_SERVER_BIN),
                "-m", str(get_ocr_model_path()),
                "--mmproj", str(get_ocr_mmproj_path()),
                "--host", "127.0.0.1",
                "--port", str(OCR_PORT),
                "-ngl", "99",
                "-c", "4096",
            ]
            log_dir = DATA_DIR / "logs"
            log_dir.mkdir(parents=True, exist_ok=True)
            log_file = open(log_dir / "ocr_server.log", "wb")
            self._ocr_proc = subprocess.Popen(cmd, stdout=log_file, stderr=subprocess.STDOUT, **_popen_kwargs())

        deadline = time.time() + 60
        while time.time() < deadline:
            if self._ocr_proc and self._ocr_proc.poll() is not None:
                self._ocr_state = "error"
                self._ocr_error = f"OCR 服务异常退出（code={self._ocr_proc.returncode}）"
                return False, self._ocr_error
            if _health_ok(OCR_PORT):
                self._ocr_state = "ready"
                return True, ""
            time.sleep(0.4)

        self._ocr_state = "error"
        self._ocr_error = "OCR 服务启动超时"
        return False, self._ocr_error


engine_manager = EngineManager()
