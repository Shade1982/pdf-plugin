#!/usr/bin/env bash
# Rebuilds the subsetted text fonts in public/fonts from upstream releases.
# Requires: curl, tar, Python fonttools (pip install fonttools).
set -euo pipefail
work=$(mktemp -d)
out=$(cd "$(dirname "$0")/.." && pwd)/public/fonts
cd "$work"
curl -sL -o lib.tar.gz https://github.com/liberationfonts/liberation-fonts/files/7261482/liberation-fonts-ttf-2.1.5.tar.gz
tar xzf lib.tar.gz && cp liberation-fonts-ttf-2.1.5/*.ttf .
for f in carlito/Carlito-Regular carlito/Carlito-Bold carlito/Carlito-Italic carlito/Carlito-BoldItalic \
         caladea/Caladea-Regular caladea/Caladea-Bold caladea/Caladea-Italic caladea/Caladea-BoldItalic; do
  curl -sfL -o "$(basename "$f").ttf" "https://raw.githubusercontent.com/google/fonts/main/ofl/$f.ttf"
done
curl -sfL -o "Gelasio.ttf" "https://raw.githubusercontent.com/google/fonts/main/ofl/gelasio/Gelasio%5Bwght%5D.ttf"
curl -sfL -o "GelasioItalic.ttf" "https://raw.githubusercontent.com/google/fonts/main/ofl/gelasio/Gelasio-Italic%5Bwght%5D.ttf"
fonttools varLib.instancer -q -o Gelasio-Regular.ttf Gelasio.ttf wght=400
fonttools varLib.instancer -q -o Gelasio-Bold.ttf Gelasio.ttf wght=700
fonttools varLib.instancer -q -o Gelasio-Italic.ttf GelasioItalic.ttf wght=400
fonttools varLib.instancer -q -o Gelasio-BoldItalic.ttf GelasioItalic.ttf wght=700
for f in Liberation*.ttf Carlito-*.ttf Caladea-*.ttf Gelasio-Regular.ttf Gelasio-Bold.ttf Gelasio-Italic.ttf Gelasio-BoldItalic.ttf; do
  pyftsubset "$f" --output-file="$out/$f" \
    --unicodes="U+0020-007E,U+00A0-024F,U+02C6-02DC,U+2000-206F,U+20A0-20CF,U+2122,U+FB01-FB02" \
    --layout-features='kern,liga' --name-IDs='*' --no-hinting --desubroutinize 2>/dev/null
done
echo "written to $out"
