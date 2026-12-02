#!/bin/bash
# Opens the built Mac app's real window and checks that "Choose .uf2 file…" gets a file into the page.
# (WebKit in an app window ignores file inputs unless the app shows the Open panel itself: mac/window.js.)
# The app's self-test mode clicks the button and takes the given file instead of showing the panel.
#   bash test/mac_window_test.sh "path/to/VRX Editor.app"
set -u
APP="$1"
T=$(mktemp -d)
python3 - "$T/VRX-414.uf2" <<'EOF'
import struct, sys
out = bytearray(); n = 800
for i in range(n):
    b = bytearray(512)
    struct.pack_into('<8I', b, 0, 0x0A324655, 0x9E5D5157, 0x2000, 0x10000000 + i * 256, 256, i, n, 0xe48bff56)
    for k in range(32, 288): b[k] = (i * 31 + k * 7) & 255
    struct.pack_into('<I', b, 508, 0x0AB16F30)
    out += b
open(sys.argv[1], 'wb').write(out)
EOF
VRX_SELFTEST_PICK="$T/VRX-414.uf2" VRX_SELFTEST_OUT="$T/out.txt" "$APP/Contents/MacOS/applet" > "$T/applet.log" 2>&1 &
PID=$!
for i in $(seq 1 120); do [ -s "$T/out.txt" ] && break; kill -0 $PID 2>/dev/null || break; sleep 1; done
sleep 1; kill $PID 2>/dev/null
if [ -s "$T/out.txt" ] && head -1 "$T/out.txt" | grep -q '^PICKED' && grep -q 'VRX-414.uf2' "$T/out.txt" && grep -q '4\.14' "$T/out.txt" && grep -q '^THEME light' "$T/out.txt"; then
  echo "PASS Mac window: Choose .uf2 file… picked VRX-414.uf2 and the page checked it"
  echo "PASS Mac window: View › Daylight Mode ran without crashing"
  exit 0
fi
echo "FAIL Mac window: the file didn't reach the page"
echo "--- page said ---"; cat "$T/out.txt" 2>/dev/null | head -60
echo "--- applet output ---"; cat "$T/applet.log"
echo "--- app.log ---"; tail -40 "$HOME/Library/Application Support/VRX Editor/app.log" 2>/dev/null
cat "$HOME/Library/Application Support/VRX Editor/window-error.txt" 2>/dev/null
exit 1
