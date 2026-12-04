/* Vercel serverless: read-only diagnostic health check.
   Returns booleans and non-sensitive status metadata ONLY — never secrets,
   key prefixes, stack traces, or user PII. */
"use strict";

async function probeAudioBucketPublic(supabaseUrl, serviceKey) {
  if (!supabaseUrl || !serviceKey) return null;
  var base = String(supabaseUrl).replace(/\/$/, "");
  var ctrl = typeof AbortController !== "undefined" ? new AbortController() : null;
  var timer = ctrl ? setTimeout(function () { ctrl.abort(); }, 2500) : null;
  try {
    var res = await fetch(base + "/storage/v1/bucket/legal-audio-assets", {
      method: "GET",
      headers: {
        "apikey": serviceKey,
        "Authorization": "Bearer " + serviceKey
      },
      signal: ctrl ? ctrl.signal : undefined
    });
    if (!res || !res.ok) return null;
    var data = await res.json();
    if (data && typeof data.public === "boolean") return data.public;
    return null;
  } catch (_) {
    return null;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

module.exports = async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return res.status(405).json({ ok: false, code: "method", error: "GET only." });
  }

  var supabaseUrl = process.env.SUPABASE_URL || "";
  var serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY || "";
  var audioBucketPublic = await probeAudioBucketPublic(supabaseUrl, serviceKey);

  return res.status(200).json({
    ok: true,
    app: "RightAware",
    runtimeEnv: process.env.VERCEL_ENV || process.env.NODE_ENV || "development",
    time: new Date().toISOString(),
    env: {
      hasNaijaSpeechKey: Boolean(process.env.NAIJA_SPEECH_API_KEY),
      hasSupabaseUrl: Boolean(process.env.SUPABASE_URL),
      hasSupabaseAnonKey: Boolean(process.env.SUPABASE_PUBLISHABLE_KEY || process.env.SUPABASE_ANON_KEY),
      hasSupabaseServiceRole: Boolean(process.env.SUPABASE_SERVICE_ROLE_KEY),
      hasResendKey: Boolean(process.env.RESEND_API_KEY),
      hasSupportEmail: Boolean(process.env.SUPPORT_EMAIL),
      hasWebhookSecret: Boolean(process.env.WEBHOOK_SECRET || process.env.ADMIN_WEBHOOK_SECRET)
    },
    audioBucketPublic: audioBucketPublic
  });
};
