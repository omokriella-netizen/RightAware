/* =========================================================================
   RIGHTAWARE ZERO-TRUST TTS AUDIO PLAYER (js/tts-player.js)
   Single-responsibility audio controller with mutation locks, active memory
   cache, mobile autoplay preservation, localized state dictionaries,
   Web Speech fallback for en/pcm, and race-safe abort controllers.
   ========================================================================= */

(function (window) {
  "use strict";

  var currentAudio = null;
  var currentButton = null;
  var activeAbortController = null;
  var activeUtterance = null;
  var errorTimeoutId = null;

  // Active in-memory cache: "lang:normalizedText" -> audioUrl (0-network replay)
  var audioMemoryCache = new Map();

  // Localized UI strings for all player states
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
    return UI_STRINGS[lang] || UI_STRINGS.en;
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
    // 1. Clear any active error badge timers to avoid resetting new button states
    clearPendingErrorTimer();

    // 2. Abort in-flight fetch immediately
    if (activeAbortController) {
      try { activeAbortController.abort(); } catch (_) {}
      activeAbortController = null;
    }

    // 3. Cancel any active Web Speech API utterance
    stopBrowserSpeech();

    // 4. Pause and disconnect current HTML5 Audio
    if (currentAudio) {
      try {
        currentAudio.pause();
        currentAudio.currentTime = 0;
      } catch (_) {}
      currentAudio = null;
    }

    // 5. Reset button UI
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
      + '<span>' + str.listen + '</span>';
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
      + '<span>' + label + '</span>';
  }

  function setLoadingUI(btn) {
    clearPendingErrorTimer();
    btn.disabled = true; // Mutation lock against double-clicks
    btn.setAttribute("aria-busy", "true");
    btn.classList.remove("ra-tts-error", "ra-tts-playing");
    btn.classList.add("ra-tts-loading");
    var lang = btn.getAttribute("data-lang") || "en";
    var str = getStrings(lang);
    btn.innerHTML = '<span class="ra-tts-spinner" aria-hidden="true"></span>'
      + '<span>' + str.loading + '</span>';
  }

  function showErrorUI(btn, customMessage, persistent) {
    clearPendingErrorTimer();
    btn.disabled = false;
    btn.removeAttribute("aria-busy");
    btn.classList.remove("ra-tts-loading", "ra-tts-playing");
    btn.classList.add("ra-tts-error");
    var lang = btn.getAttribute("data-lang") || "en";
    var str = getStrings(lang);
    btn.innerHTML = '<span>' + (customMessage || str.retryError || str.error) + '</span>';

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

  function playAudioStream(audioUrl, btn, lang, rawText) {
    var str = getStrings(lang);
    var audio = new Audio(audioUrl);
    currentAudio = audio;

    audio.onended = function () {
      resetButtonUI(btn);
      currentAudio = null;
      currentButton = null;
    };

    audio.onerror = function () {
      currentAudio = null;
      if (!tryBrowserSpeechFallback(btn, rawText, lang)) {
        showErrorUI(btn, str.retryError, true);
        currentButton = null;
      }
    };

    // Mobile Autoplay Activation Defense:
    // Attempt playback immediately. If the user-gesture token expired during network fetch,
    // transition cleanly to a localized "Tap to Play" prompt without discarding the primed audio object!
    var playPromise = audio.play();
    if (playPromise !== undefined) {
      playPromise
        .then(function () {
          setPlayingUI(btn, false);
        })
        .catch(function (e) {
          if (e && e.name === "NotAllowedError") {
            btn.disabled = false;
            btn.removeAttribute("aria-busy");
            btn.classList.remove("ra-tts-loading");
            btn.innerHTML = '<span>' + str.tapToPlay + '</span>';
            // Audio remains primed on currentAudio; subsequent user click plays immediately!
          } else {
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

  var TTSPlayer = {
    stop: stopCurrentAudio,
    play: async function (btn, text, language, voiceId) {
      if (!btn || !text || !language) return;

      var lang = (language || "en").toLowerCase();
      var str = getStrings(lang);
      var cacheKey = lang + ":" + text.trim();

      // Toggle action: Clicking active browser-speech button stops playback
      if (currentButton === btn && activeUtterance) {
        stopCurrentAudio();
        return;
      }

      // Toggle action: Clicking playing HTML5 audio button stops playback
      if (currentButton === btn && currentAudio) {
        if (!currentAudio.paused) {
          stopCurrentAudio();
          return;
        } else {
          // If paused or waiting in tapToPlay state, resume directly
          currentAudio.play().then(function () {
            setPlayingUI(btn, false);
          }).catch(function () {
            if (!tryBrowserSpeechFallback(btn, text, lang)) {
              showErrorUI(btn, str.retryError, true);
            }
          });
          return;
        }
      }

      // Stop any other active playback or in-flight fetch across the page
      stopCurrentAudio();

      currentButton = btn;

      // 1. ACTIVE CACHE CHECK: Zero-network replay
      if (audioMemoryCache.has(cacheKey)) {
        var cachedUrl = audioMemoryCache.get(cacheKey);
        playAudioStream(cachedUrl, btn, lang, text);
        return;
      }

      // 2. NETWORK PATH: Lock UI and initiate fetch with AbortController
      setLoadingUI(btn);
      var ctrl = new AbortController();
      activeAbortController = ctrl;
      var fetchTimer = setTimeout(function () {
        try { ctrl.abort(); } catch (_) {}
      }, 22000);

      try {
        var endpoint = (window.RA_CONFIG && RA_CONFIG.TTS_ENDPOINT) || "/api/ai/tts";

        // Map pcm to Nigerian English voice (idera) for speech synthesis
        var requestLang = lang === "pcm" ? "en" : lang;
        var requestVoice = voiceId || (lang === "pcm" ? "idera" : undefined);

        var res = await fetch(endpoint, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          signal: ctrl.signal,
          body: JSON.stringify({
            text: text,
            language: requestLang,
            voice_id: requestVoice
          })
        });

        clearTimeout(fetchTimer);

        if (!res.ok) {
          throw new Error("HTTP " + res.status);
        }

        var data = await res.json();
        if (!data || !data.audio_url) {
          throw new Error("Missing audio_url");
        }

        // Cache the verified audio URL in local page memory
        audioMemoryCache.set(cacheKey, data.audio_url);

        // Reset abort controller reference as request completed
        if (activeAbortController === ctrl) activeAbortController = null;

        // Play the stream
        playAudioStream(data.audio_url, btn, lang, text);

      } catch (err) {
        clearTimeout(fetchTimer);
        // If aborted by user switching buttons/languages (activeAbortController cleared in stopCurrentAudio)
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
  } catch (_) {}

  window.RA_TTS_PLAYER = TTSPlayer;
})(window);
