/* Vercel serverless: initialize a Paystack payment.
   POST /api/paystack/initialize   Body: { service, consultation_id?, professional_id?, meta? }
   Security invariants:
   - Authenticated Supabase JWT verified server-side; payer email/user_id come ONLY from JWT.
   - Authoritative amount comes ONLY from server-side PRICES (client pricing fields rejected).
   - Consultation & professional ownership/verification checked against Supabase before Paystack call.
   - Client meta cannot overwrite server metadata; server signs metadata with HMAC-SHA256.
   - Persists pending row into public.payments before returning authorization_url. */
"use strict";
const crypto = require("crypto");

/* Server-side price list in kobo, keyed by service. */
const PRICES = Object.assign(Object.create(null), {
  "consultation-standard": 500000,    // 5,000 NGN in kobo
  "consultation-extended": 1000000,   // 10,000 NGN in kobo
  "document-review": 750000,          // 7,500 NGN in kobo
  "donation-citizen-tier": 100000     // 1,000 NGN in kobo
});

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PROF_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;
const FORBIDDEN_BODY_KEYS = ["amount", "amountKobo", "amount_kobo", "email", "user", "user_id", "reference"];

const RATE_LIMIT = 10;           // requests per IP per 60s (best effort, per instance)
const RATE_WINDOW = 60000;
const MAX_BUCKETS = 2000;
const buckets = Object.create(null);

function rateLimited(ip){
  const now = Date.now();
  const keys = Object.keys(buckets);
  if (keys.length >= MAX_BUCKETS) {
    for (let k = 0; k < keys.length; k++) {
      const filtered = buckets[keys[k]].filter(function(ts){ return now - ts < RATE_WINDOW; });
      if (filtered.length) buckets[keys[k]] = filtered;
      else delete buckets[keys[k]];
    }
    const rem = Object.keys(buckets);
    while (rem.length >= MAX_BUCKETS) {
      delete buckets[rem.shift()];
    }
  }
  const arr = buckets[ip] || [];
  const keep = [];
  for (let i = 0; i < arr.length; i++) if (now - arr[i] < RATE_WINDOW) keep.push(arr[i]);
  if (keep.length >= RATE_LIMIT){ buckets[ip] = keep; return true; }
  keep.push(now);
  buckets[ip] = keep;
  return false;
}

async function fetchWithTimeout(url, options, timeoutMs){
  const ctrl = typeof AbortController === "function" ? new AbortController() : null;
  const timer = ctrl ? setTimeout(function(){ try { ctrl.abort(); } catch(_){} }, timeoutMs) : null;
  try {
    const opts = Object.assign({}, options || {});
    if (ctrl) opts.signal = ctrl.signal;
    return await fetch(url, opts);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/* Verify the caller's Supabase JWT server-side. Returns {id,email} or null.
   Fails closed: no header, bad/expired token, unreachable auth service or
   missing configuration all mean "not signed in". */
async function verifiedAccount(req){
  try {
    const h = req.headers && (req.headers.authorization || req.headers.Authorization);
    if (typeof h !== "string") return null;
    const m = /^Bearer\s+(.+)$/.exec(h.trim());
    if (!m) return null;
    const base = String(process.env.SUPABASE_URL || "").replace(/\/$/, "");
    const key = process.env.SUPABASE_PUBLISHABLE_KEY || process.env.SUPABASE_ANON_KEY || "";
    if (!base || !key) return null;
    const r = await fetchWithTimeout(base + "/auth/v1/user", {
      headers: { apikey: key, Authorization: "Bearer " + m[1].trim() }
    }, 8000);
    if (!r.ok) return null;
    const u = await r.json();
    if (!u || !u.id || !u.email) return null;
    return { id: String(u.id), email: String(u.email) };
  } catch(_) { return null; }
}

async function supabaseRest(path, options){
  const base = String(process.env.SUPABASE_URL || "").replace(/\/$/, "");
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY || "";
  if (!base || !serviceKey) return { ok: false, status: 501, data: null };
  const opts = Object.assign({}, options || {});
  opts.headers = Object.assign({
    apikey: serviceKey,
    Authorization: "Bearer " + serviceKey,
    "Content-Type": "application/json"
  }, opts.headers || {});
  const r = await fetchWithTimeout(base + "/rest/v1/" + path, opts, 8000);
  let data = null;
  try { data = await r.json(); } catch(_) { data = null; }
  return { ok: r.ok, status: r.status, data: data };
}

function signMetadata(secret, parts){
  return crypto.createHmac("sha256", secret).update(parts.join("|")).digest("hex");
}

module.exports = async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ ok: false, error: "POST only" });
  }
  try {
    const xff = req.headers && req.headers["x-forwarded-for"] ? String(req.headers["x-forwarded-for"]).split(",")[0].trim() : "";
    const ip = req.ip || xff || "unknown";
    if (rateLimited(ip))
      return res.status(429).json({ ok: false, code: "rate_limited", error: "Too many requests. Wait a moment and try again." });

    const acct = await verifiedAccount(req);
    if (!acct)
      return res.status(401).json({ ok: false, code: "unauthorized", error: "Sign in required." });

    const paystackKey = process.env.PAYSTACK_SECRET_KEY || "";
    const supaUrl = process.env.SUPABASE_URL || "";
    const supaServiceKey = process.env.SUPABASE_SERVICE_ROLE_KEY || "";
    if (!paystackKey || !supaUrl || !supaServiceKey)
      return res.status(501).json({ ok: false, code: "not_configured", error: "Payments are not configured." });

    const priceKeys = Object.keys(PRICES);
    if (!priceKeys.length)
      return res.status(501).json({ ok: false, code: "not_configured", error: "Payments are not price-configured yet." });

    let body = req.body;
    if (typeof body === "string"){
      try { body = JSON.parse(body); } catch(_) { return res.status(400).json({ ok: false, error: "Invalid JSON body." }); }
    }
    if (!body || typeof body !== "object" || Array.isArray(body))
      return res.status(400).json({ ok: false, error: "Request body must be a JSON object." });

    for (let f = 0; f < FORBIDDEN_BODY_KEYS.length; f++) {
      if (Object.prototype.hasOwnProperty.call(body, FORBIDDEN_BODY_KEYS[f])) {
        return res.status(400).json({ ok: false, code: "invalid_fields", error: "Client-supplied pricing or identity fields are not permitted." });
      }
    }

    const service = typeof body.service === "string" ? body.service.trim() : "";
    if (!service || service.length > 64 || !Object.prototype.hasOwnProperty.call(PRICES, service))
      return res.status(400).json({ ok: false, error: "Unknown service." });

    const amountKobo = PRICES[service];

    let consultationId = null;
    if (body.consultation_id != null && body.consultation_id !== "") {
      if (typeof body.consultation_id !== "string" || !UUID_RE.test(body.consultation_id.trim())) {
        return res.status(400).json({ ok: false, error: "Invalid consultation_id." });
      }
      consultationId = body.consultation_id.trim();
    }

    let requestedProfId = null;
    if (body.professional_id != null && body.professional_id !== "") {
      if (typeof body.professional_id !== "string" || !PROF_ID_RE.test(body.professional_id.trim())) {
        return res.status(400).json({ ok: false, error: "Invalid professional_id." });
      }
      requestedProfId = body.professional_id.trim();
    }

    let meta = body.meta == null ? {} : body.meta;
    if (typeof meta !== "object" || Array.isArray(meta))
      return res.status(400).json({ ok: false, error: "meta must be a plain object." });
    let metaJson;
    try { metaJson = JSON.stringify(meta); } catch(_) { metaJson = null; }
    if (!metaJson || metaJson.length > 1000)
      return res.status(400).json({ ok: false, error: "meta is too large." });

    // Extract ONLY safe, optional client note; ignore all client-supplied identity/service/amount overrides.
    const clientNote = typeof meta.note === "string"
      ? meta.note.replace(/[\x00-\x1F\x7F]/g, " ").trim().slice(0, 200)
      : "";

    let verifiedConsultationId = null;
    let verifiedProfessionalId = null;

    const requiresConsultation = service === "consultation-standard" || service === "consultation-extended";
    if (requiresConsultation && !consultationId) {
      return res.status(400).json({ ok: false, error: "consultation_id is required for consultation payments." });
    }

    if (consultationId && service !== "donation-citizen-tier") {
      const cRes = await supabaseRest(
        "consultations?id=eq." + encodeURIComponent(consultationId) + "&select=id,user_id,professional_id,status,payment_reference"
      );
      if (!cRes.ok) return res.status(503).json({ ok: false, error: "Could not verify consultation record." });
      const cRows = Array.isArray(cRes.data) ? cRes.data : [];
      if (!cRows.length) return res.status(404).json({ ok: false, error: "Consultation not found." });
      const cRow = cRows[0];
      if (String(cRow.user_id || "") !== acct.id) {
        return res.status(403).json({ ok: false, code: "forbidden", error: "You are not authorized to pay for this consultation." });
      }
      const cStatus = String(cRow.status || "").toLowerCase();
      if (cStatus === "declined" || cStatus === "cancelled" || cStatus === "completed") {
        return res.status(409).json({ ok: false, code: "invalid_status", error: "This consultation cannot accept payment in its current state." });
      }
      if (cRow.payment_reference) {
        const prevPay = await supabaseRest(
          "payments?reference=eq." + encodeURIComponent(cRow.payment_reference) + "&select=status"
        );
        if (prevPay.ok && Array.isArray(prevPay.data) && prevPay.data.some(function(p){ return p && p.status === "successful"; })) {
          return res.status(409).json({ ok: false, code: "already_paid", error: "This consultation has already been paid for." });
        }
      }
      verifiedConsultationId = String(cRow.id);
      verifiedProfessionalId = cRow.professional_id ? String(cRow.professional_id) : null;
      if (requestedProfId && verifiedProfessionalId && requestedProfId !== verifiedProfessionalId) {
        return res.status(400).json({ ok: false, error: "professional_id does not match consultation record." });
      }
    } else if (service === "document-review" && requestedProfId) {
      verifiedProfessionalId = requestedProfId;
    }

    if (verifiedProfessionalId) {
      const pRes = await supabaseRest(
        "professionals?id=eq." + encodeURIComponent(verifiedProfessionalId) + "&select=id,verification_status,is_demo"
      );
      if (!pRes.ok) return res.status(503).json({ ok: false, error: "Could not verify professional record." });
      const pRows = Array.isArray(pRes.data) ? pRes.data : [];
      if (!pRows.length || pRows[0].verification_status !== "verified" || pRows[0].is_demo !== false) {
        return res.status(403).json({ ok: false, error: "Selected professional is not verified for payments." });
      }
    }

    const reference = "ra_" + crypto.randomBytes(16).toString("hex");
    const integritySig = signMetadata(paystackKey, [
      "v1",
      reference,
      acct.id,
      acct.email.toLowerCase(),
      service,
      String(amountKobo),
      verifiedProfessionalId || "",
      verifiedConsultationId || ""
    ]);

    const metadata = {
      user_id: acct.id,
      service: service,
      amount_kobo: amountKobo,
      professional_id: verifiedProfessionalId,
      consultation_id: verifiedConsultationId,
      integrity_sig: integritySig
    };
    if (clientNote) metadata.client_note = clientNote;

    // Persist authoritative pending payment BEFORE calling Paystack
    const insRes = await supabaseRest("payments", {
      method: "POST",
      headers: { Prefer: "return=representation" },
      body: JSON.stringify({
        user_id: acct.id,
        professional_id: verifiedProfessionalId,
        service: service,
        amount_kobo: amountKobo,
        reference: reference,
        status: "pending"
      })
    });
    if (!insRes.ok) {
      return res.status(503).json({ ok: false, error: "Could not initialize payment record." });
    }

    let psRes;
    try {
      psRes = await fetchWithTimeout("https://api.paystack.co/transaction/initialize", {
        method: "POST",
        headers: {
          Authorization: "Bearer " + paystackKey,
          "Content-Type": "application/json"
        },
        body: JSON.stringify({
          email: acct.email,
          amount: amountKobo,
          currency: "NGN",
          reference: reference,
          metadata: metadata
        })
      }, 8000);
    } catch (psErr) {
      await supabaseRest(
        "payments?reference=eq." + encodeURIComponent(reference) + "&user_id=eq." + encodeURIComponent(acct.id) + "&status=eq.pending",
        { method: "PATCH", body: JSON.stringify({ status: "failed" }) }
      ).catch(function(){});
      const isTimeout = psErr && psErr.name === "AbortError";
      return res.status(isTimeout ? 504 : 502).json({
        ok: false,
        error: isTimeout ? "Payment gateway timed out." : "Payment gateway unreachable."
      });
    }

    let data;
    try { data = await psRes.json(); } catch(_) { data = null; }
    const authUrl = data && data.data && data.data.authorization_url;
    const psRef = data && data.data && data.data.reference;
    if (!psRes.ok || !data || !data.status || typeof authUrl !== "string" || !/^https:\/\//i.test(authUrl) || (psRef && psRef !== reference)) {
      await supabaseRest(
        "payments?reference=eq." + encodeURIComponent(reference) + "&user_id=eq." + encodeURIComponent(acct.id) + "&status=eq.pending",
        { method: "PATCH", body: JSON.stringify({ status: "failed" }) }
      ).catch(function(){});
      return res.status(502).json({ ok: false, error: (data && data.message) || "Initialize failed." });
    }

    return res.status(200).json({
      ok: true,
      authorization_url: authUrl,
      reference: reference,
      service: service,
      amountKobo: amountKobo
    });
  } catch(_) {
    return res.status(500).json({ ok: false, error: "Unexpected server error." });
  }
};
