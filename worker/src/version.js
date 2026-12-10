// Script versions. "0.10.0" is newer than "0.9.9".

// Is this script too old to be let in? Scripts before 0.9.2 do not say their version at all.
export function tooOld(version, min) {
  if (!min) return false;
  if (!/^\d{1,4}(\.\d{1,4}){0,3}$/.test(String(version || ""))) return true;
  const a = String(version).split(".").map(Number);
  const b = String(min).split(".").map(Number);
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const x = a[i] || 0;
    const y = b[i] || 0;
    if (x !== y) return x < y;
  }
  return false;
}
