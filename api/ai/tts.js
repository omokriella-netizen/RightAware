"use strict";

// api/ai/tts.js
// RightAware Zero-Trust Multilingual Speech Synthesis Serverless Endpoint (Vercel & Local)

const crypto = require("crypto");

const NAIJA_SPEECH_BASE_URL = "https://asr.naijallm.com/v1";
const STORAGE_BUCKET = "legal-audio-assets";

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

// Spoken Statues Map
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

function normalizeCitationsForTTS(text, lang) {
  if (!text) return "";
  if (lang === "en") {
    return text
      .replace(/\[?(?:Section|S\.)\s*(\d+)(?:\(([a-zA-Z0-9]+)\))?,\s*([^\]\n]+)\]?/gi, (_, sec, sub, stat) => {
        return `Section ${sec}${sub ? ` subsection ${sub}` : ""} of the ${stat.trim()}`;
      })
      .replace(/[\[\]\(\)]/g, "")
      .replace(/\s+/g, " ")
      .trim();
  }

  const secLabels = SECTION_LABEL_MAP[lang] || SECTION_LABEL_MAP.yo;
  let out = text.replace(/\[?(?:Section|S\.)\s*(\d+)(?:\(([a-zA-Z0-9]+)\))?,\s*([^\]\n]+)\]?/gi, (_, sec, sub, stat) => {
    const rawStat = stat.trim();
    const spokenStat = (STATUTORY_SPOKEN_MAP[rawStat] && STATUTORY_SPOKEN_MAP[rawStat][lang]) || rawStat;
    return `${secLabels.section} ${sec}${sub ? ` ${secLabels.subsection} ${sub}` : ""} ${secLabels.inStatute} ${spokenStat}`;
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

async function fetchWithTimeout(url, options, timeoutMs) {
  const ctrl = typeof AbortController !== "undefined" ? new AbortController() : null;
  const timer = ctrl ? setTimeout(() => ctrl.abort(), timeoutMs) : null;
  try {
    const opts = Object.assign({}, options || {});
    if (ctrl) opts.signal = ctrl.signal;
    return await fetch(url, opts);
  } finally {
    if (timer) clearTimeout(timer);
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

module.exports = async function handler(req, res) {
  // CORS Headers
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization");

  if (req.method === "OPTIONS") {
    return res.status(200).end();
  }

  if (req.method !== "POST") {
    return res.status(405).json({ ok: false, error: "Method not allowed. Use POST." });
  }

  let body = req.body;
  if (typeof body === "string") {
    try { body = JSON.parse(body); } catch (_) { body = {}; }
  }
  body = body || {};

  const rawText = typeof body.text === "string" ? body.text.trim() : "";
  const originalLang = typeof body.language === "string" ? body.language.trim().toLowerCase() : "";
  let lang = originalLang;
  const voiceId = typeof body.voice_id === "string" ? body.voice_id.trim() : undefined;

  if (!rawText || !lang) {
    return res.status(400).json({ ok: false, error: "Missing required fields: text, language" });
  }

  // Map Nigerian Pidgin (pcm) to Nigerian English (en) with idera voice
  if (lang === "pcm") {
    lang = "en";
  }

  const langConfig = NAIJA_SPEECH_CONFIG[lang];
  if (!langConfig) {
    return res.status(400).json({ ok: false, error: `Unsupported language: ${lang}. Supported: en, pcm, yo, ig, ha` });
  }

  const resolvedVoice = (voiceId && langConfig.validVoices.has(voiceId))
    ? voiceId
    : (originalLang === "pcm" ? "idera" : langConfig.defaultVoice);

  const phoneticText = normalizeCitationsForTTS(rawText, lang);
  const safeSpokenText = getSafeTTSChunk(phoneticText, 750);

  // Deterministic Content Hash
  const hashPayload = `${lang}:${resolvedVoice}:${safeSpokenText.toLowerCase()}`;
  const contentHash = crypto.createHash("sha256").update(hashPayload).digest("hex");

  // 1. Fast-Path Supabase Cache (if credentials present & URL publicly accessible)
  const supabaseUrl = process.env.SUPABASE_URL ? process.env.SUPABASE_URL.replace(/\/$/, "") : "";
  const supabaseKey = process.env.SUPABASE_SERVICE_ROLE_KEY || "";

  if (supabaseUrl && supabaseKey) {
    try {
      const checkRes = await fetchWithTimeout(`${supabaseUrl}/rest/v1/tts_audio_cache?content_hash=eq.${contentHash}&select=status,audio_url`, {
        headers: {
          "apikey": supabaseKey,
          "Authorization": `Bearer ${supabaseKey}`
        }
      }, 2500);
      if (checkRes.ok) {
        const rows = await checkRes.json();
        if (rows && rows.length && rows[0].status === "ready" && rows[0].audio_url) {
          const cachedUrl = rows[0].audio_url;
          if (await isPublicUrlPlayable(cachedUrl)) {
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

  // 2. Upstream Synthesis via Naija Speech API
  const apiKey = process.env.NAIJA_SPEECH_API_KEY;
  if (!apiKey) {
    // If in development mode or offline test, supply mock base64 audio
    if (process.env.APP_ENV === "development" || !process.env.VERCEL) {
      const silentMp3Base64 = "//NAxAAAAAANIAAAAAExBTUUzLjEwMFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVV";
      const mockUrl = `data:audio/mp3;base64,${silentMp3Base64}`;
      return res.status(200).json({
        ok: true,
        audio_url: mockUrl,
        cached: false,
        dev_mock: true
      });
    }

    return res.status(501).json({
      ok: false,
      code: "not_configured",
      error: "NAIJA_SPEECH_API_KEY is not configured in Vercel environment variables.",
      message: "Please add NAIJA_SPEECH_API_KEY to your Vercel Project Settings."
    });
  }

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
    }, 20000);

    if (!speechRes.ok) {
      const errText = await speechRes.text();
      return res.status(502).json({
        ok: false,
        code: "upstream_tts_error",
        error: `Naija Speech API returned HTTP ${speechRes.status}: ${errText.slice(0, 300)}`
      });
    }

    const audioBytes = await speechRes.arrayBuffer();
    const audioBuffer = Buffer.from(audioBytes);

    // 3. Persistence to Supabase Storage (only return & cache publicUrl if HEAD confirms public read)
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
        }, 2500);

        if (uploadRes.ok) {
          const publicUrl = `${supabaseUrl}/storage/v1/object/public/${STORAGE_BUCKET}/${filePath}`;
          const headOk = await fetchWithTimeout(publicUrl, { method: "HEAD" }, 2500)
            .then((r) => Boolean(r && r.ok))
            .catch(() => false);

          if (headOk) {
            // Update cache table asynchronously only after verified public URL
            fetchWithTimeout(`${supabaseUrl}/rest/v1/tts_audio_cache`, {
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
            }, 2500).catch(() => {});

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
    }

    // Direct Base64 Fallback: HTML5 Audio can play data: URIs directly without external storage
    const base64Url = `data:audio/mpeg;base64,${audioBuffer.toString("base64")}`;

    return res.status(200).json({
      ok: true,
      audio_url: base64Url,
      cached: false
    });

  } catch (err) {
    console.error("[RightAware TTS Error]", err);
    const isTimeout = err && err.name === "AbortError";
    return res.status(isTimeout ? 504 : 500).json({
      ok: false,
      code: isTimeout ? "upstream_tts_timeout" : "tts_internal_error",
      error: isTimeout ? "Speech synthesis timed out." : (err.message || "Internal server error during speech synthesis.")
    });
  }
};
