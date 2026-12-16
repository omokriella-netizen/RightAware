import fs from "node:fs";
import path from "node:path";

const rootDir = process.cwd();
const IGNORED_DIRS = new Set([
  "node_modules",
  ".git",
  ".vercel",
  ".agents",
  "docs",
  "supabase",
  "tools",
  "src",
  "scripts",
]);

function walkFiles(dir, ext) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith(".") || IGNORED_DIRS.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...walkFiles(full, ext));
    } else if (entry.name.endsWith(ext)) {
      out.push(full);
    }
  }
  return out;
}

const errors = [];
const htmlFiles = walkFiles(rootDir, ".html");
const BAD_HOTLINE_RE = /0800[\s-]?647[\s-]?2467/g;

function stripScriptAndStyle(html) {
  return html
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, (m) => {
      // Preserve opening tag attributes (src=...) while stripping inline JS body
      const open = m.match(/^<script\b[^>]*>/i);
      return open ? `${open[0]}</script>` : "";
    })
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, "");
}

function isStaticRelativeRef(raw) {
  if (!raw) return false;
  const val = raw.trim();
  if (!val) return false;
  if (val.startsWith("#")) return false;
  if (/^(?:https?:|mailto:|tel:|data:|javascript:|blob:|about:)/i.test(val)) return false;
  if (val.includes("${") || val.includes("{{") || val.includes("' +") || val.includes('" +')) return false;
  return true;
}

let checkedPages = 0;
let checkedLinks = 0;

for (const file of htmlFiles) {
  const rel = path.relative(rootDir, file).replace(/\\/g, "/");
  const rawHtml = fs.readFileSync(file, "utf8");
  checkedPages++;

  // 1. Outdated / incorrect NHRC hotline check across entire HTML file
  if (BAD_HOTLINE_RE.test(rawHtml)) {
    BAD_HOTLINE_RE.lastIndex = 0;
    errors.push(`${rel}: contains outdated NHRC hotline 08006472467 (must be 0800 647 2428)`);
  }

  const hasSiteHeader = /<header\b[^>]*class=["'][^"']*\bsite-header\b[^"']*["']/i.test(rawHtml);
  const isOffline = path.basename(file).toLowerCase() === "offline.html";

  // 2. Public pages with standard site-header MUST wire core platform script app.js and drawer targets
  if (hasSiteHeader && !isOffline) {
    const appScriptMatch = rawHtml.match(/<script\b[^>]*\bsrc=["']([^"']*app\.js(?:\?[^"']*)?)["'][^>]*>/i);
    if (!appScriptMatch) {
      errors.push(`${rel}: has .site-header but is missing core platform script app.js`);
    } else {
      const appSrc = appScriptMatch[1].split("?")[0].split("#")[0];
      const resolvedApp = appSrc.startsWith("/")
        ? path.join(rootDir, appSrc.slice(1))
        : path.resolve(path.dirname(file), appSrc);
      if (!fs.existsSync(resolvedApp)) {
        errors.push(`${rel}: app.js reference "${appScriptMatch[1]}" does not resolve to an existing file`);
      }
    }

    if (!/id=["']menuBtn["']/i.test(rawHtml)) {
      errors.push(`${rel}: has .site-header but is missing #menuBtn`);
    }
    if (!/id=["']mobileNav["']/i.test(rawHtml)) {
      errors.push(`${rel}: has .site-header but is missing #mobileNav`);
    }
    if (/menuBtn\.addEventListener\s*\(\s*['"]click['"]\s*,[^)]*mobileNav\.classList\.toggle/i.test(rawHtml)) {
      errors.push(`${rel}: has conflicting inline menuBtn toggle alongside app.js`);
    }
  }

  // 3. Relative href & src validation (excluding inline script/style bodies)
  const markup = stripScriptAndStyle(rawHtml);
  const attrRe = /\b(?:href|src)=["']([^"']+)["']/gi;
  let m;
  while ((m = attrRe.exec(markup)) !== null) {
    const rawRef = m[1];
    if (!isStaticRelativeRef(rawRef)) continue;
    const cleanRef = rawRef.split("#")[0].split("?")[0].trim();
    if (!cleanRef) continue;
    checkedLinks++;

    if (cleanRef.includes("rights/rights/")) {
      errors.push(`${rel}: broken double-prefixed path "${rawRef}"`);
      continue;
    }

    const decodedRef = decodeURIComponent(cleanRef);
    const targetPath = decodedRef.startsWith("/")
      ? path.join(rootDir, decodedRef.slice(1))
      : path.resolve(path.dirname(file), decodedRef);

    // Allow directory links that contain index.html
    const exists =
      fs.existsSync(targetPath) ||
      (fs.existsSync(path.join(targetPath, "index.html")));
    if (!exists) {
      errors.push(`${rel}: broken relative reference "${rawRef}" (expected ${path.relative(rootDir, targetPath).replace(/\\/g, "/")})`);
    }
  }
}

// 4. Outdated NHRC hotline check across content/*.js and root JS files
const contentJs = walkFiles(path.join(rootDir, "content"), ".js");
for (const jsFile of contentJs) {
  const rel = path.relative(rootDir, jsFile).replace(/\\/g, "/");
  const src = fs.readFileSync(jsFile, "utf8");
  if (BAD_HOTLINE_RE.test(src)) {
    BAD_HOTLINE_RE.lastIndex = 0;
    errors.push(`${rel}: contains outdated NHRC hotline 08006472467 (must be 0800 647 2428)`);
  }
}

// 5. CSS regression checks (missing semicolon / dropdown clipping)
const css = fs.readFileSync(path.join(rootDir, "styles.css"), "utf8");
if (/flex-wrap:\s*nowrap\s*\r?\n\s*flex-wrap:\s*nowrap/i.test(css)) {
  errors.push("styles.css: missing semicolon on duplicate flex-wrap: nowrap declaration");
}
if (/\.nav\s*\{[^}]*overflow:\s*hidden/i.test(css)) {
  errors.push("styles.css: .nav uses overflow: hidden which clips dropdown menus and links");
}

if (errors.length > 0) {
  console.error("HTML CONSISTENCY CHECK FAILED:\n" + errors.map((e) => `- ${e}`).join("\n"));
  process.exit(1);
}

console.log(`HTML consistency check passed (${checkedPages} HTML pages, ${checkedLinks} relative links verified, 0 outdated hotlines).`);
