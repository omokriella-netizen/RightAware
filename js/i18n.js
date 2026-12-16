/* RightAware i18n engine — English ⇄ Nigerian Pidgin / Yoruba / Igbo / Hausa.
   Text-match approach: walks text nodes and input placeholders, matches them against
   content/i18n.js source strings, and remembers originals so switching back restores
   English. Application mutations (__raApplied mismatch) are respected cleanly and
   obs.takeRecords() prevents MutationObserver self-feedback loops. */
(function(){
  "use strict";
  var STORE_KEY = "ra_lang";
  var lang = "en";
  var dict = null, bySource = null, applying = false, pending = null, obs = null;
  var pendingNodes = new Set();

  function normalize(s){
    return String(s == null ? "" : s)
      .replace(/\u00AD/g, "")        // soft hyphen
      .replace(/\s+/g, " ")
      .trim();
  }
  function currentLang(){
    try{
      var saved = localStorage.getItem(STORE_KEY);
      if(saved && window.RA_I18N && window.RA_I18N.meta && (window.RA_I18N.meta.languages||[]).some(function(l){ return l.id === saved; })) return saved;
    }catch(_){}
    return (window.RA_I18N && RA_I18N.meta && RA_I18N.meta.defaultLang) || "en";
  }
  function buildIndex(){
    dict = (window.RA_I18N && window.RA_I18N.strings) || {};
    bySource = Object.create(null);
    Object.keys(dict).forEach(function(id){
      var e = dict[id];
      if(e && e.en) bySource[normalize(e.en)] = id;
    });
  }
  function t(id){
    var e = dict && Object.prototype.hasOwnProperty.call(dict, id) ? dict[id] : null;
    if(!e) return null;
    var v = e[lang];
    if(v == null || v === "") v = e.en;
    return v;
  }
  function shouldIgnoreElement(el){
    if(!el || el.nodeType !== 1) return false;
    if(el.tagName === "SCRIPT" || el.tagName === "STYLE" || el.tagName === "NOSCRIPT") return true;
    if(el.hasAttribute && (el.hasAttribute("data-i18n-ignore") || el.getAttribute("data-i18n-ignore") === "true")) return true;
    if(el.classList && (el.classList.contains("ra-lang") || el.classList.contains("ra-msg-footer"))) return true;
    return false;
  }
  function isInsideIgnored(node){
    var cur = node && node.nodeType === 3 ? node.parentNode : node;
    while(cur && cur !== document.body && cur.nodeType === 1){
      if(shouldIgnoreElement(cur)) return true;
      cur = cur.parentNode;
    }
    return false;
  }
  function translateTextNode(node){
    if(node.__raEn == null){
      node.__raEn = node.nodeValue;
    } else if(node.__raApplied != null && node.nodeValue !== node.__raApplied && node.nodeValue !== node.__raEn){
      // Application code deliberately changed this text node — treat new value as authoritative source
      node.__raEn = node.nodeValue;
      node.__raApplied = null;
    }
    var src = normalize(node.__raEn);
    if(!src) return;
    var id = bySource && bySource[src];
    if(!id){
      if(lang === "en" && node.__raApplied != null && node.nodeValue === node.__raApplied){
        node.nodeValue = node.__raEn;
        node.__raApplied = null;
      }
      return;
    }
    if(lang === "en"){
      if(node.__raApplied != null && node.nodeValue === node.__raApplied && node.nodeValue !== node.__raEn){
        node.nodeValue = node.__raEn;
      }
      node.__raApplied = null;
      return;
    }
    var next = t(id);
    if(next){
      var leading = /^\s+/.test(node.__raEn) ? " " : "";
      var trailing = /\s+$/.test(node.__raEn) ? " " : "";
      var finalVal = leading + next.trim() + trailing;
      if(node.nodeValue !== finalVal) node.nodeValue = finalVal;
      node.__raApplied = finalVal;
    }
  }
  function translatePlaceholder(el){
    var curPh = el.getAttribute("placeholder") || "";
    if(el.__raPh == null){
      el.__raPh = curPh;
    } else if(el.__raPhApplied != null && curPh !== el.__raPhApplied && curPh !== el.__raPh){
      el.__raPh = curPh;
      el.__raPhApplied = null;
    }
    if(el.__raPh){
      var id = bySource && bySource[normalize(el.__raPh)];
      if(id){
        if(lang === "en"){
          if(el.__raPhApplied != null && curPh === el.__raPhApplied && el.placeholder !== el.__raPh){
            el.placeholder = el.__raPh;
          }
          el.__raPhApplied = null;
        } else {
          var next = t(id) || el.__raPh;
          if(el.placeholder !== next) el.placeholder = next;
          el.__raPhApplied = next;
        }
      }
    }
    if(el.hasAttribute && el.hasAttribute("aria-label")){
      var curAria = el.getAttribute("aria-label") || "";
      if(el.__raAria == null){
        el.__raAria = curAria;
      } else if(el.__raAriaApplied != null && curAria !== el.__raAriaApplied && curAria !== el.__raAria){
        el.__raAria = curAria;
        el.__raAriaApplied = null;
      }
      if(el.__raAria){
        var aId = bySource && bySource[normalize(el.__raAria)];
        if(aId){
          if(lang === "en"){
            if(el.__raAriaApplied != null && curAria === el.__raAriaApplied && curAria !== el.__raAria){
              el.setAttribute("aria-label", el.__raAria);
            }
            el.__raAriaApplied = null;
          } else {
            var aNext = t(aId) || el.__raAria;
            if(curAria !== aNext) el.setAttribute("aria-label", aNext);
            el.__raAriaApplied = aNext;
          }
        }
      }
    }
  }

  function walk(node){
    if(!node) return;
    if(node.nodeType === 3){ translateTextNode(node); return; }
    if(node.nodeType !== 1) return;
    if(shouldIgnoreElement(node)) return;
    if(node.tagName === "INPUT" && (node.type === "search" || node.type === "text" || node.type === "email" || node.type === "password")) translatePlaceholder(node);
    if(node.tagName === "TEXTAREA") translatePlaceholder(node);
    var kids = node.childNodes;
    for(var i = 0; i < kids.length; i++) walk(kids[i]);
  }

  function apply(root){
    if(!window.RA_I18N || !document.body) return;
    if(!dict) buildIndex();
    var target = root || document.body;
    if(root && isInsideIgnored(root)) return;
    applying = true;
    try{
      walk(target);
      if(!root){
        try{ document.documentElement.setAttribute("lang", lang); }catch(_){}
      }
    }finally{
      // Discard DOM mutations caused by i18n itself before clearing `applying`
      if(obs && typeof obs.takeRecords === "function"){
        try{ obs.takeRecords(); }catch(_){}
      }
      applying = false;
    }
  }

  function flushPendingNodes(){
    pending = null;
    if(!pendingNodes.size) return;
    var nodes = Array.from(pendingNodes);
    pendingNodes.clear();
    nodes.forEach(function(node){
      if(node && (node === document.body || (document.body && document.body.contains(node)))){
        apply(node);
      }
    });
  }

  function setLanguage(next, source){
    if(!next) return;
    var valid = (window.RA_I18N && window.RA_I18N.meta && window.RA_I18N.meta.languages || []).some(function(l){ return l.id === next; });
    if(!valid && next !== "en") return;
    if(next === lang) return;
    lang = next;
    try{ localStorage.setItem(STORE_KEY, lang); }catch(_){}
    if(pending){
      clearTimeout(pending);
      pending = null;
    }
    pendingNodes.clear();
    apply();
    var sel = document.querySelector(".ra-lang-select");
    if(sel && sel.value !== lang) sel.value = lang;
    try{
      document.dispatchEvent(new CustomEvent("ra:langchange", {
        detail: { lang: lang, source: source || "internal" }
      }));
    }catch(_){}
  }

  /* ---------- language selector UI ---------- */
  function mountSelector(){
    var mount = document.querySelector(".header-actions") || document.querySelector(".mobile-nav") || document.querySelector("header .container");
    if(!mount || document.querySelector(".ra-lang")) return;
    var wrap = document.createElement("span");
    wrap.className = "ra-lang";
    var sel = document.createElement("select");
    sel.className = "ra-lang-select";
    sel.setAttribute("aria-label", "Language / Language selection");
    (window.RA_I18N.meta.languages||[]).forEach(function(l){
      var o = document.createElement("option");
      o.value = l.id; o.textContent = (l.nativeLabel || l.label);
      sel.appendChild(o);
    });
    sel.value = lang;
    sel.addEventListener("change", function(){
      setLanguage(sel.value, "user_select");
    });
    wrap.appendChild(sel);
    var burger = mount.querySelector(".hamburger");
    if(burger) mount.insertBefore(wrap, burger); else mount.appendChild(wrap);
  }

  /* ---------- account language preference ---------- */
  function adoptProfileLanguage(){
    try{
      if(localStorage.getItem(STORE_KEY)) return;
      var pl = null;
      try{ var p = JSON.parse(localStorage.getItem("ra_profile") || "null"); if(p) pl = p.language; }catch(_){ pl = null; }
      var map = { "English": "en", "Pidgin": "pcm", "Yoruba": "yo", "Igbo": "ig", "Hausa": "ha" };
      var want = map[pl] || null;
      if(want) setLanguage(want, "profile_sync");
    }catch(_){}
  }
  try{ document.addEventListener("ra:synced", adoptProfileLanguage); }catch(_){}

  /* ---------- boot ---------- */
  function boot(){
    if(!window.RA_I18N){ return; }
    lang = currentLang();
    buildIndex();
    mountSelector();
    apply();
    if("MutationObserver" in window && document.body && !obs){
      obs = new MutationObserver(function(muts){
        if(applying) return;
        var queued = false;
        for(var i = 0; i < muts.length; i++){
          var m = muts[i];
          if(m.type === "characterData"){
            var tn = m.target;
            if(!tn || isInsideIgnored(tn)) continue;
            if(tn.__raApplied != null && tn.nodeValue === tn.__raApplied) continue;
            tn.__raEn = tn.nodeValue;
            tn.__raApplied = null;
            if(bySource && bySource[normalize(tn.nodeValue)]){
              pendingNodes.add(tn);
              queued = true;
            }
          } else if(m.addedNodes && m.addedNodes.length){
            for(var j = 0; j < m.addedNodes.length; j++){
              var added = m.addedNodes[j];
              if(!added || (added.nodeType !== 1 && added.nodeType !== 3)) continue;
              if(isInsideIgnored(added)) continue;
              pendingNodes.add(added);
              queued = true;
            }
          }
        }
        if(!queued) return;
        if(pending) clearTimeout(pending);
        pending = setTimeout(flushPendingNodes, 60);
      });
      obs.observe(document.body, { subtree:true, childList:true, characterData:true });
    }
  }

  window.RA_I18N_API = {
    t: function(id){ if(!dict) buildIndex(); return t(id); },
    apply: apply,
    get lang(){ return lang; },
    setLang: function(next){ setLanguage(next, "api_call"); },
    reviewStatus: function(id){
      var e = dict && dict[id]; if(!e) return null;
      var st = (window.RA_I18N.status || {})[lang] || {};
      return { lang: lang, state: st.state || "draft", note: st.note || "", hasTranslation: e[lang] != null && e[lang] !== "" };
    }
  };

  if(document.readyState === "loading") document.addEventListener("DOMContentLoaded", function(){ boot(); adoptProfileLanguage(); });
  else { boot(); adoptProfileLanguage(); }
})();
