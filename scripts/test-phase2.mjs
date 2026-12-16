import assert from "node:assert/strict";
import { createRequire } from "node:module";
import crypto from "node:crypto";

const require = createRequire(import.meta.url);

function createMockRes() {
  let statusCode = 200;
  let body = null;
  let ended = false;
  const headers = Object.create(null);

  const res = {
    setHeader(name, value) {
      headers[name] = value;
      return this;
    },
    getHeader(name) {
      return headers[name];
    },
    status(code) {
      statusCode = code;
      return this;
    },
    json(data) {
      body = data;
      return this;
    },
    end() {
      ended = true;
      return this;
    }
  };

  return { res, getResult: () => ({ status: statusCode, data: body, headers, ended }) };
}

function extractCookieHeader(setCookieHeader) {
  const list = Array.isArray(setCookieHeader) ? setCookieHeader : setCookieHeader ? [setCookieHeader] : [];
  return list.map((c) => c.split(";")[0]).join("; ");
}

async function runPhase1SanityVerifyIdempotency() {
  const savedEnv = {
    PAYSTACK_SECRET_KEY: process.env.PAYSTACK_SECRET_KEY,
    SUPABASE_URL: process.env.SUPABASE_URL,
    SUPABASE_PUBLISHABLE_KEY: process.env.SUPABASE_PUBLISHABLE_KEY,
    SUPABASE_SERVICE_ROLE_KEY: process.env.SUPABASE_SERVICE_ROLE_KEY
  };
  const origFetch = global.fetch;

  try {
    process.env.PAYSTACK_SECRET_KEY = "sk_test_phase2_verify";
    process.env.SUPABASE_URL = "https://mock.supabase.co";
    process.env.SUPABASE_PUBLISHABLE_KEY = "sb_pub_mock";
    process.env.SUPABASE_SERVICE_ROLE_KEY = "sb_svc_mock";

    const ref = "ra_idempotent_ref_01";
    const key = process.env.PAYSTACK_SECRET_KEY;
    const sig = crypto
      .createHmac("sha256", key)
      .update(["v1", ref, "user-1", "user1@example.com", "donation-citizen-tier", "100000", "", ""].join("|"))
      .digest("hex");

    const paymentRow = {
      id: "pay-1",
      user_id: "user-1",
      professional_id: null,
      service: "donation-citizen-tier",
      amount_kobo: 100000,
      reference: ref,
      status: "pending",
      paid_at: null
    };

    let paystackVerifyCalls = 0;
    global.fetch = async (url, opts = {}) => {
      const s = String(url);
      if (s.endsWith("/auth/v1/user")) {
        return { ok: true, status: 200, json: async () => ({ id: "user-1", email: "user1@example.com" }) };
      }
      if (s.includes("/rest/v1/payments")) {
        if ((opts.method || "GET") === "GET") {
          return { ok: true, status: 200, json: async () => [Object.assign({}, paymentRow)] };
        }
        if (opts.method === "PATCH") {
          Object.assign(paymentRow, JSON.parse(opts.body));
          return { ok: true, status: 200, json: async () => [Object.assign({}, paymentRow)] };
        }
      }
      if (s.startsWith("https://api.paystack.co/transaction/verify/")) {
        paystackVerifyCalls++;
        return {
          ok: true,
          status: 200,
          json: async () => ({
            status: true,
            data: {
              status: "success",
              reference: ref,
              amount: 100000,
              currency: "NGN",
              paid_at: "2026-12-16T00:00:00Z",
              customer: { email: "user1@example.com" },
              metadata: {
                user_id: "user-1",
                service: "donation-citizen-tier",
                amount_kobo: 100000,
                professional_id: null,
                consultation_id: null,
                integrity_sig: sig
              }
            }
          })
        };
      }
      throw new Error("Unexpected fetch in Paystack verify sanity test: " + s);
    };

    const verifyHandler = require("../api/paystack/verify.js");

    // Call 1: pending -> successful
    const r1 = createMockRes();
    await verifyHandler(
      { method: "GET", url: "/api/paystack/verify?reference=" + ref, headers: { authorization: "Bearer tok-1" } },
      r1.res
    );
    assert.equal(r1.getResult().status, 200);
    assert.equal(r1.getResult().data.verified, true);
    assert.equal(paystackVerifyCalls, 1);

    // Call 2: already successful -> short-circuits idempotently with 0 Paystack calls
    const r2 = createMockRes();
    await verifyHandler(
      { method: "GET", url: "/api/paystack/verify?reference=" + ref, headers: { authorization: "Bearer tok-1" } },
      r2.res
    );
    assert.equal(r2.getResult().status, 200);
    assert.equal(r2.getResult().data.verified, true);
    assert.equal(r2.getResult().data.alreadyVerified, true);
    assert.equal(paystackVerifyCalls, 1, "Second verify call must not re-hit Paystack");
    console.log("[PASS] Paystack verify double-call idempotency verified");
  } finally {
    global.fetch = origFetch;
    for (const [k, v] of Object.entries(savedEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

async function runCitationNormalizerTests() {
  const {
    normalizeCitationsForTTS,
    normalizeEnglishCitationsForTTS,
    numberToIndigenousWords
  } = await import("../supabase/functions/synthesize-indigenous-speech/citation-normalizer.ts");

  // 1. Prototype lookup guard ("constructor")
  const protoOut = normalizeCitationsForTTS("[Section 35(1), constructor]", "yo");
  assert(!protoOut.includes("function"), "Prototype lookup must never inject Object.prototype.constructor");
  assert(protoOut.includes("constructor"), "Unknown statute literal 'constructor' should pass through safely");

  // 2. Non-greedy unbracketed citation vs trailing prose
  const unbracketedYo = normalizeCitationsForTTS("Under Section 35, you have the right to liberty.", "yo");
  assert(!unbracketedYo.includes("nínú"), "Unbracketed 'Section 35, you have...' must not inject statute connector 'nínú'");
  assert(unbracketedYo.includes("you have the right to liberty."), "Trailing prose must be preserved verbatim");

  const unbracketedEn = normalizeEnglishCitationsForTTS("Under Section 35, you have the right to liberty.");
  assert(!unbracketedEn.includes("of the"), "English unbracketed section must not capture trailing prose as statute");
  assert(unbracketedEn.includes("Section 35, you have the right to liberty."), "English trailing prose preserved");

  const unbracketedKnown = normalizeCitationsForTTS("Section 30 of the ACJA 2015 forbids bail fees.", "yo");
  assert(unbracketedKnown.includes("Ofin Idajo Odaran"), "Known unbracketed statute should still expand phonetically");

  // 3. Alphanumeric subsection ("1a")
  const alphaSubYo = normalizeCitationsForTTS("[Section 35(1a), 1999 Constitution]", "yo");
  assert(alphaSubYo.includes("ẹsẹ oókan a"), `Expected 'ẹsẹ oókan a' in '${alphaSubYo}'`);

  const alphaSubIg = normalizeCitationsForTTS("[Section 35(1a), 1999 Constitution]", "ig");
  assert(alphaSubIg.includes("nkebi otu a"), `Expected 'nkebi otu a' in '${alphaSubIg}'`);

  // 4. Numbers > 50 (full spoken words, not digit-by-digit and not raw digits)
  const yo55 = numberToIndigenousWords(55, "yo");
  const ig72 = numberToIndigenousWords(72, "ig");
  const ha112 = numberToIndigenousWords(112, "ha");
  assert.notEqual(yo55, "aárùn-ún aárùn-ún", "55 in Yoruba must not degrade to digit-by-digit");
  assert.equal(yo55, "márùndínlọ́gọ́ta");
  assert.equal(ig72, "iri asaa na abụọ");
  assert.equal(ha112, "ɗari da goma sha biyu");

  const proseNums = normalizeCitationsForTTS("Call 112 within 72 hours after 1999.", "ig");
  assert(proseNums.includes("otu narị na iri na abụọ"), "112 should expand in Igbo");
  assert(proseNums.includes("iri asaa na abụọ"), "72 should expand in Igbo");
  assert(proseNums.includes("1999"), "4-digit year 1999 must remain intact");

  console.log("[PASS] citation-normalizer.ts tests passed");
}

function makeMockSupabaseForTts(opts = {}) {
  const leaseQueue = Array.isArray(opts.leaseQueue) ? [...opts.leaseQueue] : ["11111111-1111-4111-8111-111111111111"];
  const calls = { acquireLease: 0, updates: [], hitCount: 0, authLookups: 0 };
  const state = {
    cacheRow: opts.initialCacheRow || null
  };

  const client = {
    auth: {
      async getUser(token) {
        calls.authLookups++;
        if (token === "valid-user-jwt") return { data: { user: { id: "user-123" } }, error: null };
        return { data: { user: null }, error: { message: "invalid token" } };
      }
    },
    storage: {
      from() {
        return {
          async upload(filePath) {
            return { error: opts.uploadError || null, data: { path: filePath } };
          },
          getPublicUrl(filePath) {
            return { data: { publicUrl: "https://cdn.example.supabase.co/storage/v1/object/public/legal-audio-assets/" + filePath } };
          }
        };
      }
    },
    async rpc(name) {
      if (name === "increment_tts_hit_count") {
        calls.hitCount++;
        return { data: null, error: null };
      }
      if (name === "acquire_tts_lease") {
        calls.acquireLease++;
        return { data: leaseQueue.length ? leaseQueue.shift() : null, error: null };
      }
      return { data: null, error: null };
    },
    from(table) {
      assert.equal(table, "tts_audio_cache");
      const queryCtx = { filters: Object.create(null), action: "select", updatePayload: null };
      const builder = {
        select() {
          if (queryCtx.action !== "update") queryCtx.action = "select";
          return builder;
        },
        update(payload) {
          queryCtx.action = "update";
          queryCtx.updatePayload = payload;
          return builder;
        },
        eq(col, val) {
          queryCtx.filters[col] = val;
          return builder;
        },
        async maybeSingle() {
          return { data: state.cacheRow, error: null };
        },
        then(resolve, reject) {
          if (queryCtx.action === "update") {
            calls.updates.push({
              payload: queryCtx.updatePayload,
              filters: Object.assign({}, queryCtx.filters)
            });
            if (opts.staleOnUpdate || (opts.activeLeaseToken && queryCtx.filters.lease_token !== opts.activeLeaseToken)) {
              return Promise.resolve({ data: [], error: null }).then(resolve, reject);
            }
            if (state.cacheRow) Object.assign(state.cacheRow, queryCtx.updatePayload);
            return Promise.resolve({ data: [{ id: "row-1" }], error: null }).then(resolve, reject);
          }
          return Promise.resolve({ data: state.cacheRow ? [state.cacheRow] : [], error: null }).then(resolve, reject);
        }
      };
      return builder;
    }
  };

  return { client, calls, state };
}

async function runEdgeFunctionTests() {
  const { createSynthesizeHandler } = await import("../supabase/functions/synthesize-indigenous-speech/handler.ts");
  const { createSendContactEmailHandler } = await import("../supabase/functions/send-contact-email/handler.ts");

  // --- synthesize-indigenous-speech tests ---
  {
    const env = {
      SUPABASE_URL: "https://mock.supabase.co",
      SUPABASE_SERVICE_ROLE_KEY: "svc-secret-token"
    };
    const mockDb = makeMockSupabaseForTts();
    const handler = createSynthesizeHandler({
      createClient: () => mockDb.client,
      getEnv: (k) => env[k],
      pollAttempts: 2,
      pollIntervalMs: 5
    });

    // 1. OPTIONS preflight
    const optRes = await handler(new Request("https://edge.local/tts", {
      method: "OPTIONS",
      headers: { origin: "https://rightaware.com" }
    }));
    assert.equal(optRes.status, 204);
    assert.equal(optRes.headers.get("Access-Control-Allow-Origin"), "https://rightaware.com");

    // 2. Unauthenticated rejected -> 401
    const unauthRes = await handler(new Request("https://edge.local/tts", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: "Hello", language: "en" })
    }));
    assert.equal(unauthRes.status, 401);

    // 3. Missing NAIJA_SPEECH_API_KEY fails BEFORE acquire_tts_lease
    const noKeyRes = await handler(new Request("https://edge.local/tts", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer valid-user-jwt" },
      body: JSON.stringify({ text: "Know your rights", language: "en" })
    }));
    assert.equal(noKeyRes.status, 503);
    assert.equal(mockDb.calls.acquireLease, 0, "Missing API key must not acquire/leak TTS lease");
  }

  // 4. Stale fencing-token update rejection
  {
    const env = {
      SUPABASE_URL: "https://mock.supabase.co",
      SUPABASE_SERVICE_ROLE_KEY: "svc-secret-token",
      NAIJA_SPEECH_API_KEY: "naija-key-123"
    };
    const mockDb = makeMockSupabaseForTts({
      leaseQueue: ["aaaa1111-1111-4111-8111-111111111111"],
      activeLeaseToken: "bbbb2222-2222-4222-8222-222222222222" // Worker B already reclaimed lease!
    });
    const handler = createSynthesizeHandler({
      createClient: () => mockDb.client,
      getEnv: (k) => env[k],
      fetchFn: async () => new Response(new Uint8Array([1, 2, 3]), { status: 200 })
    });

    const staleRes = await handler(new Request("https://edge.local/tts", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer svc-secret-token" },
      body: JSON.stringify({ text: "Section 35", language: "yo" })
    }));
    assert.equal(staleRes.status, 409);
    const staleJson = await staleRes.json();
    assert.equal(staleJson.code, "stale_lease");
    assert.equal(mockDb.calls.updates[0].filters.lease_token, "aaaa1111-1111-4111-8111-111111111111");
  }

  // 5. Fetch timeout aborts cleanly and writes failed status WITH matching lease_token
  {
    const env = {
      SUPABASE_URL: "https://mock.supabase.co",
      SUPABASE_SERVICE_ROLE_KEY: "svc-secret-token",
      NAIJA_SPEECH_API_KEY: "naija-key-123"
    };
    const mockDb = makeMockSupabaseForTts({
      leaseQueue: ["cccc3333-3333-4333-8333-333333333333"],
      activeLeaseToken: "cccc3333-3333-4333-8333-333333333333"
    });
    const handler = createSynthesizeHandler({
      createClient: () => mockDb.client,
      getEnv: (k) => env[k],
      fetchTimeoutMs: 25,
      fetchFn: (_url, init = {}) => new Promise((_, reject) => {
        if (init.signal) {
          init.signal.addEventListener("abort", () => {
            const err = new Error("The operation was aborted");
            err.name = "AbortError";
            reject(err);
          });
        }
      })
    });

    const timeoutRes = await handler(new Request("https://edge.local/tts", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer valid-user-jwt" },
      body: JSON.stringify({ text: "Timeout test", language: "ig" })
    }));
    assert.equal(timeoutRes.status, 504);
    assert.equal(mockDb.calls.updates.length, 1);
    assert.equal(mockDb.calls.updates[0].payload.status, "failed");
    assert.equal(mockDb.calls.updates[0].filters.lease_token, "cccc3333-3333-4333-8333-333333333333");
  }

  // --- send-contact-email tests ---
  {
    const env = {
      CONTACT_WEBHOOK_SECRET: "whsec_test_12345",
      RESEND_API_KEY: "re_test_12345",
      SUPPORT_EMAIL: "support@rightaware.ng"
    };
    const resendPayloads = [];
    const contactHandler = createSendContactEmailHandler({
      getEnv: (k) => env[k],
      fetchFn: async (_url, init) => {
        resendPayloads.push(JSON.parse(init.body));
        return new Response(JSON.stringify({ id: "email_1" }), { status: 200 });
      }
    });

    const rNoAuth = await contactHandler(new Request("https://edge.local/contact", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Ada", email: "ada@example.com", message: "Help" })
    }));
    assert.equal(rNoAuth.status, 401);

    const rHoney = await contactHandler(new Request("https://edge.local/contact", {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-webhook-secret": "whsec_test_12345" },
      body: JSON.stringify({ name: "Bot", email: "bot@example.com", message: "Spam", website: "http://spam.invalid" })
    }));
    assert.equal(rHoney.status, 200);
    assert.equal((await rHoney.json()).ignored, true);
    assert.equal(resendPayloads.length, 0);

    const rValid = await contactHandler(new Request("https://edge.local/contact", {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-webhook-secret": "whsec_test_12345" },
      body: JSON.stringify({ name: "<script>Ada</script>", email: "ada@example.com", topic: "Tenancy", message: "Need <b>info</b>" })
    }));
    assert.equal(rValid.status, 200);
    assert.equal(resendPayloads.length, 1);
    assert(resendPayloads[0].html.includes("&lt;script&gt;Ada&lt;/script&gt;"));
    assert(!resendPayloads[0].html.includes("<script>"));
  }

  console.log("[PASS] Edge Functions (synthesize-indigenous-speech + send-contact-email) tests passed");
}

async function runAiChatTests() {
  const chatHandler = require("../api/ai/chat.js");
  const { containsAny, findKnowledge, resetBuckets } = chatHandler._internals;
  resetBuckets();

  const savedEnv = {
    AI_API_KEY: process.env.AI_API_KEY,
    SUPABASE_URL: process.env.SUPABASE_URL,
    SUPABASE_SERVICE_ROLE_KEY: process.env.SUPABASE_SERVICE_ROLE_KEY,
    SUPABASE_PUBLISHABLE_KEY: process.env.SUPABASE_PUBLISHABLE_KEY,
    GUEST_HMAC_SECRET: process.env.GUEST_HMAC_SECRET
  };
  const origFetch = global.fetch;

  try {
    process.env.AI_API_KEY = "AIzaTestMockKey123";
    process.env.GUEST_HMAC_SECRET = "guest-hmac-secret-test";

    // 1. Word-boundary "rent" non-match vs genuine tenancy match
    assert.equal(containsAny("I have a different question about my current parent", ["rent"]), false);
    assert.equal(containsAny("My landlord raised my rent", ["rent"]), true);
    const nonRent = findKnowledge("I have a different question about my current parent");
    assert(!nonRent.laws.some((l) => l.id === "tenancy-law-2011"), "'different/current/parent' must NOT match tenancy-law-2011");

    // 2. "What is RightAware?" fallback must describe RightAware, NOT Police Rights
    const kbPlatform = findKnowledge("What is RightAware?");
    assert(!kbPlatform.rights.some((r) => r.id === "police"), "'What is RightAware?' must not keyword-match 'police' via stopword 'What'");

    delete process.env.SUPABASE_URL;
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    global.fetch = async () => ({ ok: false, status: 503, text: async () => "unavailable" });

    const platMock = createMockRes();
    await chatHandler(
      {
        method: "POST",
        ip: "127.0.0.10",
        headers: { origin: "http://localhost:3005" },
        body: { message: "What is RightAware?" }
      },
      platMock.res
    );
    const platOut = platMock.getResult();
    assert.equal(platOut.status, 200);
    assert.equal(platOut.data.model, "platform-fallback");
    assert(platOut.data.text.includes("RightAware"), "Platform fallback text should describe RightAware");
    assert(!platOut.data.text.includes("Police & Arrest Rights"), "Platform fallback must not serve Police Rights");
    assert.equal(platOut.headers["Access-Control-Allow-Origin"], "http://localhost:3005");

    // 3. Malformed Cookie header must not throw 500
    const badCookieMock = createMockRes();
    await chatHandler(
      {
        method: "POST",
        ip: "127.0.0.11",
        headers: { cookie: "broken=%E0%A4%A; ra_guest_token=%ZZ%invalid" },
        body: { message: "Hi" }
      },
      badCookieMock.res
    );
    assert.equal(badCookieMock.getResult().status, 200);
    assert.equal(badCookieMock.getResult().data.model, "static");

    // 4. Signed cookie fallback quota increments strictly 1 -> 2 -> 3 -> 403
    let cookieStr = "";
    for (let i = 1; i <= 3; i++) {
      const m = createMockRes();
      await chatHandler(
        {
          method: "POST",
          ip: "127.0.0.12",
          headers: cookieStr ? { cookie: cookieStr } : {},
          body: { message: "Hi" }
        },
        m.res
      );
      const r = m.getResult();
      assert.equal(r.status, 200);
      assert.equal(r.data.guestAttempts, i, `Expected fallback guestAttempts=${i}, got ${r.data.guestAttempts}`);
      const nextCookie = extractCookieHeader(r.headers["Set-Cookie"]);
      if (nextCookie) cookieStr = cookieStr ? (cookieStr + "; " + nextCookie) : nextCookie;
    }
    const overMock = createMockRes();
    await chatHandler(
      { method: "POST", ip: "127.0.0.12", headers: { cookie: cookieStr }, body: { message: "Hi" } },
      overMock.res
    );
    assert.equal(overMock.getResult().status, 403);
    assert.equal(overMock.getResult().data.code, "free_limit_reached");

    // 5. DB RPC quota path increments ONCE (no double-count: DB returns 1 -> response is 1)
    process.env.SUPABASE_URL = "https://mock.supabase.co";
    process.env.SUPABASE_SERVICE_ROLE_KEY = "sb_svc_mock";
    let rpcCalls = 0;
    global.fetch = async (url) => {
      if (String(url).endsWith("/rest/v1/rpc/increment_guest_quota")) {
        rpcCalls++;
        return { ok: true, status: 200, json: async () => [{ allowed: true, current_attempts: 1, status_code: "ok" }] };
      }
      throw new Error("Unexpected fetch: " + url);
    };
    const dbQuotaMock = createMockRes();
    await chatHandler(
      { method: "POST", ip: "127.0.0.13", headers: {}, body: { message: "Hi" } },
      dbQuotaMock.res
    );
    assert.equal(rpcCalls, 1);
    assert.equal(dbQuotaMock.getResult().status, 200);
    assert.equal(dbQuotaMock.getResult().data.guestAttempts, 1, "DB quota attempt 1 must stay 1 (not double-counted to 2)");

    console.log("[PASS] api/ai/chat.js tests passed");
  } finally {
    global.fetch = origFetch;
    resetBuckets();
    for (const [k, v] of Object.entries(savedEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

async function runAiTtsTests() {
  const ttsHandler = require("../api/ai/tts.js");
  const { resetBuckets, setFollowerPollConfig } = ttsHandler._internals;
  resetBuckets();
  setFollowerPollConfig(2, 5);

  const savedEnv = {
    NAIJA_SPEECH_API_KEY: process.env.NAIJA_SPEECH_API_KEY,
    SUPABASE_URL: process.env.SUPABASE_URL,
    SUPABASE_SERVICE_ROLE_KEY: process.env.SUPABASE_SERVICE_ROLE_KEY,
    SUPABASE_PUBLISHABLE_KEY: process.env.SUPABASE_PUBLISHABLE_KEY,
    VERCEL: process.env.VERCEL,
    APP_ENV: process.env.APP_ENV
  };
  const origFetch = global.fetch;

  try {
    // 1. Local dev mock returns 200 dev_mock without touching lease RPC
    delete process.env.NAIJA_SPEECH_API_KEY;
    delete process.env.VERCEL;
    process.env.APP_ENV = "development";
    process.env.SUPABASE_URL = "https://mock.supabase.co";
    process.env.SUPABASE_SERVICE_ROLE_KEY = "sb_svc_mock";

    let leaseCallsDev = 0;
    global.fetch = async (url) => {
      const s = String(url);
      if (s.includes("/rest/v1/tts_audio_cache")) return { ok: true, status: 200, json: async () => [] };
      if (s.includes("/rpc/acquire_tts_lease")) {
        leaseCallsDev++;
        return { ok: true, status: 200, json: async () => "lease-1" };
      }
      throw new Error("Unexpected fetch: " + s);
    };
    const devRes = createMockRes();
    await ttsHandler({ method: "POST", ip: "127.0.0.20", headers: {}, body: { text: "Hello", language: "en" } }, devRes.res);
    assert.equal(devRes.getResult().status, 200);
    assert.equal(devRes.getResult().data.dev_mock, true);
    assert.equal(leaseCallsDev, 0);

    // 2. Invalid Bearer token rejected -> 401
    global.fetch = async (url) => {
      if (String(url).endsWith("/auth/v1/user")) return { ok: false, status: 401, json: async () => ({}) };
      throw new Error("Unexpected fetch: " + url);
    };
    const badAuth = createMockRes();
    await ttsHandler(
      { method: "POST", ip: "127.0.0.21", headers: { authorization: "Bearer bad-jwt" }, body: { text: "Hello", language: "en" } },
      badAuth.res
    );
    assert.equal(badAuth.getResult().status, 401);

    // 3. Anonymous rate limit -> 429 after 8 requests
    for (let i = 0; i < 8; i++) {
      global.fetch = async () => ({ ok: true, status: 200, json: async () => [] });
      const okR = createMockRes();
      await ttsHandler({ method: "POST", ip: "127.0.0.22", headers: {}, body: { text: "Hi", language: "en" } }, okR.res);
      assert.equal(okR.getResult().status, 200);
    }
    const rlR = createMockRes();
    await ttsHandler({ method: "POST", ip: "127.0.0.22", headers: {}, body: { text: "Hi", language: "en" } }, rlR.res);
    assert.equal(rlR.getResult().status, 429);

    // 4. Winner awaits lease-fenced PATCH before returning 200
    process.env.NAIJA_SPEECH_API_KEY = "naija-test-key";
    let dbPatchFinishedBeforeResponse = false;
    let patchFilterSeen = "";
    global.fetch = async (url, opts = {}) => {
      const s = String(url);
      if (s.includes("/rest/v1/tts_audio_cache") && (opts.method || "GET") === "GET") {
        return { ok: true, status: 200, json: async () => [] };
      }
      if (s.endsWith("/rpc/acquire_tts_lease")) {
        return { ok: true, status: 200, json: async () => "lease-win-999" };
      }
      if (s.endsWith("/audio/speech")) {
        return { ok: true, status: 200, arrayBuffer: async () => new Uint8Array([1, 2, 3, 4]).buffer };
      }
      if (s.includes("/storage/v1/object/legal-audio-assets/")) {
        return { ok: true, status: 200, json: async () => ({ Key: "en/test.mp3" }) };
      }
      if (s.includes("/storage/v1/object/public/legal-audio-assets/") && opts.method === "HEAD") {
        return { ok: true, status: 200 };
      }
      if (s.includes("/rest/v1/tts_audio_cache") && opts.method === "PATCH") {
        patchFilterSeen = s;
        await new Promise((r) => setTimeout(r, 10));
        dbPatchFinishedBeforeResponse = true;
        return { ok: true, status: 200, json: async () => [{ id: "row-1" }] };
      }
      throw new Error("Unexpected fetch in winner TTS test: " + s);
    };
    const winRes = createMockRes();
    await ttsHandler({ method: "POST", ip: "127.0.0.23", headers: {}, body: { text: "Section 35", language: "en" } }, winRes.res);
    assert.equal(winRes.getResult().status, 200);
    assert.equal(dbPatchFinishedBeforeResponse, true, "Winner must await PATCH tts_audio_cache before returning");
    assert(patchFilterSeen.includes("lease_token=eq.lease-win-999"), "PATCH must include lease_token fencing filter");

    // 5. Follower polls when acquire_tts_lease returns null and makes 0 Naija Speech calls
    let naijaCallsFollower = 0;
    let pollTicks = 0;
    global.fetch = async (url, opts = {}) => {
      const s = String(url);
      if (s.endsWith("/rpc/acquire_tts_lease")) return { ok: true, status: 200, json: async () => null };
      if (s.endsWith("/audio/speech")) {
        naijaCallsFollower++;
        return { ok: true, status: 200, arrayBuffer: async () => new ArrayBuffer(0) };
      }
      if (s.includes("/rest/v1/tts_audio_cache") && (opts.method || "GET") === "GET") {
        pollTicks++;
        if (pollTicks === 1) return { ok: true, status: 200, json: async () => [] };
        return {
          ok: true,
          status: 200,
          json: async () => [{ status: "ready", audio_url: "https://cdn.example.supabase.co/storage/v1/object/public/legal-audio-assets/en/cached.mp3" }]
        };
      }
      throw new Error("Unexpected fetch in follower TTS test: " + s);
    };
    const folRes = createMockRes();
    await ttsHandler({ method: "POST", ip: "127.0.0.24", headers: {}, body: { text: "Section 36", language: "en" } }, folRes.res);
    assert.equal(folRes.getResult().status, 200);
    assert.equal(folRes.getResult().data.cached, true);
    assert.equal(naijaCallsFollower, 0);

    // 6. Upstream failure returns 502 (not 500) and releases lease
    let failPatched = false;
    global.fetch = async (url, opts = {}) => {
      const s = String(url);
      if (s.includes("/rest/v1/tts_audio_cache") && (opts.method || "GET") === "GET") return { ok: true, status: 200, json: async () => [] };
      if (s.endsWith("/rpc/acquire_tts_lease")) return { ok: true, status: 200, json: async () => "lease-fail-1" };
      if (s.endsWith("/audio/speech")) throw new Error("ECONNRESET");
      if (s.includes("/rest/v1/tts_audio_cache") && opts.method === "PATCH") {
        failPatched = JSON.parse(opts.body).status === "failed";
        return { ok: true, status: 200, json: async () => [{ id: "row-1" }] };
      }
      throw new Error("Unexpected fetch: " + s);
    };
    const errRes = createMockRes();
    await ttsHandler({ method: "POST", ip: "127.0.0.25", headers: {}, body: { text: "Fail cleanly", language: "yo" } }, errRes.res);
    assert.equal(errRes.getResult().status, 502);
    assert.equal(failPatched, true);

    console.log("[PASS] api/ai/tts.js tests passed");
  } finally {
    global.fetch = origFetch;
    resetBuckets();
    setFollowerPollConfig(12, 500);
    for (const [k, v] of Object.entries(savedEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

(async () => {
  await runPhase1SanityVerifyIdempotency();
  await runCitationNormalizerTests();
  await runEdgeFunctionTests();
  await runAiChatTests();
  await runAiTtsTests();
  console.log("ALL PHASE 2 UNIT TESTS PASSED");
})().catch((err) => {
  console.error("Phase 2 unit tests failed:", err);
  process.exit(1);
});
