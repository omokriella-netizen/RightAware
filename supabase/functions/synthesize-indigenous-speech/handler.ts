// supabase/functions/synthesize-indigenous-speech/handler.ts
// Runtime-portable request handler (runs cleanly under Deno Edge Runtime and Node v25 tests).

import {
  normalizeCitationsForTTS,
  normalizeEnglishCitationsForTTS,
} from "./citation-normalizer.ts";
import type { IndigenousLang } from "./citation-normalizer.ts";

export const NAIJA_SPEECH_BASE_URL = "https://asr.naijallm.com/v1";
export const STORAGE_BUCKET = "legal-audio-assets";
const MAX_TEXT_LENGTH = 2500;

export const NAIJA_SPEECH_CONFIG: Record<
  "en" | "yo" | "ig" | "ha",
  { language: "en" | "yo" | "ig" | "ha"; defaultVoice: string; validVoices: Set<string> }
> = {
  en: {
    language: "en",
    defaultVoice: "idera",
    validVoices: new Set([
      "idera", "emma", "jude", "osagie", "tayo", "zainab",
      "joke", "regina", "remi", "umar", "chinenye", "onye",
    ]),
  },
  yo: {
    language: "yo",
    defaultVoice: "yoruba_female2",
    validVoices: new Set(["yoruba_male2", "yoruba_female2", "yoruba_female1", "yoruba_clear"]),
  },
  ig: {
    language: "ig",
    defaultVoice: "igbo_female2",
    validVoices: new Set(["igbo_female2", "igbo_male2", "igbo_female1"]),
  },
  ha: {
    language: "ha",
    defaultVoice: "hausa_female2",
    validVoices: new Set(["hausa_male2", "hausa_female1", "hausa_female2", "hausa_male1", "hausa_clear"]),
  },
};

export interface HandlerDeps {
  createClient: (url: string, serviceKey: string) => any;
  getEnv: (key: string) => string | undefined;
  waitUntil?: (promise: Promise<unknown>) => void;
  fetchFn?: typeof fetch;
  pollAttempts?: number;
  pollIntervalMs?: number;
  fetchTimeoutMs?: number;
}

export function getSafeTTSChunk(text: string, maxLen = 750): string {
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

function isAllowedOrigin(origin: string, extraAllowed?: string): boolean {
  if (!origin) return false;
  if (extraAllowed) {
    const list = extraAllowed.split(",").map((s) => s.trim()).filter(Boolean);
    if (list.includes(origin)) return true;
  }
  try {
    const u = new URL(origin);
    if (u.protocol === "https:") {
      return (
        u.hostname === "rightaware.com" ||
        u.hostname === "www.rightaware.com" ||
        u.hostname.endsWith(".vercel.app")
      );
    }
    if (u.protocol === "http:") {
      return u.hostname === "localhost" || u.hostname === "127.0.0.1";
    }
    return false;
  } catch (_) {
    return false;
  }
}

function buildCorsHeaders(req: Request, getEnv: (k: string) => string | undefined): Record<string, string> {
  const origin = req.headers.get("origin") || "";
  const extra = getEnv("ALLOWED_ORIGINS");
  const headers: Record<string, string> = {
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Authorization, x-client-info, apikey",
    Vary: "Origin",
  };
  if (origin && isAllowedOrigin(origin, extra)) {
    headers["Access-Control-Allow-Origin"] = origin;
  }
  return headers;
}

function jsonResponse(
  body: unknown,
  status: number,
  corsHeaders: Record<string, string>,
  extraHeaders?: Record<string, string>
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: Object.assign({ "Content-Type": "application/json" }, corsHeaders, extraHeaders || {}),
  });
}

function constantTimeEqual(a: string, b: string): boolean {
  const enc = new TextEncoder();
  const ab = enc.encode(a);
  const bb = enc.encode(b);
  if (ab.length !== bb.length) return false;
  let diff = 0;
  for (let i = 0; i < ab.length; i++) {
    diff |= ab[i] ^ bb[i];
  }
  return diff === 0;
}

async function authorizeCaller(
  req: Request,
  serviceRoleKey: string,
  supabase: any
): Promise<boolean> {
  const authHeader = req.headers.get("authorization") || req.headers.get("Authorization") || "";
  const match = /^Bearer\s+(.+)$/i.exec(authHeader.trim());
  if (!match) return false;
  const token = match[1].trim();
  if (!token) return false;

  if (serviceRoleKey && constantTimeEqual(token, serviceRoleKey)) {
    return true;
  }

  try {
    if (supabase && supabase.auth && typeof supabase.auth.getUser === "function") {
      const { data, error } = await supabase.auth.getUser(token);
      if (!error && data && data.user && data.user.id) {
        return true;
      }
    }
  } catch (_) {
    return false;
  }
  return false;
}

export function createSynthesizeHandler(deps: HandlerDeps) {
  const fetchFn = deps.fetchFn || fetch;
  const pollAttempts = typeof deps.pollAttempts === "number" ? deps.pollAttempts : 16;
  const pollIntervalMs = typeof deps.pollIntervalMs === "number" ? deps.pollIntervalMs : 500;
  const fetchTimeoutMs = typeof deps.fetchTimeoutMs === "number" ? deps.fetchTimeoutMs : 15000;

  return async (req: Request): Promise<Response> => {
    const corsHeaders = buildCorsHeaders(req, deps.getEnv);

    if (req.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: corsHeaders });
    }

    if (req.method !== "POST") {
      return jsonResponse({ error: "Method not allowed", code: "method_not_allowed" }, 405, corsHeaders);
    }

    const supabaseUrl = deps.getEnv("SUPABASE_URL") || "";
    const serviceRoleKey = deps.getEnv("SUPABASE_SERVICE_ROLE_KEY") || "";
    if (!supabaseUrl || !serviceRoleKey) {
      return jsonResponse(
        { error: "Supabase service environment is not configured", code: "not_configured" },
        503,
        corsHeaders
      );
    }

    const supabase = deps.createClient(supabaseUrl, serviceRoleKey);

    const authorized = await authorizeCaller(req, serviceRoleKey, supabase);
    if (!authorized) {
      return jsonResponse({ error: "Unauthorized", code: "unauthorized" }, 401, corsHeaders);
    }

    let payload: Record<string, unknown>;
    try {
      const parsed = await req.json();
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        return jsonResponse({ error: "Invalid JSON request body", code: "bad_request" }, 400, corsHeaders);
      }
      payload = parsed as Record<string, unknown>;
    } catch (_) {
      return jsonResponse({ error: "Invalid JSON body", code: "bad_request" }, 400, corsHeaders);
    }

    const rawText = typeof payload.text === "string" ? payload.text.trim() : "";
    const originalLang = typeof payload.language === "string" ? payload.language.trim().toLowerCase() : "";
    const voiceId = typeof payload.voice_id === "string" ? payload.voice_id.trim() : undefined;

    if (!rawText || !originalLang) {
      return jsonResponse({ error: "Missing text or language", code: "bad_request" }, 400, corsHeaders);
    }
    if (rawText.length > MAX_TEXT_LENGTH) {
      return jsonResponse({ error: "Text exceeds maximum length", code: "bad_request" }, 400, corsHeaders);
    }

    const normalizedLang = originalLang === "pcm" ? "en" : originalLang;
    if (!Object.hasOwn(NAIJA_SPEECH_CONFIG, normalizedLang)) {
      return jsonResponse(
        { error: `Unsupported language: ${originalLang}`, code: "unsupported_language" },
        400,
        corsHeaders
      );
    }

    const typedLang = normalizedLang as "en" | "yo" | "ig" | "ha";
    const langConfig = NAIJA_SPEECH_CONFIG[typedLang];
    const resolvedVoice =
      voiceId && langConfig.validVoices.has(voiceId)
        ? voiceId
        : originalLang === "pcm"
          ? "idera"
          : langConfig.defaultVoice;

    try {
      const phoneticText =
        typedLang === "en"
          ? normalizeEnglishCitationsForTTS(rawText)
          : normalizeCitationsForTTS(rawText, typedLang as IndigenousLang);

      const safeSpokenText = getSafeTTSChunk(phoneticText, 750);
      if (!safeSpokenText) {
        return jsonResponse({ error: "No speakable text provided", code: "bad_request" }, 400, corsHeaders);
      }

      const rawKey = `${typedLang}:${resolvedVoice}:${safeSpokenText.toLowerCase()}`;
      const hashBuffer = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(rawKey));
      const contentHash = Array.from(new Uint8Array(hashBuffer))
        .map((b) => b.toString(16).padStart(2, "0"))
        .join("");

      // 1. Fast-Path Cache Check
      const { data: cached } = await supabase
        .from("tts_audio_cache")
        .select("status, audio_url")
        .eq("content_hash", contentHash)
        .maybeSingle();

      if (cached && cached.status === "ready" && cached.audio_url) {
        const hitPromise = Promise.resolve(
          supabase.rpc("increment_tts_hit_count", { p_hash: contentHash })
        ).catch(() => {});
        if (deps.waitUntil) deps.waitUntil(hitPromise);

        return jsonResponse(
          { audio_url: cached.audio_url, cached: true },
          200,
          corsHeaders,
          { "Cache-Control": "public, max-age=31536000, immutable" }
        );
      }

      // 2. Validate NAIJA_SPEECH_API_KEY BEFORE acquiring a lease so missing credentials never leak locks
      const apiKey = deps.getEnv("NAIJA_SPEECH_API_KEY");
      if (!apiKey) {
        return jsonResponse(
          { error: "Missing NAIJA_SPEECH_API_KEY", code: "tts_not_configured" },
          503,
          corsHeaders
        );
      }

      // 3. Stampede Defense: Atomic Lease with Per-Claim Fencing Token
      const { data: leaseToken, error: leaseError } = await supabase.rpc("acquire_tts_lease", {
        p_hash: contentHash,
        p_lang: typedLang,
        p_provider: "naija_speech",
        p_lease_seconds: 20,
      });

      if (leaseError) throw leaseError;

      if (!leaseToken) {
        for (let attempt = 0; attempt < pollAttempts; attempt++) {
          await new Promise((resolve) => setTimeout(resolve, pollIntervalMs));
          const { data: check } = await supabase
            .from("tts_audio_cache")
            .select("status, audio_url")
            .eq("content_hash", contentHash)
            .maybeSingle();

          if (check && check.status === "ready" && check.audio_url) {
            return jsonResponse({ audio_url: check.audio_url, cached: true }, 200, corsHeaders);
          }
          if (check && check.status === "failed") {
            return jsonResponse(
              { error: "TTS generation failed by primary worker", code: "upstream_tts_failed" },
              502,
              corsHeaders
            );
          }
        }
        return jsonResponse(
          { error: "TTS generation timed out waiting for upstream lock", code: "tts_lock_timeout" },
          504,
          corsHeaders
        );
      }

      // 4. Winner Path: Everything inside try/catch; all cache writes gated by lease_token
      let abortCtrl: AbortController | null = null;
      let fetchTimer: ReturnType<typeof setTimeout> | null = null;
      try {
        abortCtrl = typeof AbortController === "function" ? new AbortController() : null;
        fetchTimer = abortCtrl ? setTimeout(() => abortCtrl?.abort(), fetchTimeoutMs) : null;

        let speechRes: Response;
        try {
          speechRes = await fetchFn(`${NAIJA_SPEECH_BASE_URL}/audio/speech`, {
            method: "POST",
            headers: {
              Authorization: `Bearer ${apiKey}`,
              "Content-Type": "application/json",
            },
            body: JSON.stringify({
              model: "naija-tts",
              input: safeSpokenText,
              voice: resolvedVoice,
              language: langConfig.language,
              response_format: "mp3",
            }),
            signal: abortCtrl ? abortCtrl.signal : undefined,
          });
        } finally {
          if (fetchTimer) clearTimeout(fetchTimer);
        }

        if (!speechRes.ok) {
          const errText = await speechRes.text();
          const upstreamErr = new Error(`TTS upstream error HTTP ${speechRes.status}: ${errText.slice(0, 300)}`);
          (upstreamErr as any).statusCode = 502;
          (upstreamErr as any).code = "upstream_tts_error";
          throw upstreamErr;
        }

        const audioBytes = await speechRes.arrayBuffer();
        const filePath = `${typedLang}/${contentHash}.mp3`;

        const { error: uploadError } = await supabase.storage
          .from(STORAGE_BUCKET)
          .upload(filePath, audioBytes, {
            contentType: "audio/mpeg",
            cacheControl: "31536000",
            upsert: true,
          });

        if (uploadError) throw uploadError;

        const { data: publicUrlData } = supabase.storage.from(STORAGE_BUCKET).getPublicUrl(filePath);

        // Fenced commit: ONLY update if our lease_token is still the active holder
        const { data: committedRows, error: commitError } = await supabase
          .from("tts_audio_cache")
          .update({
            status: "ready",
            audio_storage_path: filePath,
            audio_url: publicUrlData.publicUrl,
            updated_at: new Date().toISOString(),
          })
          .eq("content_hash", contentHash)
          .eq("lease_token", leaseToken)
          .select("id");

        if (commitError) throw commitError;
        if (!Array.isArray(committedRows) || committedRows.length === 0) {
          return jsonResponse(
            { error: "Lease expired before cache commit", code: "stale_lease" },
            409,
            corsHeaders
          );
        }

        return jsonResponse(
          { audio_url: publicUrlData.publicUrl, cached: false },
          200,
          corsHeaders
        );
      } catch (winnerErr: any) {
        if (fetchTimer) clearTimeout(fetchTimer);
        const isTimeout = winnerErr && winnerErr.name === "AbortError";
        const message = isTimeout
          ? "Speech synthesis upstream timed out"
          : (winnerErr && winnerErr.message) || "Unhandled synthesis error";

        // Release lock to 'failed' strictly for our own lease_token
        try {
          await supabase
            .from("tts_audio_cache")
            .update({
              status: "failed",
              error_message: String(message).slice(0, 300),
              updated_at: new Date().toISOString(),
            })
            .eq("content_hash", contentHash)
            .eq("lease_token", leaseToken);
        } catch (_) {}

        const statusCode = isTimeout ? 504 : (winnerErr && winnerErr.statusCode) || 502;
        const code = isTimeout ? "upstream_tts_timeout" : (winnerErr && winnerErr.code) || "upstream_tts_failed";
        return jsonResponse({ error: message, code }, statusCode, corsHeaders);
      }
    } catch (err: any) {
      return jsonResponse(
        { error: (err && err.message) || "Internal Server Error", code: "tts_internal_error" },
        500,
        corsHeaders
      );
    }
  };
}
