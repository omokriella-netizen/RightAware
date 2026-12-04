/* RightAware Shared Search Intent Router (js/search-router.js)
   Pure deterministic classifier shared by index.html, app.js, and search.html.
   Routes natural-language questions & personal dilemmas to RightAware AI
   (ai.html?q=...&auto=1), while keeping topical keywords, clicked chips,
   and statute/agency lookups in the directory search (search.html?q=...). */
(function (window) {
  "use strict";

  var STATUTE_OR_AGENCY_RE = /^(?:(?:section|s\.?)\s*\d+|constitution(?:\s+of\s+nigeria)?(?:\s+1999)?|1999\s+constitution|acja(?:\s+2015)?|police\s+act(?:\s+2020)?|electoral\s+act(?:\s+2022)?|tenancy\s+law(?:\s+2011)?|marriage\s+act|labour\s+act|labor\s+act|vapp(?:\s+act)?|ndpa(?:\s+2023)?|child\s+rights\s+act|anti[- ]?torture(?:\s+act)?|cybercrimes?\s+act|fccpc|nhrc|lacon|naptip|efcc|cru|inec|legal\s+aid(?:\s+council)?|ndpc|public\s+complaints?)$/i;

  var QUESTION_STARTER_RE = /^(?:what|whats|what's|how|can|could|do|does|did|is|are|am|was|were|why|who|where|when|should|will|would|may|must|tell\s+me|explain|help\s+me|someone|my|i|i'm|im|we|our|wetin|fit|abeg|make|oga|k[ií](?:\s+ni)?|b[aá]wo|[sṣ][eé]|ẹ̀tọ́|eto|ọlọ́pàá|olopaa|on[ií]l[eé]|kedu|g[iị]n[iị]|ọ\s*bụ|o\s*bu|ikike|yaya|me\s*ne|mene|shin|ina|hakkina)\b/i;

  var PRONOUN_RE = /\b(?:i|i'm|im|my|me|myself|we|our|us|they|them|he|she)\b/i;

  function stripDiacritics(s) {
    return String(s || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "");
  }

  function classify(rawQuery, opts) {
    opts = opts || {};
    var base = typeof opts.base === "string" ? opts.base : "";
    var q = String(rawQuery || "").trim();

    if (!q) {
      return {
        route: "DIRECTORY",
        reason: "empty",
        query: "",
        targetUrl: base + "search.html"
      };
    }

    if (opts.fromSuggestion === true) {
      return {
        route: "DIRECTORY",
        reason: "suggestion",
        query: q,
        targetUrl: base + "search.html?q=" + encodeURIComponent(q)
      };
    }

    var words = q.split(/\s+/).filter(Boolean);
    var wordCount = words.length;
    var endsWithQuestion = /\?\s*$/.test(q);
    var normalized = stripDiacritics(q);

    // Explicit statute / section / agency lookup (e.g. "Section 35", "ACJA 2015", "NHRC")
    if (!endsWithQuestion && wordCount <= 4 && (STATUTE_OR_AGENCY_RE.test(q) || STATUTE_OR_AGENCY_RE.test(normalized))) {
      return {
        route: "DIRECTORY",
        reason: "statute_or_agency",
        query: q,
        targetUrl: base + "search.html?q=" + encodeURIComponent(q)
      };
    }

    // Short 1-2 word topical keywords without question phrasing stay in directory search
    // unless caller already checked the directory and found 0 matches
    if (wordCount <= 2 && !endsWithQuestion) {
      if (typeof opts.directoryHitsCount === "number" && opts.directoryHitsCount === 0) {
        return {
          route: "AI",
          reason: "no_directory_hits",
          query: q,
          targetUrl: base + "ai.html?q=" + encodeURIComponent(q) + "&auto=1"
        };
      }
      return {
        route: "DIRECTORY",
        reason: "short_keyword",
        query: q,
        targetUrl: base + "search.html?q=" + encodeURIComponent(q)
      };
    }

    // Conversational question / dilemma detection
    if (endsWithQuestion && q.length >= 6) {
      return {
        route: "AI",
        reason: "question_mark",
        query: q,
        targetUrl: base + "ai.html?q=" + encodeURIComponent(q) + "&auto=1"
      };
    }

    if (wordCount >= 3 && (QUESTION_STARTER_RE.test(q) || QUESTION_STARTER_RE.test(normalized))) {
      return {
        route: "AI",
        reason: "natural_question",
        query: q,
        targetUrl: base + "ai.html?q=" + encodeURIComponent(q) + "&auto=1"
      };
    }

    if (wordCount >= 3 && PRONOUN_RE.test(q)) {
      return {
        route: "AI",
        reason: "personal_scenario",
        query: q,
        targetUrl: base + "ai.html?q=" + encodeURIComponent(q) + "&auto=1"
      };
    }

    if (typeof opts.directoryHitsCount === "number" && opts.directoryHitsCount === 0) {
      return {
        route: "AI",
        reason: "no_directory_hits",
        query: q,
        targetUrl: base + "ai.html?q=" + encodeURIComponent(q) + "&auto=1"
      };
    }

    return {
      route: "DIRECTORY",
      reason: "keyword_match",
      query: q,
      targetUrl: base + "search.html?q=" + encodeURIComponent(q)
    };
  }

  function resolveUrl(rawQuery, opts) {
    return classify(rawQuery, opts).targetUrl;
  }

  window.RA_SEARCH_ROUTER = {
    classify: classify,
    resolveUrl: resolveUrl
  };
})(window);
