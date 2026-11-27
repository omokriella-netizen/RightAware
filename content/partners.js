/* RightAware Strategic Partners — Single Source of Truth.
   Pure data + DOM-free HTML builders (safe in Browser and Node.js / api/ai/chat.js).
   Zero secondary writers: about.html, partners.html, content/organizations.js
   (DRAVSI directory projection), data.js (site search), and api/ai/chat.js all
   derive from this module. */
(function (root) {
  "use strict";

  var PARTNERS = [
    {
      id: "dravsi",
      name: "Disaster Relief and Vulnerable Support Initiative",
      acronym: "DRAVSI",
      category: "Humanitarian & Vulnerable Support NGO",
      roleSummary: "Community Health, Psychosocial & Vulnerable Support Partner",
      registration: "CAC RC 8951070",
      founded: null,
      motto: "Restoring Hope • Building Resilience • Empowering Communities.",
      mission:
        "To restore hope, alleviate suffering, and promote human dignity through targeted health, social, and humanitarian interventions that empower individuals and communities to thrive sustainably.",
      summary:
        "Disaster Relief and Vulnerable Support Initiative (DRAVSI) is a Nigerian humanitarian NGO partnering with RightAware to advance community resilience, health literacy, psychosocial support, and targeted assistance for low-income families, women, children, and the elderly.",
      objectivesTitle: "Core Objectives",
      objectives: [
        {
          title: "Improve Health Outcomes",
          detail:
            "Enhance access to quality healthcare services, provide mental health and psychosocial support, promote healthy lifestyles, and reduce health disparities among underserved populations."
        },
        {
          title: "Strengthen Community Bonds",
          detail:
            "Foster strong social connections, mutual support networks, and collective community engagement to improve emotional and social well-being."
        },
        {
          title: "Empower Vulnerable Populations",
          detail:
            "Provide targeted assistance and resources to low-income families, women, children, and the elderly to enhance self-reliance and improve quality of life."
        },
        {
          title: "Promote Health Education",
          detail:
            "Educate and sensitise communities on preventive healthcare, hygiene, disease management, and environmental health to enhance health literacy and behavioural change."
        },
        {
          title: "Foster Partnerships and Collaboration",
          detail:
            "Collaborate with governments, donor agencies, NGOs, and community stakeholders to amplify programme impact and ensure long-term sustainability."
        }
      ],
      collaborations: null,
      email: "drvsinitiative@gmail.com",
      phone: "+234 813 872 6553",
      website: null,
      location: "Nigeria",
      offices: [],
      logo: "assets/images/partner-dravsi.jpg",
      logoAlt: "Disaster Relief and Vulnerable Support Initiative (DRAVSI) logo",
      crossListInDirectory: true,
      directoryMeta: {
        orgId: "org-dravsi",
        type: "Humanitarian & vulnerable support NGO",
        country: "Nigeria",
        state: null,
        city: null,
        coverage: "Nigeria",
        rights_areas: [
          "Poverty & socio-economic rights",
          "Women's rights & GBV",
          "Child rights",
          "Humanitarian & conflict"
        ],
        services: [
          "Mental health & psychosocial support",
          "Vulnerable population assistance (women, children, elderly, low-income families)",
          "Preventive health & community education",
          "Humanitarian & community resilience interventions"
        ],
        who_they_help:
          "Low-income families, women, children, the elderly, and underserved communities needing humanitarian, psychosocial, health, or social support.",
        keywords:
          "dravsi, disaster relief, vulnerable support, humanitarian, ngo, psychosocial, mental health, health education, women, children, elderly, low-income, community, nigeria, rc 8951070",
        primary_action: {
          type: "call",
          label: "Call Helpline: +234 813 872 6553",
          uri: "tel:+2348138726553",
          isExternal: false
        }
      }
    },
    {
      id: "lti",
      name: "LegalTech Innovators Ltd",
      acronym: "LTI",
      category: "LegalTech & Digital Infrastructure Partner",
      roleSummary: "Legal Technology, AI & Institutional Digitalisation Partner",
      registration:
        "CAC RC 8972324 (Incorporated under CAMA 2020, Nov 2025) • Labelled Startup (Nigeria Startup Act 2022)",
      founded: "2024",
      motto: "Revolutionizing Legal Practice through Technology.",
      mission:
        "To revolutionise legal practice through technology, strengthen institutions, and expand access to justice.",
      summary:
        "LegalTech Innovators Ltd (LTI) is a Nigerian technology company focused on transforming legal practice, institutional operations, and access to justice through innovative solutions across LegalTech, Artificial Intelligence (AI), digital transformation, software engineering, and digital infrastructure.",
      objectivesTitle: "Key Focus & Capabilities",
      objectives: [
        {
          title: "AI-Powered Legal Research & Document Automation",
          detail:
            "Building AI-driven legal drafting, research, and civic information tools that improve speed, accuracy, and access to legal knowledge."
        },
        {
          title: "Legal Practice & Institutional Digitalisation",
          detail:
            "Delivering legal practice management systems, judicial assessment portals, and digital membership infrastructure for law firms and bar institutions."
        },
        {
          title: "Civic Technology & Justice Delivery",
          detail:
            "Designing technology solutions for justice delivery, public-sector digitalisation, and scalable civic engagement."
        },
        {
          title: "Cross-Sector Technology Collaboration",
          detail:
            "Collaborating with law firms, legal institutions, government agencies, businesses, and development organisations to build practical, scalable, and impactful technology solutions."
        }
      ],
      collaborations:
        "Collaborates with law firms, legal institutions, government agencies, businesses, and development organisations across Nigeria.",
      email: "info@lti.com.ng",
      phone: "+234 808 115 3649; +234 916 551 4155",
      website: "https://lti.com.ng",
      location: "Kano, Sokoto & Abuja, Nigeria",
      offices: [
        "Kano Office: No. C-22 Zainab House, Zaria Road, beside Jifatu Store, Kano, Nigeria",
        "Kano Office: No. 15B Khairat Plaza 2, Gwarzo Road, Kano State, Nigeria",
        "Sokoto Office: Kalambaina Industrial Layout, opposite Northwest University Sokoto Gate, Sokoto State, Nigeria",
        "Abuja Office: No. 3, Sfax Street, Wuse Zone 4, Abuja, FCT, Nigeria"
      ],
      logo: "assets/images/partner-lti.png",
      logoAlt: "LegalTech Innovators Ltd (LTI) logo",
      crossListInDirectory: false,
      directoryMeta: null
    }
  ];

  function escHtml(s) {
    return String(s == null ? "" : s).replace(/[&<>"]/g, function (m) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[m];
    });
  }

  function sanitizeUri(uri) {
    var s = String(uri == null ? "" : uri).trim();
    if (/^tel:[+0-9\s.-]+$/i.test(s)) {
      return "tel:" + s.slice(4).replace(/[\s.-]/g, "");
    }
    if (/^mailto:[^\s@]+@[^\s@]+\.[^\s@]+$/i.test(s)) {
      return s;
    }
    if (/^https?:\/\/[^\s"'<>]+$/i.test(s)) {
      return s;
    }
    if (/^[a-zA-Z0-9_/-]+\.html(?:[?#][^\s"'<>]*)?$/i.test(s)) {
      return s;
    }
    if (/^(?:\.\.\/)*assets\/images\/[a-zA-Z0-9._-]+\.(?:png|jpe?g|webp|gif|svg)$/i.test(s)) {
      return s;
    }
    return "#";
  }

  function parsePhones(phone) {
    return String(phone || "")
      .split(";")
      .map(function (p) { return p.replace(/\s+/g, " ").trim(); })
      .filter(Boolean)
      .map(function (p) {
        var m = p.match(/\+?\d[\d\s.-]{4,}\d/);
        return { text: p, tel: m ? m[0].replace(/[\s.-]/g, "") : null };
      });
  }

  function parseEmails(email) {
    return String(email || "")
      .split(/[;,]/)
      .map(function (e) { return e.trim(); })
      .filter(function (e) { return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e); });
  }

  function partnerById(id) {
    var key = String(id == null ? "" : id).toLowerCase();
    for (var i = 0; i < PARTNERS.length; i++) {
      if (PARTNERS[i].id === key) return PARTNERS[i];
    }
    return null;
  }

  /* Projects a cross-listed partner into the RA_ORGANIZATIONS schema
     so there is strictly ONE authoritative record for DRAVSI. */
  function toOrgRecord(id) {
    var p = partnerById(id);
    if (!p || !p.crossListInDirectory || !p.directoryMeta) return null;
    var m = p.directoryMeta;
    return {
      id: m.orgId || ("org-" + p.id),
      partnerId: p.id,
      name: p.name,
      acronym: p.acronym || null,
      type: m.type || p.category,
      country: m.country || "Nigeria",
      state: m.state || null,
      city: m.city || null,
      location: p.location || "Nigeria",
      coverage: m.coverage || p.location || "Nigeria",
      specialization: p.mission,
      rights_areas: Array.isArray(m.rights_areas) ? m.rights_areas.slice() : [],
      services: Array.isArray(m.services) ? m.services.slice() : [],
      who_they_help: m.who_they_help || p.summary,
      description: p.summary,
      address: (Array.isArray(p.offices) && p.offices.length) ? p.offices.join(" | ") : null,
      phone: p.phone || null,
      email: p.email || null,
      website: p.website || null,
      directory_url: "partners.html#partner-" + p.id,
      keywords: m.keywords || "",
      source: "RightAware Official Partner Record",
      source_url: "partners.html#partner-" + p.id,
      last_verified_at: "2026-11-24",
      primary_action: m.primary_action || null,
      verification: {
        status: "verified",
        source: "RightAware Official Partner Record",
        date: "2026-11-24"
      }
    };
  }

  function partnerCardHtml(p, opts) {
    if (!p) return "";
    opts = opts || {};
    var basePath = opts.basePath || "";
    var cardId = "partner-" + escHtml(p.id);
    var logoSrc = p.logo ? sanitizeUri(basePath + p.logo) : "";
    var initials = escHtml(p.acronym || String(p.name || "?").slice(0, 3).toUpperCase());

    var mediaHtml = logoSrc && logoSrc !== "#"
      ? '<div class="ra-partner-logo-wrap">'
        + '<img class="ra-partner-logo" src="' + escHtml(logoSrc) + '" alt="' + escHtml(p.logoAlt || (p.name + " logo")) + '" width="72" height="72" loading="lazy" decoding="async" data-fallback-initials="' + initials + '" onerror="var d=document.createElement(\'span\');d.className=\'ra-partner-monogram\';d.textContent=this.getAttribute(\'data-fallback-initials\')||\'\';this.replaceWith(d);"/>'
        + '</div>'
      : '<div class="ra-partner-logo-wrap"><span class="ra-partner-monogram" aria-hidden="true">' + initials + '</span></div>';

    var phones = parsePhones(p.phone);
    var emails = parseEmails(p.email);
    var contactItems = [];

    if (emails.length) {
      contactItems.push(
        '<div class="ra-partner-contact-row">'
        + '<span class="ra-partner-contact-label">Email:</span> '
        + emails.map(function (e) {
            return '<a class="link" data-i18n-ignore="true" href="' + escHtml(sanitizeUri("mailto:" + e)) + '">' + escHtml(e) + '</a>';
          }).join(", ")
        + '</div>'
      );
    }
    if (phones.length) {
      contactItems.push(
        '<div class="ra-partner-contact-row">'
        + '<span class="ra-partner-contact-label">Phone:</span> '
        + phones.map(function (t) {
            return t.tel
              ? '<a class="link" data-i18n-ignore="true" href="' + escHtml(sanitizeUri("tel:" + t.tel)) + '">' + escHtml(t.text) + '</a>'
              : '<span data-i18n-ignore="true">' + escHtml(t.text) + '</span>';
          }).join(" • ")
        + '</div>'
      );
    }
    if (p.website) {
      var safeSite = sanitizeUri(p.website);
      if (safeSite !== "#") {
        contactItems.push(
          '<div class="ra-partner-contact-row">'
          + '<span class="ra-partner-contact-label">Website:</span> '
          + '<a class="link" data-i18n-ignore="true" href="' + escHtml(safeSite) + '" target="_blank" rel="noopener noreferrer">' + escHtml(p.website) + ' ↗</a>'
          + '</div>'
        );
      }
    }

    var objectivesHtml = (Array.isArray(p.objectives) && p.objectives.length)
      ? '<div class="ra-partner-detail-block">'
        + '<h4>' + escHtml(p.objectivesTitle || "Core Objectives") + '</h4>'
        + '<ul class="ra-partner-obj-list">'
        + p.objectives.map(function (o) {
            return '<li><strong>' + escHtml(o.title) + ':</strong> ' + escHtml(o.detail) + '</li>';
          }).join("")
        + '</ul></div>'
      : "";

    var officesHtml = (Array.isArray(p.offices) && p.offices.length)
      ? '<div class="ra-partner-detail-block">'
        + '<h4>Offices</h4>'
        + '<ul class="ra-partner-office-list" data-i18n-ignore="true">'
        + p.offices.map(function (addr) { return '<li>' + escHtml(addr) + '</li>'; }).join("")
        + '</ul></div>'
      : "";

    var regHtml = p.registration
      ? '<p class="ra-partner-reg" data-i18n-ignore="true">' + escHtml(p.registration) + (p.founded ? ' • Founded ' + escHtml(p.founded) : '') + '</p>'
      : "";

    var mottoHtml = p.motto
      ? '<blockquote class="ra-partner-motto" data-i18n-ignore="true">“' + escHtml(p.motto) + '”</blockquote>'
      : "";

    var dirActionHtml = p.crossListInDirectory && p.directoryMeta && p.directoryMeta.orgId
      ? '<a class="btn btn-outline btn-sm" href="' + escHtml(basePath) + 'organizations.html?id=' + encodeURIComponent(p.directoryMeta.orgId) + '">Directory Profile</a>'
      : "";

    var webActionHtml = p.website && sanitizeUri(p.website) !== "#"
      ? '<a class="btn btn-outline btn-sm" href="' + escHtml(sanitizeUri(p.website)) + '" target="_blank" rel="noopener noreferrer">Visit Website ↗</a>'
      : "";

    var detailPageLink = opts.showProfileLink
      ? '<a class="btn btn-primary btn-sm" href="' + escHtml(basePath) + 'partners.html#' + cardId + '">Full Partner Brief →</a>'
      : "";

    return '<article class="card ra-partner-card rv" id="' + cardId + '" data-partner-id="' + escHtml(p.id) + '">'
      + '<div class="ra-partner-head">'
        + mediaHtml
        + '<div class="ra-partner-title-wrap">'
          + '<div class="ra-partner-badges">'
            + '<span class="pill-green">OFFICIAL PARTNER</span>'
            + '<span class="tag">' + escHtml(p.category) + '</span>'
          + '</div>'
          + '<h3 data-i18n-ignore="true">' + escHtml(p.name) + (p.acronym ? ' <span class="ra-card-acronym">(' + escHtml(p.acronym) + ')</span>' : '') + '</h3>'
          + '<p class="ra-partner-role">' + escHtml(p.roleSummary) + '</p>'
          + regHtml
        + '</div>'
      + '</div>'
      + mottoHtml
      + '<p class="ra-partner-summary">' + escHtml(p.summary) + '</p>'
      + '<div class="ra-partner-contacts">' + contactItems.join("") + '</div>'
      + '<details class="ra-partner-details"' + (opts.expandDetails ? ' open' : '') + '>'
        + '<summary>Mission, ' + escHtml(p.objectivesTitle || "Objectives") + (officesHtml ? ' &amp; Offices' : '') + '</summary>'
        + '<div class="ra-partner-details-body">'
          + '<div class="ra-partner-detail-block"><h4>Mission</h4><p>' + escHtml(p.mission) + '</p></div>'
          + objectivesHtml
          + (p.collaborations ? '<p class="ra-partner-collab">' + escHtml(p.collaborations) + '</p>' : '')
          + officesHtml
        + '</div>'
      + '</details>'
      + '<div class="ra-partner-actions">'
        + detailPageLink
        + webActionHtml
        + dirActionHtml
      + '</div>'
    + '</article>';
  }

  function partnersEmptyHtml(basePath) {
    basePath = basePath || "";
    return '<div class="card ra-partner-empty" role="status">'
      + '<h3>No published partners yet</h3>'
      + '<p>Partner profiles appear here once verified. Interested in collaborating with RightAware?</p>'
      + '<a class="btn btn-primary btn-sm" href="' + escHtml(basePath) + 'contact.html">Partner with RightAware</a>'
      + '</div>';
  }

  function mountPartners(containerId, opts) {
    opts = opts || {};
    var basePath = opts.basePath || "";
    if (typeof document === "undefined") return false;
    var el = document.getElementById(containerId);
    if (!el) return false;
    try {
      var list = Array.isArray(PARTNERS) ? PARTNERS : [];
      if (!list.length) {
        el.innerHTML = partnersEmptyHtml(basePath);
        return true;
      }
      el.innerHTML = list.map(function (p) { return partnerCardHtml(p, opts); }).join("");
      var hash = (typeof location !== "undefined" && location.hash) ? location.hash.replace(/^#/, "") : "";
      if (hash && /^partner-[a-z0-9-]+$/i.test(hash)) {
        var target = document.getElementById(hash);
        if (target) {
          var det = target.querySelector("details.ra-partner-details");
          if (det) det.open = true;
        }
      }
      return true;
    } catch (err) {
      if (typeof console !== "undefined" && console.error) {
        console.error("[RA] Failed to render partners:", err);
      }
      el.innerHTML = '<div class="result" role="alert">Unable to load partner profiles right now. <a class="link" href="' + escHtml(basePath) + 'contact.html">Contact our partnerships desk →</a></div>';
      return false;
    }
  }

  var api = {
    RA_PARTNERS: PARTNERS,
    RA_PARTNER_BY_ID: partnerById,
    RA_PARTNER_TO_ORG_RECORD: toOrgRecord,
    RA_PARTNER_CARD_HTML: partnerCardHtml,
    RA_PARTNERS_EMPTY_HTML: partnersEmptyHtml,
    RA_MOUNT_PARTNERS: mountPartners
  };

  if (root) {
    root.RA_PARTNERS = api.RA_PARTNERS;
    root.RA_PARTNER_BY_ID = api.RA_PARTNER_BY_ID;
    root.RA_PARTNER_TO_ORG_RECORD = api.RA_PARTNER_TO_ORG_RECORD;
    root.RA_PARTNER_CARD_HTML = api.RA_PARTNER_CARD_HTML;
    root.RA_PARTNERS_EMPTY_HTML = api.RA_PARTNERS_EMPTY_HTML;
    root.RA_MOUNT_PARTNERS = api.RA_MOUNT_PARTNERS;
  }

  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  }
})(typeof window !== "undefined" ? window : (typeof global !== "undefined" && global.window ? global.window : null));
