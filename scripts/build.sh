#!/bin/sh
# Builds dist/index.mjs (one file) and dist/function.zip for Neon Functions, per Neon's deploy docs.
set -e
cd "$(dirname "$0")/.."
node scripts/gen-index.mjs
node scripts/gen-validators.cjs
npx esbuild src/index.mjs --bundle --platform=node --target=node24 --format=esm \
  --banner:js="import{createRequire as ___cr}from'module';import{fileURLToPath as ___f}from'url';import{dirname as ___d}from'path';const require=___cr(import.meta.url);const __filename=___f(import.meta.url);const __dirname=___d(__filename);" \
  --minify --legal-comments=none --outfile=dist/index.mjs --log-level=warning
rm -f dist/function.zip
(cd dist && zip -q -9 -X function.zip index.mjs)
node scripts/pack.mjs
(cd loader && rm -f ../dist/loader.zip && zip -q -9 -X ../dist/loader.zip index.mjs)
ls -l dist
