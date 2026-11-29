export const MIN_VLAN = 1;
export const MAX_VLAN = 4094;

function assertVlan(vlan) {
  if (!Number.isInteger(vlan) || vlan < MIN_VLAN || vlan > MAX_VLAN) {
    throw new RangeError(`invalid VLAN id: ${vlan}`);
  }
}

export function parseVlanSet(spec) {
  const vlans = new Set();
  if (spec == null) return vlans;
  if (spec instanceof Set) {
    for (const v of spec) assertVlan(v);
    return new Set(spec);
  }
  const parts = Array.isArray(spec) ? spec : String(spec).split(',');
  for (const raw of parts) {
    if (typeof raw === 'number') {
      assertVlan(raw);
      vlans.add(raw);
      continue;
    }
    const token = String(raw).trim();
    if (token === '') continue;
    const m = token.match(/^(\d+)(?:-(\d+))?$/);
    if (!m) throw new SyntaxError(`bad VLAN token: ${token}`);
    const lo = Number(m[1]);
    const hi = m[2] === undefined ? lo : Number(m[2]);
    if (hi < lo) throw new RangeError(`bad VLAN range: ${token}`);
    for (let v = lo; v <= hi; v += 1) {
      assertVlan(v);
      vlans.add(v);
    }
  }
  return vlans;
}

export function formatVlanSet(vlans) {
  const sorted = [...vlans].sort((a, b) => a - b);
  const parts = [];
  let i = 0;
  while (i < sorted.length) {
    let j = i;
    while (j + 1 < sorted.length && sorted[j + 1] === sorted[j] + 1) j += 1;
    parts.push(i === j ? String(sorted[i]) : `${sorted[i]}-${sorted[j]}`);
    i = j + 1;
  }
  return parts.join(',');
}

export function intersect(a, b) {
  const out = new Set();
  for (const v of a) if (b.has(v)) out.add(v);
  return out;
}

export function difference(a, b) {
  const out = new Set();
  for (const v of a) if (!b.has(v)) out.add(v);
  return out;
}
