#!/bin/sh
set -e
C="$HOME/.cache/shipbay-reels"; mkdir -p "$C"
[ -d "$C/venv" ] || python3 -m venv "$C/venv"
"$C/venv/bin/pip" -q install kokoro-onnx soundfile
for f in kokoro-v1.0.onnx voices-v1.0.bin; do
  [ -s "$C/$f" ] || curl -sfL -o "$C/$f" "https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.0/$f"
done
[ -d "$C/archivo" ] || (cd "$C" && npm pack --silent @fontsource-variable/archivo >/dev/null && mkdir archivo && tar xzf fontsource-variable-archivo-*.tgz -C archivo --strip-components 1)
echo ready
