// Canonical JSON and SHA-256 digests. Object keys are sorted at every level, so the same value always
// gives the same digest. Values that JSON cannot carry exactly are refused instead of silently changed.

export function canonical(value) {
  return JSON.stringify(normalize(value));
}

function normalize(v) {
  if (v === null) return null;
  const t = typeof v;
  if (t === 'string' || t === 'boolean') return v;
  if (t === 'number') {
    if (!Number.isFinite(v)) throw new TypeError('NON_FINITE_NUMBER');
    return v;
  }
  if (Array.isArray(v)) return v.map(normalize);
  if (t === 'object') {
    const proto = Object.getPrototypeOf(v);
    if (proto !== Object.prototype && proto !== null) throw new TypeError('NOT_PLAIN_OBJECT');
    const out = {};
    // An undefined property is refused, not dropped: the digest must cover every property it was given.
    for (const k of Object.keys(v).sort()) out[k] = normalize(v[k]);
    return out;
  }
  throw new TypeError('NOT_JSON_VALUE');
}

export async function sha256Hex(text) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export async function digest(value) {
  return sha256Hex(canonical(value));
}

export function deepFreeze(v) {
  if (v && typeof v === 'object' && !Object.isFrozen(v)) {
    Object.freeze(v);
    for (const k of Object.keys(v)) deepFreeze(v[k]);
  }
  return v;
}
