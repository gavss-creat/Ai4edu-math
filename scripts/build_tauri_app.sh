#!/usr/bin/env bash
# Build standalone AI4Edu.app + .dmg using Tauri v2
# Usage:
#   ./scripts/build_tauri_app.sh                  # Standard edition (~1.0 GB, bundles Xiaomi-OCR-0)
#   BUNDLE_ALL=1 ./scripts/build_tauri_app.sh     # All-In-One edition (~9.6 GB, bundles Xiaomi-OCR-0 + MiniCPM5-15B-LCO)
#   BUNDLE_OCR=0 ./scripts/build_tauri_app.sh     # Lite update edition (~45 MB, no models)
set -euo pipefail

export PATH="$HOME/.cargo/bin:/opt/homebrew/bin:$PATH"

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
DESKTOP_DIR="$ROOT_DIR/desktop"
RES_DIR="$DESKTOP_DIR/src-tauri/resources"
STATIC_BIN="$ROOT_DIR/engines/llama.cpp-omni/build-static/bin/llama-server"

BUNDLE_ALL="${BUNDLE_ALL:-0}"
BUNDLE_OCR="${BUNDLE_OCR:-1}"
BUNDLE_MINICPM="${BUNDLE_MINICPM:-0}"
if [ "$BUNDLE_ALL" = "1" ]; then
  BUNDLE_OCR="1"
  BUNDLE_MINICPM="1"
fi

copy_fast() {
  cp -c "$1" "$2" 2>/dev/null || cp "$1" "$2"
}

echo "==> [1/6] Checking Rust & Node toolchains..."
if ! command -v cargo >/dev/null 2>&1; then
  echo "ERROR: Rust / Cargo not found. Install quickly in China with:"
  echo "  RUSTUP_DIST_SERVER=https://rsproxy.cn RUSTUP_UPDATE_ROOT=https://rsproxy.cn/rustup curl --proto '=https' --tlsv1.2 -sSf https://rsproxy.cn/rustup-init.sh | sh"
  echo "  source \"\$HOME/.cargo/env\""
  exit 1
fi
if ! command -v npm >/dev/null 2>&1; then
  echo "ERROR: Node.js / npm not found."
  exit 1
fi

echo "==> [2/6] Ensuring offline KaTeX & MathLive bundles..."
if [ ! -f "$ROOT_DIR/frontend/vendor/katex/katex.min.js" ]; then
  "$ROOT_DIR/scripts/install_katex_offline.sh"
fi
if [ ! -f "$ROOT_DIR/frontend/vendor/mathlive/mathlive.min.js" ]; then
  "$ROOT_DIR/scripts/install_mathlive_offline.sh"
fi

echo "==> [3/6] Ensuring standalone universal Apple Silicon static llama-server (M1-M5 compatible)..."
if [ ! -x "$STATIC_BIN" ] || [ "${REBUILD_ENGINE:-0}" = "1" ]; then
  cmake -S "$ROOT_DIR/engines/llama.cpp-omni" \
    -B "$ROOT_DIR/engines/llama.cpp-omni/build-static" \
    -DCMAKE_BUILD_TYPE=Release \
    -DBUILD_SHARED_LIBS=OFF \
    -DGGML_NATIVE=OFF \
    -DGGML_METAL=ON \
    -DGGML_METAL_EMBED_LIBRARY=ON \
    -DLLAMA_CURL=OFF \
    -DLLAMA_OPENSSL=OFF \
    -DLLAMA_USE_PREBUILT_UI=OFF \
    -DLLAMA_BUILD_UI=OFF
  cmake --build "$ROOT_DIR/engines/llama.cpp-omni/build-static" --config Release --target llama-server -j 8
fi

echo "==> [4/6] Staging bundled resources into $RES_DIR ..."
rm -rf "$RES_DIR"
mkdir -p "$RES_DIR/bin" "$RES_DIR/backend" "$RES_DIR/frontend" "$RES_DIR/models"

copy_fast "$STATIC_BIN" "$RES_DIR/bin/llama-server"
chmod +x "$RES_DIR/bin/llama-server"

rsync -a --exclude '__pycache__' --exclude '*.pyc' "$ROOT_DIR/backend/" "$RES_DIR/backend/"
rsync -a "$ROOT_DIR/frontend/" "$RES_DIR/frontend/"

if [ "$BUNDLE_OCR" = "1" ]; then
  if [ -f "$ROOT_DIR/models/xiaomi-ocr-0/Xiaomi-OCR-0-Q8_0.gguf" ] && [ -f "$ROOT_DIR/models/xiaomi-ocr-0/mmproj-Xiaomi-OCR-0-F16.gguf" ]; then
    echo "    Bundling Xiaomi-OCR-0 (~1.0 GiB) directly inside AI4Edu.app..."
    mkdir -p "$RES_DIR/models/xiaomi-ocr-0"
    copy_fast "$ROOT_DIR/models/xiaomi-ocr-0/Xiaomi-OCR-0-Q8_0.gguf" "$RES_DIR/models/xiaomi-ocr-0/Xiaomi-OCR-0-Q8_0.gguf"
    copy_fast "$ROOT_DIR/models/xiaomi-ocr-0/mmproj-Xiaomi-OCR-0-F16.gguf" "$RES_DIR/models/xiaomi-ocr-0/mmproj-Xiaomi-OCR-0-F16.gguf"
  else
    echo "WARN: Xiaomi-OCR-0 weights not found, skipping OCR bundling."
  fi
fi

if [ "$BUNDLE_MINICPM" = "1" ]; then
  MINICPM_SRC="$ROOT_DIR/models/minicpm5-15b-lco/MiniCPM5-15B-A2_5B-Q4_K_M-LCO.gguf"
  if [ -f "$MINICPM_SRC" ]; then
    echo "    Bundling MiniCPM5-15B-A2.5B-Q4_K_M-LCO (~8.56 GiB) directly inside AI4Edu.app..."
    mkdir -p "$RES_DIR/models/minicpm5-15b-lco"
    copy_fast "$MINICPM_SRC" "$RES_DIR/models/minicpm5-15b-lco/MiniCPM5-15B-A2_5B-Q4_K_M-LCO.gguf"
  else
    echo "ERROR: BUNDLE_MINICPM=1 set but $MINICPM_SRC not found!"
    exit 1
  fi
fi

echo "==> [5/6] Checking Tauri v2 CLI..."
cd "$DESKTOP_DIR"
if [ ! -d node_modules ]; then
  npm install
fi

echo "==> [6/6] Building AI4Edu.app via Tauri v2 (offline-capable if crates cached)..."
export CARGO_REGISTRIES_CRATES_IO_PROTOCOL=sparse
npx tauri build --bundles app

APP_PATH="$DESKTOP_DIR/src-tauri/target/release/bundle/macos/AI4Edu.app"
DMG_DIR="$DESKTOP_DIR/src-tauri/target/release/bundle/dmg"
mkdir -p "$DMG_DIR"

if [ "$BUNDLE_MINICPM" = "1" ]; then
  DMG_PATH="$DMG_DIR/AI4Edu_0.1.0_aarch64_all-in-one.dmg"
  DMG_FMT="ULFO"
else
  DMG_PATH="$DMG_DIR/AI4Edu_0.1.0_aarch64.dmg"
  DMG_FMT="UDZO"
fi

if [ -d "$APP_PATH" ]; then
  echo "==> [Post-sign] Deep ad-hoc codesigning AI4Edu.app..."
  xattr -cr "$APP_PATH" || true
  codesign --force --deep --sign - "$APP_PATH"
  codesign --verify --deep --strict "$APP_PATH" && echo "    codesign verify OK"

  echo "==> [Pack DMG] Building $DMG_PATH (format=$DMG_FMT)..."
  STAGE_DMG="$(mktemp -d)"
  cp -cR "$APP_PATH" "$STAGE_DMG/AI4Edu.app" 2>/dev/null || cp -R "$APP_PATH" "$STAGE_DMG/AI4Edu.app"
  ln -s /Applications "$STAGE_DMG/Applications"
  rm -f "$DMG_PATH"
  hdiutil create -volname "AI4Edu" -srcfolder "$STAGE_DMG" -ov -format "$DMG_FMT" "$DMG_PATH"
  rm -rf "$STAGE_DMG"
  xattr -cr "$DMG_PATH" || true
fi

echo ""
echo "✅ Build complete! Artifacts:"
du -sh "$APP_PATH" 2>/dev/null || true
ls -lh "$DMG_DIR/"*.dmg 2>/dev/null || true
echo ""
echo "Tip: If you share the unsigned .dmg to another Mac over AirDrop/WeChat and macOS blocks it, run once on the target Mac:"
echo "  xattr -cr /Applications/AI4Edu.app"
