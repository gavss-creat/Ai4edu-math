"""Central configuration for AI4Edu backend (supports dev workspace, portable USB, and Tauri .app bundle)."""

import ctypes
import os
import subprocess
import sys
from pathlib import Path

ROOT_DIR = Path(__file__).resolve().parent.parent

# When packaged inside Tauri AI4Edu.app, Tauri passes:
#   AI4EDU_RESOURCES_DIR -> <App>/Contents/Resources/app_resources  (read-only: frontend, bin/llama-server, bundled Xiaomi-OCR-0)
#   AI4EDU_DATA_DIR      -> ~/Library/Application Support/AI4Edu    (writable: ai4edu.db, logs, downloaded MiniCPM5)
#   AI4EDU_PORTABLE_DIR  -> optional sibling directory next to AI4Edu.app (for USB/offline models/)
RESOURCES_DIR = Path(os.environ.get("AI4EDU_RESOURCES_DIR", str(ROOT_DIR))).resolve()
DATA_DIR = Path(os.environ.get("AI4EDU_DATA_DIR", str(ROOT_DIR / "data"))).resolve()
PORTABLE_DIR = Path(os.environ["AI4EDU_PORTABLE_DIR"]).resolve() if os.environ.get("AI4EDU_PORTABLE_DIR") else None

DB_PATH = DATA_DIR / "ai4edu.db"

# Frontend directory (bundled resources first, fallback to dev workspace)
FRONTEND_DIR = (
    RESOURCES_DIR / "frontend"
    if (RESOURCES_DIR / "frontend" / "index.html").exists()
    else ROOT_DIR / "frontend"
)


def _find_llama_server() -> Path:
    bin_name = "llama-server.exe" if sys.platform == "win32" else "llama-server"
    candidates = [
        RESOURCES_DIR / "bin" / bin_name,
        ROOT_DIR / "engines" / "llama.cpp-omni" / "build-static" / "bin" / bin_name,
        ROOT_DIR / "engines" / "llama.cpp-omni" / "build-static" / "bin" / "Release" / bin_name,
        ROOT_DIR / "engines" / "llama.cpp-omni" / "build" / "bin" / bin_name,
        ROOT_DIR / "engines" / "llama.cpp-omni" / "build" / "bin" / "Release" / bin_name,
    ]
    for p in candidates:
        if p.exists():
            return p
    return candidates[0]


def _is_valid_gguf(p: Path) -> bool:
    if not p.is_file() or p.stat().st_size < 1024 * 1024:
        return False
    try:
        with open(p, "rb") as f:
            return f.read(4) == b"GGUF"
    except OSError:
        return False


def _resolve_model_file(rel_subpath: str, writable_default: bool = False) -> Path:
    """Resolve model file across: 1) portable sibling models/ 2) writable DATA_DIR/models/ 3) bundled RESOURCES_DIR/models/ 4) dev ROOT_DIR/models/.
    Prefers the first VALID GGUF file so a leftover corrupted file in Application Support never shadows a valid bundled model.
    """
    search_roots = []
    if PORTABLE_DIR:
        search_roots.append(PORTABLE_DIR / "models")
    search_roots.extend(
        [
            DATA_DIR / "models",
            RESOURCES_DIR / "models",
            ROOT_DIR / "models",
        ]
    )
    first_existing = None
    for base in search_roots:
        candidate = base / rel_subpath
        if candidate.exists():
            if _is_valid_gguf(candidate):
                return candidate
            if first_existing is None:
                first_existing = candidate
    if first_existing is not None:
        return first_existing
    if writable_default and os.environ.get("AI4EDU_DATA_DIR"):
        return DATA_DIR / "models" / rel_subpath
    return ROOT_DIR / "models" / rel_subpath


LLAMA_SERVER_BIN = _find_llama_server()

MINICPM_REL = "minicpm5-15b-lco/MiniCPM5-15B-A2_5B-Q4_K_M-LCO.gguf"
OCR_MODEL_REL = "xiaomi-ocr-0/Xiaomi-OCR-0-Q8_0.gguf"
OCR_MMPROJ_REL = "xiaomi-ocr-0/mmproj-Xiaomi-OCR-0-F16.gguf"


def get_minicpm_model_path() -> Path:
    return _resolve_model_file(MINICPM_REL, writable_default=True)


def get_ocr_model_path() -> Path:
    return _resolve_model_file(OCR_MODEL_REL, writable_default=False)


def get_ocr_mmproj_path() -> Path:
    return _resolve_model_file(OCR_MMPROJ_REL, writable_default=False)


# Keep module-level aliases for compatibility
MINICPM_MODEL_PATH = get_minicpm_model_path()
OCR_MODEL_PATH = get_ocr_model_path()
OCR_MMPROJ_PATH = get_ocr_mmproj_path()

# Expected exact byte sizes for completeness verification
EXPECTED_SIZES = {
    "minicpm": 9_186_770_944,
    "ocr_model": 833_592_768,
    "ocr_mmproj": 204_987_264,
}


def detect_system_ram_gb() -> float:
    """Detect physical RAM in GiB across macOS, Windows, and Linux (used to auto-enable LES 1.0 on <=12GB machines)."""
    try:
        if sys.platform == "win32":
            class MEMORYSTATUSEX(ctypes.Structure):
                _fields_ = [
                    ("dwLength", ctypes.c_ulong),
                    ("dwMemoryLoad", ctypes.c_ulong),
                    ("ullTotalPhys", ctypes.c_ulonglong),
                    ("ullAvailPhys", ctypes.c_ulonglong),
                    ("ullTotalPageFile", ctypes.c_ulonglong),
                    ("ullAvailPageFile", ctypes.c_ulonglong),
                    ("ullTotalVirtual", ctypes.c_ulonglong),
                    ("ullAvailVirtual", ctypes.c_ulonglong),
                    ("ullAvailExtendedVirtual", ctypes.c_ulonglong),
                ]
            stat = MEMORYSTATUSEX()
            stat.dwLength = ctypes.sizeof(MEMORYSTATUSEX)
            if ctypes.windll.kernel32.GlobalMemoryStatusEx(ctypes.byref(stat)):
                return round(stat.ullTotalPhys / (1024 ** 3), 1)
        elif sys.platform == "darwin":
            out = subprocess.check_output(["sysctl", "-n", "hw.memsize"], text=True, timeout=2).strip()
            return round(int(out) / (1024 ** 3), 1)
        else:
            with open("/proc/meminfo", "r", encoding="utf-8") as f:
                for line in f:
                    if line.startswith("MemTotal:"):
                        kb = int(line.split()[1])
                        return round(kb / (1024 ** 2), 1)
    except Exception:
        pass
    return 16.0


SYSTEM_RAM_GB = detect_system_ram_gb()
AUTO_LES_DEFAULT = SYSTEM_RAM_GB <= 12.5

APP_HOST = os.environ.get("AI4EDU_HOST", "127.0.0.1")
APP_PORT = int(os.environ.get("AI4EDU_PORT", "8000"))

LLM_PORT = int(os.environ.get("AI4EDU_LLM_PORT", "8082"))
OCR_PORT = int(os.environ.get("AI4EDU_OCR_PORT", "8081"))

DEFAULT_LES_SLOT_BANK = int(os.environ.get("AI4EDU_LES_SLOT_BANK", "108"))
DEFAULT_CTX_SIZE = int(os.environ.get("AI4EDU_CTX_SIZE", "16384"))
