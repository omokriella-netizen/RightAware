/* =========================================================================
   RIGHTAWARE ZERO-TRUST TTS AUDIO PLAYER (js/tts-player.js)
   Single-responsibility audio controller with monotonic playback sequence
   guards, bounded memory cache, mobile autoplay preservation, optional
   validated JWT attachment, and native Web Speech fallback for en/pcm.
   ========================================================================= */

(function (window) {
  "use strict";

  var currentAudio = null;
  var currentButton = null;
  var activeAbortController = null;
  var activeUtterance = null;
  var errorTimeoutId = null;
  var playbackSeq = 0;

  var MAX_MEMORY_CACHE = 25;
  var audioMemoryCache = new Map();

  var UI_STRINGS = {
    en: {
      listen: "Listen",
      loading: "Loading audio...",
      stop: "Stop",
      stopBrowser: "Stop (Browser voice)",
      error: "Audio unavailable",
      retryError: "Audio unavailable — Tap to retry",
      tapToPlay: "Tap to play"
    },
    yo: {
      listen: "Gbọ́",
      loading: "N gbà á wọlé...",
      stop: "Dúró",
      stopBrowser: "Dúró",
      error: "Ohun kò sí",
      retryError: "Ohun kò sí — Tẹ́ ẹ láti gbìyànjú",
      tapToPlay: "Tẹ́ ẹ láti gbọ́"
    },
    ig: {
      listen: "Gee ntị",
      loading: "Na-ebudata...",
      stop: "Kwụsị",
      stopBrowser: "Kwụsị",
      error: "Ọ dịghị ụda",
      retryError: "Ọ dịghị ụda — Kpatụ ka ị nwaa ọzọ",
      tapToPlay: "Kpatụ ka ị gee"
    },
    ha: {
      listen: "Saurara",
      loading: "Ana lodawa...",
      stop: "Tsaya",
      stopBrowser: "Tsaya",
      error: "Babu sauti",
      retryError: "Babu sauti — Danna don sake gwadawa",
      tapToPlay: "Danna don saurare"
    },
    pcm: {
      listen: "Listen",
      loading: "De load audio...",
      stop: "Stop",
      stopBrowser: "Stop (Browser voice)",
      error: "Audio no dey",
      retryError: "Audio no dey — Tap to retry",
      tapToPlay: "Tap to play"
    }
  };

  function getStrings(lang) {
    return Object.prototype.hasOwnProperty.call(UI_STRINGS, lang) ? UI_STRINGS[lang] : UI_STRINGS.en;
  }

  function cacheSet(key, url) {
    if (audioMemoryCache.has(key)) audioMemoryCache.delete(key);
    while (audioMemoryCache.size >= MAX_MEMORY_CACHE) {
      var oldest = audioMemoryCache.keys().next().value;
      if (oldest === undefined) break;
      audioMemoryCache.delete(oldest);
    }
    audioMemoryCache.set(key, url);
  }

  function clearPendingErrorTimer() {
    if (errorTimeoutId) {
      clearTimeout(errorTimeoutId);
      errorTimeoutId = null;
    }
  }

  function stopBrowserSpeech() {
    activeUtterance = null;
    try {
      if (typeof window.speechSynthesis !== "undefined" && window.speechSynthesis) {
        window.speechSynthesis.cancel();
      }
    } catch (_) {}
  }

  function stopCurrentAudio() {
    playbackSeq++;
    clearPendingErrorTimer();

    if (activeAbortController) {
      try { activeAbortController.abort(); } catch (_) {}
      activeAbortController = null;
    }

    stopBrowserSpeech();

    if (currentAudio) {
      try {
        currentAudio.onended = null;
        currentAudio.onerror = null;
        currentAudio.pause();
        currentAudio.currentTime = 0;
      } catch (_) {}
      currentAudio = null;
    }

    if (currentButton) {
      resetButtonUI(currentButton);
      currentButton = null;
    }
  }

  function resetButtonUI(btn) {
    btn.disabled = false;
    btn.removeAttribute("aria-busy");
    btn.classList.remove("ra-tts-loading", "ra-tts-playing", "ra-tts-error");
    var lang = btn.getAttribute("data-lang") || "en";
    var str = getStrings(lang);
    btn.innerHTML = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"></polygon><path d="M19.07 4.93a10 10 0 0 1 0 14.14M15.54 8.46a5 5 0 0 1 0 7.07"></path></svg>'
      + '<span></span>';
    var sp = btn.querySelector("span");
    if (sp) sp.textContent = str.listen;
  }

  function setPlayingUI(btn, isBrowserVoice) {
    clearPendingErrorTimer();
    btn.disabled = false;
    btn.removeAttribute("aria-busy");
    btn.classList.remove("ra-tts-loading", "ra-tts-error");
    btn.classList.add("ra-tts-playing");
    var lang = btn.getAttribute("data-lang") || "en";
    var str = getStrings(lang);
    var label = isBrowserVoice ? str.stopBrowser : str.stop;
    btn.innerHTML = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="6" y="4" width="4" height="16"></rect><rect x="14" y="4" width="4" height="16"></rect></svg>'
      + '<span></span>';
    var sp = btn.querySelector("span");
    if (sp) sp.textContent = label;
  }

  function setLoadingUI(btn) {
    clearPendingErrorTimer();
    btn.disabled = true;
    btn.setAttribute("aria-busy", "true");
    btn.classList.remove("ra-tts-error", "ra-tts-playing");
    btn.classList.add("ra-tts-loading");
    var lang = btn.getAttribute("data-lang") || "en";
    var str = getStrings(lang);
    btn.innerHTML = '<span class="ra-tts-spinner" aria-hidden="true"></span><span></span>';
    var spans = btn.querySelectorAll("span");
    if (spans[1]) spans[1].textContent = str.loading;
  }

  function showErrorUI(btn, customMessage, persistent) {
    clearPendingErrorTimer();
    btn.disabled = false;
    btn.removeAttribute("aria-busy");
    btn.classList.remove("ra-tts-loading", "ra-tts-playing");
    btn.classList.add("ra-tts-error");
    var lang = btn.getAttribute("data-lang") || "en";
    var str = getStrings(lang);
    var sp = document.createElement("span");
    sp.textContent = String(customMessage || str.retryError || str.error);
    while (btn.firstChild) btn.removeChild(btn.firstChild);
    btn.appendChild(sp);

    if (!persistent) {
      errorTimeoutId = setTimeout(function () {
        btn.classList.remove("ra-tts-error");
        resetButtonUI(btn);
        errorTimeoutId = null;
      }, 3500);
    }
  }

  function tryBrowserSpeechFallback(btn, text, lang) {
    if (lang !== "en" && lang !== "pcm") return false;
    if (typeof window.speechSynthesis === "undefined" || typeof window.SpeechSynthesisUtterance === "undefined") {
      return false;
    }
    try {
      stopBrowserSpeech();
      var clean = String(text || "").replace(/\s+/g, " ").trim().slice(0, 750);
      if (!clean) return false;
      var utt = new window.SpeechSynthesisUtterance(clean);
      utt.lang = "en-NG";
      utt.rate = 0.96;
      activeUtterance = utt;
      currentButton = btn;
      utt.onend = function () {
        if (activeUtterance === utt) {
          activeUtterance = null;
          currentButton = null;
          resetButtonUI(btn);
        }
      };
      utt.onerror = function () {
        if (activeUtterance === utt) {
          activeUtterance = null;
          currentButton = null;
          showErrorUI(btn, getStrings(lang).retryError, true);
        }
      };
      setPlayingUI(btn, true);
      window.speechSynthesis.speak(utt);
      return true;
    } catch (_) {
      activeUtterance = null;
      return false;
    }
  }

  function playAudioStream(audioUrl, btn, lang, rawText, cacheKey, mySeq) {
    if (mySeq !== playbackSeq) return;
    var str = getStrings(lang);
    var audio = new Audio(audioUrl);
    currentAudio = audio;

    audio.onended = function () {
      if (mySeq !== playbackSeq || currentAudio !== audio) return;
      resetButtonUI(btn);
      currentAudio = null;
      currentButton = null;
    };

    audio.onerror = function () {
      if (mySeq !== playbackSeq || currentAudio !== audio) return;
      if (cacheKey) audioMemoryCache.delete(cacheKey);
      currentAudio = null;
      if (!tryBrowserSpeechFallback(btn, rawText, lang)) {
        showErrorUI(btn, str.retryError, true);
        currentButton = null;
      }
    };

    var playPromise = audio.play();
    if (playPromise !== undefined) {
      playPromise
        .then(function () {
          if (mySeq !== playbackSeq || currentAudio !== audio) {
            try { audio.pause(); } catch (_) {}
            return;
          }
          setPlayingUI(btn, false);
        })
        .catch(function (e) {
          if (mySeq !== playbackSeq || currentAudio !== audio) return;
          if (e && e.name === "NotAllowedError") {
            btn.disabled = false;
            btn.removeAttribute("aria-busy");
            btn.classList.remove("ra-tts-loading");
            var sp = document.createElement("span");
            sp.textContent = str.tapToPlay;
            while (btn.firstChild) btn.removeChild(btn.firstChild);
            btn.appendChild(sp);
          } else {
            if (cacheKey) audioMemoryCache.delete(cacheKey);
            currentAudio = null;
            if (!tryBrowserSpeechFallback(btn, rawText, lang)) {
              showErrorUI(btn, str.retryError, true);
              currentButton = null;
            }
          }
        });
    } else {
      setPlayingUI(btn, false);
    }
  }

  function parseJwtExpMs(tok) {
    try {
      var parts = tok.split(".");
      if (parts.length !== 3 || typeof atob !== "function") return null;
      var b64 = parts[1].replace(/-/g, "+").replace(/_/g, "/");
      while (b64.length % 4) b64 += "=";
      var payload = JSON.parse(atob(b64));
      if (payload && payload.exp != null) {
        var expMs = Number(payload.exp) * 1000;
        return isNaN(expMs) ? null : expMs;
      }
    } catch (_) {}
    return null;
  }

  async function getValidBearerToken() {
    try {
      if (!window.RA_SUPA || !RA_SUPA.ready || !RA_SUPA.client || !RA_SUPA.client.auth || typeof RA_SUPA.client.auth.getSession !== "function") {
        return null;
      }
      var res = await RA_SUPA.client.auth.getSession();
      var sess = res && res.data && res.data.session;
      var tok = sess && typeof sess.access_token === "string" ? sess.access_token.trim() : "";
      if (!tok || !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(tok)) {
        return null;
      }
      var expMs = (sess.expires_at != null && !isNaN(Number(sess.expires_at)))
        ? Number(sess.expires_at) * 1000
        : parseJwtExpMs(tok);
      if (expMs != null && expMs <= Date.now() + 15000) {
        return null;
      }
      return tok;
    } catch (_) {
      return null;
    }
  }

  var TTSPlayer = {
    stop: stopCurrentAudio,
    clearCache: function () { audioMemoryCache.clear(); },
    play: async function (btn, text, language, voiceId) {
      if (!btn || !text || !language) return;

      var lang = (language || "en").toLowerCase();
      var str = getStrings(lang);
      var requestLang = lang === "pcm" ? "en" : lang;
      var requestVoice = voiceId || (lang === "pcm" ? "idera" : undefined);
      var cacheKey = lang + ":" + (requestVoice || "default") + ":" + text.trim();

      if (currentButton === btn && activeUtterance) {
        stopCurrentAudio();
        return;
      }

      if (currentButton === btn && currentAudio) {
        if (!currentAudio.paused) {
          stopCurrentAudio();
          return;
        } else {
          var resumeSeq = playbackSeq;
          var resumeAudio = currentAudio;
          resumeAudio.play().then(function () {
            if (resumeSeq === playbackSeq && currentAudio === resumeAudio) {
              setPlayingUI(btn, false);
            }
          }).catch(function () {
            if (resumeSeq !== playbackSeq || currentAudio !== resumeAudio) return;
            if (!tryBrowserSpeechFallback(btn, text, lang)) {
              showErrorUI(btn, str.retryError, true);
            }
          });
          return;
        }
      }

      stopCurrentAudio();
      var mySeq = ++playbackSeq;
      currentButton = btn;

      if (audioMemoryCache.has(cacheKey)) {
        var cachedUrl = audioMemoryCache.get(cacheKey);
        playAudioStream(cachedUrl, btn, lang, text, cacheKey, mySeq);
        return;
      }

      setLoadingUI(btn);
      var ctrl = typeof AbortController === "function" ? new AbortController() : null;
      activeAbortController = ctrl;
      var fetchTimer = ctrl ? setTimeout(function () {
        try { ctrl.abort(); } catch (_) {}
      }, 22000) : null;

      try {
        var endpoint = (window.RA_CONFIG && RA_CONFIG.TTS_ENDPOINT) || "/api/ai/tts";
        var bearerToken = await getValidBearerToken();
        if (mySeq !== playbackSeq) return;

        var sendRequest = async function (tok) {
          var hdrs = { "Content-Type": "application/json" };
          if (tok) hdrs["Authorization"] = "Bearer " + tok;
          return fetch(endpoint, {
            method: "POST",
            headers: hdrs,
            signal: ctrl ? ctrl.signal : undefined,
            body: JSON.stringify({
              text: text,
              language: requestLang,
              voice_id: requestVoice
            })
          });
        };

        var res = await sendRequest(bearerToken);
        if (mySeq !== playbackSeq) return;

        // If a cached/stale JWT got 401 from /api/ai/tts, retry once as anonymous public caller
        if (res && res.status === 401 && bearerToken) {
          res = await sendRequest(null);
          if (mySeq !== playbackSeq) return;
        }

        if (fetchTimer) clearTimeout(fetchTimer);

        if (!res || !res.ok) {
          throw new Error("HTTP " + (res ? res.status : "error"));
        }

        var data = await res.json();
        if (mySeq !== playbackSeq) return;

        if (!data || !data.audio_url) {
          throw new Error("Missing audio_url");
        }

        cacheSet(cacheKey, data.audio_url);
        if (activeAbortController === ctrl) activeAbortController = null;

        playAudioStream(data.audio_url, btn, lang, text, cacheKey, mySeq);
      } catch (err) {
        if (fetchTimer) clearTimeout(fetchTimer);
        if (mySeq !== playbackSeq) return;
        if (err && err.name === "AbortError" && activeAbortController !== ctrl) {
          return;
        }
        if (activeAbortController === ctrl) activeAbortController = null;
        console.error("RightAware TTS Failure:", err);
        if (!tryBrowserSpeechFallback(btn, text, lang)) {
          showErrorUI(btn, str.retryError, true);
          currentButton = null;
        }
      }
    }
  };

  try {
    document.addEventListener("ra:langchange", stopCurrentAudio);
    document.addEventListener("ra:auth-change", function (ev) {
      if (ev && ev.detail && ev.detail.signedOut) {
        stopCurrentAudio();
        audioMemoryCache.clear();
      }
    });
  } catch (_) {}

  window.RA_TTS_PLAYER = TTSPlayer;
})(window);
