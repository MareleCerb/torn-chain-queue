// Chain Queue worker: the front door.
//
// Routes:
//   GET  /ping     health check
//   GET  /config   selectors, timings, colors, flags (data only, never code)
//   POST /login    { key } -> checks faction + position once with the Torn API, returns a 24 h token
//   GET  /stream   desktop: live state as Server-Sent Events
//   GET  /poll     Torn PDA: waits up to ~50 s for a new state (?since=<version>)
//   POST /send     one message from a script (war, calls, chain, targets, hit, join, setTarget, admin)
//
// Rules: the API key is used once and dropped. Never stored, never logged.

import { CONFIG } from "./config.js";
import { tooOld } from "./version.js";
export { WarRoom } from "./room.js";

const CORS = {
  "Access-Control-Allow-Origin": "https://www.torn.com",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization, X-CQ-Version",
  "Access-Control-Max-Age": "86400",
};

const KEY_RE = /^[A-Za-z0-9]{16}$/;
const TOKEN_RE = /^(\d{1,10})\.[A-Za-z0-9_-]{20,64}$/;
const MAX_BODY = 32 * 1024;

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (request.method === "OPTIONS") return new Response(null, { headers: CORS });

    try {
      if (url.pathname === "/ping" && request.method === "GET") {
        return json({ ok: true, serverTime: Date.now() });
      }
      if (url.pathname === "/config" && request.method === "GET") {
        return json({ type: "config", config: CONFIG });
      }
      const old = refuseOldScript(request, url.pathname);
      if (old) return old;
      if (url.pathname === "/login" && request.method === "POST") return login(request, env);
      if (url.pathname === "/stream" && request.method === "GET") return stream(request, env);
      if (url.pathname === "/poll" && request.method === "GET") return poll(request, env, url);
      if (url.pathname === "/send" && request.method === "POST") return send(request, env);
      return json({ ok: false, error: "not_found" }, 404);
    } catch (e) {
      // Free plan used up for today: Cloudflare refuses Durable Object calls until 00:00 UTC.
      if (isDailyLimit(e)) return json({ ok: false, error: "daily_limit" }, 429);
      return json({ ok: false, error: "server_error" }, 500);
    }
  },
};

// Scripts before minScript are not let in (they kept working in a background tab, against Torn's rules).
// A script from 0.9.2 on says its version and understands "old_script".
// An older one does not: it gets "unauthorized", goes to the login, and shows the login error as it is.
// That path waits longer and longer between tries, so old scripts do not eat the free plan.
function refuseOldScript(request, path) {
  if (!["/login", "/stream", "/poll", "/send"].includes(path)) return null;
  const version = request.headers.get("X-CQ-Version");
  if (!tooOld(version, CONFIG.minScript)) return null;
  if (version) return json({ ok: false, error: "old_script" }, 403);
  if (path === "/login") return json({ ok: false, error: "this version is too old: update the Chain Queue script" }, 403);
  return json({ ok: false, error: "unauthorized" }, 401);
}

// ---------- login ----------

async function login(request, env) {
  const body = await readJson(request);
  const key = body && body.key;
  if (typeof key !== "string" || !KEY_RE.test(key)) return json({ ok: false, error: "bad_key" }, 400);

  // One Torn API call (Public level): name, player id, faction and position.
  const res = await fetch(`${tornApiBase(env)}/user/?selections=profile&key=${key}&comment=ChainQueue`);
  const data = await res.json().catch(() => null);
  if (!data) return json({ ok: false, error: "torn_api_down" }, 502);
  if (data.error) return json({ ok: false, error: "torn_api", code: data.error.code }, 401);

  const fac = data.faction || {};
  const factionId = Number(fac.faction_id);
  if (!Number.isInteger(factionId) || factionId <= 0) return json({ ok: false, error: "no_faction" }, 403);

  const r = await room(env, factionId).fetch("https://room/session", {
    method: "POST",
    body: JSON.stringify({ pid: data.player_id, name: data.name, position: fac.position, factionId }),
  });
  const s = await r.json();
  if (!s.ok) return json(s, r.status);
  return json({
    ok: true,
    token: s.token,
    exp: s.exp,
    role: s.role,
    player: { id: data.player_id, name: data.name },
    faction: { id: factionId, name: fac.faction_name || null },
  });
}

// Local tests can point to a fake Torn API on localhost. Production always uses api.torn.com.
function tornApiBase(env) {
  const base = env && env.TORN_API_BASE;
  if (typeof base === "string" && /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(base)) return base;
  return "https://api.torn.com";
}

// ---------- room access ----------

function room(env, factionId) {
  return env.ROOMS.get(env.ROOMS.idFromName("faction:" + factionId));
}

// Token looks like "<factionId>.<random>". The faction part only picks the room;
// the room itself checks the full token.
function roomFor(request, env) {
  const auth = request.headers.get("Authorization") || "";
  const m = auth.startsWith("Bearer ") ? TOKEN_RE.exec(auth.slice(7)) : null;
  if (!m) return null;
  return room(env, Number(m[1]));
}

async function openRoom(request, env) {
  const stub = roomFor(request, env);
  if (!stub) return { error: json({ ok: false, error: "unauthorized" }, 401) };
  const res = await stub.fetch("https://room/subscribe", {
    headers: { Upgrade: "websocket", Authorization: request.headers.get("Authorization") },
  });
  if (res.status !== 101 || !res.webSocket) {
    const body = await res.json().catch(() => ({ ok: false, error: "room_error" }));
    return { error: json(body, res.status === 101 ? 502 : res.status) };
  }
  res.webSocket.accept();
  return { ws: res.webSocket };
}

// ---------- desktop: live stream (SSE) ----------

async function stream(request, env) {
  const up = await openRoom(request, env);
  if (up.error) return up.error;
  const ws = up.ws;
  const { readable, writable } = new TransformStream();
  const writer = writable.getWriter();
  const enc = new TextEncoder();
  let closed = false;
  let heartbeat = null;
  let end = null;

  const close = () => {
    if (closed) return;
    closed = true;
    clearInterval(heartbeat);
    clearTimeout(end);
    try {
      ws.close(1000, "done");
    } catch {
      // Already closed.
    }
    writer.close().catch(() => {});
  };
  const write = (s) => {
    if (!closed) writer.write(enc.encode(s)).catch(close);
  };

  write(`retry: 3000\nevent: config\ndata: ${JSON.stringify({ type: "config", config: CONFIG })}\n\n`);
  ws.addEventListener("message", (e) => write(`event: state\ndata: ${e.data}\n\n`));
  ws.addEventListener("close", close);
  ws.addEventListener("error", close);
  heartbeat = setInterval(() => write(": ping\n\n"), CONFIG.timings.heartbeatSeconds * 1000);
  end = setTimeout(close, CONFIG.timings.streamMaxSeconds * 1000);

  return new Response(readable, {
    headers: { "Content-Type": "text/event-stream", "Cache-Control": "no-cache", ...CORS },
  });
}

// ---------- Torn PDA: long-poll ----------

async function poll(request, env, url) {
  const raw = url.searchParams.get("since");
  const since = raw == null || raw === "" ? null : Number(raw);
  const up = await openRoom(request, env);
  if (up.error) return up.error;
  const ws = up.ws;

  return new Promise((resolve) => {
    let done = false;
    const finish = (body) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      try {
        ws.close(1000, "done");
      } catch {
        // Already closed.
      }
      resolve(json(body));
    };
    const timer = setTimeout(() => finish({ type: "idle", version: since }), CONFIG.timings.pollWaitSeconds * 1000);
    ws.addEventListener("message", (e) => {
      const st = JSON.parse(e.data);
      if (since == null || st.version !== since) finish(st);
    });
    ws.addEventListener("close", () => finish({ type: "idle", version: since }));
    ws.addEventListener("error", () => finish({ type: "idle", version: since }));
  });
}

// ---------- send ----------

async function send(request, env) {
  const stub = roomFor(request, env);
  if (!stub) return json({ ok: false, error: "unauthorized" }, 401);
  const text = await request.text();
  if (text.length > MAX_BODY) return json({ ok: false, error: "too_large" }, 413);
  const res = await stub.fetch("https://room/send", {
    method: "POST",
    headers: { Authorization: request.headers.get("Authorization") },
    body: text,
  });
  return json(await res.json(), res.status);
}

// ---------- helpers ----------

function isDailyLimit(e) {
  const msg = String((e && e.message) || e || "");
  return /exceeded|limit|quota/i.test(msg);
}

async function readJson(request) {
  const text = await request.text();
  if (text.length > MAX_BODY) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json", ...CORS },
  });
}
