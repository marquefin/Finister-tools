#!/bin/sh
# Builds release/runner.mjs (the whole runner in one file) and dist/loader.zip (the small entry Neon runs).
# The loader fetches release/runner.mjs from this repository at a pinned commit and runs it only if its
# SHA-256 matches RUNNER_BUNDLE_SHA256. Tool code is not in this file: it is in pages/, pinned in runner_pages.
set -e
cd "$(dirname "$0")/.."
mkdir -p release dist
npx esbuild src/index.mjs --bundle --platform=node --target=node24 --format=esm --loader:.html=text \
  --banner:js="import{createRequire as ___cr}from'module';import{fileURLToPath as ___f}from'url';import{dirname as ___d}from'path';const require=___cr(import.meta.url);const __filename=___f(import.meta.url);const __dirname=___d(__filename);" \
  --minify --legal-comments=none --outfile=release/runner.mjs --log-level=warning
(cd loader && rm -f ../dist/loader.zip && zip -q -9 -X ../dist/loader.zip index.mjs)
echo "RUNNER_BUNDLE_SHA256=$(sha256sum release/runner.mjs | cut -d' ' -f1)"
ls -l release/runner.mjs dist/loader.zip
