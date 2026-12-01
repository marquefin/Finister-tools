// Stable JSON text for comparing values: object keys sorted at every level,
// so a value read back from jsonb (which reorders keys) matches the tool's answer.
function sortKeys(x) {
  if (Array.isArray(x)) return x.map(sortKeys);
  if (x && typeof x === 'object') {
    const out = {};
    for (const k of Object.keys(x).sort()) out[k] = sortKeys(x[k]);
    return out;
  }
  return x;
}
export function canon(x) {
  return JSON.stringify(sortKeys(JSON.parse(JSON.stringify(x === undefined ? null : x))));
}
