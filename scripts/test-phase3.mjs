import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";

const ROOT_DIR = process.cwd();

function makeStorage(quotaLimit = Infinity) {
  const store = new Map();
  let used = 0;
  return {
    get length() {
      return store.size;
    },
    key(i) {
      return Array.from(store.keys())[i] ?? null;
    },
    getItem(k) {
      const ks = String(k);
      return store.has(ks) ? store.get(ks) : null;
    },
    setItem(k, v) {
      const ks = String(k);
      const vs = String(v);
      const prevLen = store.has(ks) ? store.get(ks).length : 0;
      const nextUsed = used - prevLen + vs.length;
      if (nextUsed > quotaLimit) {
        const err = new Error("QuotaExceededError");
        err.name = "QuotaExceededError";
        throw err;
      }
      used = nextUsed;
      store.set(ks, vs);
    },
    removeItem(k) {
      const ks = String(k);
      if (store.has(ks)) {
        used -= store.get(ks).length;
        store.delete(ks);
      }
    },
    clear() {
      store.clear();
      used = 0;
    },
    _keys() {
      return Array.from(store.keys());
    }
  };
}

function makeEventTarget() {
  const listeners = new Map();
  return {
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    dispatchEvent(ev) {
      for (const fn of listeners.get(ev.type) || []) {
        fn(ev);
      }
    }
  };
}

function makeBaseContext(overrides = {}) {
  const docTarget = makeEventTarget();
  const localStorage = overrides.localStorage || makeStorage();
  const sessionStorage = overrides.sessionStorage || makeStorage();
  const ctx = {
    console,
    setTimeout,
    clearTimeout,
    Date,
    Math,
    JSON,
    Array,
    Object,
    String,
    Number,
    Boolean,
    RegExp,
    Map,
    Set,
    Promise,
    AbortController,
    CustomEvent: class CustomEvent {
      constructor(type, init = {}) {
        this.type = type;
        this.detail = init.detail;
      }
    },
    localStorage,
    sessionStorage,
    atob,
    btoa,
    document: Object.assign(docTarget, {
      readyState: "complete",
      documentElement: { setAttribute() {} },
      querySelector() { return null; },
      currentScript: null
    }, overrides.document || {}),
    location: overrides.location || {
      href: "https://rightaware.com/account.html",
      pathname: "/account.html",
      search: "",
      replace(u) { this._replaced = u; }
    },
    fetch: overrides.fetch || (async () => ({ ok: false, status: 500, json: async () => ({}) })),
    ...overrides.extra
  };
  ctx.window = ctx;
  ctx.self = ctx;
  if (ctx.location && !Object.getOwnPropertyDescriptor(ctx.location, "href")) {
    // plain object already mutable
  }
  return vm.createContext(ctx);
}

function runScript(ctx, relPath) {
  const code = fs.readFileSync(path.join(ROOT_DIR, relPath), "utf8");
  vm.runInContext(code, ctx, { filename: relPath });
}

// 1. js/ai.js: turnstileErrored ReferenceError fix + guest quota sync
async function testAiJs() {
  const ctx = makeBaseContext({
    fetch: async () => ({
      ok: false,
      status: 403,
      json: async () => ({ ok: false, code: "captcha_invalid" })
    })
  });
  ctx.RA_CONFIG = { AI_ENDPOINT: "/api/ai/chat" };
  ctx.RA_FEATURES = { aiConnected: true };
  ctx.RA_TURNSTILE = { errored: true };
  ctx.RA_RIGHTS_DETAIL = [];

  runScript(ctx, "js/chat-state.js");
  runScript(ctx, "js/ai.js");

  const r1 = await ctx.RA_AI.ask("What are my rights?");
  assert.equal(r1.captchaNeeded, true);
  assert.equal(r1.code, "captcha_invalid");
  assert.equal(r1.captchaErrored, true);

  ctx.RA_TURNSTILE.errored = false;
  ctx.fetch = async () => ({
    ok: true,
    status: 200,
    json: async () => ({ ok: true, text: "Answer", links: [], isGuest: true, guestAttempts: 2 })
  });
  const r2 = await ctx.RA_AI.ask("Tell me about bail");
  assert.equal(r2.ok, true);
  assert.equal(ctx.RA_CHAT_STATE.getGuestPromptCount(), 2);
  console.log("[PASS] js/ai.js Turnstile & quota sync tests passed");
}

// 2. js/auth.js: role-resolution race + SIGNED_OUT purge + subdirectory redirects
async function testAuthJs() {
  const ls = makeStorage();
  const ss = makeStorage();
  ls.setItem("ra_profile", JSON.stringify({ name: "Ada" }));
  ls.setItem("ra_saved", "[]");
  ls.setItem("ra_notifications", "[]");
  ls.setItem("ra_consultations_remote", "[]");
  ls.setItem("ra_ai_sessions_u1", "[]");
  ls.setItem("ra_guest_state", JSON.stringify({ count: 2, ts: Date.now() }));
  ls.setItem("ra_guest_prompt_count", "2");
  ls.setItem("sb-proj-auth-token", "secret");
  ss.setItem("ra_pending_chat", "[]");

  let resolveRolesRpc;
  let authChangeCallback = null;
  let replacedUrl = null;
  const loc = {
    _href: "https://rightaware.com/rights/topic.html?id=tenancy",
    get href() { return this._href; },
    set href(v) { this._href = v; },
    pathname: "/rights/topic.html",
    search: "?id=tenancy",
    replace(u) { replacedUrl = u; }
  };

  const ctx = makeBaseContext({
    localStorage: ls,
    sessionStorage: ss,
    location: loc,
    document: {
      currentScript: { src: "https://rightaware.com/js/auth.js?v=db7" }
    }
  });
  ctx.RA_SUPA = {
    ready: true,
    client: {
      rpc() {
        return new Promise((r) => { resolveRolesRpc = r; });
      },
      from() {
        return { select: async () => ({ data: [], error: null }) };
      },
      auth: {
        async getSession() { return { data: { session: null } }; },
        async signOut() { return { error: null }; },
        onAuthStateChange(cb) { authChangeCallback = cb; }
      }
    }
  };

  runScript(ctx, "js/auth.js");

  // Subdirectory redirect check from /rights/topic.html?id=tenancy when signed out
  ctx.RA_AUTH.guard();
  assert.equal(
    loc.href,
    "https://rightaware.com/login.html?next=rights%2Ftopic.html%3Fid%3Dtenancy",
    "guard() from /rights/* must redirect to root login.html and preserve rights/topic.html?id=tenancy"
  );

  // Mirror session -> in-flight fetchRole -> SIGNED_OUT before fetchRole finishes -> stale role MUST NOT resurrect user
  ctx.RA_AUTH.mirrorSession({ id: "u1", email: "admin@example.com", user_metadata: { name: "Admin" } });
  const rolePromise = ctx.RA_AUTH.fetchRole();

  authChangeCallback("SIGNED_OUT", null);
  assert.equal(ctx.RA_AUTH.current(), null, "SIGNED_OUT must clear current user immediately");
  assert.equal(ls._keys().length, 0, "SIGNED_OUT must purge all personal localStorage keys, left: " + ls._keys().join(","));
  assert.equal(ss._keys().length, 0, "SIGNED_OUT must purge sessionStorage keys");

  resolveRolesRpc({ data: ["admin"], error: null });
  const staleRes = await rolePromise;
  assert.equal(staleRes, "user");
  assert.equal(ls.getItem("ra_demo_user"), null, "In-flight fetchRole resolving after SIGNED_OUT must NOT resurrect user session");

  await ctx.RA_AUTH.handleLogoutClick(null, "index.html");
  assert.equal(replacedUrl, "https://rightaware.com/index.html", "Logout from /rights/* must resolve relative to site root");

  console.log("[PASS] js/auth.js race, SIGNED_OUT purge & subdirectory redirect tests passed");
}

// 3. js/i18n.js: language switching + MutationObserver non-reversion + loop guard
async function testI18nJs() {
  const observerRecords = [];
  let observerCb = null;
  let takeRecordsCalls = 0;

  class MockMutationObserver {
    constructor(cb) { observerCb = cb; }
    observe() {}
    takeRecords() {
      takeRecordsCalls++;
      return observerRecords.splice(0);
    }
  }

  function makeTextNode(val) {
    return {
      nodeType: 3,
      _v: val,
      parentNode: null,
      get nodeValue() { return this._v; },
      set nodeValue(next) {
        this._v = next;
        observerRecords.push({ type: "characterData", target: this });
      }
    };
  }
  function makeElement(tag, children = []) {
    const el = {
      nodeType: 1,
      tagName: tag.toUpperCase(),
      childNodes: children,
      attributes: new Map(),
      classList: { contains: () => false },
      hasAttribute(k) { return this.attributes.has(k); },
      getAttribute(k) { return this.attributes.get(k) ?? null; },
      setAttribute(k, v) { this.attributes.set(k, String(v)); },
      contains(target) {
        if (target === el) return true;
        return children.some((c) => c === target || (c.contains && c.contains(target)));
      }
    };
    children.forEach((c) => { c.parentNode = el; });
    return el;
  }

  const loginText = makeTextNode("Log In");
  const btn = makeElement("button", [loginText]);
  const body = makeElement("body", [btn]);

  const ctx = makeBaseContext({
    document: {
      body,
      readyState: "complete",
      querySelector() { return null; }
    },
    extra: {
      MutationObserver: MockMutationObserver
    }
  });
  ctx.RA_I18N = {
    meta: {
      defaultLang: "en",
      languages: [
        { id: "en", label: "English" },
        { id: "pcm", label: "Pidgin" },
        { id: "yo", label: "Yoruba" }
      ]
    },
    strings: {
      "nav.login": { en: "Log In", pcm: "Enter Account", yo: "Wọlé" }
    }
  };

  runScript(ctx, "js/i18n.js");
  assert.equal(loginText.nodeValue, "Log In");

  ctx.RA_I18N_API.setLang("pcm");
  assert.equal(loginText.nodeValue, "Enter Account");
  ctx.RA_I18N_API.setLang("yo");
  assert.equal(loginText.nodeValue, "Wọlé");
  assert(takeRecordsCalls >= 2, "apply() must call obs.takeRecords() to prevent self-feedback loops");

  // External app mutates text to "Signing in…" while in Yoruba -> MutationObserver must NOT revert it!
  loginText.nodeValue = "Signing in…";
  observerCb([{ type: "characterData", target: loginText }]);
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(loginText.nodeValue, "Signing in…", "External mutation must NOT be reverted to stale text");

  // Switching back to English keeps the app-mutated "Signing in…" instead of clobbering it
  ctx.RA_I18N_API.setLang("en");
  assert.equal(loginText.nodeValue, "Signing in…");

  // Fresh untranslated node added dynamically while in Yoruba gets translated cleanly
  const btn2Text = makeTextNode("Log In");
  const btn2 = makeElement("button", [btn2Text]);
  body.childNodes.push(btn2);
  btn2.parentNode = body;
  ctx.RA_I18N_API.setLang("yo");
  observerCb([{ type: "childList", addedNodes: [btn2] }]);
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(btn2Text.nodeValue, "Wọlé");

  console.log("[PASS] js/i18n.js switching & MutationObserver non-reversion tests passed");
}

// 4. js/chat-state.js: QuotaExceeded trim, cross-session turn settle, expired fixed-window clear
async function testChatStateJs() {
  const ls = makeStorage(1800);
  const ss = makeStorage();
  const ctx = makeBaseContext({ localStorage: ls, sessionStorage: ss });

  runScript(ctx, "js/chat-state.js");

  // Expired quota (>24h) clears both localStorage & sessionStorage
  const expiredTs = Date.now() - (25 * 60 * 60 * 1000);
  ls.setItem("ra_guest_state", JSON.stringify({ count: 3, ts: expiredTs }));
  ls.setItem("ra_guest_prompt_count", "3");
  ss.setItem("ra_guest_prompt_count", "3");
  assert.equal(ctx.RA_CHAT_STATE.getGuestPromptCount(), 0);
  assert.equal(ls.getItem("ra_guest_prompt_count"), null);
  assert.equal(ss.getItem("ra_guest_prompt_count"), null);

  // Create session A + pending turn, switch to session B, then settle session A's turn
  const tA = ctx.RA_CHAT_STATE.createTurn("First question", "10:00");
  ctx.RA_CHAT_STATE.createSession("Second question");
  const updated = ctx.RA_CHAT_STATE.updateTurnAssistant(tA.turnId, "complete", { text: "Settled A" });
  assert.equal(updated.status, "complete");
  assert.equal(updated.text, "Settled A");

  // Fill sessions until QuotaExceededError trims older ones while saving newest
  for (let i = 0; i < 12; i++) {
    const s = ctx.RA_CHAT_STATE.createSession("Prompt " + i);
    ctx.RA_CHAT_STATE.addMessageToActiveSession("user", "Long body ".repeat(15) + i, [], "", "10:01");
    assert(ctx.RA_CHAT_STATE.getSession(s.id), "Latest session must survive LRU quota eviction");
  }

  console.log("[PASS] js/chat-state.js quota, expiry & cross-session turn tests passed");
}

// 5. js/tts-player.js: optional validated Bearer + 401 fallback + playback sequence guard + cache cap
async function testTtsPlayerJs() {
  const seenAuthHeaders = [];
  const audioCreated = [];
  let pendingFetchResolve;
  let fetchMode = "sync";

  const makeJwt = (expOffsetSec) => {
    const header = Buffer.from(JSON.stringify({ alg: "HS256" })).toString("base64url");
    const payload = Buffer.from(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + expOffsetSec })).toString("base64url");
    return `${header}.${payload}.sig`;
  };

  class MockAudio {
    constructor(url) {
      this.url = url;
      this.paused = false;
      audioCreated.push(this);
    }
    play() { return Promise.resolve(); }
    pause() { this.paused = true; }
  }

  let currentSessionToken = null;
  const ctx = makeBaseContext({
    extra: {
      Audio: MockAudio
    },
    fetch: async (_url, opts) => {
      seenAuthHeaders.push((opts.headers && opts.headers.Authorization) || null);
      if (fetchMode === "hang") {
        return new Promise((resolve) => { pendingFetchResolve = resolve; });
      }
      if (opts.headers && opts.headers.Authorization && seenAuthHeaders.length === 3) {
        return { ok: false, status: 401, json: async () => ({ ok: false }) };
      }
      return { ok: true, status: 200, json: async () => ({ ok: true, audio_url: "data:audio/mp3;base64,AA==" }) };
    }
  });
  ctx.RA_CONFIG = { TTS_ENDPOINT: "/api/ai/tts" };
  ctx.RA_SUPA = {
    ready: true,
    client: {
      auth: {
        async getSession() {
          if (!currentSessionToken) return { data: { session: null } };
          return { data: { session: { access_token: currentSessionToken } } };
        }
      }
    }
  };

  runScript(ctx, "js/tts-player.js");

  const makeBtn = () => ({
    disabled: false,
    innerHTML: "",
    firstChild: null,
    attributes: new Map([["data-lang", "en"]]),
    classList: { remove() {}, add() {} },
    getAttribute(k) { return this.attributes.get(k) || null; },
    setAttribute(k, v) { this.attributes.set(k, v); },
    removeAttribute(k) { this.attributes.delete(k); },
    querySelector() { return { textContent: "" }; },
    querySelectorAll() { return [{}, {}]; },
    appendChild() {},
    removeChild() {}
  });

  // A. Expired JWT -> must NOT send Authorization
  currentSessionToken = makeJwt(-60);
  await ctx.RA_TTS_PLAYER.play(makeBtn(), "Text one", "en");
  assert.equal(seenAuthHeaders[0], null, "Expired JWT must not be sent to /api/ai/tts");

  // B. Malformed JWT -> must NOT send Authorization
  currentSessionToken = "not-a-jwt";
  await ctx.RA_TTS_PLAYER.play(makeBtn(), "Text two", "en");
  assert.equal(seenAuthHeaders[1], null, "Malformed JWT must not be sent to /api/ai/tts");

  // C. Valid JWT that gets 401 retries cleanly once without Authorization
  currentSessionToken = makeJwt(3600);
  await ctx.RA_TTS_PLAYER.play(makeBtn(), "Text three", "en");
  assert.equal(seenAuthHeaders[2], "Bearer " + currentSessionToken);
  assert.equal(seenAuthHeaders[3], null, "401 response should retry cleanly without Authorization");

  // D. stop() while fetch in flight must cancel playback of stale response
  const countBeforeStop = audioCreated.length;
  fetchMode = "hang";
  const playPromise = ctx.RA_TTS_PLAYER.play(makeBtn(), "Text four", "en");
  await new Promise((r) => setTimeout(r, 10));
  ctx.RA_TTS_PLAYER.stop();
  pendingFetchResolve({ ok: true, status: 200, json: async () => ({ ok: true, audio_url: "data:audio/mp3;base64,BB==" }) });
  await playPromise;
  assert.equal(audioCreated.length, countBeforeStop, "Stale TTS fetch resolving after stop() must NOT spawn orphaned Audio");

  console.log("[PASS] js/tts-player.js JWT validation, 401 retry & sequence guard tests passed");
}

// 6. signup.html static check: no client verification_source sent
function testSignupNoVerificationSource() {
  const html = fs.readFileSync(path.join(ROOT_DIR, "signup.html"), "utf8");
  assert(!/\bverification_source\s*:/.test(html), "signup.html must not send verification_source from client");
  console.log("[PASS] signup.html verification_source removal check passed");
}

(async () => {
  await testAiJs();
  await testAuthJs();
  await testI18nJs();
  await testChatStateJs();
  await testTtsPlayerJs();
  testSignupNoVerificationSource();
  console.log("ALL PHASE 3 UNIT TESTS PASSED");
})().catch((err) => {
  console.error("Phase 3 unit tests failed:", err);
  process.exit(1);
});
