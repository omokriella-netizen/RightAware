/**
 * RightAware Indigenous Citation & Numeral Normalizer
 * File: supabase/functions/synthesize-indigenous-speech/citation-normalizer.ts
 *
 * Expands Nigerian statutory citations and Arabic numerals into authentic
 * spoken phonetics for Naija Speech and Langa TTS models.
 */

export type IndigenousLang = "yo" | "ig" | "ha";

export const STATUTORY_SPOKEN_MAP: Record<string, Record<IndigenousLang, string>> = {
  "1999 Constitution": {
    yo: "Iwe Ofin Naijiria",
    ig: "Iwu Ala Nigeria",
    ha: "Tsarin Mulkin Najeriya",
  },
  "ACJA 2015": {
    yo: "Ofin Idajo Odaran",
    ig: "Iwu Ikpe Mpu",
    ha: "Dokar Shari'ar Laifuka",
  },
  "Police Act 2020": {
    yo: "Ofin Olopaa",
    ig: "Iwu ndi Uwe Ojii",
    ha: "Dokar Rundunar Yan Sanda",
  },
  "Child Rights Act": {
    yo: "Ofin Eto Omode",
    ig: "Iwu Ikike Umuaka",
    ha: "Dokar Kare Hakkin Yara",
  },
  "Cybercrimes Act 2015": {
    yo: "Ofin Odaran Ayelujara",
    ig: "Iwu Mpu Kọmputa",
    ha: "Dokar Laifukan Yanar Gizo",
  },
};

export const SECTION_LABEL_MAP: Record<IndigenousLang, { section: string; subsection: string; inStatute: string }> = {
  yo: {
    section: "Abala",
    subsection: "ẹsẹ",
    inStatute: "nínú",
  },
  ig: {
    section: "Nkeji",
    subsection: "nkebi",
    inStatute: "n'ime",
  },
  ha: {
    section: "Sashi na",
    subsection: "karamin sashi na",
    inStatute: "a cikin",
  },
};

const DIGIT_WORDS: Record<IndigenousLang, readonly string[]> = {
  yo: ["odo", "oókan", "eéjì", "ẹ́ẹ́ta", "ẹ́ẹ̀rin", "aárùn-ún", "ẹ́ẹ̀fà", "eéje", "ẹ́ẹ̀jọ", "ẹ́ẹ̀sán"],
  ig: ["efu", "otu", "abụọ", "atọ", "anọ", "ise", "isii", "asaa", "asatọ", "itoolu"],
  ha: ["sifili", "ɗaya", "biyu", "uku", "huɗu", "biyar", "shida", "bakwai", "takwas", "tara"],
};

export const NUMBERS_1_TO_50: Record<IndigenousLang, Record<number, string>> = {
  yo: {
    1: "oókan", 2: "eéjì", 3: "ẹ́ẹ́ta", 4: "ẹ́ẹ̀rin", 5: "aárùn-ún",
    6: "ẹ́ẹ̀fà", 7: "eéje", 8: "ẹ́ẹ̀jọ", 9: "ẹ́ẹ̀sán", 10: "mẹ́wàá",
    11: "oókànlá", 12: "eéjìlá", 13: "ẹ́ẹ́tàlá", 14: "ẹ́ẹ̀rìnlá", 15: "eédógún",
    16: "ẹ́rìndínlógún", 17: "eétàdínlógún", 18: "eéjìdínlógún", 19: "oókàndínlógún", 20: "ogún",
    21: "oókànlélógún", 22: "eéjìlélógún", 23: "ẹ́ẹ́tàlélógún", 24: "ẹ́ẹ̀rìnlélógún", 25: "mẹ́ẹ̀dọ́gbọ̀n",
    26: "ẹ́rìndínlọ́gbọ̀n", 27: "eétàdínlọ́gbọ̀n", 28: "eéjìdínlọ́gbọ̀n", 29: "oókàndínlọ́gbọ̀n", 30: "ọgbọ̀n",
    31: "oókànlélọ́gbọ̀n", 32: "eéjìlélọ́gbọ̀n", 33: "ẹ́ẹ́tàlélọ́gbọ̀n", 34: "ẹ́ẹ̀rìnlélọ́gbọ̀n", 35: "márùndínlógójì",
    36: "ẹ́rìndínlógójì", 37: "eétàdínlógójì", 38: "eéjìdínlógójì", 39: "oókàndínlógójì", 40: "ogójì",
    41: "oókànlélógójì", 42: "eéjìlélógójì", 43: "ẹ́ẹ́tàlélógójì", 44: "ẹ́ẹ̀rìnlélógójì", 45: "márùndínláàdọ́ta",
    46: "ẹ́rìndínláàdọ́ta", 47: "eétàdínláàdọ́ta", 48: "eéjìdínláàdọ́ta", 49: "oókàndínláàdọ́ta", 50: "àádọ́ta",
  },
  ig: {
    1: "otu", 2: "abụọ", 3: "atọ", 4: "anọ", 5: "ise",
    6: "isii", 7: "asaa", 8: "asatọ", 9: "itoolu", 10: "iri",
    11: "iri na otu", 12: "iri na abụọ", 13: "iri na atọ", 14: "iri na anọ", 15: "iri na ise",
    16: "iri na isii", 17: "iri na asaa", 18: "iri na asatọ", 19: "iri na itoolu", 20: "iri abụọ",
    21: "iri abụọ na otu", 22: "iri abụọ na abụọ", 23: "iri abụọ na atọ", 24: "iri abụọ na anọ", 25: "iri abụọ na ise",
    26: "iri abụọ na isii", 27: "iri abụọ na asaa", 28: "iri abụọ na asatọ", 29: "iri abụọ na itoolu", 30: "iri atọ",
    31: "iri atọ na otu", 32: "iri atọ na abụọ", 33: "iri atọ na atọ", 34: "iri atọ na anọ", 35: "iri atọ na ise",
    36: "iri atọ na isii", 37: "iri atọ na asaa", 38: "iri atọ na asatọ", 39: "iri atọ na itoolu", 40: "iri anọ",
    41: "iri anọ na otu", 42: "iri anọ na abụọ", 43: "iri anọ na atọ", 44: "iri anọ na anọ", 45: "iri anọ na ise",
    46: "iri anọ na isii", 47: "iri anọ na asaa", 48: "iri anọ na asatọ", 49: "iri anọ na itoolu", 50: "iri ise",
  },
  ha: {
    1: "ɗaya", 2: "biyu", 3: "uku", 4: "huɗu", 5: "biyar",
    6: "shida", 7: "bakwai", 8: "takwas", 9: "tara", 10: "goma",
    11: "goma sha ɗaya", 12: "goma sha biyu", 13: "goma sha uku", 14: "goma sha huɗu", 15: "goma sha biyar",
    16: "goma sha shida", 17: "goma sha bakwai", 18: "goma sha takwas", 19: "goma sha tara", 20: "ashirin",
    21: "ashirin da ɗaya", 22: "ashirin da biyu", 23: "ashirin da uku", 24: "ashirin da huɗu", 25: "ashirin da biyar",
    26: "ashirin da shida", 27: "ashirin da bakwai", 28: "ashirin da takwas", 29: "ashirin da tara", 30: "talatin",
    31: "talatin da ɗaya", 32: "talatin da biyu", 33: "talatin da uku", 34: "talatin da huɗu", 35: "talatin da biyar",
    36: "talatin da shida", 37: "talatin da bakwai", 38: "talatin da takwas", 39: "talatin da tara", 40: "arba'in",
    41: "arba'in da ɗaya", 42: "arba'in da biyu", 43: "arba'in da uku", 44: "arba'in da huɗu", 45: "arba'in da biyar",
    46: "arba'in da shida", 47: "arba'in da bakwai", 48: "arba'in da takwas", 49: "arba'in da tara", 50: "hamsin",
  },
};

const HA_TENS: Record<number, string> = {
  10: "goma", 20: "ashirin", 30: "talatin", 40: "arba'in", 50: "hamsin",
  60: "sittin", 70: "saba'in", 80: "tamanin", 90: "casa'in",
};

const YO_ADD_PREFIX: Record<number, string> = {
  1: "oókànlé", 2: "eéjìlé", 3: "ẹ́ẹ́tàlé", 4: "ẹ́ẹ̀rìnlé",
};

const YO_SUB_PREFIX: Record<number, string> = {
  5: "márùndín", 6: "ẹ́rìndín", 7: "eétàdín", 8: "eéjìdín", 9: "oókàndín",
};

const YO_DECADES: Record<number, { base: string; suffix: string }> = {
  50: { base: "àádọ́ta", suffix: "láàdọ́ta" },
  60: { base: "ọgọ́ta", suffix: "lọ́gọ́ta" },
  70: { base: "àádọ́rin", suffix: "láàdọ́rin" },
  80: { base: "ọgọ́rin", suffix: "lọ́gọ́rin" },
  90: { base: "àádọ́rùn-ún", suffix: "láàdọ́rùn-ún" },
  100: { base: "ọgọ́rùn-ún", suffix: "lọ́gọ́rùn-ún" },
};

const YO_HUNDREDS: Record<number, string> = {
  1: "ọgọ́rùn-ún",
  2: "igba",
  3: "ọ̀ọ́dúnrún",
  4: "irínwó",
  5: "ẹ̀ẹ́dẹ́gbẹ̀ta",
  6: "ẹgbẹ̀ta",
  7: "ẹ̀ẹ́dẹ́gbẹ̀rin",
  8: "ẹgbẹ̀rin",
  9: "ẹ̀ẹ́dẹ́gbẹ̀rún",
};

function yorubaUnder100(n: number): string {
  if (n === 0) return DIGIT_WORDS.yo[0];
  if (Object.hasOwn(NUMBERS_1_TO_50.yo, n)) return NUMBERS_1_TO_50.yo[n];
  if (n === 100) return YO_DECADES[100].base;

  const rem = n % 10;
  const floorTen = Math.floor(n / 10) * 10;
  if (rem === 0 && Object.hasOwn(YO_DECADES, floorTen)) {
    return YO_DECADES[floorTen].base;
  }
  if (rem >= 1 && rem <= 4 && Object.hasOwn(YO_DECADES, floorTen)) {
    return `${YO_ADD_PREFIX[rem]}${YO_DECADES[floorTen].suffix}`;
  }
  const nextTen = floorTen + 10;
  if (rem >= 5 && rem <= 9 && Object.hasOwn(YO_DECADES, nextTen)) {
    return `${YO_SUB_PREFIX[rem]}${YO_DECADES[nextTen].suffix}`;
  }
  return DIGIT_WORDS.yo[n] || String(n);
}

/**
 * Converts a non-negative integer into spoken indigenous words.
 * Supports full spoken words for 0-999 across yo/ig/ha and digit-by-digit for >= 1000.
 */
export function numberToIndigenousWords(n: number, lang: IndigenousLang): string {
  const safeLang: IndigenousLang = Object.hasOwn(SECTION_LABEL_MAP, lang) ? lang : "yo";
  const digits = DIGIT_WORDS[safeLang];

  if (!Number.isInteger(n) || n < 0) {
    return String(n)
      .split("")
      .map((d) => {
        const idx = parseInt(d, 10);
        return !isNaN(idx) && digits[idx] ? digits[idx] : d;
      })
      .join(" ");
  }

  if (n === 0) return digits[0];

  if (Object.hasOwn(NUMBERS_1_TO_50[safeLang], n)) {
    return NUMBERS_1_TO_50[safeLang][n];
  }

  if (n < 1000) {
    const hundreds = Math.floor(n / 100);
    const rem = n % 100;

    if (safeLang === "yo") {
      if (hundreds === 0) return yorubaUnder100(rem);
      const base = YO_HUNDREDS[hundreds] || `ọgọ́rùn-ún ${digits[hundreds]}`;
      return rem === 0 ? base : `${base} ó lé ${yorubaUnder100(rem)}`;
    }

    if (safeLang === "ig") {
      if (hundreds === 0) {
        const tenWord = digits[Math.floor(rem / 10)];
        const unit = rem % 10;
        const tenPhrase = `iri ${tenWord}`;
        return unit === 0 ? tenPhrase : `${tenPhrase} na ${digits[unit]}`;
      }
      const hundredPhrase = hundreds === 1 ? "otu narị" : `narị ${digits[hundreds]}`;
      return rem === 0 ? hundredPhrase : `${hundredPhrase} na ${numberToIndigenousWords(rem, "ig")}`;
    }

    // ha
    if (hundreds === 0) {
      const floorTen = Math.floor(rem / 10) * 10;
      const unit = rem % 10;
      const tenPhrase = HA_TENS[floorTen] || String(floorTen);
      return unit === 0 ? tenPhrase : `${tenPhrase} da ${digits[unit]}`;
    }
    const hundredPhrase = hundreds === 1 ? "ɗari" : `ɗari ${digits[hundreds]}`;
    return rem === 0 ? hundredPhrase : `${hundredPhrase} da ${numberToIndigenousWords(rem, "ha")}`;
  }

  return String(n)
    .split("")
    .map((d) => {
      const idx = parseInt(d, 10);
      return !isNaN(idx) && digits[idx] ? digits[idx] : d;
    })
    .join(" ");
}

function lookupSpokenStatute(statuteRaw: string, lang: IndigenousLang): string {
  const clean = statuteRaw.trim();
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

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

const KNOWN_STATUTES_PATTERN = Object.keys(STATUTORY_SPOKEN_MAP)
  .sort((a, b) => b.length - a.length)
  .map(escapeRegExp)
  .join("|");

function expandSubsection(subSectionStr: string, lang: IndigenousLang): string {
  const trimmed = subSectionStr.trim();
  if (/^\d+$/.test(trimmed)) {
    return numberToIndigenousWords(parseInt(trimmed, 10), lang);
  }
  const mixed = /^(\d+)([a-zA-Z]+)$/.exec(trimmed);
  if (mixed) {
    return `${numberToIndigenousWords(parseInt(mixed[1], 10), lang)} ${mixed[2]}`;
  }
  return trimmed;
}

/**
 * Strips acute (\u0301), grave (\u0300), macron (\u0304), caron (\u030C),
 * while strictly preserving combining dot below (\u0323) for essential
 * orthographic distinctions like ẹ, ọ, ṣ, ụ, ị.
 */
export function stripDiacriticsForNaijaSpeech(str: string): string {
  return str
    .normalize("NFD")
    .replace(/[\u0300-\u0301\u0304\u030C]/g, "")
    .normalize("NFC");
}

/**
 * Non-greedy citation expansion for English TTS (preserves unbracketed trailing prose).
 */
export function normalizeEnglishCitationsForTTS(rawText: string): string {
  if (!rawText) return "";

  let out = rawText.replace(
    /\[(?:Section|S\.)\s*(\d+)(?:\(([a-zA-Z0-9]+)\))?,\s*([^\]\n]+)\]/gi,
    (_, sec: string, sub: string | undefined, stat: string) => {
      return `Section ${sec}${sub ? ` subsection ${sub}` : ""} of the ${stat.trim()}`;
    }
  );

  if (KNOWN_STATUTES_PATTERN) {
    const unbracketedKnownRe = new RegExp(
      `(?:Section|S\\.)\\s*(\\d+)(?:\\(([a-zA-Z0-9]+)\\))?(?:\\s*,\\s*|\\s+of\\s+(?:the\\s+)?)(${KNOWN_STATUTES_PATTERN})\\b`,
      "gi"
    );
    out = out.replace(
      unbracketedKnownRe,
      (_, sec: string, sub: string | undefined, stat: string) => {
        return `Section ${sec}${sub ? ` subsection ${sub}` : ""} of the ${stat.trim()}`;
      }
    );
  }

  out = out.replace(
    /(?:Section|S\.)\s*(\d+)(?:\(([a-zA-Z0-9]+)\))?/gi,
    (_, sec: string, sub: string | undefined) => `Section ${sec}${sub ? ` subsection ${sub}` : ""}`
  );

  return out.replace(/[\[\]\(\)]/g, "").replace(/\s+/g, " ").trim();
}

/**
 * Deterministically normalizes statutory citations and standalone numbers before TTS synthesis.
 */
export function normalizeCitationsForTTS(
  rawText: string,
  lang: IndigenousLang,
  stripToneMarks = false
): string {
  if (!rawText) return "";
  const safeLang: IndigenousLang = Object.hasOwn(SECTION_LABEL_MAP, lang) ? lang : "yo";
  const labels = SECTION_LABEL_MAP[safeLang];

  const formatPhrase = (sectionStr: string, subSectionStr?: string, statuteRaw?: string): string => {
    const secNum = parseInt(sectionStr, 10);
    const spokenSec = !isNaN(secNum) ? numberToIndigenousWords(secNum, safeLang) : sectionStr;

    let phrase = `${labels.section} ${spokenSec}`;
    if (subSectionStr) {
      phrase += ` ${labels.subsection} ${expandSubsection(subSectionStr, safeLang)}`;
    }
    if (statuteRaw && statuteRaw.trim()) {
      const spokenStatute = lookupSpokenStatute(statuteRaw, safeLang);
      phrase += ` ${labels.inStatute} ${spokenStatute}`;
    }
    return phrase;
  };

  // 1a. Bracketed structured citations: [Section 35(1), 1999 Constitution]
  let normalized = rawText.replace(
    /\[(?:Section|S\.)\s*(\d+)(?:\(([a-zA-Z0-9]+)\))?,\s*([^\]\n]+)\]/gi,
    (_, sec: string, sub: string | undefined, stat: string) => formatPhrase(sec, sub, stat)
  );

  // 1b. Unbracketed citations paired with a known statute name
  if (KNOWN_STATUTES_PATTERN) {
    const unbracketedKnownRe = new RegExp(
      `(?:Section|S\\.)\\s*(\\d+)(?:\\(([a-zA-Z0-9]+)\\))?(?:\\s*,\\s*|\\s+of\\s+(?:the\\s+)?)(${KNOWN_STATUTES_PATTERN})\\b`,
      "gi"
    );
    normalized = normalized.replace(
      unbracketedKnownRe,
      (_, sec: string, sub: string | undefined, stat: string) => formatPhrase(sec, sub, stat)
    );
  }

  // 1c. Standalone unbracketed Section references (leave trailing sentence prose intact)
  normalized = normalized.replace(
    /(?:Section|S\.)\s*(\d+)(?:\(([a-zA-Z0-9]+)\))?/gi,
    (_, sec: string, sub: string | undefined) => formatPhrase(sec, sub)
  );

  // 2. Expand remaining standalone 1-3 digit numbers (0-999) without corrupting 4-digit years or phone numbers
  normalized = normalized.replace(/\b(\d{1,3})\b/g, (_, numStr: string) => {
    const num = parseInt(numStr, 10);
    return !isNaN(num) ? numberToIndigenousWords(num, safeLang) : numStr;
  });

  // 3. Strip remaining bracket artifacts and collapse redundant whitespace
  normalized = normalized.replace(/[\[\]\(\)]/g, "").replace(/\s+/g, " ").trim();

  // 4. Optional tone-mark stripping for Naija Speech flat acoustic models
  if (stripToneMarks) {
    normalized = stripDiacriticsForNaijaSpeech(normalized);
  }

  return normalized;
}
