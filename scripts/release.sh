#!/usr/bin/env bash
set -e

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
VERSION="${RELEASE_TAG:-0.0.0}"
VERSION="${VERSION#v}"
OUT_DIR="$ROOT/dist"
STAGE="$OUT_DIR/OpenCode-Unlimited-$VERSION"
ZIP="$OUT_DIR/OpenCode-Unlimited-$VERSION.zip"
TAR="$OUT_DIR/OpenCode-Unlimited-$VERSION.tar.gz"
SUMS="$OUT_DIR/SHA256SUMS"

rm -rf "$STAGE" "$ZIP" "$TAR" "$SUMS"
mkdir -p "$STAGE" "$OUT_DIR"

for item in bin lib plugins install.ps1 install.sh setup-linux.sh setup-macos.sh setup-windows.ps1 README.md LICENSE CHANGELOG.md package.json; do
  cp -r "$ROOT/$item" "$STAGE/"
done

(cd "$STAGE" && zip -r -q "$ZIP" .)
(cd "$STAGE" && tar -czf "$TAR" .)

sha256() {
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$1" | awk '{print $1}'
  else
    shasum -a 256 "$1" | awk '{print $1}'
  fi
}

ZIP_HASH=$(sha256 "$ZIP")
TAR_HASH=$(sha256 "$TAR")
SIZE=$(du -k "$ZIP" | cut -f1)

printf '%s  %s\n' "$ZIP_HASH" "$(basename "$ZIP")" > "$SUMS"
printf '%s  %s\n' "$TAR_HASH" "$(basename "$TAR")" >> "$SUMS"

echo "artifact : $ZIP"
echo "artifact : $TAR"
echo "size     : ${SIZE} KB"
echo "sha256   : $ZIP_HASH  $(basename "$ZIP")"
echo "sha256   : $TAR_HASH  $(basename "$TAR")"
echo "checksums: $SUMS"
