#!/bin/sh
# Build the firmware and bundle it into the add-on, which offers it to gateways
# with the same board ID (see addon/src/gateway.js, updateFirmware()).
#   tools/release.sh [env]        default env: s3-eth
set -eu
cd "$(dirname "$0")/.."
ENV=${1:-s3-eth}
PIO=${PIO:-pio}
# the add-on next to this folder (in the hass-addons repo) or in ha-addon/ (dev checkout)
if [ -z "${OUT:-}" ]; then
  for d in ../ttlock-hass-integration ha-addon/hass-addons/ttlock-hass-integration; do
    [ -d "$d/addon" ] && OUT=$d/addon/firmware && break
  done
fi
[ -n "${OUT:-}" ] || { echo "can't find the add-on; set OUT=<add-on>/addon/firmware" >&2; exit 1; }
"$PIO" run -e "$ENV"
BIN=.pio/build/$ENV/firmware.bin
VERSION=$(grep -o 'define FW_VERSION "[^"]*"' src/main.cpp | cut -d'"' -f2)
BOARD=$(sed -n "s/.*-DBOARD_ID=\"\([^\"]*\)\".*/\1/p" platformio.ini | head -1)
[ -n "$VERSION" ] && [ -n "$BOARD" ] || { echo "cannot read version/board" >&2; exit 1; }
mkdir -p "$OUT"
cp "$BIN" "$OUT/$BOARD.bin"
python3 - "$OUT" "$BOARD" "$VERSION" <<'PY'
import hashlib, json, os, sys
out, board, version = sys.argv[1:]
data = open(f"{out}/{board}.bin", "rb").read()
p = f"{out}/manifest.json"
m = json.load(open(p)) if os.path.exists(p) else {"images": {}}
m["images"][board] = {"version": version, "file": f"{board}.bin", "size": len(data),
                      "md5": hashlib.md5(data).hexdigest(), "sha256": hashlib.sha256(data).hexdigest()}
json.dump(m, open(p, "w"), indent=2); open(p, "a").write("\n")
print(f"bundled {board} {version} ({len(data)} bytes) into {out}")
PY
