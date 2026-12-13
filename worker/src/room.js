// War room: one SQLite-backed Durable Object per faction.
// Holds the queue, runs the rules, pushes state to every connected member.
//
// Members never connect here directly. The front Worker holds their stream or long-poll,
// and listens to this room through a hibernating WebSocket. Between changes the room sleeps,
// so it costs almost nothing on the Cloudflare free plan.

import { DurableObject } from "cloudflare:workers";
import { CONFIG } from "./config.js";
import { initialState, reduce, view, roleFor, nextDeadline, cleanName, cleanGrants, withDefaults, isAdmin } from "./rules.js";
import { tally, usageView } from "./usage.js";

const MAX_BODY = 32 * 1024;
// Usage counter: kept in memory, saved after this many counts or this long (one storage write each time).
const USAGE_SAVE_EVERY = 25;
const USAGE_SAVE_MS = 30000;
// A save of only lastActivity (nothing else changed) waits this long. It only feeds the 12 h wipe.
const ACTIVITY_SAVE_MS = 10 * 60 * 1000;
// Rows Cloudflare bills per write: the row plus its key index.
const ROWS_PER_SAVE = 2;

export class WarRoom extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    ctx.blockConcurrencyWhile(async () => {
      this.sql.exec("CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
      this.sql.exec(
        "CREATE TABLE IF NOT EXISTS sessions (token TEXT PRIMARY KEY, pid INTEGER, name TEXT, position TEXT, exp INTEGER)"
      );
      this.state = this.load("state") || initialState();
      // Faction of this room (saved at the first login), for the default Full control list.
      this.factionId = this.load("factionId");
      this.grants = withDefaults(this.load("grants"), this.factionId, CONFIG);
      this.usage = this.load("usage");
      this.usagePending = 0;
      this.usageSavedAt = Date.now();
      this.markSaved();
      // "Who's on": when each member's link was last open. Memory only (no storage writes).
      this.seenAt = new Map();
      this.alarmAt = await ctx.storage.getAlarm();
    });
  }

  // ---------- usage count (Settings screen) ----------

  count(add) {
    const now = Date.now();
    this.usage = tally(this.usage, now, add);
    this.usagePending += (add.durable || 0) + (add.writes || 0);
    if (this.usagePending >= USAGE_SAVE_EVERY || now - this.usageSavedAt > USAGE_SAVE_MS) {
      this.usage = tally(this.usage, now, { writes: ROWS_PER_SAVE });
      this.sql.exec("INSERT OR REPLACE INTO kv (key, value) VALUES (?, ?)", "usage", JSON.stringify(this.usage));
      this.usagePending = 0;
      this.usageSavedAt = now;
    }
  }

  // What was last saved, to skip saves that change nothing.
  markSaved() {
    const { lastActivity, ...rest } = this.state;
    this.savedJson = JSON.stringify(rest);
    this.savedActivity = lastActivity || 0;
  }

  load(key) {
    const rows = this.sql.exec("SELECT value FROM kv WHERE key = ?", key).toArray();
    return rows.length ? JSON.parse(rows[0].value) : null;
  }

  save(key, value) {
    this.sql.exec("INSERT OR REPLACE INTO kv (key, value) VALUES (?, ?)", key, JSON.stringify(value));
    this.count({ writes: ROWS_PER_SAVE });
  }

  // Player behind a token, with their role. Null if unknown or expired.
  player(request) {
    const auth = request.headers.get("Authorization") || "";
    const token = auth.startsWith("Bearer ") ? auth.slice(7) : "";
    if (!token || token.length > 200) return null;
    const rows = this.sql.exec("SELECT pid, name, position, exp FROM sessions WHERE token = ?", token).toArray();
    if (!rows.length || rows[0].exp < Date.now()) return null;
    const p = rows[0];
    return { pid: p.pid, name: p.name, position: p.position, role: roleFor(p, this.grants, CONFIG) };
  }

  async fetch(request) {
    const url = new URL(request.url);
    // Each call here is one Durable Object request, and one worker request from a member.
    this.count({ durable: 1, worker: ["/session", "/subscribe", "/send"].includes(url.pathname) ? 1 : 0 });
    switch (url.pathname) {
      case "/session":
        return this.createSession(request);
      case "/subscribe":
        return this.subscribe(request);
      case "/send":
        return this.send(request);
      default:
        return json({ ok: false, error: "not_found" }, 404);
    }
  }

  // Called by the front Worker after it checked the member with the Torn API.
  async createSession(request) {
    const body = await request.json();
    const name = cleanName(body.name);
    if (!name || !Number.isInteger(body.pid)) return json({ ok: false, error: "bad_session" }, 400);
    const now = Date.now();
    if (this.factionId == null && Number.isInteger(body.factionId)) {
      this.factionId = body.factionId;
      this.save("factionId", this.factionId);
      this.grants = withDefaults(this.load("grants"), this.factionId, CONFIG);
    }
    this.sql.exec("DELETE FROM sessions WHERE exp < ?", now);
    const token = body.factionId + "." + randomToken();
    const exp = now + CONFIG.timings.sessionHours * 3600 * 1000;
    const position = String(body.position || "").slice(0, 40);
    this.sql.exec("INSERT INTO sessions (token, pid, name, position, exp) VALUES (?, ?, ?, ?, ?)", token, body.pid, name, position, exp);
    this.count({ writes: ROWS_PER_SAVE });
    return json({ ok: true, token, exp, role: roleFor({ name, position }, this.grants, CONFIG) });
  }

  // The front Worker opens a WebSocket here and turns each message into SSE or a long-poll answer.
  subscribe(request) {
    if (request.headers.get("Upgrade") !== "websocket") return json({ ok: false, error: "expected_websocket" }, 426);
    const me = this.player(request);
    if (!me) return json({ ok: false, error: "unauthorized" }, 401);
    this.sql.exec("DELETE FROM sessions WHERE exp < ?", Date.now()); // logins over 24 h old
    const { 0: client, 1: server } = new WebSocketPair();
    this.ctx.acceptWebSocket(server);
    // Store who it is, not the role: the role is worked out again on every push,
    // so a new Chain watcher grant applies right away.
    const now = Date.now();
    const wasOn = this.online(now).includes(me.name);
    server.serializeAttachment({ pid: me.pid, name: me.name, position: me.position });
    this.seenAt.set(me.name, now);
    server.send(JSON.stringify(this.viewFor(me, now)));
    // Someone new is on: everyone gets the new "X watching" count (v1.0). Torn PDA asks again after every answer,
    // which is the same member still on, so it sends nothing. A member leaving shows once their grace is over.
    if (!wasOn) this.broadcast(now);
    return new Response(null, { status: 101, webSocket: client });
  }

  // Names with the panel open now, or within the grace (Torn PDA asks again every ~50 s).
  // v1.0: the script only links while its panel is open, so this is "who has the panel open".
  online(now) {
    const grace = CONFIG.timings.presenceGraceSeconds * 1000;
    const names = new Set();
    for (const ws of this.ctx.getWebSockets()) {
      try {
        const a = ws.deserializeAttachment();
        if (a && a.name) names.add(a.name);
      } catch {
        // Closed socket.
      }
    }
    for (const [name, at] of this.seenAt) {
      if (now - at <= grace) names.add(name);
      else if (!names.has(name)) this.seenAt.delete(name);
    }
    return [...names].sort((a, b) => a.localeCompare(b));
  }

  // Names with a link open right now.
  openNames() {
    const open = new Set();
    for (const ws of this.ctx.getWebSockets()) {
      try {
        const a = ws.deserializeAttachment();
        if (a && a.name) open.add(a.name);
      } catch {
        // Closed socket.
      }
    }
    return open;
  }

  // "Who's on": a link closed. Torn PDA closes and reopens every ~50 s, so first wait 3 s:
  // a member who reopened is still on. Anyone else is checked again when their grace is over,
  // then Full control and Chain watchers get the new list. Timers in memory only (no storage writes).
  checkPresenceLater() {
    if (this.presenceSoon) return;
    this.presenceSoon = setTimeout(() => {
      this.presenceSoon = null;
      const open = this.openNames();
      const gone = [...this.seenAt.keys()].some((n) => !open.has(n));
      if (!gone || this.presenceTimer) return;
      this.presenceTimer = setTimeout(() => {
        this.presenceTimer = null;
        const now = Date.now();
        const list = this.online(now);
        if (list.join(",") !== this.onlineKey) this.broadcast(now);
        // Someone still inside their grace: look again.
        if (list.some((n) => !this.openNames().has(n))) this.checkPresenceLater();
      }, CONFIG.timings.presenceGraceSeconds * 1000 + 1000);
    }, 3000);
  }

  // State for one member. Leaders also get what the Settings screen needs.
  viewFor(who, now) {
    const me = { ...who, role: roleFor(who, this.grants, CONFIG) };
    const v = view(this.state, me, now, CONFIG);
    // Everyone: how many members have the panel open (v1.0, "X watching"). The script only connects while
    // the panel is open and the page is in view, so an open link means the panel is open.
    const online = this.online(now);
    this.onlineKey = online.join(",");
    v.watching = online.length;
    if (isAdmin(me.role)) v.online = online;
    if (me.role === "leader") {
      v.usage = usageView(this.usage, now, CONFIG.freePlan);
      const rows = this.sql.exec("SELECT DISTINCT name, position FROM sessions WHERE exp > ?", now).toArray();
      // Everyone who logged in during the last 24 h (a login lasts 24 h), newest first.
      const byName = new Map();
      for (const r of this.sql.exec("SELECT name, exp FROM sessions WHERE exp > ?", now).toArray()) {
        const at = r.exp - CONFIG.timings.sessionHours * 3600 * 1000;
        if (!byName.has(r.name) || byName.get(r.name) < at) byName.set(r.name, at);
      }
      v.users = [...byName].map(([name, at]) => ({ name, ago: Math.max(0, Math.round((now - at) / 1000)) })).sort((a, b) => a.ago - b.ago);
      v.settings = {
        grants: this.grants,
        positions: [...new Set(rows.map((r) => r.position).filter(Boolean))].sort(),
        names: [...new Set(rows.map((r) => r.name))].sort(),
      };
    }
    return v;
  }

  // One message from a member's script.
  async send(request) {
    const me = this.player(request);
    if (!me) return json({ ok: false, error: "unauthorized" }, 401);
    const text = await request.text();
    if (text.length > MAX_BODY) return json({ ok: false, error: "too_large" }, 413);
    let ev;
    try {
      ev = JSON.parse(text);
    } catch {
      return json({ ok: false, error: "bad_json" }, 400);
    }
    if (ev && ev.type === "tick") return json({ ok: false, error: "bad_type" }, 400);
    const now = Date.now();

    // Settings: only Leader and Co-leader. Kept between wars (not wiped with the queue).
    if (ev && ev.type === "settings") {
      if (me.role !== "leader") return json({ ok: false, error: "forbidden" }, 403);
      const grants = cleanGrants(ev.grants);
      if (!grants) return json({ ok: false, error: "bad_grants" }, 400);
      this.grants = grants;
      this.save("grants", grants);
      this.broadcast(now);
      return json({ ok: true, grants });
    }

    const r = this.step(ev, me, now);
    if (r.error) return json({ ok: false, error: r.error }, 400);
    return json({ ok: true, version: this.state.version });
  }

  step(ev, me, now) {
    const r = reduce(this.state, ev, { now, player: me, config: CONFIG });
    if (r.error) return r;
    this.state = r.state;
    // Save only real changes. Most reports change nothing (many members see the same page).
    const { lastActivity, ...rest } = this.state;
    const json = JSON.stringify(rest);
    if (json !== this.savedJson || (lastActivity || 0) - this.savedActivity > ACTIVITY_SAVE_MS) {
      this.save("state", this.state);
      this.savedJson = json;
      this.savedActivity = lastActivity || 0;
    }
    if (r.changed) this.broadcast(now);
    this.scheduleAlarm(now);
    return r;
  }

  // Everyone gets their own view. Torn PDA gets a "watching" change only with the next real change
  // (a long-poll answers only a new state version), which keeps its request count low.
  broadcast(now) {
    for (const ws of this.ctx.getWebSockets()) {
      try {
        const who = ws.deserializeAttachment();
        ws.send(JSON.stringify(this.viewFor(who, now)));
      } catch {
        // A closed socket: the front Worker reconnects on its own.
      }
    }
  }

  // Each setAlarm is one billed storage write: only touch the alarm when its time changes.
  scheduleAlarm(now) {
    const next = nextDeadline(this.state, now, CONFIG);
    const at = next == null ? null : Math.max(next, now + 50);
    const pending = this.alarmAt != null && this.alarmAt > now ? this.alarmAt : null;
    if (at === pending) return;
    if (at == null) {
      if (pending != null) this.ctx.storage.deleteAlarm();
    } else {
      this.ctx.storage.setAlarm(at);
      this.count({ writes: 1 });
    }
    this.alarmAt = at;
  }

  // Grace end, hit wait, alert phase or idle wipe.
  async alarm() {
    this.count({ durable: 1 });
    this.alarmAt = null;
    this.step({ type: "tick" }, null, Date.now());
  }

  async webSocketMessage() {
    // The front Worker never sends anything. Ignore.
  }

  async webSocketClose(ws, code) {
    try {
      const a = ws.deserializeAttachment();
      if (a && a.name) this.seenAt.set(a.name, Date.now());
    } catch {
      // No attachment.
    }
    this.checkPresenceLater();
    try {
      ws.close(code === 1005 ? 1000 : code, "bye");
    } catch {
      // Already closed.
    }
  }
}

function randomToken() {
  const bytes = crypto.getRandomValues(new Uint8Array(24));
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function json(data, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json" } });
}
