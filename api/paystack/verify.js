/* Vercel serverless: verify a Paystack payment.
   GET /api/paystack/verify?reference=…
   Security invariants:
   - Signed-in Supabase JWT verified server-side.
   - Authoritative payment record fetched from public.payments; ownership (user_id === acct.id) enforced (anti-IDOR).
   - Paystack transaction reference, amount_kobo, currency (NGN), customer email, metadata & HMAC signature cross-checked.
   - Only marks payments successful (and links consultation payment_reference) after all checks pass. */
"use strict";
const crypto = require("crypto");

const PRICES = Object.assign(Object.create(null), {
  "consultation-standard": 500000,
  "consultation-extended": 1000000,
  "document-review": 750000,
  "donation-citizen-tier": 100000
});

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const RATE_LIMIT = 20;          // requests per IP per 60s (best effort, per instance)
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

function verifyMetadataSig(secret, providedSig, parts){
  if (typeof providedSig !== "string" || !/^[0-9a-f]{64}$/i.test(providedSig)) return false;
  const expected = crypto.createHmac("sha256", secret).update(parts.join("|")).digest("hex");
  try {
    return crypto.timingSafeEqual(Buffer.from(providedSig.toLowerCase(), "hex"), Buffer.from(expected, "hex"));
  } catch(_) {
    return false;
  }
}

function extractReference(req){
  if (req.query && typeof req.query.reference === "string") return req.query.reference;
  try {
    const parsed = new URL(req.url || "/", "http://localhost");
    return parsed.searchParams.get("reference") || "";
  } catch(_) {
    return "";
  }
}

module.exports = async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return res.status(405).json({ ok: false, error: "GET only" });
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

    const reference = extractReference(req).trim();
    if (!reference || !/^[A-Za-z0-9_-]{1,64}$/.test(reference))
      return res.status(400).json({ ok: false, error: "reference required." });

    // Authoritative DB record lookup + IDOR enforcement
    const payRes = await supabaseRest(
      "payments?reference=eq." + encodeURIComponent(reference) + "&select=id,user_id,professional_id,service,amount_kobo,reference,status,paid_at"
    );
    if (!payRes.ok) {
      return res.status(503).json({ ok: false, error: "Could not read payment record." });
    }
    const payRows = Array.isArray(payRes.data) ? payRes.data : [];
    if (!payRows.length) {
      return res.status(404).json({ ok: false, code: "not_found", error: "Payment record not found." });
    }
    const payment = payRows[0];
    if (String(payment.user_id || "") !== acct.id) {
      return res.status(403).json({ ok: false, code: "forbidden", error: "You are not authorized to verify this payment." });
    }
    if (!payment.service || !Object.prototype.hasOwnProperty.call(PRICES, payment.service) || Number(payment.amount_kobo) !== PRICES[payment.service]) {
      return res.status(409).json({ ok: false, code: "invalid_record", error: "Payment record amount/service mismatch." });
    }
    if (payment.status === "successful") {
      return res.status(200).json({
        ok: true,
        verified: true,
        status: "successful",
        reference: payment.reference,
        service: payment.service,
        amountKobo: payment.amount_kobo,
        alreadyVerified: true
      });
    }

    let psRes;
    try {
      psRes = await fetchWithTimeout("https://api.paystack.co/transaction/verify/" + encodeURIComponent(reference), {
        method: "GET",
        headers: { Authorization: "Bearer " + paystackKey }
      }, 8000);
    } catch (psErr) {
      const isTimeout = psErr && psErr.name === "AbortError";
      return res.status(isTimeout ? 504 : 502).json({
        ok: false,
        error: isTimeout ? "Payment gateway timed out." : "Payment gateway unreachable."
      });
    }

    let data;
    try { data = await psRes.json(); } catch(_) { data = null; }
    if (!psRes.ok || !data || !data.status || !data.data) {
      return res.status(502).json({ ok: false, error: (data && data.message) || "Bad gateway response." });
    }

    const tx = data.data;
    const txStatus = String(tx.status || "").toLowerCase();

    if (txStatus === "success") {
      const meta = (tx.metadata && typeof tx.metadata === "object" && !Array.isArray(tx.metadata)) ? tx.metadata : {};
      const consultationId = typeof meta.consultation_id === "string" ? meta.consultation_id : "";
      const refMatches = String(tx.reference || "") === String(payment.reference);
      const amountMatches = Number(tx.amount) === Number(payment.amount_kobo) && Number(tx.amount) === PRICES[payment.service];
      const currencyMatches = String(tx.currency || "").toUpperCase() === "NGN";
      const customerEmailMatches = !!(tx.customer && typeof tx.customer.email === "string" && tx.customer.email.toLowerCase() === acct.email.toLowerCase());
      const metaMatches = String(meta.user_id || "") === acct.id
        && String(meta.service || "") === String(payment.service)
        && String(meta.professional_id || "") === String(payment.professional_id || "");
      const sigMatches = verifyMetadataSig(paystackKey, meta.integrity_sig, [
        "v1",
        payment.reference,
        acct.id,
        acct.email.toLowerCase(),
        payment.service,
        String(payment.amount_kobo),
        payment.professional_id || "",
        consultationId
      ]);

      if (!refMatches || !amountMatches || !currencyMatches || !customerEmailMatches || !metaMatches || !sigMatches) {
        await supabaseRest(
          "payments?reference=eq." + encodeURIComponent(payment.reference) + "&user_id=eq." + encodeURIComponent(acct.id) + "&status=eq.pending",
          { method: "PATCH", body: JSON.stringify({ status: "failed" }) }
        ).catch(function(){});
        return res.status(409).json({ ok: false, code: "verification_mismatch", error: "Payment integrity verification failed." });
      }

      const paidAt = (typeof tx.paid_at === "string" && tx.paid_at) ? tx.paid_at : new Date().toISOString();
      const updRes = await supabaseRest(
        "payments?reference=eq." + encodeURIComponent(payment.reference) + "&user_id=eq." + encodeURIComponent(acct.id) + "&status=neq.successful",
        {
          method: "PATCH",
          headers: { Prefer: "return=representation" },
          body: JSON.stringify({ status: "successful", paid_at: paidAt })
        }
      );
      if (!updRes.ok) {
        return res.status(503).json({ ok: false, error: "Payment verified with gateway, but updating payment record failed." });
      }

      if (consultationId && UUID_RE.test(consultationId)) {
        const consFilter = "consultations?id=eq." + encodeURIComponent(consultationId)
          + "&user_id=eq." + encodeURIComponent(acct.id)
          + "&payment_reference=is.null"
          + (payment.professional_id ? ("&professional_id=eq." + encodeURIComponent(payment.professional_id)) : "");
        await supabaseRest(consFilter, {
          method: "PATCH",
          body: JSON.stringify({ payment_reference: payment.reference })
        }).catch(function(){});
      }

      return res.status(200).json({
        ok: true,
        verified: true,
        status: "successful",
        reference: payment.reference,
        service: payment.service,
        amountKobo: payment.amount_kobo
      });
    }

    if (txStatus === "failed" || txStatus === "abandoned" || txStatus === "reversed") {
      await supabaseRest(
        "payments?reference=eq." + encodeURIComponent(payment.reference) + "&user_id=eq." + encodeURIComponent(acct.id) + "&status=eq.pending",
        { method: "PATCH", body: JSON.stringify({ status: "failed" }) }
      ).catch(function(){});
      return res.status(200).json({
        ok: true,
        verified: false,
        status: "failed",
        reference: payment.reference,
        service: payment.service,
        amountKobo: payment.amount_kobo
      });
    }

    return res.status(200).json({
      ok: true,
      verified: false,
      status: txStatus || "pending",
      reference: payment.reference,
      service: payment.service,
      amountKobo: payment.amount_kobo
    });
  } catch(_) {
    return res.status(500).json({ ok: false, error: "Unexpected server error." });
  }
};
