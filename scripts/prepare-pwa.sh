#!/usr/bin/env bash
# Prepare pwa/ for serving: the same steps run locally and in deploy-pages.yml.
#
#   1. Download the browser-safe CrispASR v0.8.57 WASM runtime (proxy-to-pthread, 4-thread pool,
#      128 MiB initial heap; built by .github/workflows/build-wasm.yml from CrispStrobe/CrispASR
#      commit 328e046a and published as an immutable release asset), verify every SHA-256,
#      copy it to pwa/wasm/ and apply scripts/patch-libwhisper.py.
#   2. Copy LICENSE / NOTICE / THIRD_PARTY_NOTICES.md / PRIVACY.md next to the site.
#   3. Generate the PNG app icons referenced by manifest.webmanifest and sw.js (needs Pillow).
#
# Usage: scripts/prepare-pwa.sh            (run from anywhere; re-running is safe)
set -euo pipefail

CRISPASR_WASM_URL="https://github.com/Fukahi/transcribe-2.0-mobile-jp/releases/download/wasm-v0.8.57-browser/crispasr-wasm-proxy-to-pthread-lowheap.tar.gz"
CRISPASR_WASM_TARBALL_SHA256="872aafdc939ddbed084e5f757ab70a808fe0e176f475027ab0931060f8f254bf"
LIBWHISPER_JS_SHA256="5da99570a73132e505054f9c01e28a381328d683af568aebc65cba8f6fd0ed72"
LIBWHISPER_WASM_SHA256="879d6d3511e4975363f34a49fbc8bed4d24e78a76ccd9a3e8270046e6e7033bc"

cd "$(dirname "$0")/.."

# sha256sum on Linux, shasum on macOS; both read "<hash>  <file>" lines from stdin.
if command -v sha256sum >/dev/null 2>&1; then
  sha256_check() { sha256sum -c -; }
else
  sha256_check() { shasum -a 256 -c -; }
fi

if ! python3 -c "import PIL" 2>/dev/null; then
  echo "error: Pillow is required to generate the PNG icons (pip install pillow)" >&2
  exit 1
fi

work="$(mktemp -d)"
trap 'rm -rf "${work}"' EXIT

echo "==> Fetching CrispASR WASM runtime"
curl -fSL "${CRISPASR_WASM_URL}" -o "${work}/wasm.tar.gz"
echo "${CRISPASR_WASM_TARBALL_SHA256}  ${work}/wasm.tar.gz" | sha256_check
tar -xzf "${work}/wasm.tar.gz" -C "${work}"
src="${work}/crispasr-wasm-proxy-to-pthread-lowheap"
echo "${LIBWHISPER_JS_SHA256}  ${src}/libwhisper.js" | sha256_check
echo "${LIBWHISPER_WASM_SHA256}  ${src}/libwhisper.wasm" | sha256_check

# Start from a clean copy every time: the patch script refuses to patch twice.
rm -rf pwa/wasm
mkdir -p pwa/wasm
cp "${src}/libwhisper.js" "${src}/libwhisper.wasm" "${src}/LICENSE" "${src}/THIRD_PARTY_NOTICES.txt" pwa/wasm/
# Exact-match patches (aborts unless every needle occurs exactly once):
# ENV seed, Module.HEAPU8 export, nested pthread workers load libwhisper.js.
python3 scripts/patch-libwhisper.py pwa/wasm/libwhisper.js
ls -lh pwa/wasm/

echo "==> Copying license notices and privacy policy"
cp LICENSE NOTICE THIRD_PARTY_NOTICES.md PRIVACY.md pwa/

echo "==> Generating PNG app icons from icon.webp"
python3 - <<'PY'
from PIL import Image
src = Image.open("pwa/icon.webp").convert("RGBA")
for name, size in (("icon-192.png", 192), ("icon-512.png", 512), ("apple-touch-icon.png", 180)):
    src.resize((size, size), Image.LANCZOS).save(f"pwa/{name}", optimize=True)
PY
ls -l pwa/icon-192.png pwa/icon-512.png pwa/apple-touch-icon.png

echo "==> pwa/ is ready. Serve it with e.g.: python3 -m http.server -d pwa 8080"
