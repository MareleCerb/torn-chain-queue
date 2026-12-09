// ==UserScript==
// @name         Chain Queue
// @namespace    chain-queue
// @version      0.8.0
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

// Chain Queue is a thin client. All rules live in the worker.
// This script: asks for consent, logs in with CAT's key once a day, keeps a live link
// to the worker, and draws what the worker sends. It never clicks, never refreshes,
// never loads other pages and never sends a request to torn.com.

(function () {
  "use strict";

  const VERSION = "0.8.0";
  const TAG = "[ChainQueue]";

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
    catKeyStorage: ["cat_api_key_script", "cat_torn_api_key"],
    timings: { pollWaitSeconds: 50 },
    selectors: { panelAnchor: ".faction-war", panelAnchorChain: ".chain-attacks-title" },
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

  // ---------- HTTP to the worker only ----------
  function request(method, path, body, timeoutMs) {
    return new Promise((resolve, reject) => {
      const headers = { "Content-Type": "application/json" };
      const tok = store.get("session", null);
      if (tok && tok.token) headers.Authorization = "Bearer " + tok.token;
      GM_xmlhttpRequest({
        method,
        url: WORKER + path,
        headers,
        data: body == null ? undefined : JSON.stringify(body),
        timeout: timeoutMs || 15000,
        onload: (r) => {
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
        onerror: () => reject(new Error("network")),
        ontimeout: () => reject(new Error("timeout")),
      });
    });
  }

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  /* READERS:BEGIN */
  // Page readers. Pure: they look at the page and return what they see. They never click,
  // never change the page and never send anything. The tests run this block on saved pages.
  const Readers = (() => {
    const txt = (el) => (el ? el.textContent.replace(/\s+/g, " ").trim() : "");
    const NAME_RE = /^[A-Za-z0-9_-]{1,32}$/;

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
        const nm = rest.match(/[A-Za-z0-9_-]{1,32}/);
        claimer = nm ? nm[0] : null;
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

    // War signal: true when any of the war parts is on the page (CAT shows them only during a war).
    function war(doc, sel) {
      const list = Array.isArray(sel.warSignals) ? sel.warSignals : [];
      return list.some((q) => {
        try {
          return !!doc.querySelector(q);
        } catch {
          return false;
        }
      });
    }

    // CAT's war status bar. Null when the bar is not on the page.
    function warBar(doc, sel) {
      return doc.querySelector(sel.warStatusBar || "#cat-war-status-bar") ? true : null;
    }

    // Calls as one string, same as the worker's callsKey: the script skips a calls report the worker already has.
    function callsKey(list) {
      return list
        .map((c) => c.callId + ":" + c.targetId + ":" + c.caller)
        .sort()
        .join(",");
    }

    return { parseCount, parseTimer, parseBonus, parseAge, parseCallState, chain, calls, targets, members, killFeed, attacks, war, warBar, callsKey };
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
      if (this.running) return;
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
      if (!sel.chainCount || !this.running) return;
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
          const msg = { type: "chain", count: c.count, timer: c.timer };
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
        if (!this.running) return;
        const left = unknownToWorker(kind, entry.msg);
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
      if (on) {
        w.since = 0;
        this.share("war", { type: "war", on: true });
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
        this.post("war", { type: "war", on: false });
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
        if (Readers.warBar(doc, sel) == null) missing.push("warBar");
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
      const parts = chainMode ? ["chain", "attacks"] : view === "rank" ? ["chain", "calls", "enemies", "members", "bonus", "warBar"] : ["chain", "bonus", "attacks"];
      const canClear = flagged.some((p) => parts.includes(p) && !missing.includes(p)) && now - (h.clearAt || 0) > 60000;
      if (h.sent !== key || canClear) {
        if (h.sent === key) h.clearAt = now;
        h.sent = key;
        this.post("health", { type: "health", view, missing });
      }
    },

    // Queue one message. A newer chain, calls or targets message replaces an older one not sent yet.
    post(kind, msg) {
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
  function readCatKey() {
    for (const name of config.catKeyStorage || []) {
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
      if (this.active) return;
      this.active = true;
      this.gen += 1;
      loadConfig().then(() => this.loop(this.gen));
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
          if (ui.phase !== "live") ui.set("connecting");
          // A new connection: send the full page picture again (the worker may have restarted).
          // Long-poll asks again after every answer: that is the same connection, no resend.
          if (this.mode === "stream" || this.fresh) reporter.resync();
          if (this.mode === "stream") await this.stream(gen);
          else await this.poll(gen);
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
          headers: { Authorization: "Bearer " + tok.token },
          responseType: "stream",
          onloadstart: async (r) => {
            try {
              const reader = r.response.getReader();
              const dec = new TextDecoder();
              let buf = "";
              for (;;) {
                const { done: end, value } = await reader.read();
                if (end || gen !== this.gen) break;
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
  function h(tag, attrs, ...kids) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (k === "onclick") el.addEventListener("click", v);
      else if (k === "style") el.style.cssText = v;
      else el.setAttribute(k, v);
    }
    for (const kid of kids.flat()) if (kid != null) el.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
    return el;
  }

  // The Great Stag palette: neutrals first, gold kept for the main action and small accents.
  const css = `
#chain-queue{margin:8px 0;background:#141414;color:#B5B5B5;border:1px solid #2A2A2A;border-left:2px solid #C9A84C;border-radius:6px;font:13px Arial,sans-serif}
#chain-queue .cq-head{display:flex;justify-content:space-between;align-items:center;padding:8px 12px;cursor:pointer;font-weight:bold;user-select:none;color:#F5F5F5;background:#0F0F0F;border-radius:6px}
#chain-queue .cq-head:hover{background:#181818}
#chain-queue .cq-body{padding:4px 12px 10px}
#chain-queue b{color:#E8E8E8}
#chain-queue table{border-collapse:collapse;margin:8px 0;width:100%}
#chain-queue td{border:1px solid #2A2A2A;padding:4px 8px;vertical-align:top;color:#B5B5B5;background:#171717;font:13px Arial,sans-serif}
#chain-queue td:first-child{color:#A0A0A0;width:38%}
#chain-queue button{background:#1C1C1C;color:#E8E8E8;border:1px solid #3D3D3D;border-radius:4px;padding:5px 12px;margin:4px 6px 0 0;cursor:pointer}
#chain-queue button:hover{background:#2C2C2C}
#chain-queue button.cq-main{background:#C9A84C;color:#0D0D0D;border-color:#B8963F;font-weight:bold}
#chain-queue button.cq-main:hover{background:#E8C96A}
#chain-queue button.cq-main:active{background:#8A6F2E}
#chain-queue .cq-muted{color:#8A8A8A;font-size:12px}
#chain-queue .cq-err{color:#E8C96A}
#chain-queue label{display:block;margin:3px 0;color:#B5B5B5}
#chain-queue input[type=checkbox]{accent-color:#C9A84C}
#chain-queue textarea{width:100%;min-height:48px;background:#0F0F0F;color:#DCDCDC;border:1px solid #3D3D3D;border-radius:4px}
#chain-queue .cq-bar{display:flex;gap:14px;flex-wrap:wrap;align-items:baseline;margin:4px 0 8px;color:#DCDCDC}
#chain-queue .cq-timer{font-variant-numeric:tabular-nums;color:#F5F5F5;font-weight:bold}
#chain-queue .cq-cards{display:flex;flex-direction:column;gap:6px}
#chain-queue .cq-card{display:flex;align-items:center;gap:10px;padding:6px 10px;border-radius:5px;background:#171717;border:1px solid #2A2A2A;flex-wrap:wrap;min-height:30px;color:#B5B5B5}
#chain-queue .cq-card[draggable=true]{cursor:grab}
#chain-queue .cq-card.cq-over{box-shadow:inset 0 2px 0 #C9A84C}
#chain-queue .cq-n{font-weight:bold;color:#DCDCDC;min-width:44px;font-variant-numeric:tabular-nums}
#chain-queue .cq-who{flex:1 1 170px;min-width:0}
#chain-queue .cq-owner{color:#E8E8E8;font-weight:bold}
#chain-queue .cq-mine{color:#E8C96A}
#chain-queue .cq-tgt{color:#A0A0A0}
#chain-queue .cq-tgt a{color:#DCDCDC;text-decoration:none}
#chain-queue .cq-tgt a:hover{color:#E8C96A;text-decoration:underline}
#chain-queue .cq-badge{display:inline-block;font-size:10px;line-height:14px;padding:0 5px;margin-left:6px;border-radius:3px;background:#242424;color:#DCDCDC;border:1px solid #3D3D3D;text-transform:uppercase;letter-spacing:.4px}
#chain-queue .cq-badge.cq-warn{background:#3A3326;color:#E8C96A;border-color:#A08F5A;text-transform:none;letter-spacing:0}
#chain-queue .cq-badge.cq-gold{background:#3A3326;color:#F2D98A;border-color:#8A6F2E}
#chain-queue .cq-eta{color:#8A8A8A;font-size:12px;font-variant-numeric:tabular-nums}
#chain-queue .cq-acts{display:flex;gap:4px;align-items:center;flex-wrap:wrap}
#chain-queue .cq-acts button{margin:0;padding:2px 8px}
#chain-queue select,#chain-queue input[type=text]{background:#0F0F0F;color:#DCDCDC;border:1px solid #3D3D3D;border-radius:4px;padding:3px 6px;max-width:180px}
#chain-queue button.cq-armed{background:#5F4B1F;border-color:#C9A84C;color:#F2D98A}
#chain-queue .cq-plus{cursor:pointer;justify-content:center}
#chain-queue .cq-plus:hover{border-color:#C9A84C !important;color:#E8C96A !important}
#chain-queue .cq-full{justify-content:center;font-size:12px}
#chain-queue .cq-admin{display:flex;gap:6px;flex-wrap:wrap;align-items:center;margin-top:8px}
#chain-queue .cq-admin button{margin:0}
#chain-queue .cq-flash{color:#E8C96A;font-size:12px;margin-top:6px}
#chain-queue .cq-meta{margin-top:10px}
#chain-queue .cq-settings{margin:2px 0 10px;padding:8px 0;border-top:1px solid #2A2A2A;border-bottom:1px solid #2A2A2A}
#chain-queue button.cq-settings-btn{margin:2px 0 8px}
#chain-queue .cq-foot{margin-top:10px;padding-top:6px;border-top:1px solid #242424;color:#6F6F6F;font-size:11px}
#chain-queue .cq-foot a{color:#A08F5A;text-decoration:none}
#chain-queue .cq-foot a:hover{color:#C9A84C;text-decoration:underline}
#chain-queue .cq-headr{display:flex;align-items:center;gap:8px;font-weight:normal}
#chain-queue .cq-head button.cq-sound{margin:0;padding:1px 7px;font-size:13px;line-height:18px}
#chain-queue .cq-hint{color:#E8C96A;font-size:11px;cursor:pointer}
#chain-queue .cq-card.cq-turn{animation:cq-flicker .8s ease-in-out infinite}
@keyframes cq-flicker{0%,100%{border-color:var(--cq-turn-border,#C9A84C);background:var(--cq-turn-bg,#232323);box-shadow:0 0 10px var(--cq-turn-border,#C9A84C)}50%{border-color:#2A2A2A;box-shadow:none}}
#chain-queue .cq-health{background:#3A3326;border:1px solid #A08F5A;color:#E8E8E8;padding:6px 8px;margin:6px 0;border-radius:4px}
#chain-queue .cq-usage{border-top:1px solid #2A2A2A;border-bottom:1px solid #2A2A2A;margin:10px 0;padding:8px 0}
#chain-queue .cq-urow{margin:6px 0}
#chain-queue .cq-ulabel{display:flex;justify-content:space-between;gap:8px}
#chain-queue .cq-ubar{height:6px;background:#202020;border-radius:3px;overflow:hidden;margin-top:2px}
#chain-queue .cq-ufill{height:100%;background:#C9A84C}
#chain-queue .cq-ufill.cq-uwarn{background:#E8C96A}
#chain-queue .cq-uwarn-text{color:#E8C96A}
#chain-queue .cq-uchart{display:flex;align-items:flex-end;gap:2px;height:40px;margin:8px 0 4px;border-bottom:1px solid #2A2A2A}
#chain-queue .cq-ucol{flex:1;background:#5F4B1F;min-height:1px}
#chain-queue .cq-ucol.cq-unow{background:#C9A84C}
#chain-queue .cq-mode{margin-left:8px;font-weight:normal;font-size:11px;color:#A08F5A;border:1px solid #3A3326;border-radius:3px;padding:0 5px}
#chain-queue .cq-copy{margin-top:8px}
#chain-queue .cq-copy button{margin:0}
#chain-queue .cq-copy input{width:100%;max-width:none;margin-top:6px;box-sizing:border-box}
#chain-queue .cq-online{margin-top:10px;padding-top:8px;border-top:1px solid #2A2A2A}
#chain-queue .cq-online-head{display:flex;justify-content:space-between;cursor:pointer;user-select:none}
#chain-queue .cq-online-list{display:flex;flex-wrap:wrap;gap:4px;margin-top:6px}
#chain-queue .cq-on{background:#1C1C1C;border:1px solid #2A2A2A;border-radius:3px;padding:1px 6px;font-size:12px}
#chain-queue.cq-risk{animation:cq-risk .9s ease-in-out infinite}
@keyframes cq-risk{0%,100%{border-color:var(--cq-risk,#e03131);box-shadow:0 0 0 2px var(--cq-risk,#e03131);background:color-mix(in srgb,var(--cq-risk,#e03131) 28%,#141414)}50%{border-color:#2A2A2A;box-shadow:none;background:#141414}}
`;

  const ERRORS = {
    no_key: "Chain Queue needs the API key you set in CAT. Set it in CAT first, then reload this page.",
    bad_key: "The key saved in CAT does not look valid. Check it in CAT, then reload.",
    torn_api: "Torn refused the key saved in CAT. Check it in CAT, then reload.",
    torn_api_down: "Torn's API did not answer. Retrying...",
    no_faction: "You are not in a faction, so there is no queue to join.",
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
    warBar: "CAT's war status bar",
    attacks: "Recent attacks",
  };

  const ui = {
    root: null,
    phase: "idle",
    info: null,
    showSettings: false,

    mount() {
      // Player list view: above the war list. Chain view: above Recent attacks.
      // Chain mode (no war): chain view only. The player list view shows the panel only during a war.
      const sel = config.selectors || {};
      const listAnchor = document.querySelector(sel.panelAnchor || ".faction-war");
      const chainAnchor = document.querySelector(sel.panelAnchorChain || ".chain-attacks-title");
      const warHere = Readers.war(document, sel);
      const listOk = listAnchor && (workerMode() !== "chain" || warHere);
      const anchor = (listOk ? listAnchor : null) || chainAnchor;
      if (!anchor) {
        if (this.root && this.root.parentNode) this.root.remove();
        return false;
      }
      if (!this.root) {
        if (!document.getElementById("chain-queue-css")) document.head.append(h("style", { id: "chain-queue-css" }, css));
        this.root = h("div", { id: "chain-queue" });
        this.root.addEventListener("focusout", () => setTimeout(() => this.pendingRender && this.render(), 0));
        this.render();
      }
      if (this.root.nextElementSibling !== anchor) anchor.parentNode.insertBefore(this.root, anchor);
      return true;
    },

    set(phase, info) {
      this.phase = phase;
      this.info = info || null;
      this.render();
    },

    // Wait while someone picks in a dropdown, types, or drags a card: a live update must not
    // wipe what they are doing. The panel redraws as soon as they finish.
    busy() {
      if (this.dragging) return true;
      const a = document.activeElement;
      return !!(this.root && a && this.root.contains(a) && /^(SELECT|INPUT|TEXTAREA)$/.test(a.tagName));
    },

    render() {
      if (!this.root) return;
      if (this.busy()) {
        this.pendingRender = true;
        return;
      }
      this.pendingRender = false;
      const collapsed = store.get("collapsed", false);
      const right = h("span", { class: "cq-headr" });
      if (store.get("consent", null) === "accepted") right.append(...this.soundControls());
      right.append(h("span", { class: "cq-muted" }, collapsed ? "show" : "hide"));
      const head = h(
        "div",
        { class: "cq-head", onclick: () => (store.set("collapsed", !collapsed), this.render()) },
        h("span", {}, "Chain Queue", this.modeLabel()),
        right
      );
      this.root.replaceChildren(head);
      if (!collapsed) this.root.append(h("div", { class: "cq-body" }, this.body(), this.footer()));
      checkAlerts();
    },

    // Which rules are on: a war (CAT calls, enemies) or a normal chain (Outside hits only).
    modeLabel() {
      const m = this.phase === "live" ? workerMode() : null;
      if (!m) return null;
      return h("span", { class: "cq-mode", title: m === "war" ? "War mode: CAT calls and enemy targets" : "Chain mode: no war, Outside hits only" }, m === "war" ? "⚔️ War" : "⛓️ Chain");
    },

    // Sound on/off for this member only. Browsers keep sound locked until the first tap on the page.
    soundControls() {
      const on = soundOn();
      const out = [];
      if (on && !audio.ready()) {
        out.push(
          h("span", { class: "cq-hint", onclick: (e) => (e.stopPropagation(), audio.unlock()) }, "tap to enable sound")
        );
      }
      out.push(
        h(
          "button",
          {
            class: "cq-sound",
            title: on ? "Sound on: tap to mute" : "Sound off: tap to turn on",
            onclick: (e) => {
              e.stopPropagation();
              store.set("sound", !on);
              if (!on) audio.unlock();
              this.render();
            },
          },
          on ? "🔊" : "🔇"
        )
      );
      return out;
    },

    footer() {
      return h(
        "div",
        { class: "cq-foot" },
        "Chain Queue Script v" + VERSION + " built by ",
        h("a", { href: "https://www.torn.com/profiles.php?XID=4514625", target: "_blank", rel: "noopener" }, "Hashul [4514625]"),
        " @ ",
        h("a", { href: "https://www.thegreatstag.com/", target: "_blank", rel: "noopener" }, "The Great Stag")
      );
    },

    body() {
      const consent = store.get("consent", null);
      if (consent !== "accepted") return consent === "declined" ? this.off() : this.consent();
      switch (this.phase) {
        case "error": {
          const code = this.info && this.info.code;
          const known = ERRORS[code];
          const msg = (typeof known === "function" ? known() : known) || "Something went wrong (" + (code || "unknown") + "). Retrying...";
          return [h("div", { class: "cq-err" }, msg)];
        }
        case "live":
          return this.live();
        default:
          return [h("div", { class: "cq-muted" }, "Connecting...")];
      }
    },

    consent() {
      const rows = [
        ["Data storage", "Temporary: queue and hit history deleted after 12 h with no chain activity"],
        ["Data sharing", "Faction: visible to faction members using Chain Queue"],
        ["Purpose of use", "Competitive advantage: chain coordination for faction chains and wars"],
        ["Key storage and sharing", "Not stored, not shared. Used once a day to verify faction and position"],
        ["Key access level", "Public"],
      ];
      return [
        h("div", {}, "Chain Queue will reuse your CAT API key to check your faction and position. Never stored."),
        h("table", {}, rows.map(([a, b]) => h("tr", {}, h("td", {}, a), h("td", {}, b)))),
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

    // ---------- Step 4: the queue panel ----------
    live() {
      const st = lastState;
      const s = store.get("session", {});
      const you = (st && st.you) || {};
      const admin = you.role === "leader" || you.role === "watcher";
      const out = [];
      // Settings (Leader, Co-leader, Full control): at the top, right under the header.
      if (st && st.settings) {
        const toggle = () => {
          this.showSettings = !this.showSettings;
          this.settingsEl = null;
          this.render();
        };
        out.push(h("button", { class: "cq-settings-btn", onclick: toggle }, this.showSettings ? "Close Settings" : "Settings"));
        // Built once when opened, then kept as is: live updates must not wipe what the leader is typing.
        if (this.showSettings) {
          if (!this.settingsEl) this.settingsEl = this.settings(st.settings);
          out.push(this.settingsEl);
          // Redrawn on every update (no inputs inside), so the numbers stay fresh.
          if (st.usage) out.push(this.usage(st.usage, st.asOf));
        }
      } else {
        this.showSettings = false;
        this.settingsEl = null;
      }
      if (st && st.health && st.health.length) out.push(this.healthWarning(st.health));
      if (st) {
        out.push(this.chainBar(st));
        out.push(this.cards(st, you, admin));
        out.push(this.copyBar(st));
        if (admin) out.push(this.adminBar());
        if (Array.isArray(st.online)) out.push(this.whosOn(st.online));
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

    // Chain count, live timer and next bonus.
    chainBar(st) {
      const c = st.chain || {};
      const bits = [h("span", {}, "Chain ", h("b", {}, c.count != null ? String(c.count) : "?"))];
      if (c.timer != null) bits.push(h("span", {}, h("span", { class: "cq-timer", "data-base": c.timer }, fmt(c.timer)), " left"));
      if (c.nextBonus && st.mode === "chain") {
        bits.push(h("span", { class: "cq-muted" }, "Next bonus " + c.nextBonus));
      } else if (c.nextBonus) {
        bits.push(
          h("span", { class: "cq-muted" }, "Next bonus " + c.nextBonus + ": " + (c.claimer ? "claimed by " + c.claimer : "unclaimed"))
        );
      }
      return h("div", { class: "cq-bar" }, bits);
    },

    cards(st, you, admin) {
      const list = h("div", { class: "cq-cards" });
      const regular = st.slots.filter((c) => c.id && !c.pinned);
      st.slots.forEach((card, i) => list.append(this.card(card, i, you, admin, regular)));
      if (st.full) {
        list.append(
          h(
            "div",
            { class: "cq-card cq-full", style: styleCss(["queueFull"]) },
            "Queue full. No time estimates past 10: watch the timer. You can still take a spot."
          )
        );
      }
      // + slot: always there, nobody is ever blocked.
      list.append(
        h(
          "div",
          { class: "cq-card cq-plus", style: styleCss(["plus"]), onclick: () => act({ type: "join" }) },
          "+ Take a spot (Outside target)"
        )
      );
      return list;
    },

    card(card, i, you, admin, regular) {
      const f = new Set(card.flags || []);
      const mine = !!card.owner && card.owner === you.name;
      const order = ["normal", "empty", "bonus", "targetBusy", "taken", "lost", "afk", "outsideNeeded"];
      const el = h("div", { class: "cq-card", "data-i": i, style: styleCss(order.filter((k) => k === "normal" || f.has(k))) });
      el.append(h("div", { class: "cq-n" }, "#" + card.n));

      const who = h("div", { class: "cq-who" });
      if (!card.id) {
        who.append(f.has("outsideNeeded") ? h("b", {}, "Outside hit needed: anyone can take it") : "Open slot");
      } else {
        who.append(h("span", { class: mine ? "cq-owner cq-mine" : "cq-owner" }, card.owner + (mine ? " (you)" : "")));
        let target;
        if (card.target === "outside") target = "Outside";
        else if (card.target && card.target.name) {
          target = h(
            "a",
            { href: "https://www.torn.com/profiles.php?XID=" + card.target.id, target: "_blank", rel: "noopener" },
            card.target.name
          );
        } else target = "no target";
        who.append(h("span", { class: "cq-tgt" }, " on ", target));
        if (f.has("outsideNeeded")) who.append(badge("Outside hit needed", true));
      }
      if (f.has("bonus")) who.append(badge("Bonus", true));
      if (f.has("targetBusy")) who.append(busyBadge(card));
      if (f.has("grace")) who.append(badge("re-call within " + Math.ceil((card.graceMs || 0) / 1000) + " s"));
      if (f.has("taken")) who.append(badge("taken by " + card.takenBy));
      if (f.has("lost")) who.append(badge("Lost vs " + card.lostVs));
      if (f.has("afk")) who.append(badge(styleBadge("afk") || "AFK"));
      el.append(who);

      if (card.eta != null) el.append(h("span", { class: "cq-eta", "data-base": card.eta, "data-prefix": "~" }, "~" + fmt(card.eta)));

      const acts = h("div", { class: "cq-acts" });
      if (card.id) {
        const ri = regular.findIndex((c) => c.id === card.id);
        if (admin) {
          // Chain mode: every target is Outside, so there is nothing to pick.
          if (lastState && lastState.mode !== "chain") acts.append(this.targetPicker(card));
          if (ri > 0) acts.append(h("button", { title: "Move up", onclick: () => reorder(card.id, ri - 1) }, "▲"));
          if (ri >= 0 && ri < regular.length - 1) acts.append(h("button", { title: "Move down", onclick: () => reorder(card.id, ri + 1) }, "▼"));
        } else if (mine && card.target !== "outside") {
          acts.append(h("button", { onclick: () => act({ type: "setTarget", slotId: card.id, target: "outside" }) }, "Outside"));
        }
        if (admin || mine) acts.append(twoTap("✕", "Remove?", () => act({ type: "leave", slotId: card.id })));
        // Drag to reorder (desktop). Torn PDA uses the arrows.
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
            if (id && id !== card.id) reorder(id, ri);
          });
        }
      }
      el.append(acts);
      return el;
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
      return h(
        "div",
        { class: "cq-copy" },
        h("button", { class: "cq-copy-btn", title: "Copy the queue to paste in faction chat", onclick: () => copyQueue(st) }, "📋 Copy queue"),
        this.copyLine != null ? copyBox(this.copyLine) : null
      );
    },

    // Full control and Chain watchers: who has the panel open right now. Can be hidden.
    whosOn(names) {
      const open = store.get("showOnline", true);
      const head = h(
        "div",
        { class: "cq-online-head", onclick: () => (store.set("showOnline", !open), this.render()) },
        h("b", {}, "Who's on (" + names.length + ")"),
        h("span", { class: "cq-muted" }, open ? "hide" : "show")
      );
      const box = h("div", { class: "cq-online" }, head);
      if (open) {
        const me = ((lastState && lastState.you) || {}).name;
        box.append(
          names.length
            ? h("div", { class: "cq-online-list" }, names.map((n) => h("span", { class: n === me ? "cq-on cq-mine" : "cq-on" }, n)))
            : h("div", { class: "cq-muted" }, "Nobody has the panel open.")
        );
      }
      return box;
    },

    // Leader and Chain watchers: add a player, clear the queue.
    adminBar() {
      const known = new Set(store.get("members", []));
      const st = lastState || {};
      if (st.settings) for (const n of st.settings.names) known.add(n);
      const listId = "cq-member-list";
      const input = h("input", { type: "text", placeholder: "Player name", list: listId, size: "14" });
      const add = () => {
        const owner = input.value.trim();
        if (!owner) return;
        input.value = "";
        input.blur();
        act({ type: "admin", action: "add", owner });
      };
      input.addEventListener("keydown", (e) => {
        if (e.key === "Enter") add();
      });
      return h(
        "div",
        { class: "cq-admin" },
        h("datalist", { id: listId }, [...known].sort().map((n) => h("option", { value: n }))),
        input,
        h("button", { onclick: add }, "Add to queue"),
        twoTap("Clear queue", "Clear all cards?", () => act({ type: "admin", action: "clear" }))
      );
    },

    // Leader, Co-leader and Full control: who gets which powers, and a sound test.
    settings(set) {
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
      // Plays even when muted: it is a test.
      const test = (sound) => () => {
        audio.unlock();
        const go = () => audio.play(SOUNDS[sound]) || (status.textContent = "Sound is blocked by the browser. Tap the page and try again.");
        if (audio.ready()) go();
        else setTimeout(go, 150); // the browser needs a moment to turn sound on
      };
      return h(
        "div",
        { class: "cq-settings" },
        h("b", {}, "Full control"),
        h(
          "div",
          { class: "cq-muted" },
          "Gives specific users control over the chain queue, allowing them to add/remove and reorder. Add them by name, separated by a comma"
        ),
        leaders,
        h("b", { style: "display:block;margin-top:10px" }, "Chain watchers"),
        h(
          "div",
          { class: "cq-muted" },
          "Same queue control (add/remove, reorder, change targets), without access to Settings. Add them by name, separated by a comma"
        ),
        names,
        h("button", { class: "cq-main", onclick: save }, "Save"),
        h("b", { style: "display:block;margin-top:10px" }, "Sound test"),
        h("div", { class: "cq-muted" }, "Plays on this device only, even when muted."),
        h("button", { class: "cq-test-beep", onclick: test("ready") }, "Test beep (1:10)"),
        h("button", { class: "cq-test-alarm", onclick: test("risk") }, "Test alarm (0:30)"),
        status
      );
    },

    // Leader and Chain watchers: a page part some member could not read.
    healthWarning(list) {
      const parts = list.map((x) => (HEALTH_NAMES[x.part] || x.part) + " (seen by " + x.by + ", " + ago(x.ago) + ")");
      return h(
        "div",
        { class: "cq-health" },
        h("b", {}, "Chain Queue can't read: "),
        parts.join("; ") + ". ",
        "CAT or Torn may have changed its page. Tell Hashul. Meanwhile, watch the chain timer yourself."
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
        return h(
          "div",
          { class: "cq-ubar" },
          h("div", { class: p >= 80 ? "cq-ufill cq-uwarn" : "cq-ufill", style: "width:" + p.toFixed(1) + "%" })
        );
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
        h("b", {}, "Server usage today"),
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
  function styleCss(keys) {
    const styles = config.styles || {};
    const out = {};
    for (const k of keys) for (const [p, v] of Object.entries(styles[k] || {})) if (CSS_KEYS[p]) out[CSS_KEYS[p]] = v;
    return Object.entries(out)
      .map(([p, v]) => p + ":" + String(v).replace(/[;{}<>]/g, ""))
      .join(";");
  }
  function styleBadge(key) {
    const s = (config.styles || {})[key];
    return s && typeof s.badge === "string" ? s.badge : null;
  }

  function badge(text, gold) {
    return h("span", { class: gold ? "cq-badge cq-gold" : "cq-badge" }, text);
  }

  // A button that needs a second tap within 3 s (no browser dialogs).
  function twoTap(label, sure, action) {
    const b = h("button", { class: "cq-x" }, label);
    let armed = false;
    let timer = null;
    b.addEventListener("click", (e) => {
      e.stopPropagation();
      if (!armed) {
        armed = true;
        b.textContent = sure;
        b.classList.add("cq-armed");
        timer = setTimeout(() => {
          armed = false;
          b.textContent = label;
          b.classList.remove("cq-armed");
        }, 3000);
        return;
      }
      clearTimeout(timer);
      action();
    });
    return b;
  }

  const ACT_ERRORS = {
    forbidden: "Not allowed.",
    no_slot: "That card is gone (the hit already landed?).",
    bad_reorder: "Cannot move that card.",
    bad_add: "Unknown player name.",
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
  }

  function reorder(slotId, toIndex) {
    act({ type: "admin", action: "reorder", slotId, toIndex });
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

  // Timer and time estimates count down locally between updates (no extra requests).
  setInterval(() => {
    if (!ui.root || !stateAt) return;
    const gone = (Date.now() - stateAt) / 1000;
    for (const el of ui.root.querySelectorAll("[data-base]")) {
      el.textContent = (el.getAttribute("data-prefix") || "") + fmt(Number(el.getAttribute("data-base")) - gone);
    }
    checkAlerts();
  }, 1000);

  // ---------- Step 5: alerts ----------
  // 1:10: the next card flickers for everyone. Its owner hears a beep every 10 s until the hit or 0:30.
  //       "Outside hit needed": everyone hears it.
  // 0:30: the whole panel flashes red and everyone hears one alarm.
  // A missed turn: the owner stays first and the card keeps flickering.
  // The panel uses its own countdown, so alerts fire on time between updates. The worker's alert is the backup.

  function soundOn() {
    const d = !(config.flags && config.flags.soundDefault === false);
    return !!store.get("sound", d);
  }

  // Sounds are made here with the Web Audio API: no sound file, no request.
  const audio = {
    ctx: null,
    unlock() {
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
      if (!this.ready()) return false;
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
        if (store.get("consent", null) === "accepted" && !audio.ready()) audio.unlock();
      },
      { capture: true, passive: true }
    );
  }

  function alertPhase(st) {
    if (!st || !st.chain || !st.chain.count) return null;
    const tm = config.timings || {};
    if (st.chain.timer == null) return st.alert || null;
    const t = Math.max(0, st.chain.timer - (Date.now() - stateAt) / 1000);
    if (t <= (tm.alarmAt != null ? tm.alarmAt : 30)) return "atRisk";
    if (t <= (tm.flickerAt != null ? tm.flickerAt : 70)) return "getReady";
    return null;
  }

  // Colors from the config styles (yourTurn, atRisk). Only plain color values are used.
  function colorOf(v) {
    const m = String(v || "").match(/#[0-9a-fA-F]{3,8}\b|rgba?\([0-9.,\s%]+\)/);
    return m ? m[0] : null;
  }

  const alertState = { key: null, lastBeep: 0, alarmed: false };
  function checkAlerts() {
    const root = ui.root;
    const st = ui.phase === "live" ? lastState : null;
    const phase = alertPhase(st);
    const first = st && st.slots ? st.slots[0] : null;

    if (root) {
      const styles = config.styles || {};
      const turn = styles.yourTurn || {};
      const vars = {
        "--cq-turn-border": colorOf(turn.border),
        "--cq-turn-bg": colorOf(turn.background),
        "--cq-risk": colorOf((styles.atRisk || {}).color),
      };
      for (const [k, v] of Object.entries(vars)) if (v) root.style.setProperty(k, v);
      root.classList.toggle("cq-risk", phase === "atRisk");
      const flicker = !!first && (phase === "getReady" || phase === "atRisk" || (!!first.id && first.missed > 0));
      for (const el of root.querySelectorAll(".cq-card.cq-turn")) if (el.getAttribute("data-i") !== "0" || !flicker) el.classList.remove("cq-turn");
      const el = root.querySelector('.cq-card[data-i="0"]');
      if (el && flicker) el.classList.add("cq-turn");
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
    const mine = !!first.owner && first.owner === you.name;
    const everyone = (first.flags || []).includes("outsideNeeded");
    const now = Date.now();
    const every = ((config.timings && config.timings.beepRepeatSeconds) || 10) * 1000;
    if (phase === "getReady" && (mine || everyone) && now - alertState.lastBeep >= every) {
      if (audio.play(SOUNDS.ready)) alertState.lastBeep = now;
    }
    if (phase === "atRisk" && !alertState.alarmed) {
      if (audio.play(SOUNDS.risk)) alertState.alarmed = true;
    }
  }

  function accept() {
    store.set("consent", "accepted");
    audio.unlock(); // the Accept click counts as the tap that unlocks sound
    ui.render();
    if (onWarPage()) link.start();
  }

  function decline() {
    store.set("consent", "declined");
    link.stop();
    ui.render();
  }

  // ---------- start: only on the war page, re-attach when Torn rebuilds it ----------
  function onWarPage() {
    return /#\/war\//.test(location.hash) || !!document.querySelector((config.selectors && config.selectors.panelAnchor) || ".faction-war");
  }

  // The link, the readers and the panel run on every war page view (player list and chain view).
  function tick() {
    const war = onWarPage();
    if (war) ui.mount();
    const wanted = war && store.get("consent", null) === "accepted";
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
  new MutationObserver((muts) => {
    if (ui.root && muts.every((m) => ui.root.contains(m.target))) return;
    tick();
  }).observe(document.body, {
    childList: true,
    subtree: true,
    characterData: true,
    attributes: true,
    attributeFilter: ["data-call-state", "class", "data-cat-status"],
  });
  window.addEventListener("hashchange", tick);
  tick();
  console.log(TAG, "v" + VERSION, "loaded,", isPDA ? "Torn PDA (long-poll)" : "desktop (stream)");
})();
