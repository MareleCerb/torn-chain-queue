// Chain Queue config. Sent to every script as data (never code).
// Change a value here, push to main, and every member gets it without a reinstall.
// Bump `version` on every change so scripts know to reload it.

export const CONFIG = {
  version: "2026-12-09.1",

  // Where CAT Script v3 keeps the member's API key in the page's localStorage (plain text).
  // Read once a day, only after the member clicked Accept. First match wins.
  catKeyStorage: ["cat_api_key_script", "cat_torn_api_key"],

  // CAT and Torn selectors, checked against the saved pages of 2026-12-05
  // (player list view #/war/rank and chain view #/war/chain).
  selectors: {
    panelAnchor: ".faction-war",
    panelAnchorChain: ".chain-attacks-title", // chain view: the panel sits above Recent attacks
    chainCount: ".chain-box-center-stat",
    chainTimer: ".chain-box-timeleft",
    bonusClaimRow: "#cat-bonus-claim-row",
    callButton: ".call-button[data-call-state]",
    myCall: ".call-button.my-call",
    calledTargetIdAttr: "data-cached-member-id",
    calledTargetNameAttr: "data-cached-member-name",
    callStateAttr: "data-call-state",
    enemyRow: "li.enemy[data-cat-uid][data-cat-status]",
    enemyIdAttr: "data-cat-uid",
    enemyOnlineAttr: "data-cat-status",
    enemyStatus: ".status",
    // The status cell shows a hospital countdown ("00:18:45") or a country, so we read its class.
    statusClasses: {
      okay: "Okay",
      hospital: "Hospital",
      traveling: "Traveling",
      abroad: "Abroad",
      jail: "Jail",
      federal: "Federal",
    },
    ownRow: "li.your",
    playerName: ".honor-text:not(.honor-text-svg)",
    factionLink: 'a[href*="step=profile"]',
    warStatusBar: "#cat-war-status-bar",
    // War signal: CAT shows these only during a war. Any of them on the page means "war is on".
    // Plus Torn's own war list on the player list view.
    warSignals: [".faction-war", "#cat-bonus-claim-row", "#cat-war-status-bar", ".call-button[data-call-state]", "li.enemy[data-cat-uid]"],
    killFeedLine: ".cat-kf-line",
    killFeedTag: ".cat-kf-tag",
    killFeedThief: ".cat-kf-thief",
    killFeedVictim: ".cat-kf-victim",
    killFeedTarget: ".cat-kf-target",
    killFeedTime: ".cat-kf-ago",
    killFeedTimeAttr: "data-ts",
    attacksRow: ".chain-attacks-list li",
    attacksNumber: ".attack-number",
    attacksLeft: ".left-player",
    attacksRight: ".right-player",
    attacksNames: ".honor-text",
    attacksRespect: ".respect .value",
    attacksTime: ".time",
    attacksLink: ".link a",
  },

  timings: {
    flickerAt: 70, // seconds left on the chain timer: card flickers + sound
    attackAt: 60, // slot owner starts the attack
    alarmAt: 30, // no hit yet: whole panel flashes red + one alarm sound for everyone
    beepRepeatSeconds: 10, // from 1:10 until the hit (or 0:30), the slot owner hears a beep this often
    chainResetSeconds: 300, // a hit resets the timer to about 5:00 (to confirm in game)
    graceMs: 10000, // un-call grace: card keeps its spot this long with an empty target, then leaves
    claimCheckMs: 30000, // a new call waits this long for its target's status before the hospital check gives up
    hospResendSeconds: 30, // scripts resend a hospital countdown that moved this much (revive, re-hosp)
    hitWaitMs: 6000, // after the chain count goes up, wait this long to learn who hit
    hitMatchMs: 15000, // a kill feed hit (no chain number) matches a chain hit this close in time
    afkAfterMisses: 2, // missed turns before the AFK tag
    staleChainMs: 600000, // no chain report for 10 min: resync the count without moving the queue
    idleWipeHours: 12, // nothing reported this long: delete queue and hits
    pollWaitSeconds: 50, // Torn PDA long-poll: how long one request waits for news
    streamMaxSeconds: 600, // desktop stream: reconnect after this long
    heartbeatSeconds: 20, // desktop stream: keep-alive ping
    sessionHours: 24, // login token lifetime (the API key is checked once per day)
    reportTimerDriftSeconds: 3, // scripts resend the timer only when it drifts this much
    readDelayMs: 250, // scripts read the page this long after it changes (one read per burst)
    killFeedMaxAgeSeconds: 60, // kill feed lines older than this are history, not news
    lostMaxAgeSeconds: 90, // failed attacks ("--" in Recent attacks) older than this are ignored
    attacksBehind: 2, // Recent attacks: report numbered hits down to this far below the chain count
    resyncMinutes: 10, // scripts resend their full picture this often (and after every reconnect)
    shareJitterMs: 2000, // page facts (chain, calls, enemies, hits): wait up to this long, then send only what the worker does not know yet
    healthStableSeconds: 10, // a page part must be missing this long before leaders are warned
    warRefreshSeconds: 180, // during a war, one member says "war is still on" this often
    warOffSeconds: 600, // no "war is on" for this long, and a page says no war: back to chain mode
    presenceGraceSeconds: 90, // "Who's on": a member stays listed this long after their link drops
  },

  slots: { min: 5, max: 10, buffer: 2 },

  // Torn chain bonus hits. In chain mode (no war, no CAT) the worker marks these numbers as BONUS.
  bonusHits: [10, 25, 50, 100, 250, 500, 1000, 2500, 5000, 10000, 25000, 50000, 100000],

  // Cloudflare free plan, per day (resets at 00:00 UTC). Shown to leaders in Settings.
  freePlan: { workerRequests: 100000, durableRequests: 100000, rowsWritten: 100000 },

  // Enemy statuses that allow a hit. Anything else puts a warning tag on the card (the target stays).
  availableStatuses: ["Okay"],

  // If nobody can say who made a hit, count it as the slot owner's hit.
  unknownHitterIsOwner: true,

  roles: {
    fullControl: ["Leader", "Co-leader"],
  },

  // Players with Full control (same as Leader) by default, per faction ID.
  // Used until a leader saves Settings; after that the saved list wins, so leaders can remove them.
  defaultFullControl: {
    50424: ["Hashul"],
  },

  // The Great Stag palette. Panel and cards draw only with these.
  palette: {
    obsidianDeep: "#050505",
    obsidian: "#0D0D0D",
    carbonDeep: "#0F0F0F",
    carbon: "#141414",
    carbonLift: "#202020",
    graphiteDeep: "#171717",
    graphite: "#1C1C1C",
    graphiteSoft: "#232323",
    graphiteLight: "#2C2C2C",
    ashDeep: "#242424",
    ash: "#2A2A2A",
    ashSoft: "#333333",
    ashLight: "#3D3D3D",
    bone: "#F5F5F5",
    boneSoft: "#E8E8E8",
    boneDim: "#DCDCDC",
    mistLight: "#B5B5B5",
    mist: "#A0A0A0",
    mistDim: "#8A8A8A",
    mistFaint: "#6F6F6F",
    goldLightest: "#F2D98A",
    goldLight: "#E8C96A",
    gold: "#C9A84C",
    goldRich: "#B8963F",
    goldDark: "#8A6F2E",
    goldDeep: "#5F4B1F",
    bronzeAsh: "#3A3326",
    mutedGold: "#7A6A3A",
    dustGold: "#A08F5A",
    steelDark: "#1A1D20",
    steel: "#23272B",
    steelLight: "#2F343A",
  },

  styles: {
    normal: { background: "#171717", border: "1px solid #2A2A2A", color: "#B5B5B5" },
    yourTurn: { animation: "flicker", border: "1px solid #C9A84C", background: "#232323" },
    bonus: { border: "2px solid #C9A84C", background: "#3A3326" },
    targetBusy: { border: "2px dashed #A08F5A" }, // target in hospital, abroad, traveling or jail
    taken: { background: "#171717", color: "#6F6F6F" },
    // Red is outside the palette: kept on purpose for the two danger states (owner decision).
    lost: { outline: "2px solid #e03131" },
    afk: { opacity: 0.45, badge: "AFK" },
    empty: { background: "#0F0F0F", border: "1px dashed #333333", color: "#6F6F6F" },
    outsideNeeded: { background: "#141414", border: "1px dashed #C9A84C", color: "#E8E8E8" },
    plus: { background: "#0F0F0F", border: "1px dashed #3D3D3D", color: "#A0A0A0" },
    queueFull: { background: "#141414", border: "1px solid #3A3326", color: "#A08F5A" },
    mine: { nameColor: "#E8C96A" },
    atRisk: { animation: "panelFlash", color: "#e03131" },
  },

  flags: {
    soundDefault: true,
    showEta: true,
  },
};
