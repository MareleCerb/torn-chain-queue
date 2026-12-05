// Daily usage count for the Settings screen: how close this faction is to the Cloudflare free plan.
// Counted by the war room itself, per UTC day (Cloudflare's free plan resets at 00:00 UTC).
// Pure functions, so the counting can be unit tested.
//
// What is counted:
// - worker: requests that reach the worker for this faction (login, stream, long-poll, send).
//   /config and /ping are not counted (no faction attached), so the real number is a little higher.
// - durable: Durable Object requests (the same requests, plus the room's own alarms).
// - writes: rows the room writes to its storage (queue saves, logins, this counter).

export function utcDay(now) {
  return new Date(now).toISOString().slice(0, 10);
}

export function newUsage(now) {
  return { day: utcDay(now), worker: 0, durable: 0, writes: 0, hours: new Array(24).fill(0), prev: null };
}

// Add counts. A new UTC day starts a fresh count and keeps yesterday's totals.
export function tally(u, now, add) {
  let cur = u && u.day ? u : newUsage(now);
  const day = utcDay(now);
  if (cur.day !== day) {
    const prev = { day: cur.day, worker: cur.worker, durable: cur.durable, writes: cur.writes };
    cur = newUsage(now);
    cur.prev = prev;
  }
  const hour = new Date(now).getUTCHours();
  cur.worker += add.worker || 0;
  cur.durable += add.durable || 0;
  cur.writes += add.writes || 0;
  cur.hours[hour] += add.durable || 0;
  return cur;
}

// What the Settings screen shows. Pace = requests per hour over the last 3 full hours (or the hours so far).
export function usageView(u, now, limits) {
  const cur = tally(u, now, {});
  const hour = new Date(now).getUTCHours();
  const minutesIn = new Date(now).getUTCMinutes() + 1;
  const from = Math.max(0, hour - 3);
  const done = cur.hours.slice(from, hour).reduce((a, b) => a + b, 0) + cur.hours[hour];
  const span = hour - from + minutesIn / 60;
  const pace = span > 0 ? done / span : 0;
  const hoursLeft = 24 - hour - minutesIn / 60;
  const endOfDay = Math.round(cur.durable + pace * hoursLeft);
  const resetAt = Date.UTC(new Date(now).getUTCFullYear(), new Date(now).getUTCMonth(), new Date(now).getUTCDate() + 1);
  return {
    day: cur.day,
    worker: cur.worker,
    durable: cur.durable,
    writes: cur.writes,
    hours: cur.hours,
    pacePerHour: Math.round(pace),
    endOfDay,
    resetAt,
    limits,
    prev: cur.prev,
  };
}
