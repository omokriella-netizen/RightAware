/* RightAware AI client (v3).
   LIVE: POST {message, context} to RA_CONFIG.AI_ENDPOINT (/api/ai/chat) — the
   server holds AI_API_KEY, grounds answers in the verified knowledge base and
   enforces the no-fabrication rules. When the service is off (501) or fails
   (429/502/network), the client falls back to the on-device knowledge base and
   LABELS the answer (demo:true) — a fallback is never presented as an AI answer.
   The client NEVER holds an AI key. Every answer carries the legal-info disclaimer.
   The assistant must never claim to be a lawyer and never fabricate citations.
   The Supabase session token is attached when one exists — a configured AI key
   is only spendable by signed-in callers (401 otherwise). */
(function(){
  const DISCLAIMER_MAP = {
    en: "General legal information only — not legal advice. Verify important points with a qualified professional.",
    yo: "Ìmọ̀ òfin gbogbogbò nìkan — kì í ṣe ìmọ̀ràn agbẹjọ́rò. Ṣe ìdánilójú àwọn kókó pàtàkì pẹ̀lú agbẹjọ́rò tí ó ní ìmọ̀.",
    ig: "Ozi iwu n'ozuzu ya naanị — ọ bụghị ndụmọdụ iwu. Nyochaa isi ihe dị mkpa na onye ọkàiwu ruru eru.",
    ha: "Bayanin shari'a na gaba ɗaya kawai — ba shawara ce ta doka ba. Tabbatar da mahimman batutuwa tare da ƙwararren masani.",
    pcm: "General legal information only — no be legal advice. Verify important points with a qualified professional."
  };
  const DISCLAIMER = DISCLAIMER_MAP.en;

  function stripDiacritics(str){
    return String(str || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
  }

  function localKB(q){
    const raw = (q||"").toLowerCase();
    const clean = stripDiacritics(raw);
    const s = raw + " " + clean;
    const D = window.RA_RIGHTS_DETAIL || window.RA_RIGHTS || [];
    const strings = (window.RA_I18N && window.RA_I18N.strings) || {};
    const hit = D.find(r => {
      const tKey = "right." + r.id;
      const sKey = "rightsum." + r.id;
      const tObj = strings[tKey] || {};
      const sObj = strings[sKey] || {};
      const localizedBlob = [
        tObj.yo, tObj.ig, tObj.ha, tObj.pcm,
        sObj.yo, sObj.ig, sObj.ha, sObj.pcm
      ].filter(Boolean).join(" ");
      const fullHay = (r.title + " " + (r.summary||"") + " " + (r.keywords||"") + " " + localizedBlob).toLowerCase();
      const hay = fullHay + " " + stripDiacritics(fullHay);
      return hay.split(/[^\p{L}\p{N}]+/u).some(w => w.length > 3 && s.includes(w));
    });
    return hit || null;
  }
  /* Shared labelled fallback used only in server mode (demo-kb mode below keeps
     its original wording untouched). Never claim to be live AI. */
  function serverFallback(m){
    const lang = ((window.RA_I18N_API && window.RA_I18N_API.lang) || localStorage.getItem("ra_lang") || "en").toLowerCase();
    const hit = localKB(m);
    const strings = (window.RA_I18N && window.RA_I18N.strings) || {};
    const disclaimer = DISCLAIMER_MAP[lang] || DISCLAIMER;

    if(hit){
      const url = hit.fullGuide || ("rights/topic.html?id="+hit.id);
      let title = hit.title;
      let summary = hit.summary || "";
      const tKey = "right." + hit.id;
      const sKey = "rightsum." + hit.id;
      if(strings[tKey] && strings[tKey][lang]) title = strings[tKey][lang];
      if(strings[sKey] && strings[sKey][lang]) summary = strings[sKey][lang];

      let leadText = "The live AI assistant is temporarily unavailable. Based on verified RightAware legal guides, here is key guidance on “" + title + "”:\n\n" + summary;
      if(lang === "yo"){
        leadText = "Olùrànlọ́wọ́ AI kò sí lẹ́sẹ̀kẹsẹ̀ yìí. Dá lórí àwọn ìtọ́sọ́nà òfin RightAware tí a fọwọ́sí, èyí ni àkópọ̀ pàtàkì lórí “" + title + "”:\n\n" + summary;
      } else if(lang === "ig"){
        leadText = "Onye enyemaka AI adịghị ugbu a. Dabere na ntuziaka iwu RightAware e kwadoro, nke a bụ ntuziaka dị mkpa na “" + title + "”:\n\n" + summary;
      } else if(lang === "ha"){
        leadText = "Mataimakin AI ba ya aiki a halin yanzu. Dangane da ingantattun jagororin doka na RightAware, ga muhimmin jagora akan “" + title + "”:\n\n" + summary;
      } else if(lang === "pcm"){
        leadText = "Live AI assistant no dey available now. Based on verified RightAware legal guides, see wetin law talk about “" + title + "”:\n\n" + summary;
      }

      return {
        text: leadText,
        links: [
          { t: "Open: " + title, u: url },
          { t: lang === "yo" ? "Àkójọpọ̀ Àwọn Ẹ̀tọ́" : "Browse Rights Library", u: "rights.html" },
          { t: lang === "yo" ? "Ìrànwọ́ Pàjáwìrì" : "Emergency Helplines", u: "help.html" }
        ],
        disclaimer: disclaimer,
        demo: true,
        isFallback: true,
        sourceLabel: lang === "yo" ? "Ìtọ́sọ́nà Tí A Fọwọ́sí" : (lang === "pcm" ? "Verified Guide" : "Verified RightAware Guide")
      };
    }
    let noMatchText = "The live AI assistant is temporarily unavailable. We could not find an exact keyword match, but you can explore verified Nigerian legal protections in our library below or contact official help desks.";
    if(lang === "yo"){
      noMatchText = "Olùrànlọ́wọ́ AI kò sí lẹ́sẹ̀kẹsẹ̀ yìí. A kò rí ọ̀rọ̀ pàtó tí ó bá a mu, ṣùgbọ́n ẹ lè ṣàwárí àwọn àbò òfin Nàìjíríà tí a fọwọ́sí nínú àkójọpọ̀ wa nísàlẹ̀ tàbí kàn sí àwọn ẹ̀ka ìrànwọ́.";
    } else if(lang === "ig"){
      noMatchText = "Onye enyemaka AI adịghị ugbu a. Anyị ahụghị egwuregwu okwu ziri ezi, mana ị nwere ike inyocha nchebe iwu Naịjirịa e kwadoro n'ọbá akwụkwọ anyị n'okpuru.";
    } else if(lang === "ha"){
      noMatchText = "Mataimakin AI ba ya aiki a halin yanzu. Ba mu sami ainihin kalmar bincike ba, amma kuna iya bincika kariyar dokokin Najeriya a cikin ɗakin karatu na ƙasa.";
    } else if(lang === "pcm"){
      noMatchText = "Live AI assistant no dey available now. We no see exact match for your words, but you fit check verified Nigerian legal protections for our library below.";
    }
    return {
      text: noMatchText,
      links: [
        { t: lang === "yo" ? "Wá gbogbo àkóónú" : "Search all content", u: "search.html?q=" + encodeURIComponent(m) },
        { t: lang === "yo" ? "Àkójọpọ̀ Àwọn Ẹ̀tọ́" : "Browse rights library", u: "rights.html" },
        { t: lang === "yo" ? "Ìrànwọ́ Pàjáwìrì" : "Emergency Helplines", u: "help.html" }
      ],
      disclaimer: disclaimer,
      demo: true,
      isFallback: true,
      sourceLabel: lang === "yo" ? "Ìtọ́sọ́nà Tí A Fọwọ́sí" : "Verified RightAware Guide"
    };
  }
  const AI = {
    _downUntil: 0,       // 15-second cooldown timestamp — never permanently locks the browser session
    _authNeeded: false,  // 401 — a configured AI key is only spendable signed-in
    mode(){ return (window.RA_FEATURES && RA_FEATURES.aiConnected && RA_CONFIG.AI_ENDPOINT && Date.now() >= (this._downUntil || 0)) ? "server" : "demo-kb"; },
    async ask(message, opts){
      opts = opts || {};
      const turnstileErrored = Boolean(
        opts.turnstileErrored ||
        (window.RA_TURNSTILE && window.RA_TURNSTILE.errored)
      );
      const m = (message||"").trim();
      if(!m) return { text:"Please describe your issue in a few words.", links:[], disclaimer:DISCLAIMER };
      if(this.mode()==="server"){
        let data = null;
        
        try{
          /* Attach the Supabase session token when one exists: a configured AI
             key is only spendable by signed-in callers (or 3 free attempts for verified guests). */
          const headers = {"Content-Type":"application/json"};
          let tok = null;
          try{
            if(window.RA_SUPA && RA_SUPA.ready && RA_SUPA.client && RA_SUPA.client.auth){
              const s = await RA_SUPA.client.auth.getSession();
              tok = s && s.data && s.data.session && s.data.session.access_token || null;
            }
          }catch(_){}
          if(tok){
            headers["Authorization"] = "Bearer " + tok;
            this._authNeeded = false;
          }
          if(opts.turnId){
            headers["X-Idempotency-Key"] = String(opts.turnId);
          }

          const needAuth = function(customText){
            return {
              needsAuth: true,
              text: customText || (data && data.error) || "The AI assistant is available to signed-in RightAware accounts. Sign in to continue where you left off.",
              links: (data && data.links) || [{t:"Sign in", u:"login.html?next=ai.html"}, {t:"Create an account", u:"signup.html"}],
              disclaimer: DISCLAIMER,
              demo: true
            };
          };

          /* If not authenticated, check local quota latch first to save round-trip if already exhausted */
          if(!tok && window.RA_CHAT_STATE && window.RA_CHAT_STATE.hasReachedLimit()){
            return {
              limitReached: true,
              code: "free_limit_reached",
              attempts: window.RA_CHAT_STATE.getGuestPromptCount(),
              max: window.RA_CHAT_STATE.MAX_PREVIEWS || 3,
              text: "Free preview limit reached (3/3). Please sign in with a free RightAware account to continue where you left off with unlimited answers.",
              links: [{t:"Sign In & Continue", u:"login.html?next=ai.html"}, {t:"Create Free Account", u:"signup.html"}],
              disclaimer: DISCLAIMER
            };
          }

          /* 401-latched and still no session: answer honestly without another
             guaranteed-failing call. (ra:session-ready also clears the latch.) */
          if(this._authNeeded && !tok) return needAuth();

          const activeLang = (opts.lang || (window.RA_I18N_API && window.RA_I18N_API.lang) || localStorage.getItem("ra_lang") || "en").toLowerCase();
          const reqBody = {
            message: m,
            lang: activeLang,
            language: activeLang,
            turnId: opts.turnId || undefined,
            context: opts.context || undefined,
            history: Array.isArray(opts.history) ? opts.history.slice(-6) : undefined
          };

          const abortCtrl = typeof AbortController !== "undefined" ? new AbortController() : null;
          const abortTimer = abortCtrl ? setTimeout(function(){ abortCtrl.abort(); }, 30000) : null;
          let res;
          try {
            res = await fetch(RA_CONFIG.AI_ENDPOINT, {
              method: "POST",
              headers: headers,
              credentials: "same-origin",
              body: JSON.stringify(reqBody),
              signal: abortCtrl ? abortCtrl.signal : undefined
            });
          } finally {
            if(abortTimer) clearTimeout(abortTimer);
          }

          try{ data = await res.json(); }catch(_){ data = null; }

          // Sync guest attempts if server answered with guest metadata
          if(data && data.isGuest && typeof data.guestAttempts === "number" && window.RA_CHAT_STATE){
            window.RA_CHAT_STATE.setGuestPromptCount(data.guestAttempts);
          }

          /* Defensive validation: only accept real successful answers.
             Never render diagnostic payloads or failed status objects to citizens. */
          if(res.ok && data && data.ok === true && data.text && !data.diagnostic){
            return {
              ok: true,
              text: String(data.text),
              links: data.links || [],
              sources: data.sources || [],
              disclaimer: data.disclaimer || DISCLAIMER,
              isGuest: !!data.isGuest,
              guestAttempts: data.guestAttempts,
              guestMax: data.guestMax
            };
          }

          /* 403 free_limit_reached: guest quota exhausted */
          if(data && (data.code === "free_limit_reached" || data.code === "quota_exhausted")){
            const att = typeof data.attempts === "number" ? data.attempts : 3;
            if(window.RA_CHAT_STATE){
              window.RA_CHAT_STATE.setGuestPromptCount(att);
            }
            return {
              limitReached: true,
              code: "free_limit_reached",
              attempts: att,
              max: data.max || 3,
              text: data.text || data.error || "Free preview limit reached (3/3). Sign in with a free account to continue asking unlimited questions.",
              links: data.links || [{t:"Sign In & Continue", u:"login.html?next=ai.html"}, {t:"Create Free Account", u:"signup.html"}],
              disclaimer: data.disclaimer || DISCLAIMER
            };
          }

          /* 403 captcha_required / captcha_invalid */
          if(data && (data.code === "captcha_required" || data.code === "captcha_invalid")){
            let errorText = "Security verification required. Please complete the CAPTCHA check to continue.";
            if(turnstileErrored){
              errorText = "Security verification could not connect (network or configuration block). You can sign in with a free account to continue asking questions without CAPTCHA.";
            } else if(data.code === "captcha_invalid"){
              errorText = "Security verification expired or was invalid. Please tick the verification box again.";
            } else {
              errorText = "Please complete the security check above before submitting your question.";
            }
            return {
              captchaNeeded: true,
              code: data.code,
              captchaErrored: turnstileErrored,
              text: errorText,
              links: turnstileErrored ? [{t:"Sign In Free (No CAPTCHA)", u:"login.html?next=ai.html"}, {t:"Create Free Account", u:"signup.html"}] : [],
              disclaimer: DISCLAIMER
            };
          }

          /* 429 rate_limited / too_many_requests */
          if(res.status === 429 || (data && (data.code === "rate_limited" || data.code === "too_many_requests"))){
            return {
              rateLimited: true,
              code: "rate_limited",
              text: (data && data.error) || "High traffic detected. Please wait a moment before trying again, or sign in.",
              links: [{t:"Sign in", u:"login.html?next=ai.html"}],
              disclaimer: DISCLAIMER
            };
          }

          /* 401 = the server requires a signed-in account. */
          if(res.status===401 || (data && data.code==="unauthorized")){
            this._authNeeded = true;
            return needAuth();
          }

          /* 501 / 502 / 503 or provider_unavailable / upstream failure:
             Trip 15-second cooldown and execute verified knowledge-base fallback. */
          if(res.status === 501 || res.status === 502 || res.status === 503 ||
             (data && (data.code === "provider_unavailable" || data.code === "service_unavailable" || data.code === "not_configured" || data.diagnostic === true || data.ok === false))){
            if(data && (data.providerMessage || data.error || data.text)){
              console.warn("[RightAware AI Notice]", res.status, data.code || "", data.providerStatus ? ("Provider HTTP " + data.providerStatus) : "", data.providerMessage || data.error || data.text);
            }
            this._downUntil = Date.now() + 15000;
            return serverFallback(m);
          }

        }catch(_){
          this._downUntil = Date.now() + 15000;
          return serverFallback(m);
        }
        finally {}
        return serverFallback(m);
      }
      return serverFallback(m);
    },
    // previewAsk delegates directly to ask so guests get real AI answers on all preview attempts
    previewAsk(message, opts){
      return this.ask(message, opts);
    }
  };
  /* Signing in clears the 401 latch: the next question goes to the server again
     with the fresh session token. (501 stays latched — a session cannot fix a
     missing server key.) */
  try{ document.addEventListener("ra:session-ready", function(){ AI._authNeeded = false; }); }catch(_){}
  window.RA_AI = AI;
})();
