#!/usr/bin/env bash
# Download official KaTeX v0.16.22 static assets locally for 100% air-gapped offline rendering
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
DEST="$ROOT_DIR/frontend/vendor/katex"
mkdir -p "$DEST/fonts"
BASE="https://cdn.jsdelivr.net/npm/katex@0.16.22/dist"

echo "Downloading KaTeX core files to $DEST ..."
curl -fsSL "$BASE/katex.min.js" -o "$DEST/katex.min.js"
curl -fsSL "$BASE/katex.min.css" -o "$DEST/katex.min.css"

FONTS=(
  KaTeX_AMS-Regular.woff2
  KaTeX_Caligraphic-Bold.woff2
  KaTeX_Caligraphic-Regular.woff2
  KaTeX_Fraktur-Bold.woff2
  KaTeX_Fraktur-Regular.woff2
  KaTeX_Main-Bold.woff2
  KaTeX_Main-BoldItalic.woff2
  KaTeX_Main-Italic.woff2
  KaTeX_Main-Regular.woff2
  KaTeX_Math-BoldItalic.woff2
  KaTeX_Math-Italic.woff2
  KaTeX_SansSerif-Bold.woff2
  KaTeX_SansSerif-Italic.woff2
  KaTeX_SansSerif-Regular.woff2
  KaTeX_Script-Regular.woff2
  KaTeX_Size1-Regular.woff2
  KaTeX_Size2-Regular.woff2
  KaTeX_Size3-Regular.woff2
  KaTeX_Size4-Regular.woff2
  KaTeX_Typewriter-Regular.woff2
)

for f in "${FONTS[@]}"; do
  curl -fsSL "$BASE/fonts/$f" -o "$DEST/fonts/$f"
done

echo "Done! Offline KaTeX installed at $DEST ($(du -sh "$DEST" | awk '{print $1}'))"
