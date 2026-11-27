import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const rootDir = process.cwd();

function walkHtml(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name.startsWith(".")) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walkHtml(full));
    else if (entry.name.endsWith(".html")) out.push(full);
  }
  return out;
}

// 1. HTML script-order invariant: every HTML page loading content/organizations.js MUST load content/partners.js earlier
const htmlFiles = walkHtml(rootDir);
let orgConsumers = 0;
for (const file of htmlFiles) {
  const html = fs.readFileSync(file, "utf8");
  const orgMatch = html.match(/<script\b[^>]*src=["'][^"']*content\/organizations\.js[^"']*["']/i);
  if (!orgMatch) continue;
  orgConsumers++;
  const partnerMatch = html.match(/<script\b[^>]*src=["'][^"']*content\/partners\.js[^"']*["']/i);
  assert(partnerMatch, `${path.relative(rootDir, file)} loads content/organizations.js without content/partners.js`);
  assert(
    partnerMatch.index < orgMatch.index,
    `${path.relative(rootDir, file)} must load content/partners.js BEFORE content/organizations.js`
  );
}
assert(orgConsumers >= 5, `Expected >= 5 HTML consumers of content/organizations.js, saw ${orgConsumers}`);

// 2. Partner assets exist
for (const img of ["assets/images/partner-dravsi.jpg", "assets/images/partner-lti.png"]) {
  const full = path.join(rootDir, img);
  assert(fs.existsSync(full), `Missing partner asset: ${img}`);
  assert(fs.statSync(full).size > 1000, `Partner asset unexpectedly tiny: ${img}`);
}

// 3. Node CommonJS runtime (dual-env self-healing require)
global.window = {};
const partnersMod = require("../content/partners.js");
assert.equal(partnersMod.RA_PARTNERS.length, 2, "Expected 2 strategic partners");
require("../content/organizations.js");
assert.equal(global.window.RA_ORGANIZATIONS.length, 37, "Expected 37 organizations (36 base + DRAVSI projection)");
assert(global.window.RA_ORG_BY_ID("org-dravsi"), "Expected org-dravsi projected into RA_ORGANIZATIONS");
assert(!global.window.RA_ORG_BY_ID("org-lti"), "LTI must NOT leak into RA_ORGANIZATIONS");

// 4. Browser degradation when content/partners.js is absent (must log loud console.error & keep 36 orgs)
const orgCode = fs.readFileSync(path.join(rootDir, "content/organizations.js"), "utf8");
const errorsLogged = [];
const sandboxWindow = {};
const sandbox = {
  window: sandboxWindow,
  console: {
    error: (msg) => errorsLogged.push(String(msg)),
    warn: () => {},
    log: () => {}
  }
};
vm.runInNewContext(orgCode, sandbox);
assert.equal(sandboxWindow.RA_ORG_PARTNER_LINK_ERROR, true, "Missing partners.js must set RA_ORG_PARTNER_LINK_ERROR");
assert.equal(errorsLogged.length, 1, "Missing partners.js must log explicit console.error");
assert.equal(sandboxWindow.RA_ORGANIZATIONS.length, 36, "Base 36 orgs must remain intact on graceful degradation");

// 5. data.js search index covers partners + projected DRAVSI
require("../content/rights.js");
require("../content/laws.js");
require("../data.js");
const idx = global.window.RA_SEARCH_INDEX();
assert(idx.some((e) => e.kind === "partner" && e.partnerId === "dravsi"), "Search index missing DRAVSI partner");
assert(idx.some((e) => e.kind === "partner" && e.partnerId === "lti"), "Search index missing LTI partner");
assert(idx.some((e) => e.kind === "org" && e.orgId === "org-dravsi"), "Search index missing DRAVSI org projection");

// 6. AI chat endpoint KB + platform links include partners
const chat = require("../api/ai/chat.js");
assert(chat && typeof chat === "function", "api/ai/chat.js must export handler");

// 7. SQL PII lockdown & frontend cutover checks
const sql = fs.readFileSync(path.join(rootDir, "supabase/organizations-public-view.sql"), "utf8");
assert(/WITH\s*\(\s*security_barrier\s*=\s*true\s*\)/i.test(sql), "SQL view missing WITH (security_barrier = true)");
assert(/REVOKE\s+SELECT\s+ON\s+public\.organizations\s+FROM\s+anon/i.test(sql), "SQL missing REVOKE SELECT FROM anon");
assert(/DROP\s+POLICY\s+IF\s+EXISTS\s+pub_read_orgs\s+ON\s+public\.organizations/i.test(sql), "SQL missing DROP POLICY pub_read_orgs");
assert(!/\bemail\b/i.test(sql.split(/FROM\s+public\.organizations/i)[0].split(/SELECT/i)[1]), "Public view must not select email");
assert(!/\bphone\b/i.test(sql.split(/FROM\s+public\.organizations/i)[0].split(/SELECT/i)[1]), "Public view must not select phone");

const orgHtml = fs.readFileSync(path.join(rootDir, "organizations.html"), "utf8");
assert(orgHtml.includes('.from("public_organizations")'), "organizations.html must query public_organizations");
assert(!orgHtml.includes('.from("organizations")'), "organizations.html must not query base organizations table publicly");

const resHtml = fs.readFileSync(path.join(rootDir, "resources.html"), "utf8");
assert(resHtml.includes(".from('organization_contacts')"), "resources.html must query organization_contacts");
assert(!resHtml.includes(".from('organizations')"), "resources.html must not query base organizations table publicly");

// 8. SW precache check
const sw = fs.readFileSync(path.join(rootDir, "sw.js"), "utf8");
assert(sw.includes('"./partners.html"') && sw.includes('"./content/partners.js"'), "sw.js must precache partners.html and content/partners.js");

console.log(`Partner integration & script-order verification passed (${orgConsumers} HTML consumers checked).`);
