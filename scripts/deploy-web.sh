#!/usr/bin/env bash
# Build the browser version and publish it to https://cad.greendealer.co.nz
# (private S3 bucket behind CloudFront). Needs the AWS CLI with credentials
# for the account that owns the bucket and distribution. The owner deploys.
#
# The web build (`npm run build:web`, scripts/build-web.mjs; OVERHAUL_PLAN W1f) is dist-web/:
#   assets/      the UI, file names hashed: cached for a year
#   engine/      the engine program (oc-web.js, oc_web.wasm; OCCT linked in) and
#   web-render/  the renderer module (oc_web_render.js, oc_web_render_bg.wasm): fixed names,
#                so revalidated on every load (no-cache, ETag) and invalidated here, or a
#                new page could meet an old engine
#   licenses/    OCCT's licence texts, the notices, OCCT's source, the relink kit
#   index.html   uploaded last, no-cache
#
# CloudFront compresses responses itself, but only files of 10 MB or less: oc_web.wasm (about
# 23 MB) is uploaded already compressed with Brotli (Content-Encoding: br; every browser that
# runs the engine accepts it).
set -euo pipefail
# Git Bash on Windows would rewrite "/index.html" into a Windows path.
export MSYS_NO_PATHCONV=1

BUCKET="cad.greendealer.co.nz"
REGION="ap-southeast-6"
DISTRIBUTION="E33B20129EA1HO"
DIST="dist-web"

cd "$(dirname "$0")/.."
npm run build:web

# Brotli (quality 11) for the files CloudFront will not compress. (A relative folder: with
# MSYS_NO_PATHCONV, Node would not find Git Bash's /tmp.)
BR="target/web/deploy-br"
rm -rf "$BR"
mkdir -p "$BR"
node -e '
  const z = require("zlib"), fs = require("fs"), path = require("path");
  const [out, ...files] = process.argv.slice(1);
  for (const f of files) {
    const b = fs.readFileSync(f);
    const c = z.brotliCompressSync(b, { params: { [z.constants.BROTLI_PARAM_QUALITY]: 11, [z.constants.BROTLI_PARAM_SIZE_HINT]: b.length } });
    fs.writeFileSync(path.join(out, path.basename(f)), c);
    console.log(`${f}: ${(b.length / 1e6).toFixed(1)} MB, Brotli ${(c.length / 1e6).toFixed(1)} MB`);
  }' "$BR" "$DIST/engine/oc_web.wasm"

# Hashed assets never change: cache them for a year. Upload them before
# index.html so a new index never points at files that aren't there yet.
aws s3 sync "$DIST/assets" "s3://$BUCKET/assets" --region "$REGION" \
  --cache-control "public,max-age=31536000,immutable" --exclude "*.wasm"
aws s3 sync "$DIST/assets" "s3://$BUCKET/assets" --region "$REGION" \
  --cache-control "public,max-age=31536000,immutable" --content-type application/wasm \
  --exclude "*" --include "*.wasm"

# The engine program and the renderer module: fixed names, revalidated on every load.
aws s3 cp "$BR/oc_web.wasm" "s3://$BUCKET/engine/oc_web.wasm" --region "$REGION" \
  --cache-control "no-cache" --content-type application/wasm --content-encoding br
aws s3 cp "$DIST/engine/oc-web.js" "s3://$BUCKET/engine/oc-web.js" --region "$REGION" \
  --cache-control "no-cache" --content-type "text/javascript; charset=utf-8"
aws s3 cp "$DIST/web-render/oc_web_render_bg.wasm" "s3://$BUCKET/web-render/oc_web_render_bg.wasm" --region "$REGION" \
  --cache-control "no-cache" --content-type application/wasm
aws s3 cp "$DIST/web-render/oc_web_render.js" "s3://$BUCKET/web-render/oc_web_render.js" --region "$REGION" \
  --cache-control "no-cache" --content-type "text/javascript; charset=utf-8"

# Licences, notices, OCCT's source and the relink kit (LGPL 2.1; served with the page).
aws s3 sync "$DIST/licenses" "s3://$BUCKET/licenses" --region "$REGION" \
  --cache-control "public,max-age=86400" --exclude "*" --include "*.txt" \
  --content-type "text/plain; charset=utf-8"
aws s3 cp "$DIST/licenses/index.html" "s3://$BUCKET/licenses/index.html" --region "$REGION" \
  --cache-control "no-cache" --content-type "text/html; charset=utf-8"
aws s3 sync "$DIST/licenses" "s3://$BUCKET/licenses" --region "$REGION" \
  --cache-control "public,max-age=86400" --exclude "*" --include "*.zip" --content-type application/zip
aws s3 sync "$DIST/licenses" "s3://$BUCKET/licenses" --region "$REGION" \
  --cache-control "public,max-age=86400" --exclude "*" --include "*.tar.gz" --content-type application/gzip

# Anything else at the top (favicon).
aws s3 sync "$DIST" "s3://$BUCKET" --region "$REGION" \
  --exclude "assets/*" --exclude "engine/*" --exclude "web-render/*" --exclude "licenses/*" --exclude "index.html" \
  --cache-control "public,max-age=86400"
aws s3 cp "$DIST/index.html" "s3://$BUCKET/index.html" --region "$REGION" \
  --cache-control "no-cache" --content-type "text/html; charset=utf-8"

aws cloudfront create-invalidation --distribution-id "$DISTRIBUTION" \
  --paths "/" "/index.html" "/engine/*" "/web-render/*" "/licenses/*" \
  --query "Invalidation.Id" --output text
echo "Deployed to https://$BUCKET"
