"use strict";

// api/ai/tts.js
// RightAware Zero-Trust Multilingual Speech Synthesis Serverless Endpoint (Vercel & Local)

const crypto = require("crypto");

const NAIJA_SPEECH_BASE_URL = "https://asr.naijallm.com/v1";
const STORAGE_BUCKET = "legal-audio-assets";
const MAX_TEXT_LENGTH = 2500;

// Official Naija Speech Voice & Language Registry
const NAIJA_SPEECH_CONFIG = {
  en: {
    language: "en",
    defaultVoice: "idera",
    validVoices: new Set([
      "idera", "emma", "jude", "osagie", "tayo", "zainab",
      "joke", "regina", "remi", "umar", "chinenye", "onye"
    ])
  },
  yo: {
    language: "yo",
    defaultVoice: "yoruba_female2",
    validVoices: new Set(["yoruba_male2", "yoruba_female2", "yoruba_female1", "yoruba_clear"])
  },
  ig: {
    language: "ig",
    defaultVoice: "igbo_female2",
    validVoices: new Set(["igbo_female2", "igbo_male2", "igbo_female1"])
  },
  ha: {
    language: "ha",
    defaultVoice: "hausa_female2",
    validVoices: new Set(["hausa_male2", "hausa_female1", "hausa_female2", "hausa_male1", "hausa_clear"])
  }
};

const STATUTORY_SPOKEN_MAP = {
  "1999 Constitution": {
    yo: "Iwe Ofin Naijiria",
    ig: "Iwu Ala Nigeria",
    ha: "Tsarin Mulkin Najeriya"
  },
  "ACJA 2015": {
    yo: "Ofin Idajo Odaran",
    ig: "Iwu Ikpe Mpu",
    ha: "Dokar Shari'ar Laifuka"
  },
  "Police Act 2020": {
    yo: "Ofin Olopaa",
    ig: "Iwu ndi Uwe Ojii",
    ha: "Dokar Rundunar Yan Sanda"
  },
  "Child Rights Act": {
    yo: "Ofin Eto Omode",
    ig: "Iwu Ikike Umuaka",
    ha: "Dokar Kare Hakkin Yara"
  },
  "Cybercrimes Act 2015": {
    yo: "Ofin Odaran Ayelujara",
    ig: "Iwu Mpu Kọmputa",
    ha: "Dokar Laifukan Yanar Gizo"
  }
};

const SECTION_LABEL_MAP = {
  yo: { section: "Abala", subsection: "ẹsẹ", inStatute: "nínú" },
  ig: { section: "Nkeji", subsection: "nkebi", inStatute: "n'ime" },
  ha: { section: "Sashi na", subsection: "karamin sashi na", inStatute: "a cikin" }
};

function escapeRegExp(str) {
  return String(str).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

const KNOWN_STATUTES_PATTERN = Object.keys(STATUTORY_SPOKEN_MAP)
  .sort(function (a, b) { return b.length - a.length; })
  .map(escapeRegExp)
  .join("|");

function lookupSpokenStatute(statuteRaw, lang) {
  const clean = String(statuteRaw || "").trim();
  if (!clean) return clean;
  if (Object.hasOwn(STATUTORY_SPOKEN_MAP, clean)) {
    const entry = STATUTORY_SPOKEN_MAP[clean];
    if (Object.hasOwn(entry, lang)) return entry[lang];
  }
  const lower = clean.toLowerCase();
  for (const key of Object.keys(STATUTORY_SPOKEN_MAP)) {
    if (key.toLowerCase() === lower) {
      const entry = STATUTORY_SPOKEN_MAP[key];
      if (Object.hasOwn(entry, lang)) return entry[lang];
    }
  }
  return clean;
}

function normalizeCitationsForTTS(text, lang) {
  if (!text) return "";
  if (lang === "en") {
    let out = text.replace(
      /\[(?:Section|S\.)\s*(\d+)(?:\(([a-zA-Z0-9]+)\))?,\s*([^\]\n]+)\]/gi,
      function (_, sec, sub, stat) {
        return "Section " + sec + (sub ? (" subsection " + sub) : "") + " of the " + stat.trim();
      }
    );
    if (KNOWN_STATUTES_PATTERN) {
      const knownRe = new RegExp(
        "(?:Section|S\\.)\\s*(\\d+)(?:\\(([a-zA-Z0-9]+)\\))?(?:\\s*,\\s*|\\s+of\\s+(?:the\\s+)?)(" + KNOWN_STATUTES_PATTERN + ")\\b",
        "gi"
      );
      out = out.replace(knownRe, function (_, sec, sub, stat) {
        return "Section " + sec + (sub ? (" subsection " + sub) : "") + " of the " + stat.trim();
      });
    }
    out = out.replace(/(?:Section|S\.)\s*(\d+)(?:\(([a-zA-Z0-9]+)\))?/gi, function (_, sec, sub) {
      return "Section " + sec + (sub ? (" subsection " + sub) : "");
    });
    return out.replace(/[\[\]\(\)]/g, "").replace(/\s+/g, " ").trim();
  }

  const secLabels = Object.hasOwn(SECTION_LABEL_MAP, lang) ? SECTION_LABEL_MAP[lang] : SECTION_LABEL_MAP.yo;
  const format = function (sec, sub, stat) {
    let phrase = secLabels.section + " " + sec + (sub ? (" " + secLabels.subsection + " " + sub) : "");
    if (stat && stat.trim()) {
      phrase += " " + secLabels.inStatute + " " + lookupSpokenStatute(stat, lang);
    }
    return phrase;
  };

  let out = text.replace(
    /\[(?:Section|S\.)\s*(\d+)(?:\(([a-zA-Z0-9]+)\))?,\s*([^\]\n]+)\]/gi,
    function (_, sec, sub, stat) { return format(sec, sub, stat); }
  );
  if (KNOWN_STATUTES_PATTERN) {
    const knownRe = new RegExp(
      "(?:Section|S\\.)\\s*(\\d+)(?:\\(([a-zA-Z0-9]+)\\))?(?:\\s*,\\s*|\\s+of\\s+(?:the\\s+)?)(" + KNOWN_STATUTES_PATTERN + ")\\b",
      "gi"
    );
    out = out.replace(knownRe, function (_, sec, sub, stat) { return format(sec, sub, stat); });
  }
  out = out.replace(/(?:Section|S\.)\s*(\d+)(?:\(([a-zA-Z0-9]+)\))?/gi, function (_, sec, sub) {
    return format(sec, sub);
  });

  return out.replace(/[\[\]\(\)]/g, "").replace(/\s+/g, " ").trim();
}

function getSafeTTSChunk(text, maxLen = 750) {
  if (text.length <= maxLen) return text.trim();
  const truncated = text.slice(0, maxLen);
  const lastTerminal = Math.max(
    truncated.lastIndexOf(". "),
    truncated.lastIndexOf("! "),
    truncated.lastIndexOf("? "),
    truncated.lastIndexOf("\n")
  );
  if (lastTerminal > maxLen * 0.5) {
    return truncated.slice(0, lastTerminal + 1).trim();
  }
  const lastSpace = truncated.lastIndexOf(" ");
  return (lastSpace > 0 ? truncated.slice(0, lastSpace) : truncated).trim();
}

function isAllowedOrigin(origin) {
  if (!origin || typeof origin !== "string") return false;
  const extra = process.env.ALLOWED_ORIGINS || "";
  if (extra) {
    const list = extra.split(",").map(function (s) { return s.trim(); }).filter(Boolean);
    if (list.includes(origin)) return true;
  }
  try {
    const u = new URL(origin);
    if (u.protocol === "https:") {
      return u.hostname === "rightaware.com"
        || u.hostname === "www.rightaware.com"
        || u.hostname.endsWith(".vercel.app");
    }
    if (u.protocol === "http:") {
      return u.hostname === "localhost" || u.hostname === "127.0.0.1";
    }
    return false;
  } catch (_) {
    return false;
  }
}

function applyCors(req, res) {
  if (!res || typeof res.setHeader !== "function") return;
  const origin = req && req.headers && (req.headers.origin || req.headers.Origin);
  res.setHeader("Vary", "Origin");
  res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization");
  if (origin && isAllowedOrigin(origin)) {
    res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Access-Control-Allow-Credentials", "true");
  }
}

const RATE_WINDOW = 60000;
const AUTH_RATE_LIMIT = 25;
const ANON_RATE_LIMIT = 8;
const MAX_BUCKETS = 2000;
const buckets = Object.create(null);

function rateLimited(key, limit) {
  const now = Date.now();
  const keys = Object.keys(buckets);
  if (keys.length >= MAX_BUCKETS) {
    for (let k = 0; k < keys.length; k++) {
      const filtered = buckets[keys[k]].filter(function (ts) { return now - ts < RATE_WINDOW; });
      if (filtered.length) buckets[keys[k]] = filtered;
      else delete buckets[keys[k]];
    }
    const rem = Object.keys(buckets);
    while (rem.length >= MAX_BUCKETS) {
      delete buckets[rem.shift()];
    }
  }
  const arr = buckets[key] || [];
  const keep = [];
  for (let i = 0; i < arr.length; i++) if (now - arr[i] < RATE_WINDOW) keep.push(arr[i]);
  if (keep.length >= limit) { buckets[key] = keep; return true; }
  keep.push(now);
  buckets[key] = keep;
  return false;
}

async function fetchWithTimeout(url, options, timeoutMs) {
  const ctrl = typeof AbortController !== "undefined" ? new AbortController() : null;
  const timer = ctrl ? setTimeout(function () { try { ctrl.abort(); } catch (_) {} }, timeoutMs) : null;
  try {
    const opts = Object.assign({}, options || {});
    if (ctrl) opts.signal = ctrl.signal;
    return await fetch(url, opts);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function verifiedAccount(req) {
  const h = req && req.headers && (req.headers.authorization || req.headers.Authorization);
  if (!h) return { provided: false, account: null };
  if (typeof h !== "string") return { provided: true, account: null };
  const m = /^Bearer\s+(.+)$/i.exec(h.trim());
  if (!m) return { provided: true, account: null };

  const base = String(process.env.SUPABASE_URL || "").replace(/\/$/, "");
  const key = process.env.SUPABASE_PUBLISHABLE_KEY || process.env.SUPABASE_ANON_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY || "";
  if (!base || !key) return { provided: true, account: null };

  try {
    const r = await fetchWithTimeout(base + "/auth/v1/user", {
      headers: { apikey: key, Authorization: "Bearer " + m[1].trim() }
    }, 5000);
    if (!r || !r.ok) return { provided: true, account: null };
    const u = await r.json();
    if (!u || !u.id) return { provided: true, account: null };
    return { provided: true, account: { id: String(u.id) } };
  } catch (_) {
    return { provided: true, account: null };
  }
}

async function isPublicUrlPlayable(publicUrl) {
  if (!publicUrl || !/^https?:\/\//i.test(publicUrl)) return false;
  try {
    const headRes = await fetchWithTimeout(publicUrl, { method: "HEAD" }, 1500);
    return Boolean(headRes && headRes.ok);
  } catch (_) {
    return false;
  }
}

let followerPollAttempts = 12;
let followerPollIntervalMs = 500;

async function patchCacheWithLease(supabaseUrl, supabaseKey, contentHash, leaseToken, payload) {
  const filter = leaseToken
    ? ("content_hash=eq." + encodeURIComponent(contentHash) + "&lease_token=eq." + encodeURIComponent(leaseToken))
    : ("content_hash=eq." + encodeURIComponent(contentHash));
  try {
    const res = await fetchWithTimeout(supabaseUrl + "/rest/v1/tts_audio_cache?" + filter, {
      method: "PATCH",
      headers: {
        apikey: supabaseKey,
        Authorization: "Bearer " + supabaseKey,
        "Content-Type": "application/json",
        Prefer: "return=representation"
      },
      body: JSON.stringify(payload)
    }, 2500);
    if (!res || !res.ok) return null;
    try { return await res.json(); } catch (_) { return []; }
  } catch (_) {
    return null;
  }
}

async function handler(req, res) {
  applyCors(req, res);

  if (req.method === "OPTIONS") {
    if (typeof res.end === "function") return res.status(204).end();
    return res.status(204).json({ ok: true });
  }

  if (req.method !== "POST") {
    return res.status(405).json({ ok: false, code: "method", error: "Method not allowed. Use POST." });
  }

  const authCheck = await verifiedAccount(req);
  if (authCheck.provided && !authCheck.account) {
    return res.status(401).json({ ok: false, code: "unauthorized", error: "Invalid or expired session token." });
  }
  if (process.env.TTS_REQUIRE_AUTH === "true" && !authCheck.account) {
    return res.status(401).json({ ok: false, code: "unauthorized", error: "Sign in required." });
  }

  const xff = req.headers && req.headers["x-forwarded-for"] ? String(req.headers["x-forwarded-for"]).split(",")[0].trim() : "";
  const ip = req.ip || xff || "unknown";
  const rateKey = authCheck.account ? ("user:" + authCheck.account.id) : ("ip:" + ip);
  const rateMax = authCheck.account ? AUTH_RATE_LIMIT : ANON_RATE_LIMIT;
  if (rateLimited(rateKey, rateMax)) {
    return res.status(429).json({ ok: false, code: "rate_limited", error: "Too many audio requests. Wait a moment and try again." });
  }

  let body = req.body;
  if (typeof body === "string") {
    try {
      body = JSON.parse(body);
    } catch (_) {
      return res.status(400).json({ ok: false, code: "bad_request", error: "Invalid JSON request body." });
    }
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return res.status(400).json({ ok: false, code: "bad_request", error: "Request body must be a JSON object." });
  }

  const rawText = typeof body.text === "string" ? body.text.trim() : "";
  const originalLang = typeof body.language === "string" ? body.language.trim().toLowerCase() : "";
  let lang = originalLang;
  const voiceId = typeof body.voice_id === "string" ? body.voice_id.trim() : undefined;

  if (!rawText || !lang) {
    return res.status(400).json({ ok: false, code: "bad_request", error: "Missing required fields: text, language" });
  }
  if (rawText.length > MAX_TEXT_LENGTH) {
    return res.status(400).json({ ok: false, code: "bad_request", error: "Text exceeds maximum length." });
  }

  if (lang === "pcm") {
    lang = "en";
  }

  if (!Object.hasOwn(NAIJA_SPEECH_CONFIG, lang)) {
    return res.status(400).json({ ok: false, code: "unsupported_language", error: `Unsupported language: ${originalLang}. Supported: en, pcm, yo, ig, ha` });
  }
  const langConfig = NAIJA_SPEECH_CONFIG[lang];

  const resolvedVoice = (voiceId && langConfig.validVoices.has(voiceId))
    ? voiceId
    : (originalLang === "pcm" ? "idera" : langConfig.defaultVoice);

  const phoneticText = normalizeCitationsForTTS(rawText, lang);
  const safeSpokenText = getSafeTTSChunk(phoneticText, 750);
  if (!safeSpokenText) {
    return res.status(400).json({ ok: false, code: "bad_request", error: "No speakable text provided." });
  }

  const hashPayload = `${lang}:${resolvedVoice}:${safeSpokenText.toLowerCase()}`;
  const contentHash = crypto.createHash("sha256").update(hashPayload).digest("hex");

  const supabaseUrl = process.env.SUPABASE_URL ? process.env.SUPABASE_URL.replace(/\/$/, "") : "";
  const supabaseKey = process.env.SUPABASE_SERVICE_ROLE_KEY || "";

  // 1. Fast-Path Supabase Cache
  if (supabaseUrl && supabaseKey) {
    try {
      const checkRes = await fetchWithTimeout(`${supabaseUrl}/rest/v1/tts_audio_cache?content_hash=eq.${contentHash}&select=status,audio_url`, {
        headers: {
          "apikey": supabaseKey,
          "Authorization": `Bearer ${supabaseKey}`
        }
      }, 2500);
      if (checkRes && checkRes.ok) {
        const rows = await checkRes.json();
        if (rows && rows.length && rows[0].status === "ready" && rows[0].audio_url) {
          const cachedUrl = rows[0].audio_url;
          if (await isPublicUrlPlayable(cachedUrl)) {
            await fetchWithTimeout(`${supabaseUrl}/rest/v1/rpc/increment_tts_hit_count`, {
              method: "POST",
              headers: {
                "apikey": supabaseKey,
                "Authorization": `Bearer ${supabaseKey}`,
                "Content-Type": "application/json"
              },
              body: JSON.stringify({ p_hash: contentHash })
            }, 1500).catch(function () {});

            return res.status(200).json({
              ok: true,
              audio_url: cachedUrl,
              cached: true
            });
          }
        }
      }
    } catch (_) {}
  }

  // 2. Validate Upstream Key BEFORE acquiring any distributed lease
  const apiKey = process.env.NAIJA_SPEECH_API_KEY;
  if (!apiKey) {
    if (process.env.APP_ENV === "development" || !process.env.VERCEL) {
      const silentMp3Base64 = "//NAxAAAAAANIAAAAAExBTUUzLjEwMFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVV";
      return res.status(200).json({
        ok: true,
        audio_url: `data:audio/mp3;base64,${silentMp3Base64}`,
        cached: false,
        dev_mock: true
      });
    }

    res.setHeader("Cache-Control", "no-store");
    return res.status(501).json({
      ok: false,
      code: "not_configured",
      error: "NAIJA_SPEECH_API_KEY is not configured in Vercel environment variables.",
      message: "Please add NAIJA_SPEECH_API_KEY to your Vercel Project Settings."
    });
  }

  // 3. Distributed Stampede Lease Acquisition (when Supabase Service Role is configured)
  let leaseToken = null;
  let leaseManaged = false;
  if (supabaseUrl && supabaseKey) {
    try {
      const leaseRes = await fetchWithTimeout(`${supabaseUrl}/rest/v1/rpc/acquire_tts_lease`, {
        method: "POST",
        headers: {
          "apikey": supabaseKey,
          "Authorization": `Bearer ${supabaseKey}`,
          "Content-Type": "application/json"
        },
        body: JSON.stringify({
          p_hash: contentHash,
          p_lang: lang,
          p_provider: "naija_speech",
          p_lease_seconds: 20
        })
      }, 2500);

      if (leaseRes && leaseRes.ok) {
        const leaseData = await leaseRes.json();
        leaseManaged = true;
        leaseToken = (typeof leaseData === "string" && leaseData) ? leaseData : null;

        if (!leaseToken) {
          for (let attempt = 0; attempt < followerPollAttempts; attempt++) {
            await new Promise(function (resolve) { setTimeout(resolve, followerPollIntervalMs); });
            const pollRes = await fetchWithTimeout(`${supabaseUrl}/rest/v1/tts_audio_cache?content_hash=eq.${contentHash}&select=status,audio_url`, {
              headers: {
                "apikey": supabaseKey,
                "Authorization": `Bearer ${supabaseKey}`
              }
            }, 2000).catch(function () { return null; });
            if (pollRes && pollRes.ok) {
              const checkRows = await pollRes.json().catch(function () { return null; });
              const row = checkRows && checkRows[0];
              if (row && row.status === "ready" && row.audio_url) {
                return res.status(200).json({ ok: true, audio_url: row.audio_url, cached: true });
              }
              if (row && row.status === "failed") {
                return res.status(502).json({ ok: false, code: "upstream_tts_failed", error: "Speech synthesis failed by primary worker." });
              }
            }
          }
          return res.status(504).json({ ok: false, code: "tts_lock_timeout", error: "Speech synthesis timed out waiting for primary worker." });
        }
      }
    } catch (_) {
      leaseManaged = false;
      leaseToken = null;
    }
  }

  // 4. Winner Synthesis & Storage Persistence
  try {
    const speechRes = await fetchWithTimeout(`${NAIJA_SPEECH_BASE_URL}/audio/speech`, {
      method: "POST",
      headers: {
        "Authorization": `Bearer ${apiKey}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        model: "naija-tts",
        input: safeSpokenText,
        voice: resolvedVoice,
        language: langConfig.language,
        response_format: "mp3"
      })
    }, 15000);

    if (!speechRes || !speechRes.ok) {
      const errText = speechRes ? await speechRes.text() : "No upstream response";
      if (leaseManaged && leaseToken && supabaseUrl && supabaseKey) {
        await patchCacheWithLease(supabaseUrl, supabaseKey, contentHash, leaseToken, {
          status: "failed",
          error_message: ("HTTP " + (speechRes ? speechRes.status : 502) + ": " + errText).slice(0, 300),
          updated_at: new Date().toISOString()
        });
      }
      res.setHeader("Cache-Control", "no-store");
      return res.status(502).json({
        ok: false,
        code: "upstream_tts_error",
        error: `Naija Speech API returned HTTP ${speechRes ? speechRes.status : 502}: ${errText.slice(0, 300)}`
      });
    }

    const audioBytes = await speechRes.arrayBuffer();
    const audioBuffer = Buffer.from(audioBytes);

    if (supabaseUrl && supabaseKey) {
      try {
        const filePath = `${lang}/${contentHash}.mp3`;
        const uploadRes = await fetchWithTimeout(`${supabaseUrl}/storage/v1/object/${STORAGE_BUCKET}/${filePath}`, {
          method: "POST",
          headers: {
            "apikey": supabaseKey,
            "Authorization": `Bearer ${supabaseKey}`,
            "Content-Type": "audio/mpeg",
            "x-upsert": "true"
          },
          body: audioBuffer
        }, 4000);

        if (uploadRes && uploadRes.ok) {
          const publicUrl = `${supabaseUrl}/storage/v1/object/public/${STORAGE_BUCKET}/${filePath}`;
          const headOk = await fetchWithTimeout(publicUrl, { method: "HEAD" }, 2500)
            .then(function (r) { return Boolean(r && r.ok); })
            .catch(function () { return false; });

          if (headOk) {
            if (leaseManaged && leaseToken) {
              await patchCacheWithLease(supabaseUrl, supabaseKey, contentHash, leaseToken, {
                status: "ready",
                audio_storage_path: filePath,
                audio_url: publicUrl,
                updated_at: new Date().toISOString()
              });
            } else {
              await fetchWithTimeout(`${supabaseUrl}/rest/v1/tts_audio_cache`, {
                method: "POST",
                headers: {
                  "apikey": supabaseKey,
                  "Authorization": `Bearer ${supabaseKey}`,
                  "Content-Type": "application/json",
                  "Prefer": "resolution=merge-duplicates"
                },
                body: JSON.stringify({
                  content_hash: contentHash,
                  language: lang,
                  provider: "naija_speech",
                  status: "ready",
                  audio_storage_path: filePath,
                  audio_url: publicUrl,
                  updated_at: new Date().toISOString()
                })
              }, 2500).catch(function () {});
            }

            return res.status(200).json({
              ok: true,
              audio_url: publicUrl,
              cached: false
            });
          }
        }
      } catch (storageErr) {
        console.warn("[RightAware TTS] Supabase storage upload/verify failed, falling back to direct base64 audio URI:", storageErr);
      }

      // Release lease to failed when returning direct base64 fallback so followers don't stay stuck pending
      if (leaseManaged && leaseToken) {
        await patchCacheWithLease(supabaseUrl, supabaseKey, contentHash, leaseToken, {
          status: "failed",
          error_message: "Storage upload/verification fallback to inline audio",
          updated_at: new Date().toISOString()
        });
      }
    }

    const base64Url = `data:audio/mpeg;base64,${audioBuffer.toString("base64")}`;
    return res.status(200).json({
      ok: true,
      audio_url: base64Url,
      cached: false
    });
  } catch (err) {
    console.error("[RightAware TTS Error]", err);
    const isTimeout = Boolean(err && err.name === "AbortError");
    if (leaseManaged && leaseToken && supabaseUrl && supabaseKey) {
      await patchCacheWithLease(supabaseUrl, supabaseKey, contentHash, leaseToken, {
        status: "failed",
        error_message: String(isTimeout ? "Speech synthesis timed out" : (err && err.message) || "Upstream TTS unreachable").slice(0, 300),
        updated_at: new Date().toISOString()
      });
    }
    res.setHeader("Cache-Control", "no-store");
    return res.status(isTimeout ? 504 : 502).json({
      ok: false,
      code: isTimeout ? "upstream_tts_timeout" : "upstream_tts_unreachable",
      error: isTimeout ? "Speech synthesis timed out." : "Could not reach speech synthesis provider."
    });
  }
}

handler._internals = {
  normalizeCitationsForTTS: normalizeCitationsForTTS,
  resetBuckets: function () {
    for (const k of Object.keys(buckets)) delete buckets[k];
  },
  setFollowerPollConfig: function (attempts, intervalMs) {
    followerPollAttempts = attempts;
    followerPollIntervalMs = intervalMs;
  }
};

module.exports = handler;
