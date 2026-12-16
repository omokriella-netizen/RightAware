/* RightAware Chat State Transit Manager
   Enforces Single Ownership for thread transit between index.html and ai.html
   and client-side quota synchronization per .agents/rules/state-invariants.md. */
(function(){
  "use strict";

  const STORAGE_KEY = "ra_pending_chat";
  const GUEST_STATE_KEY = "ra_guest_state";
  const GUEST_COUNT_KEY = "ra_guest_prompt_count";
  const ACTIVE_SESSION_KEY = "ra_ai_active_session_id";
  const MAX_PREVIEWS = 3;
  const MAX_SESSIONS = 20;
  const MAX_MESSAGES_PER_SESSION = 30;
  const TTL_MS = 24 * 60 * 60 * 1000; // Fixed 24-hour window TTL matching server quota
  const MAX_TRANSIT_AGE_MS = 5 * 60 * 1000; // Transit envelopes expire after 5 minutes
  const LEASE_DURATION_MS = 60 * 1000; // 60s max in-flight inference lease

  function getTabId(){
    try {
      var id = sessionStorage.getItem("ra_tab_id");
      if(!id){
        id = "tab_" + Date.now().toString(36) + "_" + Math.random().toString(36).slice(2, 8);
        sessionStorage.setItem("ra_tab_id", id);
      }
      return id;
    } catch(_) {
      return "tab_default";
    }
  }

  function getSessionsKey(){
    try {
      if(window.RA_AUTH && typeof window.RA_AUTH.current === "function"){
        var u = window.RA_AUTH.current();
        var uid = u && (u.supabaseId || u.id || u.email);
        if(uid) return "ra_ai_sessions_" + uid;
      }
    } catch(_) {}
    return "ra_ai_sessions_guest";
  }

  function deriveTitle(prompt){
    var clean = String(prompt || "").trim()
      .replace(/[\r\n\t]+/g, " ")
      .replace(/^[#*\-•\s]+/, "");
    if(!clean) return "New Inquiry";
    if(clean.length > 34){
      return clean.slice(0, 31) + "…";
    }
    return clean;
  }

  function safeStorageWrite(key, value){
    try {
      localStorage.setItem(key, value);
      return true;
    } catch(err){
      // Evict oldest sessions from incoming payload when QuotaExceededError occurs
      try {
        var list = JSON.parse(value);
        if(Array.isArray(list) && list.length > 1){
          while(list.length > 1){
            var dropCount = Math.max(1, Math.min(5, list.length - 1));
            list = list.slice(0, list.length - dropCount);
            try {
              localStorage.setItem(key, JSON.stringify(list));
              return true;
            } catch(_) {}
          }
        }
      } catch(_) {}
      return false;
    }
  }

  const ChatState = {
    MAX_PREVIEWS: MAX_PREVIEWS,
    MAX_SESSIONS: MAX_SESSIONS,

    /* ---------------------------------------------------------
       MULTI-SESSION PERSISTENCE MANAGER
       --------------------------------------------------------- */

    getSessions: function(){
      try {
        var key = getSessionsKey();
        var raw = localStorage.getItem(key);
        if(!raw) return [];
        var parsed = JSON.parse(raw);
        if(!Array.isArray(parsed)) return [];
        return parsed.filter(function(s){
          return s && typeof s.id === "string" && Array.isArray(s.messages);
        }).sort(function(a, b){
          return (Number(b.updatedAt) || Number(b.createdAt) || 0) - (Number(a.updatedAt) || Number(a.createdAt) || 0);
        });
      } catch(_) {
        return [];
      }
    },

    getSession: function(id){
      if(!id) return null;
      var sessions = this.getSessions();
      for(var i = 0; i < sessions.length; i++){
        if(sessions[i].id === id) return sessions[i];
      }
      return null;
    },

    createSession: function(firstPrompt){
      var sessions = this.getSessions();
      var id = "ra_sess_" + Date.now() + "_" + Math.random().toString(36).slice(2, 8);
      var title = deriveTitle(firstPrompt);
      var now = Date.now();

      var newSession = {
        id: id,
        title: title,
        createdAt: now,
        updatedAt: now,
        messages: []
      };

      sessions.unshift(newSession);
      if(sessions.length > MAX_SESSIONS){
        sessions = sessions.slice(0, MAX_SESSIONS);
      }

      safeStorageWrite(getSessionsKey(), JSON.stringify(sessions));
      this.setActiveSessionId(id);
      return newSession;
    },

    saveSession: function(session){
      if(!session || !session.id) return false;
      var sessions = this.getSessions();
      var idx = -1;
      for(var i = 0; i < sessions.length; i++){
        if(sessions[i].id === session.id){
          idx = i;
          break;
        }
      }

      session.updatedAt = Date.now();
      if(Array.isArray(session.messages) && session.messages.length > MAX_MESSAGES_PER_SESSION){
        session.messages = session.messages.slice(-MAX_MESSAGES_PER_SESSION);
      }

      if(idx >= 0){
        sessions[idx] = session;
      } else {
        sessions.unshift(session);
      }

      if(sessions.length > MAX_SESSIONS){
        sessions = sessions.slice(0, MAX_SESSIONS);
      }

      // Re-sort descending
      sessions.sort(function(a, b){
        return (Number(b.updatedAt) || 0) - (Number(a.updatedAt) || 0);
      });

      return safeStorageWrite(getSessionsKey(), JSON.stringify(sessions));
    },

    deleteSession: function(id){
      if(!id) return false;
      var sessions = this.getSessions().filter(function(s){
        return s.id !== id;
      });
      safeStorageWrite(getSessionsKey(), JSON.stringify(sessions));
      if(this.getActiveSessionId() === id){
        this.setActiveSessionId(null);
      }
      return true;
    },

    getActiveSessionId: function(){
      try {
        var storedId = localStorage.getItem(ACTIVE_SESSION_KEY) || sessionStorage.getItem(ACTIVE_SESSION_KEY) || null;
        if(!storedId) return null;
        var sessions = this.getSessions();
        for(var i = 0; i < sessions.length; i++){
          if(sessions[i].id === storedId) return storedId;
        }
        return null;
      } catch(_) {
        return null;
      }
    },

    setActiveSessionId: function(id){
      try {
        if(id){
          localStorage.setItem(ACTIVE_SESSION_KEY, String(id));
          sessionStorage.setItem(ACTIVE_SESSION_KEY, String(id));
        } else {
          localStorage.removeItem(ACTIVE_SESSION_KEY);
          sessionStorage.removeItem(ACTIVE_SESSION_KEY);
        }
      } catch(_) {}
    },

    addMessageToActiveSession: function(role, text, links, sourceLabel, timeStr){
      var activeId = this.getActiveSessionId();
      var session = activeId ? this.getSession(activeId) : null;
      if(!session){
        session = this.createSession(text);
      } else if(session.messages.length === 0 && role === "user"){
        session.title = deriveTitle(text);
      }

      var msg = {
        id: "msg_" + Date.now() + "_" + Math.random().toString(36).slice(2, 7),
        role: role === "user" ? "user" : "assistant",
        status: "complete",
        text: String(text || "").slice(0, 4000),
        links: Array.isArray(links) ? links.slice(0, 6) : [],
        sourceLabel: sourceLabel || "",
        timestamp: timeStr || "",
        createdAt: Date.now()
      };

      session.messages.push(msg);
      this.saveSession(session);
      return session;
    },

    getTabId: getTabId,

    createTurn: function(prompt, timeStr){
      var activeId = this.getActiveSessionId();
      var session = activeId ? this.getSession(activeId) : null;
      if(!session){
        session = this.createSession(prompt);
      } else if(session.messages.length === 0){
        session.title = deriveTitle(prompt);
      }

      var turnId = "turn_" + Date.now() + "_" + Math.random().toString(36).slice(2, 8);
      var tabId = getTabId();
      var now = Date.now();

      var userMsg = {
        id: "msg_" + now + "_u",
        turnId: turnId,
        role: "user",
        status: "complete",
        text: String(prompt || "").slice(0, 4000),
        links: [],
        sourceLabel: "",
        timestamp: timeStr || "",
        createdAt: now
      };

      var assistantMsg = {
        id: "msg_" + now + "_a",
        turnId: turnId,
        role: "assistant",
        status: "pending",
        text: "",
        links: [],
        sourceLabel: "RightAware AI",
        timestamp: "",
        ownerTabId: tabId,
        leaseExpiresAt: now + LEASE_DURATION_MS,
        createdAt: now
      };

      session.messages.push(userMsg, assistantMsg);
      this.saveSession(session);
      return { turnId: turnId, userMsg: userMsg, assistantMsg: assistantMsg, session: session };
    },

    updateTurnAssistant: function(turnId, status, payload){
      if(!turnId) return null;
      var self = this;
      var activeId = this.getActiveSessionId();
      var candidates = [];
      if(activeId){
        var activeSess = this.getSession(activeId);
        if(activeSess) candidates.push(activeSess);
      }
      var all = this.getSessions();
      for(var k = 0; k < all.length; k++){
        if(!activeId || all[k].id !== activeId) candidates.push(all[k]);
      }

      for(var c = 0; c < candidates.length; c++){
        var session = candidates[c];
        if(!session || !Array.isArray(session.messages)) continue;
        for(var i = session.messages.length - 1; i >= 0; i--){
          var m = session.messages[i];
          if(m.turnId === turnId && m.role === "assistant"){
            m.status = status; // "complete" or "failed"
            if(payload){
              if(payload.text != null) m.text = payload.text;
              if(payload.links != null) m.links = payload.links;
              if(payload.sourceLabel != null) m.sourceLabel = payload.sourceLabel;
              if(payload.timestamp != null) m.timestamp = payload.timestamp;
              if(payload.error != null) m.error = payload.error;
            }
            m.settledAt = Date.now();
            self.saveSession(session);
            return m;
          }
        }
      }
      return null;
    },

    recoverOrphanTurns: function(){
      var self = this;
      var sessions = this.getSessions();
      if(!sessions.length) return false;

      var currentTabId = getTabId();
      var now = Date.now();
      var anyChanged = false;

      sessions.forEach(function(session){
        if(!session || !Array.isArray(session.messages)) return;
        var changed = false;
        session.messages.forEach(function(m){
          if(m.role === "assistant" && m.status === "pending"){
            if(m.ownerTabId === currentTabId || (m.leaseExpiresAt && now > m.leaseExpiresAt)){
              m.status = "failed";
              m.text = m.text || "Inquiry interrupted before completion.";
              m.error = { code: "INTERRUPTED", message: "Inquiry was interrupted by page navigation or connection loss.", retryable: true };
              changed = true;
            }
          }
        });
        if(changed){
          self.saveSession(session);
          anyChanged = true;
        }
      });

      return anyChanged;
    },

    /* ---------------------------------------------------------
       GUEST QUOTA & TRANSIT STATE
       --------------------------------------------------------- */

    getGuestPromptCount: function(){
      try {
        var raw = localStorage.getItem(GUEST_STATE_KEY);
        if(raw){
          var parsed = JSON.parse(raw);
          if(parsed && typeof parsed.count === "number"){
            var ts = Number(parsed.ts) || 0;
            if(ts > 0 && Date.now() - ts < TTL_MS){
              return Math.max(0, parsed.count);
            } else {
              this.setGuestPromptCount(0);
              return 0;
            }
          }
        }
        var legacy = parseInt(localStorage.getItem(GUEST_COUNT_KEY) || sessionStorage.getItem(GUEST_COUNT_KEY) || "0", 10);
        return isNaN(legacy) || legacy < 0 ? 0 : legacy;
      } catch(_) {
        return 0;
      }
    },

    setGuestPromptCount: function(count){
      try {
        var c = parseInt(count, 10);
        c = isNaN(c) || c < 0 ? 0 : c;
        if(c === 0){
          try{ localStorage.removeItem(GUEST_STATE_KEY); }catch(_){}
          try{ localStorage.removeItem(GUEST_COUNT_KEY); }catch(_){}
          try{ sessionStorage.removeItem(GUEST_COUNT_KEY); }catch(_){}
          return 0;
        }
        var targetTs = Date.now();
        try {
          var raw = localStorage.getItem(GUEST_STATE_KEY);
          if(raw){
            var parsed = JSON.parse(raw);
            if(parsed && typeof parsed.count === "number" && parsed.count > 0 && typeof parsed.ts === "number" && (Date.now() - parsed.ts < TTL_MS)){
              targetTs = parsed.ts; // Preserve fixed 24h window start timestamp
            }
          }
        } catch(_) {}
        var payload = { count: c, ts: targetTs };
        localStorage.setItem(GUEST_STATE_KEY, JSON.stringify(payload));
        localStorage.setItem(GUEST_COUNT_KEY, String(c));
        sessionStorage.setItem(GUEST_COUNT_KEY, String(c));
        return c;
      } catch(_) {
        return count || 0;
      }
    },

    syncGuestQuota: function(serverResponse){
      if(!serverResponse || typeof serverResponse !== "object") return this.getGuestPromptCount();
      if(typeof serverResponse.guestAttempts === "number"){
        return this.setGuestPromptCount(serverResponse.guestAttempts);
      }
      if((serverResponse.code === "free_limit_reached" || serverResponse.code === "quota_exhausted") && typeof serverResponse.attempts === "number"){
        return this.setGuestPromptCount(serverResponse.attempts);
      }
      if(typeof serverResponse.attempts === "number"){
        return this.setGuestPromptCount(serverResponse.attempts);
      }
      return this.getGuestPromptCount();
    },

    incrementGuestPromptCount: function(){
      try {
        var cur = this.getGuestPromptCount();
        var next = cur + 1;
        this.setGuestPromptCount(next);
        return next;
      } catch(_) {
        return 1;
      }
    },

    hasReachedLimit: function(){
      return this.getGuestPromptCount() >= MAX_PREVIEWS;
    },

    resetGuestPromptCount: function(){
      return this.setGuestPromptCount(0);
    },

    saveTransitThread: function(messages){
      try {
        if (!Array.isArray(messages)) return false;
        // Strictly sanitize and bound payload
        const sanitized = messages.slice(-10).map(function(m){
          return {
            role: m.role === "ai" ? "ai" : "user",
            text: String(m.text || "").slice(0, 3000),
            links: Array.isArray(m.links) ? m.links.slice(0, 5).map(function(l){
              return {
                t: String((l && l.t) || "").slice(0, 100),
                u: String((l && l.u) || "").slice(0, 200)
              };
            }) : [],
            ts: Date.now()
          };
        });
        sessionStorage.setItem(STORAGE_KEY, JSON.stringify(sanitized));
        return true;
      } catch(_) {
        return false;
      }
    },

    consumeTransitThread: function(){
      try {
        const raw = sessionStorage.getItem(STORAGE_KEY);
        if (!raw) return null;
        // Single Ownership Handover: immediately remove transit envelope
        sessionStorage.removeItem(STORAGE_KEY);
        const parsed = JSON.parse(raw);
        if (!Array.isArray(parsed)) return null;
        const now = Date.now();
        return parsed.filter(function(m){
          if (!m || typeof m.text !== "string" || (m.role !== "ai" && m.role !== "user")) return false;
          if (typeof m.ts === "number" && (now - m.ts) > MAX_TRANSIT_AGE_MS) return false;
          return true;
        });
      } catch(_) {
        return null;
      }
    }
  };

  try {
    document.addEventListener("ra:auth-change", function(ev){
      if (ev && ev.detail && ev.detail.signedOut) {
        ChatState.setActiveSessionId(null);
      }
    });
  } catch(_) {}

  window.RA_CHAT_STATE = ChatState;
})();
