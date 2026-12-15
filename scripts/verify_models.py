#!/usr/bin/env python3
"""Verify Xiaomi-OCR-0 and MiniCPM5-15B-A2.5B (Standard vs LES 1.0) via llama.cpp-omni llama-server."""

import base64
import json
import os
import subprocess
import sys
import time
import urllib.request

from pathlib import Path
ROOT = str(Path(__file__).resolve().parent.parent)
LLAMA_SERVER = f"{ROOT}/engines/llama.cpp-omni/build/bin/llama-server"
OCR_MODEL = f"{ROOT}/models/xiaomi-ocr-0/Xiaomi-OCR-0-Q8_0.gguf"
OCR_MMPROJ = f"{ROOT}/models/xiaomi-ocr-0/mmproj-Xiaomi-OCR-0-F16.gguf"
MINICPM_MODEL = f"{ROOT}/models/minicpm5-15b-lco/MiniCPM5-15B-A2_5B-Q4_K_M-LCO.gguf"
SAMPLE_IMG = f"{ROOT}/scripts/sample_math_problem.png"


def get_rss_mib(pid: int) -> float:
    out = subprocess.check_output(["ps", "-o", "rss=", "-p", str(pid)], text=True).strip()
    return int(out) / 1024.0 if out else 0.0


def wait_health(port: int, proc: subprocess.Popen, timeout: int = 120) -> None:
    url = f"http://127.0.0.1:{port}/health"
    deadline = time.time() + timeout
    while time.time() < deadline:
        if proc.poll() is not None:
            raise RuntimeError(f"llama-server exited early with code {proc.returncode}")
        try:
            with urllib.request.urlopen(url, timeout=2) as r:
                if r.status == 200:
                    data = json.loads(r.read().decode())
                    if data.get("status") == "ok":
                        return
        except Exception:
            pass
        time.sleep(0.5)
    raise TimeoutError(f"llama-server on port {port} did not become healthy within {timeout}s")


def chat_request(port: int, payload: dict) -> tuple[dict, float]:
    req = urllib.request.Request(
        f"http://127.0.0.1:{port}/v1/chat/completions",
        data=json.dumps(payload).encode("utf-8"),
        headers={"Content-Type": "application/json"},
    )
    t0 = time.time()
    with urllib.request.urlopen(req, timeout=180) as r:
        body = json.loads(r.read().decode("utf-8"))
    elapsed = time.time() - t0
    return body, elapsed


def test_ocr(port: int = 8081) -> None:
    print("\n================ [1] Testing Xiaomi-OCR-0 (Q8_0 + F16 mmproj) ================", flush=True)
    cmd = [
        LLAMA_SERVER,
        "-m", OCR_MODEL,
        "--mmproj", OCR_MMPROJ,
        "--host", "127.0.0.1",
        "--port", str(port),
        "-ngl", "99",
        "-c", "4096",
    ]
    log_path = f"{ROOT}/scripts/ocr_server.log"
    with open(log_path, "w") as logf:
        proc = subprocess.Popen(cmd, stdout=logf, stderr=subprocess.STDOUT)
        try:
            t_load = time.time()
            wait_health(port, proc, timeout=90)
            load_s = time.time() - t_load
            rss_idle = get_rss_mib(proc.pid)
            print(f"Loaded in {load_s:.2f}s | Idle RSS: {rss_idle:.1f} MiB ({rss_idle/1024:.2f} GiB)", flush=True)

            with open(SAMPLE_IMG, "rb") as f:
                b64 = base64.b64encode(f.read()).decode("ascii")

            payload = {
                "model": "Xiaomi-OCR-0",
                "messages": [
                    {
                        "role": "user",
                        "content": [
                            {"type": "image_url", "image_url": {"url": f"data:image/png;base64,{b64}"}},
                            {
                                "type": "text",
                                "text": (
                                    "Extract all information from the main body of the document image and represent it "
                                    "in markdown format, ignoring headers and footers. Tables should be expressed in OTSL "
                                    "format, formulas in the document should be represented using LATEX format, and the "
                                    "parsing should be organized according to the reading order."
                                ),
                            },
                        ],
                    }
                ],
                "temperature": 0.0,
                "max_tokens": 512,
            }
            resp, elapsed = chat_request(port, payload)
            rss_peak = get_rss_mib(proc.pid)
            content = resp["choices"][0]["message"]["content"]
            timings = resp.get("timings", {})
            tps = timings.get("predicted_per_second", 0.0)
            print(f"Inference time: {elapsed:.2f}s | Decode speed: {tps:.1f} tok/s | Peak RSS: {rss_peak:.1f} MiB", flush=True)
            print("--- OCR Output ---", flush=True)
            print(content, flush=True)
            print("------------------", flush=True)
        finally:
            proc.terminate()
            try:
                proc.wait(timeout=10)
            except subprocess.TimeoutExpired:
                proc.kill()


def test_minicpm(les_mode: bool, slot_bank: int = 108, port: int = 8082) -> None:
    label = f"LES 1.0 Mode (--moe-slot-bank {slot_bank} --moe-predictor)" if les_mode else "Standard Full-RAM Mode"
    print(f"\n================ [2] Testing MiniCPM5-15B-A2.5B [{label}] ================", flush=True)
    cmd = [
        LLAMA_SERVER,
        "-m", MINICPM_MODEL,
        "-a", "MiniCPM5-15B-A2.5B",
        "--host", "127.0.0.1",
        "--port", str(port),
        "-ngl", "99",
        "-fa", "on",
        "--min-p", "0",
        "-c", "4096",
        "--jinja",
    ]
    if les_mode:
        cmd += ["--moe-slot-bank", str(slot_bank), "--moe-predictor"]

    log_path = f"{ROOT}/scripts/minicpm_{'les' if les_mode else 'full'}.log"
    with open(log_path, "w") as logf:
        proc = subprocess.Popen(cmd, stdout=logf, stderr=subprocess.STDOUT)
        try:
            t_load = time.time()
            wait_health(port, proc, timeout=180)
            load_s = time.time() - t_load
            rss_idle = get_rss_mib(proc.pid)
            print(f"Loaded in {load_s:.2f}s | Idle RSS: {rss_idle:.1f} MiB ({rss_idle/1024:.2f} GiB)", flush=True)

            payload = {
                "model": "MiniCPM5-15B-A2.5B",
                "messages": [
                    {
                        "role": "system",
                        "content": "你是一位高中数学苏格拉底式导师。请只给出第一级破题提示（指出考点和第一步方向），绝对不要直接给出最终答案。",
                    },
                    {
                        "role": "user",
                        "content": "已知函数 f(x) = e^x - ax - 1，若对任意 x >= 0 都有 f(x) >= 0 恒成立，求实数 a 的取值范围。请给我一点思路提示。",
                    },
                ],
                "temperature": 0.7,
                "top_p": 0.8,
                "min_p": 0.0,
                "max_tokens": 300,
                "chat_template_kwargs": {"enable_thinking": False},
            }
            resp, elapsed = chat_request(port, payload)
            rss_after = get_rss_mib(proc.pid)
            msg = resp["choices"][0]["message"]
            content = msg.get("content", "")
            timings = resp.get("timings", {})
            pp_tps = timings.get("prompt_per_second", 0.0)
            tg_tps = timings.get("predicted_per_second", 0.0)
            n_pred = timings.get("predicted_n", 0)
            print(
                f"Elapsed: {elapsed:.2f}s | Prompt: {pp_tps:.1f} tok/s | Decode: {tg_tps:.1f} tok/s ({n_pred} tok) | "
                f"RSS after gen: {rss_after:.1f} MiB ({rss_after/1024:.2f} GiB)",
                flush=True,
            )
            print("--- MiniCPM5 Output ---", flush=True)
            print(content, flush=True)
            print("-----------------------", flush=True)
        finally:
            proc.terminate()
            try:
                proc.wait(timeout=10)
            except subprocess.TimeoutExpired:
                proc.kill()


if __name__ == "__main__":
    mode = sys.argv[1] if len(sys.argv) > 1 else "all"
    if mode in ("all", "ocr"):
        test_ocr()
    if mode in ("all", "full"):
        test_minicpm(les_mode=False)
    if mode in ("all", "les"):
        slot_bank = int(sys.argv[2]) if len(sys.argv) > 2 else 108
        test_minicpm(les_mode=True, slot_bank=slot_bank)
