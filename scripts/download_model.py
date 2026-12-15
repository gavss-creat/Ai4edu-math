#!/usr/bin/env python3
"""Resumable multi-connection HTTP range downloader for large GGUF model files."""

import json
import os
import sys
import threading
import time
import urllib.request
from concurrent.futures import ThreadPoolExecutor, as_completed

CHUNK_SIZE = 4 * 1024 * 1024   # 4 MiB per range chunk
READ_BLOCK = 128 * 1024        # 128 KiB read buffer


def resolve_url_and_size(url: str) -> tuple[str, int]:
    req = urllib.request.Request(url, method="HEAD", headers={"User-Agent": "ai4edu-downloader/1.0"})
    with urllib.request.urlopen(req, timeout=30) as resp:
        final_url = resp.geturl()
        length = int(resp.headers.get("Content-Length", "0"))
    if length <= 0:
        # Fallback: 1-byte range GET
        req = urllib.request.Request(url, headers={"Range": "bytes=0-0", "User-Agent": "ai4edu-downloader/1.0"})
        with urllib.request.urlopen(req, timeout=30) as resp:
            final_url = resp.geturl()
            cr = resp.headers.get("Content-Range", "")
            if "/" in cr:
                length = int(cr.split("/")[-1])
    if length <= 0:
        raise RuntimeError(f"Could not determine Content-Length for {url}")
    return final_url, length


def download_file(url: str, output_path: str, workers: int = 8) -> None:
    os.makedirs(os.path.dirname(os.path.abspath(output_path)), exist_ok=True)
    meta_path = output_path + ".parts.json"

    final_url, total_size = resolve_url_and_size(url)
    print(f"Target: {output_path}", flush=True)
    print(f"Total size: {total_size / (1024**3):.2f} GiB ({total_size} bytes)", flush=True)

    # Check if already complete
    if os.path.exists(output_path) and os.path.getsize(output_path) == total_size and not os.path.exists(meta_path):
        print("Already downloaded and verified.", flush=True)
        return

    chunks = []
    for idx, start in enumerate(range(0, total_size, CHUNK_SIZE)):
        end = min(start + CHUNK_SIZE - 1, total_size - 1)
        chunks.append((idx, start, end))

    completed = set()
    if os.path.exists(meta_path) and os.path.exists(output_path) and os.path.getsize(output_path) == total_size:
        try:
            with open(meta_path, "r") as f:
                state = json.load(f)
            if state.get("total_size") == total_size and state.get("chunk_size") == CHUNK_SIZE:
                completed = set(state.get("completed", []))
                print(f"Resuming: {len(completed)}/{len(chunks)} chunks already completed.", flush=True)
        except Exception:
            completed = set()

    # Pre-allocate output file if needed
    if not os.path.exists(output_path) or os.path.getsize(output_path) != total_size:
        with open(output_path, "wb") as f:
            f.truncate(total_size)

    lock = threading.Lock()
    bytes_done = sum(end - start + 1 for idx, start, end in chunks if idx in completed)
    start_time = time.time()
    last_report = [0.0]

    def save_meta():
        tmp = meta_path + ".tmp"
        with open(tmp, "w") as f:
            json.dump({"total_size": total_size, "chunk_size": CHUNK_SIZE, "completed": sorted(completed)}, f)
        os.replace(tmp, meta_path)

    def fetch_chunk(idx: int, start: int, end: int) -> None:
        nonlocal bytes_done
        expected = end - start + 1
        for attempt in range(1, 8):
            try:
                req = urllib.request.Request(
                    url,
                    headers={
                        "Range": f"bytes={start}-{end}",
                        "User-Agent": "ai4edu-downloader/1.0",
                    },
                )
                with urllib.request.urlopen(req, timeout=60) as resp:
                    buf = bytearray()
                    while True:
                        part = resp.read(READ_BLOCK)
                        if not part:
                            break
                        buf.extend(part)
                    if len(buf) != expected:
                        raise IOError(f"Chunk {idx}: expected {expected} bytes, got {len(buf)}")
                with open(output_path, "r+b") as f:
                    f.seek(start)
                    f.write(buf)
                with lock:
                    completed.add(idx)
                    bytes_done += expected
                    if len(completed) % 4 == 0 or len(completed) == len(chunks):
                        save_meta()
                    now = time.time()
                    if now - last_report[0] >= 5.0 or len(completed) == len(chunks):
                        elapsed = max(now - start_time, 0.001)
                        pct = (bytes_done / total_size) * 100.0
                        mb_s = (bytes_done / (1024 * 1024)) / elapsed
                        print(
                            f"Progress: {pct:5.1f}% ({bytes_done / (1024**3):.2f}/{total_size / (1024**3):.2f} GiB) "
                            f"| {mb_s:.2f} MiB/s | chunks {len(completed)}/{len(chunks)}",
                            flush=True,
                        )
                        last_report[0] = now
                return
            except Exception as e:
                print(f"[warn] chunk {idx} attempt {attempt}: {e}", flush=True)
                if attempt == 7:
                    raise
                time.sleep(min(2 * attempt, 10))

    pending = [c for c in chunks if c[0] not in completed]
    with ThreadPoolExecutor(max_workers=workers) as ex:
        futures = [ex.submit(fetch_chunk, idx, s, e) for idx, s, e in pending]
        for fut in as_completed(futures):
            fut.result()

    if os.path.exists(meta_path):
        os.remove(meta_path)
    print(f"Download complete: {output_path} ({total_size} bytes)", flush=True)


if __name__ == "__main__":
    if len(sys.argv) < 3:
        print("Usage: download_model.py <url> <output_path> [workers]", file=sys.stderr)
        sys.exit(1)
    download_file(sys.argv[1], sys.argv[2], int(sys.argv[3]) if len(sys.argv) > 3 else 8)
