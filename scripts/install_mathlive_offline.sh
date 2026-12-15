#!/usr/bin/env bash
# Download official MathLive v0.101.0 static assets locally for 100% offline 2D math input
# Reuses the local KaTeX .woff2 font pack in frontend/vendor/katex/fonts (zero font duplication)
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
DEST="$ROOT_DIR/frontend/vendor/mathlive"
mkdir -p "$DEST"
BASE="https://cdn.jsdelivr.net/npm/mathlive@0.101.0/dist"

echo "Downloading MathLive v0.101.0 core files to $DEST ..."
curl -fsSL "$BASE/mathlive.min.js" -o "$DEST/mathlive.min.js"
curl -fsSL "$BASE/mathlive-fonts.css" -o "$DEST/mathlive-fonts.css"
curl -fsSL "$BASE/mathlive-static.css" -o "$DEST/mathlive-static.css"

# Point font URLs in mathlive-fonts.css to the shared local KaTeX woff2 font pack
/opt/homebrew/bin/python3.15 -c "
from pathlib import Path
p = Path('$DEST/mathlive-fonts.css')
p.write_text(p.read_text(encoding='utf-8').replace('url(fonts/', 'url(../katex/fonts/'), encoding='utf-8')
" 2>/dev/null || python3 -c "
from pathlib import Path
p = Path('$DEST/mathlive-fonts.css')
p.write_text(p.read_text(encoding='utf-8').replace('url(fonts/', 'url(../katex/fonts/'), encoding='utf-8')
"

echo "Done! Offline MathLive installed at $DEST ($(du -sh "$DEST" | awk '{print $1}'))"
