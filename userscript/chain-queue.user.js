// ==UserScript==
// @name         Chain Queue
// @namespace    chain-queue
// @version      0.9.8
// @description  Companion to CAT Script v3: a shared chain hit queue for faction wars and normal chains. Makes zero requests to torn.com.
// @author       The Great Stag
// @match        https://www.torn.com/factions.php*
// @grant        GM_xmlhttpRequest
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_deleteValue
// @grant        GM_registerMenuCommand
// @grant        GM_setClipboard
// @connect      torn-chain-queue.marelecerb.workers.dev
// @run-at       document-idle
// @updateURL    https://raw.githubusercontent.com/MareleCerb/torn-chain-queue/main/userscript/chain-queue.user.js
// @downloadURL  https://raw.githubusercontent.com/MareleCerb/torn-chain-queue/main/userscript/chain-queue.user.js
// ==/UserScript==

// ===== Torn API ToS =====
// Data Storage: Persistent (Full control and Chain watcher names until a leader removes them; queue 12 h after the last chain activity; logins 24 h; settings on your device)
// Data Sharing: Faction
// Purpose of Use: Competitive advantage: chain coordination for faction chains and wars
// Key Storage & Sharing: Not stored or shared (your CAT key is sent once a day for one Torn API call, then dropped)
// Key Access Level: Public (user: profile)
// Outside services: torn-chain-queue.marelecerb.workers.dev (Cloudflare): CAT key once a day, chain and war facts from your page, live link (stream on desktop, long-poll on Torn PDA)
// ========================

// Chain Queue is a thin client. All rules live in the worker.
// This script: asks for consent, logs in with CAT's key once a day, keeps a live link
// to the worker, and draws what the worker sends. It never clicks, never refreshes,
// never loads other pages and never sends a request to torn.com.
// It works only while the member is looking at the page (see VIEWING): tab hidden or not focused, it is off.

(function () {
  "use strict";

  const VERSION = "0.9.8";
  const TAG = "[ChainQueue]";

  // One copy per page. Two copies would fight over the panel's spot forever and freeze the page.
  // The mark is on the page itself: each userscript may have its own window.
  if (document.documentElement.hasAttribute("data-chain-queue")) {
    console.log(TAG, "already running on this page, this copy stops");
    return;
  }
  document.documentElement.setAttribute("data-chain-queue", VERSION);

  // ---------- worker address (hardcoded and validated) ----------
  // Normalized so a typo can never turn it into a relative URL (which would hit torn.com).
  const WORKER_RAW = "https://torn-chain-queue.marelecerb.workers.dev";
  const WORKER = ("https://" + WORKER_RAW.trim().replace(/^https?:\/\//, "")).replace(/\/+$/, "");
  if (!/^https:\/\/[a-z0-9-]+(\.[a-z0-9-]+)*\.workers\.dev$/i.test(WORKER)) {
    console.warn(TAG, "invalid worker URL, stopping");
    return;
  }

  // Defaults until the worker config arrives.
  let config = {
    timings: { pollWaitSeconds: 50 },
    selectors: { panelAnchor: ".faction-war", panelAnchorChain: ".chain-attacks-title", panelAnchorFaction: "#faction_war_list_id, .f-war-list.war-new" },
  };

  // ---------- storage (Tampermonkey storage, or a prefixed localStorage fallback) ----------
  const hasGM = typeof GM_getValue === "function" && typeof GM_setValue === "function";
  const store = {
    get(k, d) {
      try {
        if (hasGM) return GM_getValue("cq_" + k, d);
        const v = localStorage.getItem("chainqueue:" + k);
        return v == null ? d : JSON.parse(v);
      } catch {
        return d;
      }
    },
    set(k, v) {
      try {
        if (hasGM) GM_setValue("cq_" + k, v);
        else localStorage.setItem("chainqueue:" + k, JSON.stringify(v));
      } catch {
        // Storage full or blocked: nothing to do.
      }
    },
    del(k) {
      try {
        if (hasGM && typeof GM_deleteValue === "function") GM_deleteValue("cq_" + k);
        else localStorage.removeItem("chainqueue:" + k);
      } catch {
        // Ignore.
      }
    },
  };

  // Consent. The number goes up when the consent text changes: everyone is asked again.
  const CONSENT_VERSION = 3;
  function consentNow() {
    const c = store.get("consent", null);
    return c === "accepted" && store.get("consentVersion", 1) !== CONSENT_VERSION ? null : c;
  }

  // ---------- VIEWING: Torn's rule, only use a page the member is currently viewing ----------
  // Tab hidden, or window not focused: everything stops. No reading, no sending, no link, no sound, no timer.
  // What was read before and not sent yet is thrown away. It all starts again when the member comes back.
  // Every read, request and sound also checks alive() itself, in case a browser event is late or missing.
  let awake = false;
  const openRequests = new Set(); // requests in progress, all cancelled when the member leaves

  function viewing() {
    return document.visibilityState === "visible" && document.hasFocus();
  }
  function alive() {
    const v = viewing();
    if (!v && awake) goToSleep();
    return v && awake;
  }
  function syncViewing() {
    const v = viewing();
    if (v && !awake) wakeUp();
    else if (!v && awake) goToSleep();
  }
  function goToSleep() {
    // Keep the panel as tall as it was, so the page does not jump while paused (v0.9.8).
    if (ui.root && ui.root.isConnected && !ui.keepHeight) ui.keepHeight = ui.root.offsetHeight;
    awake = false;
    pageWatcher.disconnect();
    clearInterval(ticker);
    ticker = null;
    link.stop();
    link.version = null;
    link.fresh = true;
    for (const req of [...openRequests]) {
      try {
        req.abort();
      } catch {
        // Already over.
      }
    }
    openRequests.clear();
    audio.kill();
    lastState = null;
    ui.cancelDrag();
    ui.dragging = false;
    ui.forgetOrder(); // back from a pause: no slide and no glow
    ui.phase = "paused";
    ui.info = null;
    ui.render(true);
  }
  function wakeUp() {
    awake = true;
    ui.phase = "idle";
    pageWatcher.observe(document.body, {
      childList: true,
      subtree: true,
      characterData: true,
      attributes: true,
      attributeFilter: ["data-call-state", "class", "data-cat-status"],
    });
    ticker = setInterval(everySecond, 1000);
    if (audio.wasOn) audio.unlock();
    ui.render();
    tick();
  }

  // ---------- HTTP to the worker only ----------
  function request(method, path, body, timeoutMs) {
    return new Promise((resolve, reject) => {
      if (!alive()) return reject(new Error("paused"));
      const headers = { "Content-Type": "application/json", "X-CQ-Version": VERSION };
      const tok = store.get("session", null);
      if (tok && tok.token) headers.Authorization = "Bearer " + tok.token;
      let req = null;
      const over = () => req && openRequests.delete(req);
      req = GM_xmlhttpRequest({
        method,
        url: WORKER + path,
        headers,
        data: body == null ? undefined : JSON.stringify(body),
        timeout: timeoutMs || 15000,
        onload: (r) => {
          over();
          // The answer came after the member left the page: not used.
          if (!alive()) return reject(new Error("paused"));
          let data = null;
          try {
            data = JSON.parse(r.responseText);
          } catch {
            data = null;
          }
          // Cloudflare's own "over the daily limit" page (error 1027) is HTML, not our JSON.
          if (r.status === 429 || (!data && /\b1027\b/.test(String(r.responseText || "")))) data = { ok: false, error: "daily_limit" };
          resolve({ status: r.status, data });
        },
        onerror: () => (over(), reject(new Error("network"))),
        ontimeout: () => (over(), reject(new Error("timeout"))),
        onabort: () => (over(), reject(new Error("paused"))),
      });
      if (req && req.abort) openRequests.add(req);
    });
  }

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  /* READERS:BEGIN */
  // Page readers. Pure: they look at the page and return what they see. They never click,
  // never change the page and never send anything. The tests run this block on saved pages.
  const Readers = (() => {
    const txt = (el) => (el ? el.textContent.replace(/\s+/g, " ").trim() : "");
    const NAME_RE = /^[A-Za-z0-9_-]{1,32}$/;
    const NOT_A_CLAIMER = /^(wait|waiting|unclaimed|claimed|claim|unclaim|none|nobody|loading|pending|soon|na|n-a)$/i;

    function parseCount(s) {
      const d = String(s == null ? "" : s).replace(/[^0-9]/g, "");
      return d ? Number(d) : null;
    }

    // "04:35" or "1:02:03" to seconds.
    function parseTimer(s) {
      const m = String(s == null ? "" : s).trim().match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?$/);
      if (!m) return null;
      return m[3] != null ? +m[1] * 3600 + +m[2] * 60 + +m[3] : +m[1] * 60 + +m[2];
    }

    // "Next bonus (250): unclaimed [claim]" or "Next bonus (250): Hashul [unclaim]".
    function parseBonus(s) {
      const t = String(s == null ? "" : s).replace(/\s+/g, " ").trim();
      const m = t.match(/\((\d[\d,]*)\)\s*:?\s*(.*)$/);
      if (!m) return null;
      let rest = m[2].replace(/\[[^\]]*\]/g, " ").replace(/\s+/g, " ").trim();
      let claimer = null;
      if (rest && !/^unclaimed\b/i.test(rest)) {
        rest = rest.replace(/^(claimed\s+by|claimed|by)\s*:?\s*/i, "");
        // Only one plain player name counts. CAT can show words like "Wait" here.
        const nm = rest.match(/^[A-Za-z0-9_-]{1,32}$/);
        claimer = nm && !NOT_A_CLAIMER.test(nm[0]) ? nm[0] : null;
      }
      return { nextBonus: parseCount(m[1]), claimer };
    }

    // "33 s", "3 m", "1 h" to seconds.
    function parseAge(s) {
      const m = String(s == null ? "" : s).trim().match(/^(\d+)\s*([smhd])/i);
      if (!m) return null;
      return +m[1] * { s: 1, m: 60, h: 3600, d: 86400 }[m[2].toLowerCase()];
    }

    // CAT call state: "other:RoelerNL:<callId>:online", "my:Hashul:<callId>:", "none:locked".
    function parseCallState(s) {
      const parts = String(s == null ? "" : s).split(":");
      if (parts[0] !== "my" && parts[0] !== "other") return null;
      const caller = parts[1];
      const callId = parts[2];
      if (!NAME_RE.test(caller || "") || !/^[A-Za-z0-9-]{1,64}$/.test(callId || "")) return null;
      return { mine: parts[0] === "my", caller, callId };
    }

    function statusOf(el, classes) {
      if (!el) return null;
      for (const c of el.classList) if (classes && classes[c]) return classes[c];
      const t = txt(el);
      if (/^okay$/i.test(t)) return "Okay";
      return el.classList.contains("ok") ? "Okay" : "Busy";
    }

    function playerName(el, sel) {
      if (!el) return null;
      const n = txt(el.querySelector(sel.playerName || ".honor-text:not(.honor-text-svg)"));
      return NAME_RE.test(n) ? n : null;
    }

    function factionId(el, sel) {
      const a = el && el.querySelector(sel.factionLink || 'a[href*="step=profile"]');
      const m = a && (a.getAttribute("href") || "").match(/[?&]ID=(\d+)/);
      return m ? Number(m[1]) : null;
    }

    // Chain box: count, timer, next bonus and claimer. Null if the chain box is not on the page.
    function chain(doc, sel) {
      const count = parseCount(txt(doc.querySelector(sel.chainCount)));
      const timer = parseTimer(txt(doc.querySelector(sel.chainTimer)));
      if (count == null || timer == null) return null;
      const out = { count, timer };
      const row = sel.bonusClaimRow && doc.querySelector(sel.bonusClaimRow);
      const b = row && parseBonus(txt(row));
      if (b) {
        out.nextBonus = b.nextBonus;
        out.claimer = b.claimer;
      }
      return out;
    }

    // Every CAT call on the page. Null when there are no call buttons (chain view, CAT not loaded).
    function calls(doc, sel) {
      const buttons = doc.querySelectorAll(sel.callButton);
      if (!buttons.length) return null;
      const out = [];
      const seen = new Set();
      for (const b of buttons) {
        const c = parseCallState(b.getAttribute(sel.callStateAttr || "data-call-state"));
        if (!c || seen.has(c.callId)) continue;
        const targetId = parseCount(b.getAttribute(sel.calledTargetIdAttr));
        const targetName = b.getAttribute(sel.calledTargetNameAttr);
        if (!targetId || !NAME_RE.test(targetName || "")) continue;
        seen.add(c.callId);
        out.push({ callId: c.callId, caller: c.caller, targetId, targetName, mine: c.mine });
      }
      return out;
    }

    // Enemy statuses. Null when the enemy list is not on the page.
    function targets(doc, sel) {
      const rows = doc.querySelectorAll(sel.enemyRow);
      if (!rows.length) return null;
      const out = [];
      for (const r of rows) {
        const id = parseCount(r.getAttribute(sel.enemyIdAttr || "data-cat-uid"));
        const cell = r.querySelector(sel.enemyStatus);
        const status = statusOf(cell, sel.statusClasses);
        if (!id || !status) continue;
        const row = { id, status, name: playerName(r, sel) };
        // Hospital rows show the time left ("00:18:45"): the worker uses it for the hospital check.
        if (status === "Hospital") {
          const left = parseTimer(txt(cell));
          if (left != null) row.outIn = left;
        }
        out.push(row);
      }
      return out;
    }

    // Names of our own faction members (player list view only).
    function members(doc, sel) {
      const out = [];
      for (const r of doc.querySelectorAll(sel.ownRow || "li.your")) {
        const n = playerName(r, sel);
        if (n) out.push(n);
      }
      return out;
    }

    // CAT kill feed lines. ts = when CAT says it happened (ms), or null.
    function killFeed(doc, sel) {
      const out = [];
      for (const line of doc.querySelectorAll(sel.killFeedLine)) {
        const hitter = txt(line.querySelector(sel.killFeedThief)) || txt(line.querySelector("b"));
        const target = txt(line.querySelector(sel.killFeedTarget));
        if (!NAME_RE.test(hitter)) continue;
        const victim = txt(line.querySelector(sel.killFeedVictim)).replace(/'s$/, "");
        const tsEl = line.querySelector(sel.killFeedTime);
        const ts = tsEl ? Number(tsEl.getAttribute(sel.killFeedTimeAttr || "data-ts")) || null : null;
        const tag = txt(line.querySelector(sel.killFeedTag)).toUpperCase();
        out.push({
          key: [tag, hitter, victim, target, ts].join("|"),
          tag,
          hitter,
          victim: NAME_RE.test(victim) ? victim : null,
          target: NAME_RE.test(target) ? target : null,
          ts,
        });
      }
      return out;
    }

    // Recent attacks (chain view only). n = chain number, null for "--" rows (failed attacks).
    function attacks(doc, sel) {
      const out = [];
      for (const r of doc.querySelectorAll(sel.attacksRow)) {
        const numText = txt(r.querySelector(sel.attacksNumber));
        const n = /^#\d/.test(numText) ? parseCount(numText) : null;
        const left = r.querySelector(sel.attacksLeft);
        const right = r.querySelector(sel.attacksRight);
        const hitter = playerName(left, sel);
        if (!hitter) continue;
        const respect = parseFloat(txt(r.querySelector(sel.attacksRespect)).replace(/[^0-9.+-]/g, ""));
        const link = r.querySelector(sel.attacksLink);
        const href = link ? link.getAttribute("href") || "" : "";
        out.push({
          key: href || [numText, hitter, txt(r.querySelector(sel.attacksTime))].join("|"),
          n,
          hitter,
          hitterFaction: factionId(left, sel),
          target: playerName(right, sel),
          respect: Number.isFinite(respect) ? respect : null,
          ageSec: parseAge(txt(r.querySelector(sel.attacksTime))),
          lost: n == null,
        });
      }
      return out;
    }

    // War signal. CAT shows its bonus row, calls and enemy list even with no war, so they say nothing.
    // War on: CAT's war bar says "War: on", or Torn's war box is there and not "waiting" (declared,
    // not started yet) or over. No war box: no war.
    function war(doc, sel) {
      const re = (src, flags) => {
        try {
          return src ? new RegExp(src, flags) : null;
        } catch {
          return null;
        }
      };
      const bar = sel.warStatusBar ? doc.querySelector(sel.warStatusBar) : null;
      const on = re(sel.warStatusOn, "i");
      if (bar && on && on.test(txt(bar))) return true;
      if (!sel.warBox) return false;
      const idle = re(sel.warBoxIdle, "");
      for (const box of doc.querySelectorAll(sel.warBox)) {
        const part = (sel.warBoxStats && box.querySelector(sel.warBoxStats)) || box;
        if (!idle || !idle.test(part.getAttribute("class") || "")) return true;
      }
      return false;
    }

    // Calls as one string, same as the worker's callsKey: the script skips a calls report the worker already has.
    function callsKey(list) {
      return list
        .map((c) => c.callId + ":" + c.targetId + ":" + c.caller)
        .sort()
        .join(",");
    }

    return { parseCount, parseTimer, parseBonus, parseAge, parseCallState, chain, calls, targets, members, killFeed, attacks, war, callsKey };
  })();
  /* READERS:END */

  // ---------- reporter: reads the page, sends only what changed ----------
  // Runs only after Accept, while the live link is up. Duplicate reports from many members are fine:
  // the worker merges them (calls by callId, hits by chain number).
  const reporter = {
    running: false,
    timer: null,
    last: {},
    sentKeys: new Set(),
    baseline: false,
    resyncAt: 0,
    busy: false,
    outbox: [],
    seen: null, // what the readers saw last time, for the status line
    delayed: new Map(), // page facts waiting for their random delay (see share)
    health: { key: null, since: 0, sent: null }, // page parts not found (see checkHealth)
    warOff: { since: 0, sentAt: 0 }, // page shows no war: since when, and when we last said so

    start() {
      if (this.running || !alive()) return;
      this.running = true;
      this.resync();
      this.schedule();
    },

    stop() {
      this.running = false;
      clearTimeout(this.timer);
      this.timer = null;
      this.outbox = [];
      for (const d of this.delayed.values()) clearTimeout(d.timer);
      this.delayed.clear();
    },

    // Forget what we sent, so the next read sends the full picture again.
    resync() {
      this.last = {};
      this.resyncAt = Date.now();
      this.health.sent = null;
    },

    resyncIfDue() {
      const mins = (config.timings && config.timings.resyncMinutes) || 10;
      if (Date.now() - this.resyncAt > mins * 60000) this.resync();
    },

    schedule() {
      if (!this.running || this.timer) return;
      const delay = (config.timings && config.timings.readDelayMs) || 250;
      this.timer = setTimeout(() => {
        this.timer = null;
        try {
          this.read();
        } catch (e) {
          console.warn(TAG, "read failed", e);
        }
      }, delay);
    },

    knownMembers(doc, sel, callList) {
      const set = new Set(store.get("members", []));
      const before = set.size;
      for (const n of Readers.members(doc, sel)) set.add(n);
      for (const c of callList || []) set.add(c.caller);
      const s = store.get("session", {});
      if (s.name) set.add(s.name);
      if (set.size !== before) store.set("members", [...set].slice(-300));
      return set;
    },

    read() {
      const sel = config.selectors || {};
      if (!sel.chainCount || !this.running || !alive()) return;
      const t = config.timings || {};
      const doc = document;
      const now = Date.now();
      const session = store.get("session", {});
      const ourFaction = session.faction && session.faction.id;
      this.resyncIfDue();

      // Chain box: send when the count or bonus changes, or the timer drifts 3 s or more.
      const c = Readers.chain(doc, sel);
      if (c) {
        const L = this.last.chain;
        const expected = L ? Math.max(0, L.timer - (now - L.at) / 1000) : null;
        const drift = (t.reportTimerDriftSeconds || 3);
        const changed =
          !L || c.count !== L.count || c.nextBonus !== L.nextBonus || c.claimer !== L.claimer || Math.abs(c.timer - expected) >= drift;
        if (changed) {
          this.last.chain = { ...c, at: now };
          const msg = { type: "chain", count: c.count, timer: c.timer, readAt: now };
          if ("nextBonus" in c) {
            msg.nextBonus = c.nextBonus;
            msg.claimer = c.claimer && /^(you|me)$/i.test(c.claimer) ? session.name || null : c.claimer;
          }
          this.share("chain", msg);
        }
      }

      // Calls: the full list, only when it changed.
      const callList = Readers.calls(doc, sel);
      if (callList) {
        const calls = callList.map(({ callId, caller, targetId, targetName }) => ({ callId, caller, targetId, targetName }));
        const key = JSON.stringify([...calls].sort((a, b) => (a.callId < b.callId ? -1 : 1)));
        if (key !== this.last.calls) {
          this.last.calls = key;
          this.share("calls", { type: "calls", calls });
        }
      }

      // Enemy statuses: only the ones that changed.
      const tg = Readers.targets(doc, sel);
      if (tg) {
        const prev = this.last.targets || {};
        const nowS = Date.now() / 1000;
        const jump = ((config.timings && config.timings.hospResendSeconds) || 30);
        // Send an enemy when its status changes, or when its hospital time moves (revive, new hit).
        // The countdown going down normally sends nothing.
        const changedTargets = tg.filter((x) => {
          const p = prev[x.id];
          if (!p || p.status !== x.status) return true;
          if (x.outIn == null || p.outAt == null) return (x.outIn == null) !== (p.outAt == null);
          return Math.abs(nowS + x.outIn - p.outAt) >= jump;
        });
        if (changedTargets.length) {
          const next = { ...prev };
          for (const x of changedTargets) next[x.id] = { status: x.status, outAt: x.outIn != null ? nowS + x.outIn : null };
          this.last.targets = next;
          // Names ride along, so leaders can pick any enemy as a target.
          this.share("targets", { type: "targets", targets: changedTargets });
        }
      }

      // Hits: CAT kill feed and Recent attacks. Only hits by our own faction, only fresh ones.
      const members = this.knownMembers(doc, sel, callList);
      const kf = Readers.killFeed(doc, sel);
      const maxAge = (t.killFeedMaxAgeSeconds || 60) * 1000;
      for (const line of kf) {
        if (this.sentKeys.has(line.key)) continue;
        // A line with no time is news only if it appeared after we started reading.
        const fresh = line.ts ? Math.abs(now - line.ts) <= maxAge : this.baseline;
        this.sentKeys.add(line.key);
        if (!fresh) continue;
        if (members.size && !members.has(line.hitter)) continue;
        this.share("hit", { type: "hit", n: null, hitter: line.hitter, target: line.target, result: "hit", key: line.key });
      }

      const rows = Readers.attacks(doc, sel);
      const count = c ? c.count : this.last.chain ? this.last.chain.count : null;
      const behind = t.attacksBehind == null ? 2 : t.attacksBehind;
      const lostAge = t.lostMaxAgeSeconds || 90;
      for (const r of rows) {
        if (this.sentKeys.has(r.key)) continue;
        this.sentKeys.add(r.key);
        if (ourFaction && r.hitterFaction !== ourFaction) continue;
        if (r.lost) {
          if (r.ageSec == null || r.ageSec > lostAge) continue;
          if (r.respect != null && r.respect >= 0) continue;
          this.share("hit", { type: "hit", n: null, hitter: r.hitter, target: r.target, result: "lost", key: r.key });
        } else {
          if (count != null && r.n < count - behind) continue;
          this.share("hit", { type: "hit", n: r.n, hitter: r.hitter, target: r.target, result: "hit", key: r.key });
        }
      }
      if (this.sentKeys.size > 2000) this.sentKeys = new Set([...this.sentKeys].slice(-500));
      this.baseline = true;

      const warOn = this.checkWar(doc, sel, c, now);
      this.checkHealth(doc, sel, { c, callList, tg, rows }, now);

      const seen = {
        chain: c ? c.count : null,
        calls: callList ? callList.length : null,
        enemies: tg ? tg.length : null,
        feed: kf.length,
        attacks: rows.length,
        war: warOn,
      };
      if (JSON.stringify(seen) !== JSON.stringify(this.seen)) {
        this.seen = seen;
        ui.render();
      }
    },

    // Page facts every member sees (chain box, calls, enemies, hits). Twenty members would send the
    // same thing twenty times, so each one waits a random moment, then sends only what the worker
    // still does not know. Usually one or two members send, the others see it is already there.
    share(kind, msg) {
      const jitter = (config.timings && config.timings.shareJitterMs) || 0;
      const slot = kind === "hit" ? "hit:" + (msg.key || Math.random()) : kind;
      const old = this.delayed.get(slot);
      if (old) {
        // Already waiting: the newer reading replaces it (enemies are merged), same send time.
        if (kind === "targets") {
          const byId = new Map(old.msg.targets.map((x) => [x.id, x]));
          for (const x of msg.targets) byId.set(x.id, x);
          old.msg = { ...msg, targets: [...byId.values()] };
        } else old.msg = msg;
        return;
      }
      const entry = { msg, timer: null };
      entry.timer = setTimeout(() => {
        this.delayed.delete(slot);
        if (!this.running || !alive()) return;
        const left = unknownToWorker(kind, withTimerNow(entry.msg));
        if (left) this.post(kind, left);
      }, Math.random() * jitter);
      this.delayed.set(slot, entry);
    },

    // War signal. The worker decides the mode for the whole faction; pages only say what they see.
    // War on: say so when the worker does not know yet, and refresh it every few minutes.
    // No war: only once the chain box shows and the war parts stayed away for a while (CAT may load late),
    // at most once a minute, and only while the worker still thinks there is a war.
    checkWar(doc, sel, c, now) {
      const t = config.timings || {};
      const on = Readers.war(doc, sel);
      const w = this.warOff;
      // Full control forced the mode: the worker ignores war reports, so send none.
      if (lastState && lastState.forced) {
        w.since = 0;
        return on;
      }
      if (on) {
        w.since = 0;
        this.share("war", { type: "war", on: true, sig: 2 });
        return true;
      }
      if (!c) {
        w.since = 0;
        return false;
      }
      if (!w.since) w.since = now;
      const stable = (t.healthStableSeconds || 10) * 1000;
      const mode = lastState && lastState.seen && lastState.seen.mode;
      if (mode === "war" && now - w.since >= stable && now - w.sentAt >= 60000) {
        w.sentAt = now;
        this.post("war", { type: "war", on: false, sig: 2 });
      }
      return false;
    },

    // Page parts the readers should find on this view. Missing for a while: tell the worker,
    // so leaders see a warning (CAT or Torn may have changed its layout).
    checkHealth(doc, sel, r, now) {
      const view = currentView();
      if (!view) return;
      // Chain mode (no war): no CAT parts to expect, and the player list view is not used.
      const chainMode = workerMode() === "chain";
      if (chainMode && view !== "chain") return;
      const missing = [];
      if (!r.c) missing.push("chain");
      if (!chainMode && (!sel.bonusClaimRow || !doc.querySelector(sel.bonusClaimRow))) missing.push("bonus");
      if (view === "rank") {
        if (!r.callList) missing.push("calls");
        if (!r.tg) missing.push("enemies");
        if (!Readers.members(doc, sel).length) missing.push("members");
      } else if (!r.rows.length && r.c && r.c.count > 10) {
        missing.push("attacks");
      }
      const key = (chainMode ? "c:" : "w:") + view + ":" + missing.join(",");
      const h = this.health;
      if (key !== h.key) {
        h.key = key;
        h.since = now;
      }
      const stable = ((config.timings && config.timings.healthStableSeconds) || 10) * 1000;
      if (now - h.since < stable) {
        // Read again once the wait is over, even if the page stays still.
        if (h.sent !== key && !h.recheck) {
          h.recheck = setTimeout(() => {
            h.recheck = null;
            this.schedule();
          }, stable - (now - h.since) + 50);
        }
        return;
      }
      // Flag on change only. But a part the worker has flagged that this page does have:
      // clear it right away (at most once a minute), so one odd page cannot keep a false warning up.
      const flagged = (lastState && lastState.seen && lastState.seen.missing) || [];
      const parts = chainMode ? ["chain", "attacks"] : view === "rank" ? ["chain", "calls", "enemies", "members", "bonus"] : ["chain", "bonus", "attacks"];
      const canClear = flagged.some((p) => parts.includes(p) && !missing.includes(p)) && now - (h.clearAt || 0) > 60000;
      if (h.sent !== key || canClear) {
        if (h.sent === key) h.clearAt = now;
        h.sent = key;
        this.post("health", { type: "health", view, missing });
      }
    },

    // Queue one message. A newer chain, calls or targets message replaces an older one not sent yet.
    post(kind, msg) {
      msg = withTimerNow(msg);
      if (kind === "chain" || kind === "calls") this.outbox = this.outbox.filter((m) => m.kind !== kind);
      if (kind === "targets") {
        const old = this.outbox.find((m) => m.kind === "targets");
        if (old) {
          const byId = new Map(old.msg.targets.map((x) => [x.id, x]));
          for (const x of msg.targets) byId.set(x.id, x);
          old.msg.targets = [...byId.values()];
          return this.flush();
        }
      }
      this.outbox.push({ kind, msg });
      this.flush();
    },

    async flush() {
      if (this.busy) return;
      this.busy = true;
      try {
        while (this.running && this.outbox.length) {
          const { kind, msg } = this.outbox.shift();
          let r;
          try {
            r = await send(msg);
          } catch {
            r = { ok: false, error: "network" };
          }
          if (!r.ok) {
            console.warn(TAG, "send", kind, "failed:", r.error);
            // Send the full picture again on the next read.
            if (kind === "health") this.health.sent = null;
            else if (kind !== "hit") delete this.last[kind];
            if (r.error === "daily_limit") link.limitHit();
            if (r.error === "network" || r.error === "unauthorized") break;
          }
        }
      } finally {
        this.busy = false;
      }
    },
  };

  // A chain report waited before it was sent. The worker stamps the time it gets it,
  // so the timer goes out as it is now, not as it was when the page was read.
  function withTimerNow(msg) {
    if (msg.type !== "chain" || msg.readAt == null) return msg;
    const { readAt, ...rest } = msg;
    return { ...rest, timer: Math.max(0, Math.round((msg.timer - (Date.now() - readAt) / 1000) * 10) / 10) };
  }

  // The part of a page-fact message the worker does not know yet (null: it knows it all already).
  // Compares with the last state, which carries a short summary of what the worker knows (`seen`).
  function unknownToWorker(kind, msg) {
    const st = lastState;
    const seen = st && st.seen;
    if (!st || !seen) return msg;
    const t = config.timings || {};
    if (kind === "chain") {
      const w = st.chain || {};
      if (w.count !== msg.count || w.timer == null) return msg;
      if ("nextBonus" in msg && (w.nextBonus !== msg.nextBonus || (w.claimer || null) !== (msg.claimer || null))) return msg;
      const expected = Math.max(0, w.timer - (Date.now() - stateAt) / 1000);
      return Math.abs(expected - msg.timer) < (t.reportTimerDriftSeconds || 3) ? null : msg;
    }
    if (kind === "calls") return Readers.callsKey(msg.calls) === seen.calls ? null : msg;
    if (kind === "targets") {
      const jump = t.hospResendSeconds || 30;
      const left = msg.targets.filter((x) => {
        const status = (seen.targets || {})[x.id];
        if (status !== x.status) return true;
        if (x.status !== "Hospital" || x.outIn == null) return false;
        const w = (seen.hosp || {})[x.id];
        if (w == null) return true;
        const workerLeft = w - (Date.now() - stateAt) / 1000;
        return Math.abs(workerLeft - x.outIn) >= jump;
      });
      return left.length ? { ...msg, targets: left } : null;
    }
    if (kind === "hit") return msg.key && (seen.hits || []).includes(msg.key) ? null : msg;
    if (kind === "war") {
      if (seen.mode !== "war" || seen.warAgo == null) return msg;
      const ago = seen.warAgo + (Date.now() - stateAt) / 1000;
      return ago >= (t.warRefreshSeconds || 180) ? msg : null;
    }
    return msg;
  }

  // ---------- CAT's key (read only after consent, never stored by Chain Queue) ----------
  // The two places CAT Script v3 saves its key. Fixed here on purpose: the server can never change what is read.
  const CAT_KEY_NAMES = ["cat_api_key_script", "cat_torn_api_key"];
  function readCatKey() {
    for (const name of CAT_KEY_NAMES) {
      try {
        const raw = localStorage.getItem(name);
        const key = String(raw || "").replace(/"/g, "").trim();
        if (/^[A-Za-z0-9]{16}$/.test(key)) return key;
      } catch {
        // Not readable: try the next one.
      }
    }
    return null;
  }

  // ---------- login (once a day) ----------
  async function ensureSession() {
    const s = store.get("session", null);
    if (s && s.token && s.exp > Date.now() + 10 * 60 * 1000) return s;
    store.del("session");
    const key = readCatKey();
    if (!key) throw { code: "no_key" };
    const r = await request("POST", "/login", { key });
    if (!r.data || !r.data.ok) throw { code: (r.data && r.data.error) || "login_failed", detail: r.data && r.data.code };
    const session = { token: r.data.token, exp: r.data.exp, name: r.data.player.name, faction: r.data.faction };
    store.set("session", session);
    return session;
  }

  // ---------- live link: SSE stream on desktop, long-poll on Torn PDA ----------
  const isPDA = typeof PDA_httpGet === "function" || typeof window.flutter_inappwebview !== "undefined";

  const link = {
    active: false,
    mode: isPDA ? "poll" : "stream",
    req: null,
    version: null,
    backoff: 0,
    gen: 0,
    fresh: true, // true until the first answer on a new connection: then the full page picture is sent once

    start() {
      if (this.active || !alive()) return;
      this.active = true;
      const gen = ++this.gen;
      // The config is asked for once. After that, the worker says when there is a new one.
      (config.version ? Promise.resolve() : loadConfig()).then(() => this.loop(gen));
    },

    stop() {
      this.active = false;
      this.gen += 1;
      reporter.stop();
      if (this.req && this.req.abort) this.req.abort();
      this.req = null;
    },

    async loop(gen) {
      while (this.active && gen === this.gen) {
        try {
          await ensureSession();
          if (gen !== this.gen) return;
          if (ui.phase !== "live") ui.set("connecting");
          // A new connection: send the full page picture again (the worker may have restarted).
          // Long-poll asks again after every answer: that is the same connection, no resend.
          if (this.mode === "stream" || this.fresh) reporter.resync();
          if (this.mode === "stream") await this.stream(gen);
          else await this.poll(gen);
          if (gen !== this.gen) return;
          this.fresh = false;
          this.backoff = 0;
        } catch (e) {
          if (gen !== this.gen) return;
          this.fresh = true;
          if (e && e.code === "daily_limit") {
            // Free plan used up: nothing works until 00:00 UTC. Ask again every 5 minutes.
            ui.set("error", e);
            await sleep(5 * 60 * 1000);
            continue;
          }
          if (e && e.code === "old_script") {
            // This version is not allowed any more (see minScript in the worker config).
            ui.set("error", e);
            await sleep(5 * 60 * 1000);
            continue;
          }
          if (e && e.code === "unauthorized") {
            store.del("session");
            continue;
          }
          if (e && e.code) {
            ui.set("error", e);
            if (["no_key", "torn_api", "no_faction", "bad_key"].includes(e.code)) {
              this.active = false;
              return;
            }
          }
          this.backoff = Math.min(30000, this.backoff ? this.backoff * 2 : 2000);
          await sleep(this.backoff);
        }
      }
    },

    // Desktop: one open stream, events pushed live. Falls back to long-poll if no event arrives.
    stream(gen) {
      return new Promise((resolve, reject) => {
        let gotEvent = false;
        let finished = false;
        const done = (err) => {
          if (finished) return;
          finished = true;
          clearTimeout(probe);
          if (err) reject(err);
          else resolve();
        };
        const probe = setTimeout(() => {
          if (gen !== this.gen) return done(); // an older connection, closed when the member left
          if (!gotEvent) {
            console.warn(TAG, "stream gave no event, switching to long-poll");
            this.mode = "poll";
            if (this.req && this.req.abort) this.req.abort();
            done();
          }
        }, 12000);

        const tok = store.get("session", {});
        this.req = GM_xmlhttpRequest({
          method: "GET",
          url: WORKER + "/stream",
          headers: { Authorization: "Bearer " + tok.token, "X-CQ-Version": VERSION },
          responseType: "stream",
          onloadstart: async (r) => {
            try {
              const reader = r.response.getReader();
              const dec = new TextDecoder();
              let buf = "";
              for (;;) {
                const { done: end, value } = await reader.read();
                if (end || gen !== this.gen || !alive()) break;
                buf += dec.decode(value, { stream: true });
                // A JSON body instead of events means the worker refused the request.
                if (!gotEvent && /\b1027\b/.test(buf)) return done({ code: "daily_limit" });
                if (!gotEvent && buf.trimStart().startsWith("{")) {
                  try {
                    const err = JSON.parse(buf);
                    return done({ code: err.error || "stream_error" });
                  } catch {
                    continue;
                  }
                }
                let cut;
                while ((cut = buf.indexOf("\n\n")) >= 0) {
                  const block = buf.slice(0, cut);
                  buf = buf.slice(cut + 2);
                  const ev = parseSse(block);
                  if (!ev) continue;
                  gotEvent = true;
                  if (ev.event === "config") onConfig(ev.data.config);
                  if (ev.event === "state") onState(ev.data);
                }
              }
              done();
            } catch (e) {
              done(new Error("stream_read"));
            }
          },
          onerror: () => done(new Error("network")),
          onabort: () => done(),
        });
      });
    },

    // A send was refused for the daily limit: drop the link and show the message.
    limitHit() {
      if (ui.phase === "error" && ui.info && ui.info.code === "daily_limit") return;
      ui.set("error", { code: "daily_limit" });
      if (this.req && this.req.abort) this.req.abort();
    },

    // Torn PDA: each request waits up to ~50 s for a change, then we ask again right away.
    async poll(gen) {
      const wait = (config.timings && config.timings.pollWaitSeconds) || 50;
      const q = this.version == null ? "" : "?since=" + this.version;
      const r = await request("GET", "/poll" + q, null, (wait + 20) * 1000);
      if (gen !== this.gen) return;
      if (r.data && r.data.error === "old_script") throw { code: "old_script" };
      if (r.status === 401) throw { code: "unauthorized" };
      if (r.data && r.data.error === "daily_limit") throw { code: "daily_limit" };
      if (!r.data) throw new Error("bad_poll");
      if (r.data.type === "state") onState(r.data);
    },
  };

  function parseSse(block) {
    let event = "message";
    const data = [];
    for (const line of block.split("\n")) {
      if (line.startsWith(":")) continue;
      if (line.startsWith("event:")) event = line.slice(6).trim();
      else if (line.startsWith("data:")) data.push(line.slice(5).trim());
    }
    if (!data.length) return null;
    try {
      return { event, data: JSON.parse(data.join("\n")) };
    } catch {
      return null;
    }
  }

  function onConfig(c) {
    if (c && typeof c === "object") config = c;
  }

  let lastState = null;
  let stateAt = 0; // when lastState arrived, for the local countdown

  // "war" or "chain", as the worker decided for the whole faction. Null before the first state.
  function workerMode() {
    return lastState ? lastState.mode || "war" : null;
  }

  // Which faction page view is open: "rank" (player list), "chain" (chain view) or null.
  function currentView() {
    return /\/war\/chain/.test(location.hash) ? "chain" : /\/war\/rank/.test(location.hash) ? "rank" : null;
  }
  function onState(st) {
    if (!alive()) return;
    lastState = st;
    stateAt = Date.now();
    link.version = st.version;
    if (st.configVersion && config.version && st.configVersion !== config.version) loadConfig();
    ui.set("live");
    reporter.start();
  }

  async function loadConfig() {
    try {
      const r = await request("GET", "/config");
      if (r.data && r.data.config) onConfig(r.data.config);
    } catch {
      // Keep the current config.
    }
  }

  // Send one message to the worker (later steps use this for calls, chain, hits...).
  async function send(msg) {
    const r = await request("POST", "/send", msg);
    if (r.status === 401) store.del("session");
    return r.data || { ok: false, error: "network" };
  }

  // ---------- UI ----------
  // Phone layout: Torn PDA, or a device whose main input is a finger. PC keeps its own layout.
  function touchMode() {
    return isPDA || window.matchMedia("(pointer: coarse)").matches;
  }
  function reducedMotion() {
    return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  }

  // Puts these nodes inside parent, in this order. A node that is already there is not taken out and put back,
  // so a box someone types in keeps its focus and an open dropdown stays open.
  function place(parent, nodes) {
    const list = nodes.filter((n) => n != null);
    for (const kid of [...parent.childNodes]) if (!list.includes(kid)) kid.remove();
    let at = parent.firstChild;
    for (const n of list) {
      if (n === at) at = at.nextSibling;
      else parent.insertBefore(n, at);
    }
  }

  // Updates an old card from a new one, except its dropdown: someone is using it.
  function graft(oldEl, newEl, oldKeep, newKeep) {
    if (oldEl === oldKeep) return;
    for (const a of [...newEl.attributes]) oldEl.setAttribute(a.name, a.value);
    const kept = [...oldEl.childNodes].find((k) => k.contains(oldKeep));
    const kids = [...newEl.childNodes];
    const twin = kids.find((k) => k.contains(newKeep));
    graft(kept, twin, oldKeep, newKeep);
    place(oldEl, kids.map((k) => (k === twin ? kept : k)));
  }

  function h(tag, attrs, ...kids) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (k === "onclick") el.addEventListener("click", v);
      // Phones: no hover labels. Android leaves them stuck on the screen.
      else if (k === "title" && touchMode()) el.setAttribute("aria-label", v);
      else if (k === "style") el.style.cssText = v;
      else el.setAttribute(k, v);
    }
    for (const kid of kids.flat()) if (kid != null) el.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
    return el;
  }

  // The Great Stag palette: neutrals first, gold kept for the main action and small accents.
  // Slim bars in the style of CAT's FILTER and kill feed bars, in our gold.
  // Colors are variables: Torn's light mode (no "dark-mode" class on the page) swaps them.
  const css = `
#chain-queue{--cq-bg:linear-gradient(to bottom,rgba(60,60,60,.55),rgba(30,30,30,.55));--cq-base:#1E1E1E;--cq-line:rgba(255,255,255,.10);--cq-line2:rgba(255,255,255,.07);--cq-sec:rgba(0,0,0,.22);--cq-text:#B5B5B5;--cq-strong:#E8E8E8;--cq-max:#F5F5F5;--cq-muted:#8A8A8A;--cq-faint:#6F6F6F;--cq-card:#171717;--cq-field:#0F0F0F;--cq-btn:#1C1C1C;--cq-btn-h:#2C2C2C;--cq-btn-line:#3D3D3D;--cq-gold:#C9A84C;--cq-gold-text:#E8C96A;--cq-gold-deep:#8A6F2E;--cq-tint:rgba(201,168,76,.16);--cq-warn-bg:#3A3326;--cq-warn-line:#A08F5A;--cq-chev:#888;--cq-track:rgba(255,255,255,.15)}
#chain-queue.cq-light{--cq-bg:linear-gradient(to bottom,#FFFFFF,#F1F1F1);--cq-base:#FFFFFF;--cq-line:rgba(0,0,0,.14);--cq-line2:rgba(0,0,0,.07);--cq-sec:rgba(0,0,0,.03);--cq-text:#4A4A4A;--cq-strong:#2A2A2A;--cq-max:#111111;--cq-muted:#6F6F6F;--cq-faint:#8F8F8F;--cq-card:#FFFFFF;--cq-field:#FFFFFF;--cq-btn:#F4F4F4;--cq-btn-h:#E9E9E9;--cq-btn-line:#C8C8C8;--cq-gold:#B8963F;--cq-gold-text:#8A6F2E;--cq-gold-deep:#8A6F2E;--cq-tint:rgba(184,150,63,.15);--cq-warn-bg:#F6ECD0;--cq-warn-line:#C9A84C;--cq-chev:#999;--cq-track:rgba(0,0,0,.15)}
#chain-queue{margin:6px 0;background:var(--cq-bg);color:var(--cq-text);border:1px solid var(--cq-line);border-left:2px solid var(--cq-gold);border-radius:4px;font:12px Inter,"Segoe UI",-apple-system,Arial,sans-serif;overflow:hidden}
#chain-queue *{box-sizing:border-box}
#chain-queue .cq-head{display:flex;align-items:center;gap:8px;padding:7px 10px;min-height:30px;cursor:pointer;user-select:none}
#chain-queue .cq-chev{font-size:8px;color:var(--cq-chev);transition:transform .15s;flex:0 0 auto}
#chain-queue.cq-open .cq-chev{transform:rotate(90deg)}
#chain-queue .cq-title{font-size:10px;color:var(--cq-gold);text-transform:uppercase;letter-spacing:.6px;font-weight:600;white-space:nowrap}
#chain-queue .cq-count{font-size:11px;color:var(--cq-muted);font-family:Monaco,Menlo,monospace;white-space:nowrap}
#chain-queue .cq-headr{margin-left:auto;display:flex;align-items:center;gap:8px}
#chain-queue .cq-body{padding:8px 10px 10px;border-top:1px solid var(--cq-line2)}
#chain-queue b{color:var(--cq-strong)}
#chain-queue table{border-collapse:collapse;margin:8px 0;width:100%}
#chain-queue td{border:1px solid var(--cq-line);padding:4px 8px;vertical-align:top;color:var(--cq-text);background:var(--cq-card);font-size:12px}
#chain-queue td:first-child{color:var(--cq-muted);width:38%}
#chain-queue button{background:var(--cq-btn);color:var(--cq-strong);border:1px solid var(--cq-btn-line);border-radius:3px;padding:4px 10px;margin:4px 6px 0 0;cursor:pointer;font:inherit}
#chain-queue button:hover{background:var(--cq-btn-h)}
#chain-queue button.cq-main{background:var(--cq-gold);color:#0D0D0D;border-color:var(--cq-gold-deep);font-weight:bold}
#chain-queue button.cq-main:hover{background:#E8C96A}
#chain-queue .cq-muted{color:var(--cq-muted);font-size:11px}
#chain-queue .cq-err{color:var(--cq-gold-text)}
#chain-queue label{display:flex;align-items:center;gap:6px;margin:3px 0;color:var(--cq-text);cursor:pointer}
#chain-queue input[type=checkbox]{accent-color:var(--cq-gold);margin:0}
#chain-queue textarea{width:100%;min-height:44px;background:var(--cq-field);color:var(--cq-strong);border:1px solid var(--cq-btn-line);border-radius:3px;font:inherit;padding:4px 6px}
#chain-queue select,#chain-queue input[type=text]{background:var(--cq-field);color:var(--cq-strong);border:1px solid var(--cq-btn-line);border-radius:3px;padding:3px 6px;max-width:180px;font:inherit}
#chain-queue .cq-toggles{margin:0 0 8px;display:flex;gap:8px;align-items:center;flex-wrap:wrap}
#chain-queue .cq-toggles .cq-clear{font-size:10px;padding:3px 9px;text-transform:uppercase;letter-spacing:.5px}
#chain-queue .cq-style{display:inline-flex;align-items:center;gap:6px}
#chain-queue .cq-style-now{color:var(--cq-gold-text);font-size:11px;text-transform:uppercase;letter-spacing:.5px}
#chain-queue .cq-group .cq-who{color:var(--cq-text)}
#chain-queue .cq-seg{display:inline-flex;border:1px solid var(--cq-btn-line);border-radius:3px;overflow:hidden}
#chain-queue .cq-seg span{font-size:10px;color:var(--cq-text);padding:3px 9px;cursor:pointer;user-select:none;white-space:nowrap;text-transform:uppercase;letter-spacing:.5px}
#chain-queue .cq-seg span+span{border-left:1px solid var(--cq-line)}
#chain-queue .cq-seg span:hover{color:var(--cq-strong)}
#chain-queue .cq-seg span.cq-on{background:var(--cq-tint);color:var(--cq-gold-text)}
#chain-queue .cq-seg .cq-n{margin-left:4px;color:var(--cq-muted);font-family:Monaco,Menlo,monospace}
#chain-queue .cq-seg span.cq-on .cq-n{color:var(--cq-gold-text)}
#chain-queue .cq-sec{background:var(--cq-sec);border:1px solid var(--cq-line2);border-radius:4px;padding:8px 10px;margin:0 0 8px}
#chain-queue .cq-sec-title{font-size:10px;color:var(--cq-muted);text-transform:uppercase;letter-spacing:.6px;font-weight:600;margin:0 0 6px}
#chain-queue .cq-sec-title.cq-gap{margin-top:12px;padding-top:10px;border-top:1px solid var(--cq-line2)}
#chain-queue .cq-opt{margin:0 0 10px}
#chain-queue .cq-opt-name{font-weight:bold;color:var(--cq-strong);display:block;margin:0 0 2px}
#chain-queue .cq-range{display:flex;align-items:center;gap:8px;margin:6px 0 0}
#chain-queue .cq-range span:first-child{flex:0 0 96px}
#chain-queue .cq-range b{flex:0 0 38px;text-align:right;font-family:Monaco,Menlo,monospace;font-weight:normal;color:var(--cq-gold-text)}
#chain-queue input[type=range]{flex:1 1 auto;min-width:80px;-webkit-appearance:none;appearance:none;background:transparent;height:18px;margin:0}
#chain-queue input[type=range]::-webkit-slider-runnable-track{height:3px;border-radius:2px;background:var(--cq-track)}
#chain-queue input[type=range]::-moz-range-track{height:3px;border-radius:2px;background:var(--cq-track)}
#chain-queue input[type=range]::-webkit-slider-thumb{-webkit-appearance:none;appearance:none;width:12px;height:12px;border-radius:50%;background:var(--cq-gold);border:1px solid rgba(0,0,0,.45);cursor:grab;margin-top:-5px;box-shadow:0 1px 2px rgba(0,0,0,.5)}
#chain-queue input[type=range]::-moz-range-thumb{width:12px;height:12px;border-radius:50%;background:var(--cq-gold);border:1px solid rgba(0,0,0,.45);cursor:grab}
#chain-queue .cq-bar{display:flex;gap:14px;flex-wrap:wrap;align-items:baseline;margin:0 0 8px;color:var(--cq-strong)}
#chain-queue .cq-timer{font-variant-numeric:tabular-nums;color:var(--cq-max);font-weight:bold}
#chain-queue .cq-cards{display:flex;flex-direction:column;gap:5px}
#chain-queue .cq-card{display:flex;align-items:center;gap:10px;padding:5px 10px;border-radius:4px;background:var(--cq-card);border:1px solid var(--cq-line);flex-wrap:wrap;min-height:30px;color:var(--cq-text)}
#chain-queue .cq-card[draggable=true]{cursor:grab}
#chain-queue .cq-card.cq-over{box-shadow:inset 0 2px 0 var(--cq-gold)}
#chain-queue .cq-num{font-weight:bold;color:var(--cq-strong);min-width:44px;font-variant-numeric:tabular-nums}
#chain-queue .cq-who{flex:1 1 170px;min-width:0}
#chain-queue .cq-owner{color:var(--cq-strong);font-weight:bold}
#chain-queue .cq-mine{color:var(--cq-gold-text)}
#chain-queue .cq-tgt{color:var(--cq-muted)}
#chain-queue .cq-tgt a{color:var(--cq-strong);text-decoration:none}
#chain-queue .cq-tgt a:hover{color:var(--cq-gold-text);text-decoration:underline}
#chain-queue .cq-badge{display:inline-block;font-size:9px;font-weight:700;line-height:14px;padding:0 5px;margin-left:6px;border-radius:3px;background:var(--cq-btn);color:var(--cq-strong);border:1px solid var(--cq-btn-line);text-transform:uppercase;letter-spacing:.4px}
#chain-queue .cq-badge.cq-warn{background:var(--cq-warn-bg);color:var(--cq-gold-text);border-color:var(--cq-warn-line);text-transform:none;letter-spacing:0;font-weight:normal;font-size:10px}
#chain-queue .cq-badge.cq-gold{background:var(--cq-warn-bg);color:var(--cq-gold-text);border-color:var(--cq-gold-deep)}
#chain-queue .cq-eta{color:var(--cq-muted);font-size:11px;font-variant-numeric:tabular-nums}
#chain-queue .cq-acts{display:flex;gap:4px;align-items:center;flex-wrap:wrap}
#chain-queue .cq-acts button{margin:0;padding:2px 8px}
#chain-queue button.cq-armed{background:var(--cq-warn-bg);border-color:var(--cq-gold);color:var(--cq-gold-text)}
#chain-queue .cq-plus{cursor:pointer;justify-content:center}
#chain-queue .cq-plus:hover{border-color:var(--cq-gold) !important;color:var(--cq-gold-text) !important}
#chain-queue .cq-full{justify-content:center;font-size:11px}
#chain-queue .cq-addhost{flex:1 1 100%;padding:2px 0 4px}
#chain-queue .cq-addname{display:flex;flex-wrap:wrap;gap:6px;align-items:center}
#chain-queue .cq-addname button{margin:0}
#chain-queue .cq-addname input{flex:1 1 160px;min-width:0;margin:0}
#chain-queue .cq-add-row{display:flex;gap:6px}
#chain-queue .cq-add-row button{font-size:11px;padding:2px 10px}
#chain-queue .cq-plus-row{display:flex;gap:6px;flex-wrap:wrap}
#chain-queue .cq-plus-row>.cq-plus{flex:3 1 200px}
#chain-queue .cq-outneed{flex:1 1 140px;cursor:pointer;justify-content:center}
#chain-queue .cq-outneed:hover{border-color:var(--cq-gold) !important;color:var(--cq-gold-text) !important}
#chain-queue .cq-flash{color:var(--cq-gold-text);font-size:11px;margin-top:6px}
#chain-queue .cq-headr button.cq-sound{margin:0;padding:0 6px;font-size:12px;line-height:18px}
#chain-queue .cq-hint{color:var(--cq-gold-text);font-size:10px;cursor:pointer}
#chain-queue .cq-card.cq-turn{animation:cq-flicker .8s ease-in-out infinite}
@keyframes cq-flicker{0%,100%{border-color:var(--cq-turn-border,#C9A84C);background:var(--cq-turn-bg,#232323);box-shadow:0 0 10px var(--cq-turn-border,#C9A84C)}50%{border-color:var(--cq-line);box-shadow:none}}
#chain-queue .cq-health{background:var(--cq-warn-bg);border:1px solid var(--cq-warn-line);color:var(--cq-strong);padding:6px 8px;margin:0 0 8px;border-radius:4px;font-size:11px}
#chain-queue .cq-usage{margin:0}
#chain-queue .cq-urow{margin:6px 0}
#chain-queue .cq-ulabel{display:flex;justify-content:space-between;gap:8px}
#chain-queue .cq-ubar{height:5px;background:var(--cq-track);border-radius:3px;overflow:hidden;margin-top:2px}
#chain-queue .cq-ufill{height:100%;background:var(--cq-gold)}
#chain-queue .cq-ufill.cq-uwarn{background:#E8C96A}
#chain-queue .cq-uwarn-text{color:var(--cq-gold-text)}
#chain-queue .cq-uchart{display:flex;align-items:flex-end;gap:2px;height:40px;margin:8px 0 4px;border-bottom:1px solid var(--cq-line)}
#chain-queue .cq-ucol{flex:1;background:var(--cq-gold-deep);opacity:.6;min-height:1px}
#chain-queue .cq-ucol.cq-unow{background:var(--cq-gold);opacity:1}
#chain-queue .cq-copy{margin-top:8px}
#chain-queue .cq-copy button{margin:0}
#chain-queue .cq-copy input{width:100%;max-width:none;margin-top:6px}
#chain-queue .cq-online-list{display:flex;flex-wrap:wrap;gap:4px}
#chain-queue .cq-chip{background:var(--cq-card);border:1px solid var(--cq-line);border-radius:3px;padding:1px 6px;font-size:11px}
#chain-queue .cq-chip i{font-style:normal;color:var(--cq-muted);margin-left:4px}
#chain-queue .cq-foot{margin:12px 0 0;padding:10px 0 2px;border-top:1px solid var(--cq-line2);text-align:center;font-size:11px;line-height:1.8;color:var(--cq-faint)}
#chain-queue .cq-ver{color:var(--cq-strong);font-weight:600;letter-spacing:.3px}
#chain-queue .cq-foot a{color:var(--cq-gold-text);text-decoration:none}
#chain-queue .cq-foot a:hover{text-decoration:underline}
#chain-queue button.cq-link{background:none;border:none;padding:0;margin:0 0 0 6px;color:var(--cq-gold-text);cursor:pointer;font:inherit}
#chain-queue button.cq-link:hover{background:none;text-decoration:underline}
#chain-queue .cq-upd{color:var(--cq-text)}
#chain-queue .cq-notice{background:var(--cq-warn-bg);border:1px solid var(--cq-warn-line);color:var(--cq-strong);padding:8px 10px;margin:0 0 8px;border-radius:4px;line-height:1.5}
#chain-queue .cq-pausedtag{color:var(--cq-gold-text);font-size:11px;font-weight:700}
#chain-queue.cq-touch .cq-head{min-height:44px;padding:0 4px 0 10px}
#chain-queue.cq-touch .cq-headr{min-width:0;gap:4px}
#chain-queue.cq-touch .cq-hint,#chain-queue.cq-touch .cq-pausedtag{padding:8px 4px;text-align:right}
#chain-queue.cq-touch .cq-hint{min-height:44px;display:flex;align-items:center}
#chain-queue.cq-touch button{min-height:44px;min-width:44px;font-size:14px;touch-action:manipulation}
#chain-queue.cq-touch .cq-headr button.cq-sound{font-size:16px;padding:0;background:none;border:none}
#chain-queue.cq-touch select,#chain-queue.cq-touch input[type=text],#chain-queue.cq-touch textarea{font-size:16px;width:100%;max-width:none;min-height:44px;padding:8px 10px}
#chain-queue.cq-touch textarea{min-height:72px}
#chain-queue.cq-touch .cq-toggles .cq-seg{display:flex}
#chain-queue.cq-touch .cq-seg span[role=button]{flex:1 1 0;min-height:44px;display:flex;align-items:center;justify-content:center;font-size:12px}
#chain-queue.cq-touch label{min-height:44px;gap:10px}
#chain-queue.cq-touch input[type=checkbox]{width:24px;height:24px}
#chain-queue.cq-touch .cq-range{flex-wrap:wrap;gap:0 8px}
#chain-queue.cq-touch .cq-range span:first-child{flex:1 1 auto}
#chain-queue.cq-touch .cq-range b{order:2}
#chain-queue.cq-touch input[type=range]{order:3;flex:1 0 100%;height:44px}
#chain-queue.cq-touch input[type=range]::-webkit-slider-thumb{width:26px;height:26px;margin-top:-12px}
#chain-queue.cq-touch input[type=range]::-moz-range-thumb{width:26px;height:26px}
#chain-queue.cq-touch td{overflow-wrap:anywhere}
#chain-queue.cq-touch .cq-copy button,#chain-queue.cq-touch .cq-add-open{width:100%}
#chain-queue.cq-touch .cq-toggles .cq-seg{flex:1 1 auto}
#chain-queue.cq-touch .cq-toggles .cq-clear{min-height:44px}
#chain-queue.cq-touch .cq-plus{flex-wrap:wrap}
#chain-queue.cq-touch .cq-tcard>.cq-addhost{padding:0 8px 8px}
#chain-queue.cq-touch .cq-addname input{flex-basis:100%}
#chain-queue.cq-touch .cq-add-row{flex:1 1 100%}
#chain-queue.cq-touch .cq-add-row button{flex:1 1 0;font-size:14px}
#chain-queue.cq-touch .cq-card{min-height:44px;gap:0;flex-wrap:nowrap}
#chain-queue.cq-touch .cq-tcard{flex-direction:column;align-items:stretch;justify-content:center;padding:0;border-width:1px !important}
#chain-queue.cq-touch .cq-opens{cursor:pointer}
#chain-queue .cq-line{display:flex !important;width:100% !important;align-items:center;gap:6px;min-height:44px;padding:0 8px;-webkit-user-select:none;user-select:none}
#chain-queue .cq-handle,#chain-queue .cq-nohandle{flex:0 0 44px;margin:0 -8px 0 -8px}
#chain-queue .cq-handle{height:44px;display:flex;align-items:center;justify-content:center;font-size:18px;color:var(--cq-muted);touch-action:none;cursor:grab;-webkit-user-select:none;user-select:none;-webkit-touch-callout:none}
#chain-queue .cq-line .cq-num{min-width:0}
#chain-queue .cq-line>.cq-who{flex:1 1 auto !important;min-width:0 !important;width:auto !important;max-width:none !important}
#chain-queue .cq-names{display:flex;flex-wrap:wrap;align-items:center;column-gap:4px;line-height:1.35}
#chain-queue .cq-names>span{max-width:100% !important;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#chain-queue .cq-names .cq-tgt a{padding:6px 0}
#chain-queue .cq-tchev{flex:0 0 12px;text-align:center;color:var(--cq-chev);transition:transform .15s}
#chain-queue .cq-opened .cq-tchev{transform:rotate(180deg)}
#chain-queue .cq-opened .cq-names>span{white-space:normal;overflow-wrap:anywhere}
#chain-queue .cq-tags{display:flex;flex-wrap:wrap;gap:4px;padding:0 8px 6px 8px}
#chain-queue .cq-tags .cq-badge{margin:0}
#chain-queue .cq-more{padding:0 8px 8px;cursor:default}
#chain-queue .cq-more select{margin:0 0 8px}
#chain-queue .cq-tbtns{display:grid;grid-auto-flow:column;grid-auto-columns:minmax(0,1fr);gap:6px}
#chain-queue.cq-touch .cq-tbtns button{margin:0;padding:4px 1px;min-height:52px;font-size:11px;line-height:1.2;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:2px}
#chain-queue .cq-tbtns .cq-ico{font-size:14px;line-height:1}
#chain-queue .cq-tbtns button:disabled{opacity:.35;cursor:default}
#chain-queue .cq-dragging .cq-card{transition:transform .15s}
#chain-queue .cq-dragging .cq-card.cq-dragged{transition:none;position:relative;z-index:5;box-shadow:0 4px 14px rgba(0,0,0,.6),0 0 0 2px var(--cq-gold);opacity:.95}
#chain-queue.cq-risk{animation:cq-risk .9s ease-in-out infinite}
@keyframes cq-risk{0%,100%{border-color:var(--cq-risk,#e03131);box-shadow:0 0 0 2px var(--cq-risk,#e03131);background:color-mix(in srgb,var(--cq-risk,#e03131) 28%,var(--cq-base))}50%{border-color:var(--cq-line);box-shadow:none;background:var(--cq-base)}}
`;

  const ERRORS = {
    no_key: "Chain Queue needs the API key you set in CAT. Set it in CAT first, then reload this page.",
    bad_key: "The key saved in CAT does not look valid. Check it in CAT, then reload.",
    torn_api: "Torn refused the key saved in CAT. Check it in CAT, then reload.",
    torn_api_down: "Torn's API did not answer. Retrying...",
    no_faction: "You are not in a faction, so there is no queue to join.",
    old_script: "This version of Chain Queue is too old and no longer works. Update the script, then reload this page.",
    daily_limit: () =>
      "Chain Queue's free server is used up for today. It comes back at " +
      clock(nextUtcMidnight()) +
      " (your time). Until then, hit by hand: watch the chain timer.",
  };

  // Cloudflare's free plan resets at 00:00 UTC.
  function nextUtcMidnight() {
    const d = new Date();
    return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1);
  }
  function clock(ms) {
    const d = new Date(ms);
    return String(d.getHours()).padStart(2, "0") + ":" + String(d.getMinutes()).padStart(2, "0");
  }

  // Page parts, as leaders read them in the warning.
  const HEALTH_NAMES = {
    chain: "the chain box",
    calls: "CAT's Call buttons",
    enemies: "the enemy list",
    members: "our member list",
    bonus: "CAT's bonus row",
    attacks: "Recent attacks",
  };

  // Where members get the script. Hardcoded (same as @downloadURL), never taken from the worker.
  const INSTALL_URL = "https://raw.githubusercontent.com/MareleCerb/torn-chain-queue/main/userscript/chain-queue.user.js";

  // Torn's light mode: the page has no "dark-mode" class.
  function lightMode() {
    return !!document.body && !document.body.classList.contains("dark-mode");
  }

  // Chain count and timer right now. Torn's own chain box when it is on the page (same second as Torn),
  // else the worker's last numbers, counted down here. standby: no chain running (count 0 or timer out).
  function liveChain(st) {
    const sel = config.selectors || {};
    let count = null;
    let timer = null;
    const page = sel.chainCount ? Readers.chain(document, sel) : null;
    if (page) {
      count = page.count;
      timer = page.timer;
    } else if (st && st.chain) {
      count = st.chain.count;
      timer = st.chain.timer == null ? null : Math.max(0, st.chain.timer - (Date.now() - stateAt) / 1000);
    }
    return { count, timer, standby: !count || timer == null || timer <= 0 };
  }

  // Alert times this member picked in Settings (seconds left on the chain timer).
  function beepAt() {
    const d = (config.timings && config.timings.flickerAt) != null ? config.timings.flickerAt : 70;
    return clampSec(store.get("beepAt", d), d);
  }
  function alarmAt() {
    const d = (config.timings && config.timings.alarmAt) != null ? config.timings.alarmAt : 30;
    return clampSec(store.get("alarmAt", d), d);
  }
  function clampSec(v, d) {
    const n = Number(v);
    return Number.isFinite(n) ? Math.min(300, Math.max(0, Math.round(n))) : d;
  }

  // Time estimate for the card at position i (0 = next hit).
  function etaFor(i, timer) {
    const tm = config.timings || {};
    const attack = tm.attackAt != null ? tm.attackAt : 60;
    const reset = tm.chainResetSeconds || 300;
    return Math.round(Math.max(0, timer - attack) + i * (reset - attack));
  }

  // A card's time estimate. Hold: from its place (k) and Torn's timer. Push (v0.9.8): the worker's
  // time for that hit, counting down here. 0 = the target is out: hit ASAP.
  function etaSpan(card, i, timer) {
    const st = lastState;
    if (st && st.style === "push" && st.mode === "war") {
      if (card.eta == null || liveChain(st).standby) return null;
      const left = card.eta - (Date.now() - stateAt) / 1000;
      return h("span", { class: "cq-eta", "data-push": card.eta }, left <= 0 ? "ASAP" : "~" + fmt(left));
    }
    if (timer == null) return null;
    const k = card.k != null ? card.k : i;
    return h("span", { class: "cq-eta", "data-k": k }, "~" + fmt(etaFor(k, timer)));
  }

  // "0.10.2" is newer than "0.9.0".
  function newer(a, b) {
    const pa = String(a).split(".").map(Number);
    const pb = String(b).split(".").map(Number);
    for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
      const x = pa[i] || 0;
      const y = pb[i] || 0;
      if (x !== y) return x > y;
    }
    return false;
  }

  // Settings footer: asks the worker which script version is the newest (one request).
  async function checkUpdates() {
    ui.updateMsg = { text: "Checking..." };
    ui.render();
    let latest = null;
    try {
      const r = await request("GET", "/config?v=" + Date.now());
      if (r.data && r.data.config) {
        onConfig(r.data.config);
        latest = r.data.config.latestScript || null;
      }
    } catch {
      latest = null;
    }
    if (!latest) ui.updateMsg = { text: "Could not check right now. Try again later." };
    else if (!newer(latest, VERSION)) ui.updateMsg = { text: "You have the latest version." };
    else if (isPDA) ui.updateMsg = { text: "Version " + latest + " is out. Update it in Torn PDA's userscript settings." };
    else ui.updateMsg = { text: "Version " + latest + " is out. ", link: true };
    ui.render();
  }

  const SLIDE_MS = 300;
  const GLOW_MS = 1200;

  const ui = {
    root: null,
    bodyEl: null, // these parts stay in the page between redraws
    cardsEl: null,
    copyEl: null,
    settingsEl: null,
    openCard: null, // phones: id of the card whose buttons are open
    drag: null, // phones: the drag in progress
    order: null, // card ids as last drawn
    moveSeen: null, // last "moved by hand" counter drawn
    slideEnd: 0,
    slideBack: false,
    glow: null,
    phase: "idle",
    info: null,
    showSettings: false,
    openSmall: false, // chain under 10: the panel starts closed, this opens it until the page reloads
    updateMsg: null,
    moves: [], // when the panel was put in its spot, last 5 s
    retry: null,

    // No endless loop: 5 moves per 5 s at most. Something else wants the spot: wait, then try again once.
    mayMove() {
      const now = Date.now();
      this.moves = this.moves.filter((t) => now - t < 5000);
      if (this.moves.length >= 5) {
        if (!this.retry) this.retry = setTimeout(() => { this.retry = null; tick(); }, 5000);
        return false;
      }
      this.moves.push(now);
      return true;
    },

    mount() {
      // Player list view: above the war list. Chain view: above Recent attacks.
      // Faction page with neither open: right under Torn's row of war and chain boxes.
      // Always shown, in war mode and in chain mode.
      const sel = config.selectors || {};
      const listAnchor = document.querySelector(sel.panelAnchor || ".faction-war");
      const chainAnchor = document.querySelector(sel.panelAnchorChain || ".chain-attacks-title");
      const anchor = listAnchor || chainAnchor;
      const under = anchor ? null : factionAnchor();
      if (!anchor && !under) {
        if (this.root && this.root.parentNode) this.root.remove();
        return false;
      }
      if (!this.root) {
        // An older copy of the script (before 0.9.3) already has its panel here: leave it alone.
        if (document.getElementById("chain-queue")) return false;
        if (!document.getElementById("chain-queue-css")) document.head.append(h("style", { id: "chain-queue-css" }, css));
        this.root = h("div", { id: "chain-queue" });
        this.root.addEventListener("focusout", () => setTimeout(() => this.pendingRender && this.render(), 0));
        this.render();
      }
      this.applyTheme();
      if (under) {
        if (under.nextElementSibling !== this.root && this.mayMove()) under.after(this.root);
      } else if (this.root.nextElementSibling !== anchor && this.mayMove()) anchor.parentNode.insertBefore(this.root, anchor);
      return true;
    },

    // Light or dark, as Torn is. Cards redraw with the matching colors when it changes.
    applyTheme() {
      if (!this.root) return;
      const light = lightMode();
      if (this.root.classList.contains("cq-light") !== light) {
        this.root.classList.toggle("cq-light", light);
        if (this.drawn) this.render();
      }
    },

    set(phase, info) {
      if (!awake) return; // paused: only wakeUp changes that
      this.phase = phase;
      this.info = info || null;
      this.render();
    },

    // Only a card being dragged holds the panel back. Text boxes and dropdowns never do:
    // they stay in place while the rest is redrawn around them.
    busy() {
      return !!this.dragging;
    },

    // Chain under 10 (or no chain): closed unless the member opened it. From 10: as the member left it.
    small() {
      if (this.phase !== "live" || consentNow() !== "accepted" || !lastState) return false;
      const c = liveChain(lastState);
      return c.count != null && c.count < 10;
    },
    isCollapsed() {
      return this.small() ? !this.openSmall : store.get("collapsed", false);
    },
    toggleCollapsed() {
      this.keepHeight = 0; // the member changed the size on purpose
      if (this.small()) this.openSmall = !this.openSmall;
      else store.set("collapsed", !store.get("collapsed", false));
      this.render();
    },

    render(force) {
      if (!this.root) return;
      if (!force && this.busy()) {
        this.pendingRender = true;
        return;
      }
      this.pendingRender = false;
      this.drawn = true;
      this.root.classList.toggle("cq-light", lightMode());
      this.root.classList.toggle("cq-touch", touchMode());
      const collapsed = this.isCollapsed();
      this.wasSmall = this.small();
      const st = this.phase === "live" ? lastState : null;
      this.drawnStandby = st ? liveChain(st).standby : null;
      const right = h("span", { class: "cq-headr" });
      const paused = this.phase === "paused" && consentNow() === "accepted";
      if (paused) right.append(h("span", { class: "cq-pausedtag" }, "Paused: keep this page in view"));
      else if (consentNow() === "accepted") right.append(...this.soundControls());
      const head = h(
        "div",
        { class: "cq-head", onclick: () => this.toggleCollapsed() },
        h("span", { class: "cq-chev" }, "▶"),
        h("span", { class: "cq-title" }, "Chain Queue"),
        st ? h("span", { class: "cq-count" }, (st.queued || 0) + " queued") : null,
        right
      );
      this.root.classList.toggle("cq-open", !collapsed);
      if (!this.bodyEl) this.bodyEl = h("div", { class: "cq-body" });
      const before = this.cardSpots();
      if (!collapsed) place(this.bodyEl, this.body());
      place(this.root, [head, collapsed ? null : this.bodyEl]);
      // Paused, then reconnecting: the panel keeps its last height. The queue is back: normal height.
      if (st && this.keepHeight) this.keepHeight = 0;
      this.root.style.minHeight = this.keepHeight ? this.keepHeight + "px" : "";
      this.root.style.boxSizing = this.keepHeight ? "border-box" : "";
      this.showMoves(st, collapsed, before);
      checkAlerts();
    },

    // ---------- reorder animation ----------
    // Where each card is on the screen now, from the top of the list.
    cardSpots() {
      const spots = new Map();
      if (!this.cardsEl || !this.cardsEl.isConnected) return spots;
      const top = this.cardsEl.getBoundingClientRect().top;
      for (const el of this.cardsEl.querySelectorAll(".cq-card[data-id]")) {
        spots.set(el.getAttribute("data-id"), el.getBoundingClientRect().top - top);
      }
      return spots;
    },
    forgetOrder() {
      this.order = null;
      this.moveSeen = null;
      this.slideEnd = 0;
      this.glow = null;
    },
    // The order changed: cards slide from their old place. A card moved by hand glows gold.
    // Nothing on the first draw or after a pause. A redraw in the middle goes on from where it was.
    showMoves(st, collapsed, before) {
      const now = Date.now();
      if (!st) return this.forgetOrder();
      const moved = st.lastMove || { id: null, n: 0 };
      if (this.moveSeen != null && moved.n !== this.moveSeen && moved.id) this.glow = { id: moved.id, at: now };
      this.moveSeen = moved.n;

      const order = st.slots.filter((c) => c.id).map((c) => c.id);
      const old = this.order;
      this.order = order;
      if (collapsed || !this.cardsEl) return;
      if (old) {
        const oldShared = old.filter((id) => order.includes(id));
        const shared = order.filter((id) => old.includes(id));
        if (oldShared.join() !== shared.join() || this.slideBack) this.slideEnd = now + SLIDE_MS;
      }
      this.slideBack = false;
      const left = this.slideEnd - now;
      const slide = left > 0 && !reducedMotion();
      const glowing = this.glow && now - this.glow.at < GLOW_MS;
      if (!slide && !glowing) return;
      const after = this.cardSpots();
      for (const el of this.cardsEl.querySelectorAll(".cq-card[data-id]")) {
        const id = el.getAttribute("data-id");
        for (const a of el.getAnimations()) if (a.id === "cq-slide" || a.id === "cq-glow") a.cancel();
        const dy = before.has(id) ? before.get(id) - after.get(id) : 0;
        if (slide && Math.abs(dy) >= 1) {
          const a = el.animate([{ transform: "translateY(" + dy + "px)" }, { transform: "none" }], { duration: left, easing: "ease-out" });
          a.id = "cq-slide";
        }
        if (glowing && id === this.glow.id) {
          const on = { outline: "2px solid #E8C96A", outlineOffset: "-2px", filter: "drop-shadow(0 0 6px #C9A84C)" };
          const off = { outline: "2px solid rgba(232,201,106,0)", outlineOffset: "-2px", filter: "drop-shadow(0 0 0 rgba(201,168,76,0))" };
          const a = el.animate(reducedMotion() ? [on, on] : [on, { ...on, offset: 0.6 }, off], { duration: GLOW_MS });
          a.id = "cq-glow";
          a.currentTime = now - this.glow.at;
        }
      }
    },

    // Sound on/off for this member only. Browsers keep sound locked until the first tap on the page.
    soundControls() {
      const on = soundOn();
      const out = [];
      if (on && !audio.ready()) {
        out.push(h("span", { class: "cq-hint", onclick: (e) => (e.stopPropagation(), audio.unlock()) }, "tap to enable sound"));
      }
      out.push(
        h(
          "button",
          {
            class: "cq-sound",
            title: on ? "Sound on: tap to mute" : "Sound off: tap to turn on",
            onclick: (e) => {
              e.stopPropagation();
              setSound(!on);
            },
          },
          on ? "🔊" : "🔇"
        )
      );
      return out;
    },

    // Bottom of Settings: version, update check, credit.
    footer() {
      const u = this.updateMsg;
      return h(
        "div",
        { class: "cq-foot" },
        h(
          "div",
          {},
          h("span", { class: "cq-ver" }, "Chain Queue Script v" + VERSION),
          h("button", { class: "cq-link cq-check", onclick: () => checkUpdates() }, "[Check for updates]")
        ),
        u
          ? h(
              "div",
              { class: "cq-upd" },
              u.text,
              u.link ? h("a", { href: INSTALL_URL, target: "_blank", rel: "noopener" }, "Install the update") : null
            )
          : null,
        h("div", { class: "cq-terms" }, "Works only while this page is in view. Not checked or approved by Torn staff. Use it at your own risk."),
        h(
          "div",
          {},
          "built by ",
          h("a", { href: "https://www.torn.com/profiles.php?XID=4514625", target: "_blank", rel: "noopener" }, "Hashul [4514625]"),
          " @ ",
          h("a", { href: "https://www.thegreatstag.com/", target: "_blank", rel: "noopener" }, "The Great Stag")
        )
      );
    },

    body() {
      const consent = consentNow();
      if (consent !== "accepted") return consent === "declined" ? this.off() : this.consent();
      switch (this.phase) {
        case "error": {
          const code = this.info && this.info.code;
          const known = ERRORS[code];
          const msg = (typeof known === "function" ? known() : known) || "Something went wrong (" + (code || "unknown") + "). Retrying...";
          return [h("div", { class: "cq-err" }, msg)];
        }
        case "paused":
          return [
            h(
              "div",
              { class: "cq-notice" },
              h("b", {}, "Paused: keep this page in view."),
              " Chain Queue is off while you look at something else. It reads nothing, sends nothing and plays no sound. Click this page to start it again."
            ),
          ];
        case "live":
          return this.live();
        default:
          return [h("div", { class: "cq-muted" }, "Connecting...")];
      }
    },

    consent() {
      const rows = [
        [
          "Data storage",
          [
            "Persistent. Names a leader gives Full control or Chain watcher: kept until a leader removes them.",
            "Queue, hits, CAT calls and enemy statuses: deleted after 12 h with no chain activity.",
            "Your name, player ID and position: kept 24 h after each login, then deleted the next time your faction uses Chain Queue.",
            "On your own device: your settings, your 24 h login and the names of your faction members.",
          ],
        ],
        [
          "Data sharing",
          [
            "Faction: what your page shows about the chain and the war goes to the faction members who use Chain Queue.",
            "Full control and Chain watchers see who has the panel open right now. Full control also sees who used it in the last 24 h.",
            "The server is run by Hashul [4514625], on Cloudflare.",
          ],
        ],
        ["Purpose of use", "Competitive advantage: chain coordination for faction chains and wars"],
        ["Key storage and sharing", "Not stored, not shared. Sent to the Chain Queue server once a day, for one Torn API call (name, faction, position), then dropped"],
        ["Key access level", "Public (user: profile)"],
        [
          "Outside services",
          [
            "torn-chain-queue.marelecerb.workers.dev, on Cloudflare: the Chain Queue server.",
            "Live link: a stream on PC, long-polling on Torn PDA. Only while this page is in view.",
          ],
        ],
      ];
      const again = store.get("consent", null) === "accepted";
      return [
        again ? h("div", { class: "cq-notice" }, h("b", {}, "The terms changed."), " Please read them again. Chain Queue is off until you do.") : null,
        h(
          "div",
          { class: "cq-notice" },
          h("b", {}, "Keep this page in view."),
          " Torn only allows scripts on a page you are looking at. Switch to another tab, window or app and Chain Queue turns off: it reads nothing, sends nothing and plays no sound.",
          h("br", {}),
          h("b", {}, "A background tab will NOT warn you about the chain.")
        ),
        h(
          "div",
          { class: "cq-notice" },
          h("b", {}, "Use it at your own risk."),
          " Chain Queue is made by a player. Torn staff has not checked or approved it. Torn can ban players for breaking its script rules."
        ),
        h("div", {}, "Chain Queue will reuse your CAT API key to check your faction and position. Never stored."),
        h("table", {}, rows.map(([a, b]) => h("tr", {}, h("td", {}, a), h("td", {}, [].concat(b).map((x) => h("div", {}, x)))))),
        h("button", { class: "cq-main", onclick: () => accept() }, "Accept"),
        h("button", { onclick: () => decline() }, "Not now"),
      ];
    },

    off() {
      return [
        h("span", { class: "cq-muted" }, "Chain Queue is off. "),
        h("button", { onclick: () => (store.del("consent"), this.render()) }, "Turn on"),
      ];
    },

    // ---------- the queue panel ----------
    live() {
      const st = lastState;
      const s = store.get("session", {});
      const you = (st && st.you) || {};
      const admin = you.role === "leader" || you.role === "watcher";
      const out = [];
      if (st) {
        // Who's on and Settings: one toggle row, each part on or off. Who's on comes first.
        const online = Array.isArray(st.online);
        out.push(this.toggles(st, online, you));
        if (online && store.get("showOnline", true)) out.push(this.whosOn(st.online, st.users));
        if (this.showSettings) out.push(this.settingsPanel(st));
        else {
          this.userEl = null;
          this.adminEl = null;
          this.settingsEl = null;
        }
        if (st.health && st.health.length) out.push(this.healthWarning(st.health));
        out.push(this.chainBar(st, admin));
        out.push(this.cards(st, you, admin));
        // Copy queue is the last button of the queue section (v0.9.5).
        out.push(this.copyBar(st));
      }
      if (this.flashMsg) out.push(h("div", { class: "cq-flash" }, this.flashMsg));
      // Connection and reader details: not shown to players, kept in the page for checks and tests.
      out.push(
        h(
          "div",
          { id: "cq-debug", hidden: "" },
          "Connected as " + (you.name || s.name || "?") + " (" + (ROLE_NAMES[you.role] || "Member") + "). ",
          "Mode: " + (workerMode() || "?") + ". ",
          (st ? st.queued : 0) + " in queue. Link: " + (link.mode === "stream" ? "live stream" : "long-poll") + ". v" + VERSION + ". ",
          h("span", { id: "cq-reading" }, readingLine())
        )
      );
      return out;
    },

    // One row, like CAT's kill feed switches: Who's on (Full control and Chain watchers) and Settings (everyone).
    // Clear queue sits at the end of the row (v0.9.8), Full control only.
    toggles(st, online, you) {
      const seg = h("div", { class: "cq-seg" });
      if (online) {
        const on = store.get("showOnline", true);
        seg.append(
          h(
            "span",
            { class: on ? "cq-seg-online cq-on" : "cq-seg-online", role: "button", onclick: () => (store.set("showOnline", !on), this.render()) },
            "Who's on ",
            h("span", { class: "cq-n" }, String(st.online.length))
          )
        );
      }
      seg.append(
        h(
          "span",
          {
            class: this.showSettings ? "cq-settings-btn cq-on" : "cq-settings-btn",
            role: "button",
            onclick: () => {
              this.showSettings = !this.showSettings;
              this.render();
            },
          },
          "Settings"
        )
      );
      let clear = null;
      if (you && you.role === "leader") {
        clear = twoTap("Clear queue", "Clear all cards?", () => act({ type: "admin", action: "clear" }));
        clear.classList.add("cq-clear");
        clear.setAttribute("aria-label", "Clear queue: removes every card. Calls still up in CAT come back right away.");
      }
      return h("div", { class: "cq-toggles" }, seg, clear);
    },

    // Chain count, live timer and next bonus. No chain running: the queue waits, no timer.
    chainBar(st, admin) {
      const c = st.chain || {};
      const lc = liveChain(st);
      const count = lc.count != null ? lc.count : c.count;
      const bits = [h("span", {}, "Chain ", h("b", {}, count != null ? String(count) : "?"))];
      if (lc.standby) {
        bits.push(h("span", { class: "cq-muted cq-standby" }, "No chain running. Spots are kept for the next chain."));
      } else {
        bits.push(h("span", {}, h("span", { class: "cq-timer" }, fmt(lc.timer)), " left"));
        if (c.nextBonus && st.mode === "chain") {
          bits.push(h("span", { class: "cq-muted" }, "Next bonus " + c.nextBonus));
        } else if (c.nextBonus) {
          bits.push(
            h("span", { class: "cq-muted" }, "Next bonus " + c.nextBonus + ": " + (c.claimer ? "claimed by " + c.claimer : "unclaimed"))
          );
        }
      }
      // War only: Push (hit as soon as the target is out) or Hold (hit at 1:00), v0.9.8.
      // Everyone sees which one is on. Full control and Chain watchers switch it.
      if (st.mode === "war" && st.style) bits.push(this.styleSwitch(st.style, admin));
      return h("div", { class: "cq-bar" }, bits);
    },

    styleSwitch(style, admin) {
      const names = { push: "Push (ATK ASAP)", hold: "Hold (ATK 1:00)" };
      if (!admin) return h("span", { class: "cq-style" }, h("span", { class: "cq-style-now" }, names[style] || style));
      const opt = (key) =>
        h(
          "span",
          {
            class: "cq-style-" + key + (style === key ? " cq-on" : ""),
            role: "button",
            onclick: () => {
              if (style !== key) act({ type: "style", style: key });
            },
          },
          names[key]
        );
      return h("span", { class: "cq-style" }, h("span", { class: "cq-seg" }, opt("push"), opt("hold")));
    },

    cards(st, you, admin) {
      const list = [];
      const regular = st.slots.filter((c) => c.id && !c.pinned);
      const lc = liveChain(st);
      // Hold: estimates follow Torn's timer, one place every 4 min. Push: each card has its own time (etaSpan).
      const eta = st.style === "push" ? null : !st.full && !lc.standby ? lc.timer : null;
      const touch = touchMode();
      const canOpen = (c) => !!c.id && (admin || (!!c.owner && c.owner === you.name));
      if (this.openCard && !st.slots.some((c) => c.id === this.openCard && canOpen(c))) this.openCard = null;
      // Full control and Chain watchers: "Add player to queue by name" sits in the first open slot,
      // or in the + Take a spot card when no slot is open (v0.9.7).
      const host = admin ? st.slots.findIndex((c) => !c.id || c.outsideCard) : -1;
      const kept = this.keptAddHost();
      const keep = kept && kept.plus === host < 0 ? kept.el : null;
      st.slots.forEach((card, i) => {
        if (i === host && keep) return list.push(keep);
        const el = touch
          ? this.touchCard(card, i, you, admin, regular, eta, st.mode === "chain")
          : this.card(card, i, you, admin, regular, eta, st.mode === "chain");
        if (i === host) el.append(h("div", { class: "cq-addhost" }, this.addWidget()));
        list.push(this.holdDropdown(el));
      });
      if (st.full) {
        list.push(
          h(
            "div",
            { class: "cq-card cq-full", style: styleCss(["queueFull"]) },
            "Queue full. No time estimates past 10: watch the timer. You can still take a spot."
          )
        );
      }
      // + slot: always there, nobody is ever blocked. Outside a war every hit is a plain hit.
      // Full control and Chain watchers also get "Outside hit needed" next to it (v0.9.7).
      if (host < 0 && admin && keep) list.push(keep);
      else {
        const plus = h(
          "div",
          { class: "cq-card cq-plus", style: styleCss(["plus"]), onclick: () => act({ type: "join" }) },
          h("div", { class: "cq-plus-label" }, st.mode === "chain" ? "+ Take a spot" : "+ Take a spot (Outside target)")
        );
        if (admin && host < 0) plus.append(h("div", { class: "cq-addhost" }, this.addWidget()));
        const outside = admin
          ? h(
              "div",
              {
                class: "cq-card cq-outneed",
                style: styleCss(["plus"]),
                onclick: () => act({ type: "admin", action: "outsideNeeded" }),
              },
              // Chain mode has no "Outside" wording (every hit is a plain hit).
              st.mode === "chain" ? "Hit needed" : "Outside hit needed"
            )
          : null;
        list.push(outside ? h("div", { class: "cq-plus-row" }, plus, outside) : plus);
      }
      if (!this.cardsEl) this.cardsEl = h("div", { class: "cq-cards" });
      place(this.cardsEl, list);
      return this.cardsEl;
    },

    // Someone is picking in this card's dropdown: keep it, refresh the rest of the card.
    // The dropdown itself is redrawn when they are done.
    holdDropdown(el) {
      const sel = document.activeElement;
      const id = el.getAttribute("data-id");
      if (!id || !sel || sel.tagName !== "SELECT" || !this.cardsEl || !this.cardsEl.contains(sel)) return el;
      const old = sel.closest(".cq-card");
      const fresh = el.querySelector("select");
      if (!old || old.getAttribute("data-id") !== id || !fresh) return el;
      graft(old, el, sel, fresh);
      this.pendingRender = true;
      return old;
    },

    card(card, i, you, admin, regular, timer, chainMode) {
      const f = new Set(card.flags || []);
      const mine = !!card.owner && card.owner === you.name;
      const order = ["normal", "empty", "bonus", "targetBusy", "taken", "lost", "afk", "outsideNeeded"];
      const el = h("div", { class: card.count > 1 ? "cq-card cq-group" : "cq-card", "data-i": i, style: styleCss(order.filter((k) => k === "normal" || f.has(k))) });
      if (card.id) el.setAttribute("data-id", card.id);
      el.append(h("div", { class: "cq-num" }, "#" + card.n));

      const { main, badges } = this.cardText(card, f, mine, chainMode);
      el.append(h("div", { class: "cq-who" }, main, badges));

      const etaEl = etaSpan(card, i, timer);
      if (etaEl) el.append(etaEl);

      const acts = h("div", { class: "cq-acts" });
      if (card.id) {
        const ri = regular.findIndex((c) => c.id === card.id);
        if (admin) {
          // Chain mode: every target is Outside, so there is nothing to pick.
          if (!chainMode && !card.outsideCard) acts.append(this.targetPicker(card));
          if (ri > 0) acts.append(h("button", { title: "Move up", onclick: () => moveCard(card.id, -1) }, "▲"));
          if (ri >= 0 && ri < regular.length - 1) acts.append(h("button", { title: "Move down", onclick: () => moveCard(card.id, 1) }, "▼"));
        } else if (mine && !chainMode && card.target !== "outside") {
          acts.append(h("button", { onclick: () => act({ type: "setTarget", slotId: card.id, target: "outside" }) }, "Outside"));
        }
        if (admin || mine) acts.append(twoTap("✕", "Remove?", () => act({ type: "leave", slotId: card.id })));
        // Drag to reorder (PC). Phones have a handle instead (touchCard).
        if (admin && ri >= 0) {
          el.setAttribute("draggable", "true");
          el.addEventListener("dragstart", (e) => {
            this.dragging = card.id;
            e.dataTransfer.effectAllowed = "move";
            e.dataTransfer.setData("text/plain", card.id);
          });
          el.addEventListener("dragend", () => {
            this.dragging = null;
            if (this.pendingRender) this.render();
          });
          el.addEventListener("dragover", (e) => {
            if (!this.dragging || this.dragging === card.id) return;
            e.preventDefault();
            el.classList.add("cq-over");
          });
          el.addEventListener("dragleave", () => el.classList.remove("cq-over"));
          el.addEventListener("drop", (e) => {
            e.preventDefault();
            el.classList.remove("cq-over");
            const id = this.dragging;
            this.dragging = null;
            const to = movable().indexOf(card.id);
            if (id && id !== card.id && to >= 0) reorder(id, to);
          });
        }
      }
      el.append(acts);
      return el;
    },

    // What a card says: player and target, then the tags.
    cardText(card, f, mine, chainMode) {
      const needed = chainMode ? "Hit needed" : "Outside hit needed";
      const main = [];
      const badges = [];
      if (card.count > 1) {
        // Three or more open slots in a row: one card (v0.9.8).
        const range = card.count + " open slots, #" + card.n + " to #" + card.nEnd;
        if (f.has("outsideNeeded")) main.push(h("b", {}, needed + ": anyone can take it"), h("span", { class: "cq-tgt" }, " (" + range + ")"));
        else main.push(document.createTextNode(range));
      } else if (!card.id || card.outsideCard) {
        main.push(f.has("outsideNeeded") ? h("b", {}, needed + ": anyone can take it") : document.createTextNode("Open slot"));
      } else {
        main.push(h("span", { class: mine ? "cq-owner cq-mine" : "cq-owner" }, card.owner + (mine ? " (you)" : "")));
        let target = null;
        if (card.target === "outside") target = chainMode ? null : "Outside";
        else if (card.target && card.target.name) {
          target = h(
            "a",
            { href: "https://www.torn.com/profiles.php?XID=" + card.target.id, target: "_blank", rel: "noopener" },
            card.target.name
          );
        } else target = "no target";
        if (target) main.push(h("span", { class: "cq-tgt" }, " on ", target));
        if (f.has("outsideNeeded")) badges.push(badge(needed, true));
      }
      if (f.has("bonus")) badges.push(badge("Bonus", true));
      if (f.has("targetBusy")) badges.push(busyBadge(card));
      if (f.has("grace")) badges.push(badge("re-call within " + Math.ceil((card.graceMs || 0) / 1000) + " s"));
      if (f.has("taken")) badges.push(badge("taken by " + card.takenBy));
      if (f.has("lost")) badges.push(badge("Lost vs " + card.lostVs));
      if (f.has("afk")) badges.push(badge(styleBadge("afk") || "AFK"));
      return { main, badges };
    },

    // ---------- phones ----------
    // A card on a phone: one line. Tap it to open its buttons, always in the same place.
    touchCard(card, i, you, admin, regular, timer, chainMode) {
      const f = new Set(card.flags || []);
      const mine = !!card.owner && card.owner === you.name;
      const order = ["normal", "empty", "bonus", "targetBusy", "taken", "lost", "afk", "outsideNeeded"];
      const opens = !!card.id && (admin || mine);
      const open = opens && this.openCard === card.id;
      const ri = card.id ? regular.findIndex((c) => c.id === card.id) : -1;
      const el = h("div", {
        class: "cq-card cq-tcard" + (card.count > 1 ? " cq-group" : "") + (opens ? " cq-opens" : "") + (open ? " cq-opened" : ""),
        "data-i": i,
        style: styleCss(order.filter((k) => k === "normal" || f.has(k))),
      });
      if (card.id) el.setAttribute("data-id", card.id);
      if (ri >= 0) el.setAttribute("data-movable", "");

      const { main, badges } = this.cardText(card, f, mine, chainMode);
      const line = h("div", { class: "cq-line" });
      if (admin) line.append(ri >= 0 ? this.handle(card.id) : h("span", { class: "cq-nohandle" }));
      line.append(h("div", { class: "cq-num" }, "#" + card.n), h("div", { class: card.id && !card.outsideCard ? "cq-who cq-names" : "cq-who" }, main));
      const etaEl = etaSpan(card, i, timer);
      if (etaEl) line.append(etaEl);
      line.append(h("span", { class: "cq-tchev" }, opens ? "▾" : ""));
      el.append(line);
      if (badges.length) el.append(h("div", { class: "cq-tags" }, badges));

      if (opens) {
        el.addEventListener("click", (e) => {
          if (e.target.closest("a,button,select,.cq-handle,.cq-more")) return;
          this.openCard = this.openCard === card.id ? null : card.id;
          this.render();
        });
      }
      if (!open) return el;

      // Off buttons stay visible, so nothing shifts.
      const btn = (icon, label, on, action) => {
        const b = h("button", { onclick: action }, h("span", { class: "cq-ico" }, icon), label);
        b.disabled = !on;
        return b;
      };
      const more = h("div", { class: "cq-more" });
      const row = h("div", { class: "cq-tbtns" });
      if (admin) {
        if (!chainMode && !card.outsideCard) more.append(this.targetPicker(card));
        row.append(
          btn("▲", "Move up", ri > 0, () => moveCard(card.id, -1)),
          btn("▼", "Move down", ri >= 0 && ri < regular.length - 1, () => moveCard(card.id, 1)),
          btn("⤒", "Move to top", ri > 0, () => moveCard(card.id, -Infinity))
        );
      } else if (!chainMode) {
        row.append(btn("◎", "Outside", card.target !== "outside", () => act({ type: "setTarget", slotId: card.id, target: "outside" })));
      }
      row.append(twoTap("Remove", "Remove?", () => act({ type: "leave", slotId: card.id }), "✕"));
      more.append(row);
      el.append(more);
      return el;
    },

    handle(id) {
      const el = h("span", { class: "cq-handle", role: "button", "aria-label": "Drag to move" }, "⠿");
      el.addEventListener("pointerdown", (e) => this.startDrag(e, id));
      el.addEventListener("contextmenu", (e) => e.preventDefault());
      return el;
    },

    // Press the handle and drag the card. The other cards make room, the page scrolls near the edges.
    startDrag(e, id) {
      if (this.dragging || !e.isPrimary || e.button !== 0 || !alive()) return;
      const el = e.target.closest(".cq-card");
      if (!el || !this.cardsEl || !this.cardsEl.contains(el)) return;
      e.preventDefault();
      const gap = 5;
      const cards = [...this.cardsEl.querySelectorAll(".cq-card[data-id]")].map((c) => {
        const r = c.getBoundingClientRect();
        return { el: c, id: c.getAttribute("data-id"), movable: c.hasAttribute("data-movable"), mid: r.top + r.height / 2 + window.scrollY, h: r.height };
      });
      const from = cards.findIndex((c) => c.id === id);
      const d = { id, el, cards, from, at: from, pointer: e.pointerId, y: e.clientY, startY: e.clientY + window.scrollY, raf: 0 };
      this.dragging = id;
      this.drag = d;
      el.classList.add("cq-dragged");
      this.cardsEl.classList.add("cq-dragging");

      const move = () => {
        const dy = d.y + window.scrollY - d.startY;
        el.style.transform = "translateY(" + dy + "px)";
        const me = cards[from];
        const finger = d.y + window.scrollY;
        let at = 0;
        cards.forEach((c, k) => {
          if (k !== from && c.mid < finger) at++;
        });
        d.at = at;
        cards.forEach((c, k) => {
          if (k === from) return;
          const shift = k > from && k <= at ? -(me.h + gap) : k < from && k >= at ? me.h + gap : 0;
          c.el.style.transform = shift ? "translateY(" + shift + "px)" : "";
        });
      };
      const onMove = (ev) => {
        if (ev.pointerId !== d.pointer) return;
        if (!alive()) return;
        d.y = ev.clientY;
        move();
      };
      const onUp = (ev) => {
        if (ev.pointerId !== d.pointer) return;
        if (!alive()) return; // the page is not in view: the drag was just cancelled
        this.drop();
      };
      const onCancel = (ev) => {
        if (ev.pointerId !== d.pointer) return;
        this.cancelDrag();
        this.render();
      };
      document.addEventListener("pointermove", onMove);
      document.addEventListener("pointerup", onUp);
      document.addEventListener("pointercancel", onCancel);
      d.stop = () => {
        document.removeEventListener("pointermove", onMove);
        document.removeEventListener("pointerup", onUp);
        document.removeEventListener("pointercancel", onCancel);
        cancelAnimationFrame(d.raf);
      };
      // Near the top or bottom of the screen: scroll, as long as there is more queue that way.
      const edge = () => {
        if (this.drag !== d || !alive()) return;
        const box = this.cardsEl.getBoundingClientRect();
        let step = 0;
        if (d.y < 80 && box.top < 80) step = -Math.ceil((80 - d.y) / 8);
        else if (d.y > window.innerHeight - 80 && box.bottom > window.innerHeight - 40) step = Math.ceil((d.y - window.innerHeight + 80) / 8);
        if (step) {
          window.scrollBy({ top: step, left: 0, behavior: "instant" });
          move();
        }
        d.raf = requestAnimationFrame(edge);
      };
      d.raf = requestAnimationFrame(edge);
    },

    // The finger is up: send the move once. The card waits there for the answer.
    async drop() {
      const d = this.drag;
      if (!d) return;
      d.stop();
      this.drag = null;
      const ids = movable();
      let to = -1;
      if (d.at !== d.from && ids.includes(d.id)) {
        // The queue may have changed during the drag: aim for the card that should come right after.
        const others = d.cards.filter((c) => c.id !== d.id);
        const rest = ids.filter((x) => x !== d.id);
        const next = others.slice(d.at).find((c) => rest.includes(c.id));
        to = next ? rest.indexOf(next.id) : rest.length;
        if (to === ids.indexOf(d.id)) to = -1;
      }
      if (to >= 0) {
        const r = await reorder(d.id, to);
        const end = Date.now() + 2000;
        while (r && r.ok && this.dragging === d.id && lastState && lastState.version < r.version && Date.now() < end) {
          await new Promise((ok) => setTimeout(ok, 40));
          if (!alive()) return;
        }
      }
      if (this.dragging !== d.id || this.drag) return; // the member left the page meanwhile
      this.endDrag();
      this.render();
    },
    // Stop the drag without moving anything.
    cancelDrag() {
      if (!this.drag) return;
      this.drag.stop();
      this.drag = null;
      this.endDrag();
    },
    endDrag() {
      this.dragging = null;
      this.slideBack = true; // cards slide from where the drag left them
      if (this.cardsEl) this.cardsEl.classList.remove("cq-dragging");
    },

    // Leader and Chain watchers: any card's target, from the enemy list or Outside.
    targetPicker(card) {
      const st = lastState || {};
      const sel = h("select", { title: "Target" });
      const cur = card.target === "outside" ? "outside" : card.target && card.target.id ? String(card.target.id) : "";
      if (!cur) sel.append(h("option", { value: "" }, "no target"));
      sel.append(h("option", { value: "outside" }, "Outside"));
      const enemies = st.enemies || [];
      if (card.target && card.target.id && !enemies.some((e) => e.id === card.target.id)) {
        sel.append(h("option", { value: String(card.target.id) }, card.target.name));
      }
      for (const e of enemies) sel.append(h("option", { value: String(e.id) }, e.name + (e.ok ? "" : " (" + e.status + ")")));
      sel.value = cur;
      sel.addEventListener("change", () => {
        const v = sel.value;
        if (!v) return;
        let target = "outside";
        if (v !== "outside") {
          const e = enemies.find((x) => String(x.id) === v) || (card.target && String(card.target.id) === v ? card.target : null);
          if (!e) return;
          target = { id: Number(e.id), name: e.name };
        }
        sel.blur();
        act({ type: "setTarget", slotId: card.id, target });
      });
      return sel;
    },

    // Copy the queue as one line, to paste in faction chat by hand. Chain Queue never writes in the chat.
    copyBar(st) {
      if (!this.copyEl) this.copyEl = h("div", { class: "cq-copy" });
      // The line to copy by hand stays in place while it is shown: a redraw must not unselect it.
      if (this.copyLine == null) this.copyInput = null;
      else if (!this.copyInput || this.copyInput.value !== this.copyLine) this.copyInput = copyBox(this.copyLine);
      place(this.copyEl, [
        h("button", { class: "cq-copy-btn", title: "Copy the queue to paste in faction chat", onclick: () => copyQueue(st) }, "📋 Copy queue"),
        this.copyInput,
      ]);
      return this.copyEl;
    },

    // Full control and Chain watchers: who has the panel open right now.
    // Full control also sees everyone who used Chain Queue in the last 24 h.
    whosOn(names, users) {
      const me = ((lastState && lastState.you) || {}).name;
      const box = h(
        "div",
        { class: "cq-sec cq-online" },
        h("div", { class: "cq-sec-title" }, "Who's on (" + names.length + ")"),
        names.length
          ? h("div", { class: "cq-online-list" }, names.map((n) => h("span", { class: n === me ? "cq-chip cq-mine" : "cq-chip" }, n)))
          : h("div", { class: "cq-muted" }, "Nobody has the panel open.")
      );
      if (Array.isArray(users)) {
        box.append(
          h("div", { class: "cq-sec-title cq-gap" }, "Used in the last 24 h (" + users.length + ")"),
          users.length
            ? h(
                "div",
                { class: "cq-online-list cq-users" },
                users.map((u) => h("span", { class: "cq-chip", title: "Logged in " + ago(u.ago) }, u.name, h("i", {}, ago(u.ago))))
              )
            : h("div", { class: "cq-muted" }, "Nobody yet.")
        );
      }
      return box;
    },

    // Leader and Chain watchers: add a player, clear the queue.
    // Built once: a live update must not wipe a name someone is typing.
    // "Add player to queue by name" (v0.9.7). The box stays hidden until the button is tapped.
    // Built once: a redraw moves it to the right card and keeps what is typed.
    addWidget() {
      if (!this.addEl) {
        const listId = "cq-member-list";
        const input = h("input", { type: "text", class: "cq-add-input", placeholder: "Player name", list: listId });
        const show = (open) => {
          this.addOpen = open;
          if (!open) input.value = "";
          this.drawAdd();
          if (open) input.focus();
        };
        const add = () => {
          const owner = input.value.trim();
          if (!owner) return input.focus();
          act({ type: "admin", action: "add", owner });
          input.blur();
          show(false);
        };
        input.addEventListener("keydown", (e) => {
          if (e.key === "Enter") add();
          if (e.key === "Escape") show(false);
        });
        this.addParts = {
          list: h("datalist", { id: listId }),
          open: h("button", { class: "cq-add-open", onclick: () => show(true) }, "Add player to queue by name"),
          input,
          row: h(
            "div",
            { class: "cq-add-row" },
            h("button", { class: "cq-add-go", onclick: add }, "Add"),
            h("button", { class: "cq-add-cancel", onclick: () => show(false) }, "Cancel")
          ),
        };
        this.addEl = h("div", { class: "cq-addname" });
        // Taps inside stay inside: they must not open the card or take a spot.
        this.addEl.addEventListener("click", (e) => e.stopPropagation());
        this.namesKey = null;
      }
      const known = new Set(store.get("members", []));
      const st = lastState || {};
      if (st.settings) for (const n of st.settings.names) known.add(n);
      const options = [...known].sort();
      const key = options.join();
      if (key !== this.namesKey) {
        this.namesKey = key;
        this.addParts.list.replaceChildren(...options.map((n) => h("option", { value: n })));
      }
      this.drawAdd();
      return this.addEl;
    },
    drawAdd() {
      const p = this.addParts;
      place(this.addEl, this.addOpen ? [p.list, p.input, p.row] : [p.list, p.open]);
    },
    // Someone is typing a name: keep the card that holds the box as it is (moving it would close
    // the phone keyboard). The panel redraws when they are done.
    keptAddHost() {
      const a = document.activeElement;
      if (!this.addEl || !a || !this.addEl.contains(a)) return null;
      const old = this.addEl.closest(".cq-card");
      if (!old || !this.cardsEl || !this.cardsEl.contains(old)) return null;
      this.pendingRender = true;
      const plus = old.classList.contains("cq-plus");
      return { plus, el: plus && old.parentNode.classList.contains("cq-plus-row") ? old.parentNode : old };
    },

    // Settings for everyone. Full control also gets the admin part (powers, mode, server usage).
    // The parts with inputs are built once while Settings is open: live updates must not wipe them.
    settingsPanel(st) {
      if (!this.userEl) this.userEl = this.userSettings();
      if (!this.settingsEl) this.settingsEl = h("div", { class: "cq-sec cq-settings" });
      const parts = [this.userEl];
      if (st.settings) {
        if (!this.adminEl) this.adminEl = this.adminSettings(st.settings);
        parts.push(this.adminEl, this.modeLine());
        if (st.usage) parts.push(this.usage(st.usage, st.asOf));
      }
      parts.push(this.footer());
      place(this.settingsEl, parts);
      return this.settingsEl;
    },

    // Sound on/off, alert times, sound test. Saved on this device only.
    userSettings() {
      const status = h("div", { class: "cq-muted cq-test-status" });
      const sound = h("input", { type: "checkbox", class: "cq-sound-box" });
      sound.checked = soundOn();
      sound.addEventListener("change", () => {
        const on = sound.checked;
        sound.blur();
        setSound(on, true);
      });
      const slider = (key, label, get, hint) => {
        const input = h("input", { type: "range", min: "0", max: "300", step: "1", class: "cq-range-" + key });
        input.value = String(get());
        const val = h("b", {}, fmt(get()));
        input.addEventListener("input", () => (val.textContent = fmt(Number(input.value))));
        input.addEventListener("change", () => {
          store.set(key, clampSec(input.value, get()));
          input.blur();
          this.render();
        });
        return h("div", {}, h("div", { class: "cq-range" }, h("span", {}, label), input, val), h("div", { class: "cq-muted" }, hint));
      };
      // Plays even when muted: it is a test.
      const test = (name) => () => {
        audio.unlock();
        const go = () => audio.play(SOUNDS[name]) || (status.textContent = "Sound is blocked by the browser. Tap the page and try again.");
        if (audio.ready()) go();
        else setTimeout(go, 150); // the browser needs a moment to turn sound on
      };
      return h(
        "div",
        { class: "cq-user-settings" },
        h("div", { class: "cq-sec-title" }, "Your settings"),
        h(
          "div",
          { class: "cq-opt" },
          h("label", {}, sound, h("span", { class: "cq-opt-name", style: "margin:0" }, "Activate sound")),
          slider("beepAt", "Beep starts at", beepAt, "Your turn: the card flickers and you hear a beep every 10 s until the hit."),
          slider("alarmAt", "Alarm at", alarmAt, "No hit yet: the panel flashes red and you hear one alarm.")
        ),
        h(
          "div",
          { class: "cq-opt" },
          h("span", { class: "cq-opt-name" }, "Sound test"),
          h("div", { class: "cq-muted" }, "Plays on this device only, even when muted."),
          h("button", { class: "cq-test-beep", onclick: test("ready") }, "Test beep"),
          h("button", { class: "cq-test-alarm", onclick: test("risk") }, "Test alarm"),
          status
        )
      );
    },

    // Full control: who gets which powers.
    adminSettings(set) {
      const names = h("textarea", { class: "cq-names", placeholder: "Player names, separated by a comma" });
      names.value = set.grants.names.join(", ");
      const leaders = h("textarea", { class: "cq-leaders", placeholder: "Player names, separated by a comma" });
      leaders.value = (set.grants.leaders || []).join(", ");
      const split = (el) => el.value.split(",").map((x) => x.trim()).filter(Boolean);
      const status = h("div", { class: "cq-muted" });
      const save = async () => {
        status.textContent = "Saving...";
        const r = await send({
          type: "settings",
          // Chain watchers are given by name only (position groups are no longer used).
          grants: { positions: [], names: split(names), leaders: split(leaders) },
        });
        status.textContent = r.ok ? "Saved." : "Not saved (" + r.error + ").";
      };
      return h(
        "div",
        { class: "cq-admin-settings" },
        h("div", { class: "cq-sec-title cq-gap" }, "Admin settings"),
        h(
          "div",
          { class: "cq-opt" },
          h("span", { class: "cq-opt-name" }, "Full control"),
          h(
            "div",
            { class: "cq-muted" },
            "Gives specific users control over the chain queue, allowing them to add/remove and reorder. Add them by name, separated by a comma"
          ),
          leaders
        ),
        h(
          "div",
          { class: "cq-opt" },
          h("span", { class: "cq-opt-name" }, "Chain watchers"),
          h(
            "div",
            { class: "cq-muted" },
            "Same queue control (add/remove, reorder, change targets), without access to admin Settings. Add them by name, separated by a comma"
          ),
          names
        ),
        h("button", { class: "cq-main", onclick: save }, "Save"),
        status
      );
    },

    // Full control: which rules are on. Auto (detected by the worker), or forced to War or Peace (v0.9.5, Peace was "Chain" before v0.9.8).
    // A forced mode stays until someone picks Auto.
    modeLine() {
      const war = workerMode() === "war";
      const forced = lastState && lastState.forced;
      const pick = forced || "auto";
      const opt = (key, label) =>
        h(
          "span",
          {
            class: "cq-mode-" + key + (pick === key ? " cq-on" : ""),
            role: "button",
            onclick: () => {
              if (pick !== key) act({ type: "mode", force: key });
            },
          },
          label
        );
      const now = forced
        ? (war ? "War" : "Peace, no war") + " (forced by Full control)"
        : war
          ? "War (detected automatically)"
          : "Peace, no war (detected automatically)";
      return h(
        "div",
        { class: "cq-opt cq-mode-line", style: "margin-top:12px" },
        h("span", { class: "cq-opt-name" }, "Mode"),
        h("div", { class: "cq-seg cq-mode-seg", style: "margin:2px 0 4px" }, opt("auto", "Auto"), opt("war", "War"), opt("chain", "Peace")),
        h("div", {}, now),
        h(
          "div",
          { class: "cq-muted" },
          (war ? "CAT calls and enemy targets are used." : "Members take spots and hit anyone.") +
            (forced ? " Stays like this until someone picks Auto." : war ? "" : " Switches to War when a war starts.")
        )
      );
    },

    // Leader and Chain watchers: a page part some member could not read.
    healthWarning(list) {
      const parts = list.map((x) => (HEALTH_NAMES[x.part] || x.part) + " (spotted on " + x.by + "'s page, " + ago(x.ago) + ")");
      return h(
        "div",
        { class: "cq-health" },
        h("b", {}, "Chain Queue can't read "),
        parts.join("; ") + ". ",
        "It clears by itself when a page has it again. If it keeps coming back, tell Hashul."
      );
    },

    // Settings: how much of the Cloudflare free plan this faction used today.
    usage(u, asOf) {
      const lim = u.limits || {};
      const rows = [
        ["Server requests", u.worker, lim.workerRequests],
        ["Queue room requests", u.durable, lim.durableRequests],
        ["Storage writes", u.writes, lim.rowsWritten],
      ];
      const pct = (v, max) => (max ? Math.min(100, (v / max) * 100) : 0);
      const num = (v) => Math.round(v || 0).toLocaleString("en-US");
      const bar = (v, max) => {
        const p = pct(v, max);
        return h("div", { class: "cq-ubar" }, h("div", { class: p >= 80 ? "cq-ufill cq-uwarn" : "cq-ufill", style: "width:" + p.toFixed(1) + "%" }));
      };
      // Requests per hour today, in the member's own time.
      const hours = u.hours || [];
      const top = Math.max(1, ...hours);
      const nowHour = new Date(asOf || Date.now()).getUTCHours();
      const chart = h(
        "div",
        { class: "cq-uchart", title: "Queue room requests per hour today" },
        hours.map((v, i) => {
          const label = clock(Date.parse(u.day + "T00:00:00Z") + i * 3600000);
          return h("div", {
            class: i === nowHour ? "cq-ucol cq-unow" : "cq-ucol",
            title: label + ": " + num(v),
            style: "height:" + Math.max(v ? 4 : 1, (v / top) * 100).toFixed(1) + "%",
          });
        })
      );
      const max = lim.durableRequests || 100000;
      const end = u.endOfDay || 0;
      const pace =
        end >= max
          ? h("div", { class: "cq-uwarn-text" }, "At this pace the free plan runs out before " + clock(u.resetAt) + ". About " + num(u.pacePerHour) + " requests per hour right now.")
          : h("div", { class: "cq-muted" }, "At this pace: about " + num(end) + " by " + clock(u.resetAt) + " (" + num(u.pacePerHour) + " per hour right now).");
      return h(
        "div",
        { class: "cq-usage" },
        h("div", { class: "cq-sec-title cq-gap" }, "Server usage today"),
        h("div", { class: "cq-muted" }, "Cloudflare free plan. Resets at " + clock(u.resetAt) + " your time. Counted by Chain Queue for this faction, updated " + clock(asOf || Date.now()) + "."),
        rows.map(([name, v, maxV]) =>
          h(
            "div",
            { class: "cq-urow" },
            h("div", { class: "cq-ulabel" }, h("span", {}, name), h("span", { class: "cq-muted" }, num(v) + " / " + num(maxV) + " (" + pct(v, maxV).toFixed(0) + "%)")),
            bar(v, maxV)
          )
        ),
        chart,
        pace,
        u.prev ? h("div", { class: "cq-muted" }, "Yesterday: " + num(u.prev.durable) + " queue room requests, " + num(u.prev.writes) + " storage writes.") : null
      );
    },

    flash(msg) {
      this.flashMsg = msg;
      clearTimeout(this.flashTimer);
      this.flashTimer = setTimeout(() => {
        this.flashMsg = null;
        this.render();
      }, 4000);
      this.render();
    },
  };

  // Sound on or off for this member. The 🔊 button and the "Activate sound" box do the same thing.
  function setSound(on, fromSettings) {
    store.set("sound", on);
    if (on) audio.unlock();
    if (!fromSettings) ui.userEl = null; // redraw the box in Settings
    ui.render();
  }

  // ---------- panel helpers ----------
  const ROLE_NAMES = { leader: "Full control", watcher: "Chain watcher", member: "Member" };

  function ago(sec) {
    if (sec == null) return "just now";
    if (sec < 60) return "just now";
    if (sec < 3600) return Math.round(sec / 60) + " min ago";
    return Math.round(sec / 3600) + " h ago";
  }

  function fmt(sec) {
    const t = Math.max(0, Math.round(sec));
    const mm = Math.floor(t / 60);
    if (mm >= 60) return Math.floor(mm / 60) + ":" + String(mm % 60).padStart(2, "0") + ":" + String(t % 60).padStart(2, "0");
    return mm + ":" + String(t % 60).padStart(2, "0");
  }

  // Warning tag when a card's target cannot be hit right now. The card keeps its target.
  const BUSY_TEXT = {
    Hospital: "hospitalized",
    Traveling: "target traveling",
    Abroad: "target abroad",
    Jail: "target in jail",
    Federal: "target in federal jail",
  };
  function busyBadge(card) {
    const text = BUSY_TEXT[card.targetStatus] || "target " + String(card.targetStatus).toLowerCase();
    const b = h("span", { class: "cq-badge cq-warn" }, text);
    if (card.targetOutIn != null) {
      b.append(", out in ", h("span", { "data-base": card.targetOutIn }, fmt(card.targetOutIn)));
    }
    return b;
  }

  // Card look from the worker config (colors of The Great Stag palette).
  const CSS_KEYS = { background: "background", border: "border", color: "color", outline: "outline", opacity: "opacity" };
  // Card colors for Torn's light mode, when the worker sends them.
  function themeStyles() {
    return (lightMode() && config.stylesLight) || config.styles || {};
  }
  function styleCss(keys) {
    const styles = themeStyles();
    const out = {};
    for (const k of keys) for (const [p, v] of Object.entries(styles[k] || {})) if (CSS_KEYS[p]) out[CSS_KEYS[p]] = v;
    return Object.entries(out)
      .map(([p, v]) => p + ":" + String(v).replace(/[;{}<>]/g, ""))
      .join(";");
  }
  function styleBadge(key) {
    const s = themeStyles()[key];
    return s && typeof s.badge === "string" ? s.badge : null;
  }

  function badge(text, gold) {
    return h("span", { class: gold ? "cq-badge cq-gold" : "cq-badge" }, text);
  }

  // A button that needs a second tap within 3 s (no browser dialogs).
  function twoTap(label, sure, action, icon) {
    const text = h("span", {}, label);
    const b = h("button", { class: "cq-x" }, icon ? h("span", { class: "cq-ico" }, icon) : null, text);
    let armed = false;
    let timer = null;
    const reset = () => {
      armed = false;
      text.textContent = label;
      b.classList.remove("cq-armed");
    };
    b.addEventListener("click", (e) => {
      e.stopPropagation();
      if (!armed) {
        armed = true;
        text.textContent = sure;
        b.classList.add("cq-armed");
        timer = setTimeout(reset, 3000);
        return;
      }
      clearTimeout(timer);
      reset();
      action();
    });
    return b;
  }

  const ACT_ERRORS = {
    forbidden: "Not allowed.",
    no_slot: "That card is gone (the hit already landed?).",
    bad_reorder: "Cannot move that card.",
    bad_add: "Unknown player name.",
    bad_mode: "Unknown mode.",
    unauthorized: "Session expired, reconnecting...",
    network: "No connection to Chain Queue. Try again.",
  };

  // Every queue change goes to the worker. The worker decides and sends the new state to everyone.
  async function act(msg) {
    let r;
    try {
      r = await send(msg);
    } catch {
      r = { ok: false, error: "network" };
    }
    if (!r.ok) ui.flash(ACT_ERRORS[r.error] || "Not saved (" + r.error + ").");
    return r;
  }

  // Cards that can change place, in order (claimed bonus cards cannot).
  function movable() {
    return ((lastState && lastState.slots) || []).filter((c) => c.id && !c.pinned).map((c) => c.id);
  }

  // One move at a time, so quick taps arrive in order.
  let lastReorder = Promise.resolve();
  function reorder(slotId, toIndex) {
    lastReorder = lastReorder.then(() => act({ type: "admin", action: "reorder", slotId, toIndex }));
    return lastReorder;
  }

  // Up (-1), down (1) or to the top. Quick taps add up, even before the worker answers the first one.
  let tapped = { id: null, to: 0, version: null };
  function moveCard(id, by) {
    const ids = movable();
    const now = ids.indexOf(id);
    if (now < 0) return;
    const from = tapped.id === id && tapped.version === lastState.version ? tapped.to : now;
    const to = Math.min(ids.length - 1, Math.max(0, from + by));
    if (to === from) return;
    tapped = { id, to, version: lastState.version };
    reorder(id, to);
  }

  // "Hashul (#413), Sk8trix (#414), KiwiGuy26 (#415)": every queued card, in order.
  function queueLine(st) {
    return (st.slots || [])
      .filter((c) => c.owner)
      .map((c) => c.owner + " (#" + c.n + ")")
      .join(", ");
  }

  // Copy with the button tap (the browser allows it then). If the device refuses,
  // show the line selected in a box so the member can copy it by hand (long-press on Torn PDA).
  async function copyQueue(st) {
    const line = queueLine(st);
    if (!line) return ui.flash("The queue is empty.");
    let ok = false;
    try {
      if (typeof GM_setClipboard === "function") {
        GM_setClipboard(line, "text");
        ok = true;
      } else if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(line);
        ok = true;
      }
    } catch {
      ok = false;
    }
    if (ok) {
      ui.copyLine = null;
      ui.flash("Queue copied. Paste it in faction chat.");
    } else {
      ui.copyLine = line;
      ui.flash("Copy blocked here: select the line below and copy it.");
    }
  }

  function copyBox(line) {
    const input = h("input", { type: "text", class: "cq-copy-line", readonly: "" });
    input.value = line;
    setTimeout(() => {
      try {
        input.focus();
        input.select();
      } catch {
        // Nothing to do.
      }
    }, 0);
    input.addEventListener("blur", () => {
      ui.copyLine = null;
      setTimeout(() => ui.render(), 0);
    });
    return input;
  }

  // Every second: the timer copies Torn's chain box, time estimates follow it,
  // hospital countdowns count down locally (no extra requests).
  let ticker = null; // runs only while the member is looking at the page
  function everySecond() {
    if (!alive()) return;
    if (!ui.root || !stateAt) return;
    const st = ui.phase === "live" ? lastState : null;
    if (st) {
      const lc = liveChain(st);
      // Chain started, died, or crossed 10: draw the panel again (open/closed, timer or standby).
      if (lc.standby !== ui.drawnStandby || ui.small() !== ui.wasSmall) ui.render();
      if (!lc.standby) {
        for (const el of ui.root.querySelectorAll(".cq-timer")) el.textContent = fmt(lc.timer);
        for (const el of ui.root.querySelectorAll(".cq-eta[data-k]")) el.textContent = "~" + fmt(etaFor(Number(el.getAttribute("data-k")), lc.timer));
        for (const el of ui.root.querySelectorAll(".cq-eta[data-push]")) {
          const left = Number(el.getAttribute("data-push")) - (Date.now() - stateAt) / 1000;
          el.textContent = left <= 0 ? "ASAP" : "~" + fmt(left);
        }
      }
    }
    const gone = (Date.now() - stateAt) / 1000;
    for (const el of ui.root.querySelectorAll("[data-base]")) {
      el.textContent = (el.getAttribute("data-prefix") || "") + fmt(Number(el.getAttribute("data-base")) - gone);
    }
    checkAlerts();
  }

  // ---------- Step 5: alerts ----------
  // Beep time (1:10 unless the member changed it): the next card flickers. Its owner hears a beep
  //       every 10 s until the hit or the alarm. "Hit needed": everyone hears it.
  // Alarm time (0:30 unless changed): the whole panel flashes red and one alarm plays.
  // A missed turn: the owner stays first and the card keeps flickering.
  // No chain running (count 0, or the timer ran out): no alerts, the queue waits.
  // The panel reads Torn's own timer, so alerts fire on the same second as Torn.

  function soundOn() {
    const d = !(config.flags && config.flags.soundDefault === false);
    return !!store.get("sound", d);
  }

  // Sounds are made here with the Web Audio API: no sound file, no request.
  const audio = {
    ctx: null,
    wasOn: false, // sound was unlocked before the member left the page
    // The member left the page: cut the sound right away, even in the middle of an alarm.
    kill() {
      if (!this.ctx) return;
      this.wasOn = this.ready();
      try {
        this.ctx.close();
      } catch {
        // Already closed.
      }
      this.ctx = null;
    },
    unlock() {
      if (!alive()) return;
      try {
        const AC = window.AudioContext || window.webkitAudioContext;
        if (!AC) return;
        if (!this.ctx) this.ctx = new AC();
        if (this.ctx.state !== "running") {
          const p = this.ctx.resume();
          if (p && p.then) p.then(() => ui.render()).catch(() => {});
        }
      } catch {
        // No sound on this browser: the flicker and the red flash still work.
      }
    },
    ready() {
      return !!this.ctx && this.ctx.state === "running";
    },
    // notes: [frequency, start (s), length (s), wave, volume]
    play(notes) {
      if (!alive() || !this.ready()) return false;
      try {
        const t0 = this.ctx.currentTime + 0.02;
        for (const [f, at, len, type, vol] of notes) {
          const o = this.ctx.createOscillator();
          const g = this.ctx.createGain();
          o.type = type;
          o.frequency.setValueAtTime(f, t0 + at);
          g.gain.setValueAtTime(0.0001, t0 + at);
          g.gain.exponentialRampToValueAtTime(vol, t0 + at + 0.015);
          g.gain.exponentialRampToValueAtTime(0.0001, t0 + at + len);
          o.connect(g);
          g.connect(this.ctx.destination);
          o.start(t0 + at);
          o.stop(t0 + at + len + 0.03);
        }
        return true;
      } catch {
        return false;
      }
    },
  };
  const SOUNDS = {
    ready: [
      [880, 0, 0.12, "sine", 0.25],
      [1320, 0.16, 0.2, "sine", 0.25],
    ],
    risk: [
      [440, 0, 0.2, "square", 0.08],
      [330, 0.25, 0.2, "square", 0.08],
      [440, 0.5, 0.2, "square", 0.08],
      [330, 0.75, 0.3, "square", 0.08],
    ],
  };
  // Any tap or key on the page unlocks sound (browsers block it until then).
  for (const evName of ["pointerdown", "keydown", "touchstart"]) {
    document.addEventListener(
      evName,
      () => {
        if (consentNow() === "accepted" && !audio.ready()) audio.unlock();
      },
      { capture: true, passive: true }
    );
  }

  function alertPhase(st) {
    if (!st || !st.chain) return null;
    const lc = liveChain(st);
    if (lc.standby) return null;
    if (lc.timer <= alarmAt()) return "atRisk";
    if (lc.timer <= beepAt()) return "getReady";
    return null;
  }

  // Colors from the config styles (yourTurn, atRisk). Only plain color values are used.
  function colorOf(v) {
    const m = String(v || "").match(/#[0-9a-fA-F]{3,8}\b|rgba?\([0-9.,\s%]+\)/);
    return m ? m[0] : null;
  }

  // Push (v0.9.8): cards with a player whose time has come (target out of hospital).
  function readyCards(st) {
    if (!st || st.mode !== "war" || st.style !== "push" || !Array.isArray(st.slots)) return [];
    const gone = (Date.now() - stateAt) / 1000;
    return st.slots.filter((c) => c.owner && c.eta != null && c.eta - gone <= 0);
  }

  const alertState = { key: null, lastBeep: 0, alarmed: false };
  function checkAlerts() {
    const root = ui.root;
    const st = ui.phase === "live" ? lastState : null;
    const phase = alertPhase(st);
    const first = st && st.slots ? st.slots[0] : null;

    if (root) {
      const styles = themeStyles();
      const turn = styles.yourTurn || {};
      const vars = {
        "--cq-turn-border": colorOf(turn.border),
        "--cq-turn-bg": colorOf(turn.background),
        "--cq-risk": colorOf((styles.atRisk || {}).color),
      };
      for (const [k, v] of Object.entries(vars)) if (v) root.style.setProperty(k, v);
      root.classList.toggle("cq-risk", phase === "atRisk");
      const standby = !st || liveChain(st).standby;
      const flicker = !!first && !standby && (phase === "getReady" || phase === "atRisk" || (!!first.id && first.missed > 0));
      // Push (v0.9.8): your own cards whose target is out flicker on your screen too (hit ASAP).
      const lit = new Set(flicker ? ["0"] : []);
      const me = (st && st.you && st.you.name) || null;
      if (!standby) for (const c of readyCards(st)) if (c.owner === me) lit.add(String(st.slots.indexOf(c)));
      for (const el of root.querySelectorAll(".cq-card.cq-turn")) if (!lit.has(el.getAttribute("data-i"))) el.classList.remove("cq-turn");
      for (const i of lit) {
        const el = root.querySelector('.cq-card[data-i="' + i + '"]');
        if (el) el.classList.add("cq-turn");
      }
    }

    // Sounds: once per chain number for the alarm, every 10 s for the beep. A new hit starts over.
    const key = st && st.chain ? st.chain.count : null;
    if (key !== alertState.key) {
      alertState.key = key;
      alertState.lastBeep = 0;
      alertState.alarmed = false;
    }
    if (!st || !first || !soundOn()) return;
    const you = st.you || {};
    const push = st.mode === "war" && st.style === "push";
    const mine = !!first.owner && first.owner === you.name;
    const everyone = (first.flags || []).includes("outsideNeeded");
    const now = Date.now();
    const every = ((config.timings && config.timings.beepRepeatSeconds) || 10) * 1000;
    // Hold: the next card's owner hears the beep from the beep time. Push: the owner of a card whose
    // target is out hears it right away, until the hit. "Outside hit needed" next: everyone, from the beep time.
    const myTurn = push ? !liveChain(st).standby && readyCards(st).some((c) => c.owner === you.name) : phase === "getReady" && mine;
    if ((myTurn || (phase === "getReady" && everyone)) && now - alertState.lastBeep >= every) {
      if (audio.play(SOUNDS.ready)) alertState.lastBeep = now;
    }
    if (phase === "atRisk" && !alertState.alarmed) {
      if (audio.play(SOUNDS.risk)) alertState.alarmed = true;
    }
  }

  function accept() {
    store.set("consent", "accepted");
    store.set("consentVersion", CONSENT_VERSION);
    audio.unlock(); // the Accept click counts as the tap that unlocks sound
    ui.render();
    if (onWarPage()) link.start();
  }

  function decline() {
    store.set("consent", "declined");
    link.stop();
    ui.render();
  }

  // ---------- start: on our faction page and its war and chain views, re-attach when Torn rebuilds it ----------

  // Torn's row of war and chain boxes, on our own faction page only: another faction's page
  // shows that faction's chain.
  function factionAnchor() {
    if (new URLSearchParams(location.search).get("step") !== "your") return null;
    const sel = (config.selectors && config.selectors.panelAnchorFaction) || "#faction_war_list_id, .f-war-list.war-new";
    const el = document.querySelector(sel);
    return el && el.getClientRects().length ? el : null;
  }

  function onWarPage() {
    return /#\/war\//.test(location.hash) || !!factionAnchor() || !!document.querySelector((config.selectors && config.selectors.panelAnchor) || ".faction-war");
  }

  // The link, the readers and the panel run on the faction page, the player list view and the chain view.
  function tick() {
    if (!alive()) return;
    const war = onWarPage();
    if (war || ui.root) ui.mount(); // also takes the panel away when its place is gone
    ui.applyTheme();
    const wanted = war && consentNow() === "accepted";
    if (wanted && !link.active) link.start();
    if (!wanted && link.active) link.stop();
    if (wanted) reporter.schedule();
  }

  // What the readers see right now, so a broken selector shows up in game.
  function readingLine() {
    const r = reporter.seen;
    if (!r) return "Reading the page...";
    const bits = [];
    bits.push(r.chain != null ? "chain " + r.chain : "no chain box");
    if (r.calls != null) bits.push(r.calls + " calls");
    if (r.enemies != null) bits.push(r.enemies + " enemies");
    if (r.attacks) bits.push(r.attacks + " recent attacks");
    bits.push(r.feed + " kill feed lines");
    bits.push(r.war ? "war on page" : "no war on page");
    return "Reading: " + bits.join(", ") + ".";
  }

  if (typeof GM_registerMenuCommand === "function") {
    GM_registerMenuCommand("Chain Queue: show consent again", () => {
      store.del("consent");
      store.del("session");
      link.stop();
      ui.render();
    });
  }

  // Nothing is sent anywhere until the member clicks Accept.
  // Watches added/removed nodes, text changes (timer, count) and the attributes CAT changes in place
  // (call state on the Call buttons, status classes on enemy rows).
  // Changes inside our own panel (countdown, redraws) are ignored.
  // Only connected while the member is looking at the page (wakeUp, goToSleep).
  const pageWatcher = new MutationObserver((muts) => {
    if (ui.root && muts.every((m) => ui.root.contains(m.target))) return;
    tick();
  });
  window.addEventListener("hashchange", tick);
  // The old consent text was accepted: log in again only after the new one is.
  if (store.get("consent", null) === "accepted" && consentNow() !== "accepted") store.del("session");
  for (const ev of ["blur", "focus", "pagehide", "pageshow"]) window.addEventListener(ev, syncViewing);
  for (const ev of ["visibilitychange", "freeze", "resume"]) document.addEventListener(ev, syncViewing);
  for (const ev of ["pointerdown", "keydown", "touchstart"]) document.addEventListener(ev, syncViewing, { capture: true, passive: true });
  syncViewing(); // opened in the background: nothing at all starts
  console.log(TAG, "v" + VERSION, "loaded,", isPDA ? "Torn PDA (long-poll)" : "desktop (stream)");
})();
