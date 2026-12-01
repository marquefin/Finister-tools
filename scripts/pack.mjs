// Packs dist/index.mjs for storage in runner_bundle: brotli, base64, split into parts.
// Writes dist/parts/NN.b64 and dist/parts/manifest.json (sha256 of the bundle, and of each part).
import fs from 'node:fs';
import zlib from 'node:zlib';
import { createHash } from 'node:crypto';
const PART = Number(process.argv[2] || 25000);
const code = fs.readFileSync('dist/index.mjs');
const sha = createHash('sha256').update(code).digest('hex');
const br = zlib.brotliCompressSync(code, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 11, [zlib.constants.BROTLI_PARAM_LGWIN]: 24, [zlib.constants.BROTLI_PARAM_SIZE_HINT]: code.length } }).toString('base64');
fs.rmSync('dist/parts', { recursive: true, force: true }); fs.mkdirSync('dist/parts');
const parts = [];
for (let i = 0; i * PART < br.length; i++) {
  const d = br.slice(i * PART, (i + 1) * PART);
  fs.writeFileSync(`dist/parts/${String(i).padStart(2, '0')}.b64`, d);
  parts.push({ part: i, length: d.length, sha256: createHash('sha256').update(d).digest('hex') });
}
fs.writeFileSync('dist/parts/manifest.json', JSON.stringify({ sha256: sha, bytes: code.length, parts }, null, 1));
console.log(sha, parts.length, 'parts');
