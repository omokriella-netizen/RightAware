/* RightAware auth (v3): demo sessions today, Supabase Auth when connected.
   DEMO BEHAVIOUR: without a backend, signup/login store a local session only
   (NOT secure, NOT synced) — never reuse a real password there.
   LIVE BEHAVIOUR (js/auth.js below): email + password with Supabase email
   confirmation — an address is treated as verified ONLY after Supabase returns a
   real session; unconfirmed / already-registered / expired-link / resend /
   password-recovery states each have their own result. CAPTCHA tokens from
   js/turnstile.js are passed through as captcha_token (secret stays in Supabase).
   Admin roles are checked server-side (never trust client). All call sites use
   this API, so no page rewrites are needed. */
(function(){
  const KEY = "ra_demo_user";
  var authEpoch = 0;
  var roleFetchPromise = null;
  var roleFetchUid = null;

  /* Root URL of the site (for Supabase email links and subdirectory-safe redirects).
     js/auth.js is a sync script loaded from <root>/js/auth.js, so document.currentScript
     gives the root even when the current page is /rights/*. */
  var ROOT = "";
  try{
    var cs = document.currentScript && document.currentScript.src;
    if(cs) ROOT = cs.replace(/js\/auth\.js(?:\?.*)?$/, "");
  }catch(_){}
  if(!ROOT){
    try{
      var hrefNoQuery = location.href.split("#")[0].split("?")[0];
      if(/\/rights\/[^/]*$/.test(hrefNoQuery)){
        ROOT = hrefNoQuery.replace(/rights\/[^/]*$/, "");
      } else {
        ROOT = hrefNoQuery.replace(/[^/]*$/, "");
      }
    }catch(_){}
  }

  function resolveSiteUrl(relPath){
    var s = String(relPath == null ? "" : relPath).trim();
    if(!s || /^[a-z][a-z0-9+.-]*:/i.test(s) || s.indexOf("//") === 0 || /[\\\r\n\t]/.test(s)){
      s = "index.html";
    }
    s = s.replace(/^(?:\.\/|\/)+/, "") || "index.html";
    return ROOT + s;
  }

  function currentRelativePathWithSearch(){
    try{
      var hrefNoHash = String(location.href || "").split("#")[0];
      if(ROOT && hrefNoHash.indexOf(ROOT) === 0){
        return hrefNoHash.slice(ROOT.length) || "index.html";
      }
      var path = String(location.pathname || "");
      var sub = /\/rights\/([^/]*)$/.exec(path);
      if(sub){
        return "rights/" + (sub[1] || "index.html") + (location.search || "");
      }
      var leaf = path.split("/").pop() || "index.html";
      return leaf + (location.search || "");
    }catch(_){
      return "index.html";
    }
  }

  const Auth = {
    mode: "demo",
    resolveUrl: resolveSiteUrl,
    siteRoot(){ return ROOT; },
    current(){ try{ return JSON.parse(localStorage.getItem(KEY) || "null"); }catch(_){ return null; } },
    signup(name, email){
      authEpoch++;
      roleFetchPromise = null;
      roleFetchUid = null;
      const u = { name, email, role:"user", at:new Date().toISOString(), demo:true };
      try{localStorage.setItem(KEY, JSON.stringify(u));}catch(_){}
      return u;
    },
    login(email){
      authEpoch++;
      roleFetchPromise = null;
      roleFetchUid = null;
      const u = { name:(email||"").split("@")[0]||"Member", email, role:"user", at:new Date().toISOString(), demo:true };
      try{localStorage.setItem(KEY, JSON.stringify(u));}catch(_){}
      return u;
    },
    logout(){
      authEpoch++;
      roleFetchPromise = null;
      roleFetchUid = null;
      try{localStorage.removeItem(KEY);}catch(_){}
    },
    requestRecovery(email){
      try{ const a = JSON.parse(localStorage.getItem("ra_recovery")||"[]"); a.push({email, at:new Date().toISOString()}); localStorage.setItem("ra_recovery", JSON.stringify(a)); }catch(_){}
      return "Demo: password recovery email is not sent. Supabase Auth is required for real resets (see SETUP.md).";
    },
    guard(){ // returns user or redirects to site-root login
      const u = this.current();
      if(!u){
        var nextRel = currentRelativePathWithSearch();
        location.href = resolveSiteUrl("login.html?next=" + encodeURIComponent(nextRel));
      }
      return u;
    }
  };
  window.RA_AUTH = Auth;

  /* ---- Supabase-backed methods (used when RA_SUPA is ready; demo otherwise) ---- */
  Auth.supabaseReady = function(){ try{ return !!(window.RA_SUPA && RA_SUPA.ready && RA_SUPA.client); }catch(_){ return false; } };
  Auth.mirrorSession = function(sbUser){
    if(!sbUser) return null;
    var existing = this.current();
    var switchingAccount = !!(existing && existing.supabaseId && existing.supabaseId !== sbUser.id);
    if(switchingAccount){
      authEpoch++;
      roleFetchPromise = null;
      roleFetchUid = null;
    }
    var preservedRole = (existing && !existing.demo && existing.supabaseId === sbUser.id && existing.role)
      ? existing.role
      : "user";
    var meta = sbUser.user_metadata || {};
    var u = {
      name: meta.name || (sbUser.email || "").split("@")[0] || "Member",
      email: sbUser.email || "",
      supabaseId: sbUser.id,
      role: preservedRole,
      demo: false,
      at: new Date().toISOString()
    };
    try{ localStorage.setItem(KEY, JSON.stringify(u)); }catch(_){}
    try{ Auth.mode = "supabase"; Auth.fetchRole(); }catch(_){}
    // A session is now known on this page — js/db.js uses it to run/finish its sync.
    try{ document.dispatchEvent(new CustomEvent("ra:session-ready")); }catch(_){}
    return u;
  };
  Auth.fetchRole = async function(){
    try{
      if(!this.supabaseReady()) return "user";
      var cur = this.current();
      var targetUid = (cur && !cur.demo && cur.supabaseId) ? String(cur.supabaseId) : null;
      if(!targetUid){
        var live = await this.liveUser();
        targetUid = live ? live.id : null;
      }
      if(!targetUid) return "user";

      if(roleFetchPromise && roleFetchUid === targetUid){
        return await roleFetchPromise;
      }

      var startEpoch = authEpoch;
      roleFetchUid = targetUid;
      roleFetchPromise = (async function(){
        var roles = [];
        // Preferred: own-roles helper (works for every signed-in user)
        try{
          var rpc = await RA_SUPA.client.rpc("ra_my_roles");
          if(rpc && !rpc.error && Array.isArray(rpc.data)) roles = rpc.data;
        }catch(_){}
        // Fallback: direct read (admins pass admin_roles policy; others may get [])
        if(!roles.length){
          try{
            var r = await RA_SUPA.client.from("user_roles").select("role");
            roles = ((r && r.data) || []).map(function(x){ return x.role; });
          }catch(_){}
        }
        var nextRole = roles.includes("admin") ? "admin"
          : roles.includes("editor") ? "editor"
          : roles.includes("moderator") ? "moderator"
          : roles.includes("professional") ? "professional"
          : "user";

        // Abort stale write if sign-out or account switch occurred mid-flight
        if(authEpoch !== startEpoch) return "user";
        var latest = Auth.current();
        if(!latest || latest.demo || String(latest.supabaseId || "") !== targetUid){
          return "user";
        }
        latest.role = nextRole;
        try{ localStorage.setItem(KEY, JSON.stringify(latest)); }catch(_){}
        try{
          document.dispatchEvent(new CustomEvent("ra:role-ready", {
            detail: { role: nextRole, uid: targetUid }
          }));
        }catch(_){}
        return nextRole;
      })().finally(function(){
        if(roleFetchUid === targetUid){
          roleFetchPromise = null;
          roleFetchUid = null;
        }
      });

      return await roleFetchPromise;
    }catch(_){ return "user"; }
  };
  /* The REAL Supabase session — never the local mirror. */
  Auth.liveUser = async function(matchEmail){
    try{
      if(!this.supabaseReady()) return null;
      var r = await RA_SUPA.client.auth.getSession();
      var u = r && r.data && r.data.session && r.data.session.user;
      if(!u || !u.id) return null;
      if(matchEmail != null && String(matchEmail) !== "" &&
         String(u.email || "").toLowerCase() !== String(matchEmail || "").toLowerCase()) return null;
      return { id:String(u.id), email:String(u.email || "") };
    }catch(_){ return null; }
  };
  /* Application status for the signed-in user (professional/org pathways). */
  Auth.myApplication = async function(){
    if(!this.supabaseReady()) return null;
    var errs = [];
    var live = null;
    try{ live = await this.liveUser(); }catch(_){}
    var uid = live ? live.id : ((this.current()||{}).supabaseId || "");
    try{
      var pro = await RA_SUPA.client.from("professionals")
        .select("id,name,verification_status,qualification,location,created_at")
        .eq("user_id", uid || "").order("created_at", { ascending: false }).limit(1);
      if(pro && !pro.error && pro.data && pro.data.length) return { path:"professional", row:pro.data[0] };
      if(pro && pro.error) errs.push((pro.error.message || String(pro.error)) + " (professionals)");
    }catch(e){ errs.push(((e && e.message) || String(e)) + " (professionals)"); }
    try{
      var org = null;
      if(uid){
        var o1 = await RA_SUPA.client.from("organizations")
          .select("id,name,verification_status,created_at")
          .eq("user_id", uid).order("created_at", { ascending: false }).limit(1);
        if(o1 && !o1.error && o1.data && o1.data.length) org = o1;
      }
      if(!org){
        var email = (live && live.email) || (this.current()||{}).email;
        if(email){
          var pat = String(email).replace(/([\\%_])/g, "\\$1");
          var o2 = await RA_SUPA.client.from("organizations")
            .select("id,name,verification_status,created_at")
            .ilike("email", pat).order("created_at", { ascending: false }).limit(1);
          if(o2 && !o2.error && o2.data && o2.data.length) org = o2;
          if(o2 && o2.error) errs.push((o2.error.message || String(o2.error)) + " (organizations)");
        }
      }
      if(org && org.data && org.data.length) return { path:"organisation", row:org.data[0] };
    }catch(e){ errs.push(((e && e.message) || String(e)) + " (organizations)"); }
    if(errs.length) return { error: errs.join("; ") };
    return null;
  };

  Auth.signupRedirect = function(){ return ROOT + "login.html?confirmed=1"; };
  Auth.recoveryRedirect = function(){ return ROOT + "login.html?recovery=1"; };

  Auth.signupLive = async function(name, email, pass, o){
    o = o || {};
    if(!this.supabaseReady()) return { ok:false, error:"backend not connected" };
    try{
      var meta = Object.assign({ name:name }, (o && o.data) || {});
      var opts = { data:meta, emailRedirectTo: this.signupRedirect() };
      if(o.captchaToken) opts.captchaToken = o.captchaToken;
      var r = await RA_SUPA.client.auth.signUp({ email:email, password:pass, options:opts });
      if(r.error){
        var m = r.error.message || "";
        if(/already (been )?registered/i.test(m))
          return { ok:false, alreadyRegistered:true, error:"An account with this email already exists." };
        return { ok:false, error:m };
      }
      var user = r.data && r.data.user;
      if(user && Array.isArray(user.identities) && user.identities.length === 0)
        return { ok:false, alreadyRegistered:true, error:"An account with this email already exists." };
      if(r.data && r.data.session){
        if(user) this.mirrorSession(user);
        return { ok:true, note:"Signed in." };
      }
      return { ok:true, needsConfirm:true, email:(user && user.email) || email,
        note:"Check your inbox — a confirmation link was sent to " + ((user && user.email) || email)
           + ". Your account activates only after you open it." };
    }catch(_){ return { ok:false, error:"Signup failed. Try again." }; }
  };
  Auth.loginLive = async function(email, pass, o){
    o = o || {};
    if(!this.supabaseReady()) return { ok:false, error:"backend not connected" };
    try{
      var creds = { email:email, password:pass };
      if(o.captchaToken) creds.options = { captchaToken:o.captchaToken };
      var r = await RA_SUPA.client.auth.signInWithPassword(creds);
      if(r.error){
        var m = r.error.message || "";
        if(/not confirmed/i.test(m)) return { ok:false, needsConfirm:true, error:"Email not confirmed" };
        if(/invalid login credentials/i.test(m)) return { ok:false, error:"Wrong email or password." };
        if(/rate limit|too many requests/i.test(m)) return { ok:false, error:"Too many attempts — wait a moment and try again." };
        return { ok:false, error:m };
      }
      if(r.data && r.data.user) this.mirrorSession(r.data.user);
      return { ok:true };
    }catch(_){ return { ok:false, error:"Login failed. Try again." }; }
  };
  Auth.resendConfirmation = async function(email, o){
    o = o || {};
    if(!this.supabaseReady()) return "Backend not connected — confirmation emails are not sent in demo mode.";
    if(!email || !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) return "Enter the email address you signed up with.";
    try{
      var opts = { emailRedirectTo: this.signupRedirect() };
      if(o.captchaToken) opts.captchaToken = o.captchaToken;
      var r = await RA_SUPA.client.auth.resend({ type:"signup", email:email, options:opts });
      if(r.error) return (r.error.message || "Could not resend — try again shortly.");
      return "Confirmation email resent — open the link in your inbox (check spam too).";
    }catch(_){ return "Could not resend — try again shortly."; }
  };
  Auth.recoverLive = async function(email, o){
    o = o || {};
    if(!this.supabaseReady()) return this.requestRecovery(email);
    try{
      var opts = { redirectTo: this.recoveryRedirect() };
      if(o.captchaToken) opts.captchaToken = o.captchaToken;
      var r = await RA_SUPA.client.auth.resetPasswordForEmail(email, opts);
      return r.error ? (r.error.message)
        : "Reset link sent — check your inbox (and spam). Open it to choose a new password.";
    }catch(_){ return this.requestRecovery(email); }
  };
  Auth.completeRecovery = async function(newPass){
    if(!this.supabaseReady()) return { ok:false, error:"backend not connected" };
    if(!newPass || newPass.length < 8) return { ok:false, error:"Password must be at least 8 characters." };
    try{
      var r = await RA_SUPA.client.auth.updateUser({ password:newPass });
      if(r.error) return { ok:false, error:r.error.message || "Could not update the password." };
      return { ok:true };
    }catch(_){ return { ok:false, error:"Could not update the password — try again." }; }
  };

  var logoutInFlight = null;
  var PERSONAL_STORAGE_KEYS = [
    "ra_demo_user", "ra_profile", "ra_profile_base", "ra_profile_dirty",
    "ra_saved", "ra_saved_base", "ra_removed", "ra_consultations",
    "ra_consultations_remote", "ra_notifications", "ra_applications",
    "ra_messages", "ra_requests", "ra_reports", "ra_recovery",
    "ra_sync_owner", "ra_pending_apps", "ra_pending_app",
    "ra_ai_active_session_id", "ra_pending_chat",
    "ra_guest_state", "ra_guest_prompt_count"
  ];
  function shouldPurgeDynamicKey(k){
    return Boolean(
      k && (
        k.indexOf("sb-") === 0 ||
        k.indexOf("ra_ai_sessions_") === 0 ||
        k.indexOf("ra_pending_chat") === 0 ||
        k.indexOf("ra_guest_") === 0
      )
    );
  }
  Auth.purgeLocalPersonalState = function(){
    var i, k, keys;
    try{
      if(typeof localStorage !== "undefined"){
        PERSONAL_STORAGE_KEYS.forEach(function(pk){
          try{ localStorage.removeItem(pk); }catch(_){}
        });
        keys = [];
        for(i = 0; i < localStorage.length; i++){
          k = localStorage.key(i);
          if(shouldPurgeDynamicKey(k)) keys.push(k);
        }
        keys.forEach(function(dk){
          try{ localStorage.removeItem(dk); }catch(_){}
        });
      }
    }catch(_){}
    try{
      if(typeof sessionStorage !== "undefined"){
        PERSONAL_STORAGE_KEYS.forEach(function(pk){
          try{ sessionStorage.removeItem(pk); }catch(_){}
        });
        keys = [];
        for(i = 0; i < sessionStorage.length; i++){
          k = sessionStorage.key(i);
          if(shouldPurgeDynamicKey(k)) keys.push(k);
        }
        keys.forEach(function(sk){
          try{ sessionStorage.removeItem(sk); }catch(_){}
        });
      }
    }catch(_){}
  };
  Auth.handleSignedOut = function(){
    this.logout(); // increments authEpoch & clears roleFetchPromise/KEY
    this.purgeLocalPersonalState();
    try{
      if(window.RA_TTS_PLAYER && typeof window.RA_TTS_PLAYER.stop === "function"){
        window.RA_TTS_PLAYER.stop();
      }
    }catch(_){}
    try{ Auth.mode = this.supabaseReady() ? "supabase" : "demo"; }catch(_){}
    try{ document.dispatchEvent(new CustomEvent("ra:auth-change", { detail: { signedOut: true } })); }catch(_){}
  };
  Auth.logoutLive = function(){
    if(logoutInFlight) return logoutInFlight;
    var self = this;
    logoutInFlight = (async function(){
      try{
        if(self.supabaseReady() && RA_SUPA.client && RA_SUPA.client.auth && typeof RA_SUPA.client.auth.signOut === "function"){
          var signOutPromise = Promise.resolve().then(function(){
            return RA_SUPA.client.auth.signOut({ scope: "local" });
          }).catch(function(){});
          var timeoutPromise = new Promise(function(resolve){ setTimeout(resolve, 2500); });
          await Promise.race([signOutPromise, timeoutPromise]);
        }
      }catch(_){
      }finally{
        self.handleSignedOut();
        logoutInFlight = null;
      }
    })();
    return logoutInFlight;
  };
  Auth.handleLogoutClick = function(btn, redirectUrl){
    if(btn){
      if(btn.disabled) return;
      btn.disabled = true;
      btn.setAttribute("aria-busy", "true");
      if(btn.dataset && !btn.dataset.origLabel) btn.dataset.origLabel = btn.textContent;
      btn.textContent = "Signing out…";
    }
    var target = resolveSiteUrl(redirectUrl || "index.html");
    return this.logoutLive().then(function(){
      window.location.replace(target);
    }, function(){
      window.location.replace(target);
    });
  };

  /* Single-owner signup intake wiring */
  try{
    var backendWired = false;
    function onBackendReady(){
      if(backendWired || !Auth.supabaseReady() || !RA_SUPA.client || !RA_SUPA.client.auth) return;
      backendWired = true;
      try{
        Auth.mode = "supabase";
        RA_SUPA.client.auth.getSession().then(function(r){
          if(r && r.data && r.data.session && r.data.session.user){
            Auth.mirrorSession(r.data.session.user);
          }
        });
        RA_SUPA.client.auth.onAuthStateChange(function(ev, session){
          if(ev === "SIGNED_OUT"){
            Auth.handleSignedOut();
            return;
          }
          if(session && session.user) Auth.mirrorSession(session.user);
          if(ev === "SIGNED_IN" || ev === "INITIAL_SESSION"){
            try{ localStorage.removeItem("ra_pending_apps"); localStorage.removeItem("ra_pending_app"); }catch(_){}
          }
        });
      }catch(_){}
    }
    document.addEventListener("ra:backend-ready", onBackendReady);
    if(Auth.supabaseReady()) onBackendReady();
  }catch(_){}
})();
