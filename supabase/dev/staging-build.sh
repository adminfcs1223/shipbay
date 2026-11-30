#!/bin/bash
# Builds the WMS for "SHIPBAY TEST ENVIRONMENT — NEXUS STAGING": guided receiving + Pallets & Reconciliation on the development database
# shipbay-nexus-dev, talking only to its nexus-bridge (staging mode → the Nexus TEST environment nexus-test / HILLSBOROUGH-TEST).
# Deploys nothing. Usage: supabase/dev/staging-build.sh <empty output folder>   → <out>/wms, a ready-to-upload folder (Netlify "deploy a folder").
# The browser holds no Nexus address and no Nexus key; the script refuses the build if any built file names the production
# database, the live Nexus project, or a ShipBay production host.
set -euo pipefail
R=$(cd "$(dirname "$0")/../.." && pwd); O=${1:?give an empty output folder}; mkdir -p "$O"; [ -z "$(ls -A "$O")" ] || { echo "REFUSED: $O is not empty"; exit 1; }
DEV_URL=https://gdoaonsasbsperqjuurm.supabase.co
DEV_KEY=sb_publishable_GuZFEVYCexPQuxwS1mb3VA_g21gstod     # the dev project's public browser key (row security protects the data)
W=$(mktemp -d); cp -r "$R/wms/." "$W/"; rm -rf "$W/dist" "$W/netlify.toml"
( cd "$W" && [ -d node_modules ] || npm ci --silent )
( cd "$W" && env -i PATH="$PATH" HOME="$HOME" VITE_SUPABASE_URL=$DEV_URL VITE_SUPABASE_KEY=$DEV_KEY VITE_NEXUS_BRIDGE=on VITE_GUIDED_RECEIVING=on \
    VITE_ALLOW_UNBOOKED=1 VITE_PALLET_SCREEN=1 npx vite build --logLevel error --base ./ --outDir "$O/wms" )   # relative paths: the folder works on any host path

python3 - "$O/wms/index.html" <<'PY'
import sys; p = sys.argv[1]; s = open(p, encoding='utf8').read()
bar = ('<div id="test-notice" style="position:fixed;left:0;right:0;top:0;z-index:2147483647;pointer-events:none;background:#FF6B15;color:#0F1B2A;'
       'font:800 13px/1.4 Archivo,system-ui,sans-serif;padding:6px 14px;text-align:center;letter-spacing:.02em">SHIPBAY TEST ENVIRONMENT &mdash; NEXUS STAGING'
       '<span style="font-weight:600"> &middot; development database &middot; Nexus test floor HILLSBOROUGH-TEST &middot; fictional data only &middot; not production</span></div>'
       '<style>body{padding-top:32px}</style>')
assert '</body>' in s; s = s.replace('</body>', bar + '</body>', 1)
s = s.replace('<title>', '<meta name="robots" content="noindex, nofollow"><title>SHIPBAY TEST ENVIRONMENT — ', 1)
open(p, 'w', encoding='utf8').write(s)
PY
printf '/*  /index.html  200\n' > "$O/wms/_redirects"
printf "/*\n  X-Robots-Tag: noindex, nofollow\n  Content-Security-Policy: frame-ancestors 'none'\n  X-Content-Type-Options: nosniff\n  Referrer-Policy: strict-origin-when-cross-origin\n" > "$O/wms/_headers"
rm -rf "$W"
PROD=poxlczzkpztmoiixyrth
# the production reference may appear only as the bare constant the app's own refusal check compares against, never as an address
if grep -rIl "$PROD\.supabase\|//$PROD" "$O"; then echo "REFUSED: a built file names the production database address. Do not upload."; exit 1; fi
if grep -rIl "ankoqruedjujyefhrmtw\|avpoccnvjcavdzrebtpe\|wmsshipbay\.netlify\.app\|shipbay3pl\.com/api" "$O"; then echo "REFUSED: a built file names a Nexus project or a production host. Do not upload."; exit 1; fi
grep -rIl "gdoaonsasbsperqjuurm" "$O/wms" > /dev/null || { echo "REFUSED: the build does not name the dev database"; exit 1; }
echo "built for shipbay-nexus-dev only:"; (cd "$O" && find . -name index.html -exec sha256sum {} \;)
