// supabase/functions/send-contact-email/handler.ts
// Version-controlled, authenticated webhook handler for contact_messages -> Resend email notifications.

export interface ContactWebhookDeps {
  getEnv: (key: string) => string | undefined;
  fetchFn?: typeof fetch;
  fetchTimeoutMs?: number;
}

function escapeHtml(str: unknown): string {
  return String(str == null ? "" : str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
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

function jsonResponse(body: unknown, status: number, extraHeaders?: Record<string, string>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: Object.assign(
      {
        "Content-Type": "application/json",
        "Cache-Control": "no-store",
        "Access-Control-Allow-Methods": "POST, OPTIONS",
        "Access-Control-Allow-Headers": "Content-Type, x-webhook-secret",
      },
      extraHeaders || {}
    ),
  });
}

export function createSendContactEmailHandler(deps: ContactWebhookDeps) {
  const fetchFn = deps.fetchFn || fetch;
  const fetchTimeoutMs = typeof deps.fetchTimeoutMs === "number" ? deps.fetchTimeoutMs : 8000;

  return async (req: Request): Promise<Response> => {
    if (req.method === "OPTIONS") {
      return new Response(null, {
        status: 204,
        headers: {
          "Access-Control-Allow-Methods": "POST, OPTIONS",
          "Access-Control-Allow-Headers": "Content-Type, x-webhook-secret",
        },
      });
    }

    if (req.method !== "POST") {
      return jsonResponse({ ok: false, error: "Method not allowed" }, 405);
    }

    const expectedSecret = (deps.getEnv("CONTACT_WEBHOOK_SECRET") || "").trim();
    if (!expectedSecret) {
      return jsonResponse(
        { ok: false, code: "webhook_not_configured", error: "CONTACT_WEBHOOK_SECRET is not configured" },
        503
      );
    }

    const providedSecret = (req.headers.get("x-webhook-secret") || "").trim();
    if (!providedSecret || !constantTimeEqual(providedSecret, expectedSecret)) {
      return jsonResponse(
        { ok: false, code: "unauthorized", error: "Unauthorized webhook caller" },
        401
      );
    }

    const resendKey = (deps.getEnv("RESEND_API_KEY") || "").trim();
    if (!resendKey) {
      return jsonResponse(
        { ok: false, code: "not_configured", error: "RESEND_API_KEY is not configured" },
        503
      );
    }

    let body: Record<string, unknown>;
    try {
      const parsed = await req.json();
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        return jsonResponse({ ok: false, error: "Invalid JSON payload" }, 400);
      }
      body = parsed as Record<string, unknown>;
    } catch (_) {
      return jsonResponse({ ok: false, error: "Invalid JSON payload" }, 400);
    }

    // Silent honeypot drop
    const honeypot = typeof body.website === "string" ? body.website.trim() : "";
    if (honeypot) {
      return jsonResponse({ ok: true, ignored: true }, 200);
    }

    const name = (typeof body.name === "string" ? body.name : "").trim().slice(0, 120);
    const email = (typeof body.email === "string" ? body.email : "").trim().slice(0, 200);
    const topic = ((typeof body.topic === "string" ? body.topic : "") || "General enquiry").trim().slice(0, 160);
    const message = (typeof body.message === "string" ? body.message : "").trim().slice(0, 5000);

    if (!name || !email || !message) {
      return jsonResponse({ ok: false, error: "name, email, and message are required" }, 400);
    }

    const supportEmail = (deps.getEnv("SUPPORT_EMAIL") || "hello@rightaware.ng").trim();
    const fromEmail = (deps.getEnv("RESEND_FROM_EMAIL") || "RightAware Civic Desk <noreply@rightaware.ng>").trim();

    const html = [
      "<h2>New RightAware Contact Message</h2>",
      `<p><strong>From:</strong> ${escapeHtml(name)} (${escapeHtml(email)})</p>`,
      `<p><strong>Topic:</strong> ${escapeHtml(topic)}</p>`,
      `<p><strong>Message:</strong></p><pre style="white-space:pre-wrap;font-family:inherit">${escapeHtml(message)}</pre>`,
    ].join("\n");

    const ctrl = typeof AbortController === "function" ? new AbortController() : null;
    const timer = ctrl ? setTimeout(() => ctrl.abort(), fetchTimeoutMs) : null;
    try {
      const resendRes = await fetchFn("https://api.resend.com/emails", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${resendKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          from: fromEmail,
          to: [supportEmail],
          reply_to: /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email : undefined,
          subject: `[RightAware] ${topic}`,
          html,
        }),
        signal: ctrl ? ctrl.signal : undefined,
      });

      if (!resendRes.ok) {
        const errText = await resendRes.text();
        return jsonResponse(
          { ok: false, code: "resend_error", error: `Resend HTTP ${resendRes.status}: ${errText.slice(0, 200)}` },
          502
        );
      }

      const data = await resendRes.json().catch(() => ({}));
      return jsonResponse({ ok: true, id: (data && data.id) || null }, 200);
    } catch (err: any) {
      const isTimeout = err && err.name === "AbortError";
      return jsonResponse(
        { ok: false, code: isTimeout ? "resend_timeout" : "resend_unreachable", error: isTimeout ? "Email request timed out" : "Email gateway error" },
        isTimeout ? 504 : 502
      );
    } finally {
      if (timer) clearTimeout(timer);
    }
  };
}
