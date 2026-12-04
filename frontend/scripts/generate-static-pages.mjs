#!/usr/bin/env node
/**
 * generate-static-pages.mjs
 *
 * Runs AFTER `craco build`. For every URL in the sitemap it writes a copy of
 * build/index.html that already contains that page's own <title>, meta
 * description, canonical link, JSON-LD, headings, text and internal links.
 * Crawlers therefore get meaningful HTML without running JavaScript.
 * React still mounts into #root afterwards and replaces this content, and
 * useSEO() updates the same tags in place (no duplicates).
 *
 * No browser, no new dependencies. Reads the same registry files the app uses.
 *
 * Output:  /            -> build/index.html
 *          /about       -> build/about.html
 *          /legal/terms -> build/legal/terms.html   (etc.)
 * .htaccess must serve these .html files (see the separate .htaccess step).
 *
 * Usage:   node scripts/generate-static-pages.mjs
 * Env:     SITE_URL (default https://calcytub.com), BUILD_DIR (default ./build)
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const BUILD = path.resolve(process.env.BUILD_DIR || path.join(ROOT, "build"));
const SITE = (process.env.SITE_URL || "https://calcytub.com").replace(/\/$/, "");
const SITE_NAME = "CalcyTub";
const MARKER = "<!--calcytub-static-page-->";

// Same text as CalculatorPage.jsx
const DISCLAIMERS = {
  finance:
    "Finance calculators provide estimates for educational purposes only. Results are not financial advice, loan offers, or guarantees. Actual figures depend on lender policies, fees, taxes and your personal circumstances.",
  health:
    "Health calculators provide estimates only and are not medical advice or diagnosis. Consult a qualified healthcare professional for medical decisions.",
};

const die = (msg) => {
  console.error(`\n✖ generate-static-pages: ${msg}\n`);
  process.exit(1);
};

// ---------------------------------------------------------------- load data
// The registry files have no imports, so a renamed .mjs copy loads on any Node.
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "calcytub-"));
async function load(rel) {
  const dest = path.join(tmp, rel.replace(/[\\/]/g, "_").replace(/\.js$/, ".mjs"));
  fs.copyFileSync(path.join(ROOT, "src/lib", rel), dest);
  return import(pathToFileURL(dest).href);
}

const calcs = [];
for (const f of ["finance", "mortgage-decision", "math", "physics", "chemistry", "health"]) {
  const mod = await load(`calculators/${f}.js`);
  for (const v of Object.values(mod)) {
    for (const c of Array.isArray(v) ? v : [v]) {
      if (c && typeof c.slug === "string") calcs.push(c);
    }
  }
}
const { CATEGORIES } = await load("categories.js");
const catBySlug = Object.fromEntries(CATEGORIES.map((c) => [c.slug, c]));
const calcBySlug = Object.fromEntries(calcs.map((c) => [c.slug, c]));

const idxSrc = fs.readFileSync(path.join(ROOT, "src/lib/calculators/index.js"), "utf8");
const popMatch = idxSrc.match(/POPULAR_SLUGS\s*=\s*\[([\s\S]*?)\]/);
const popular = (popMatch ? [...popMatch[1].matchAll(/"([a-z0-9-]+)"/g)].map((m) => m[1]) : [])
  .map((s) => calcBySlug[s])
  .filter(Boolean);

const legalSrc = fs.readFileSync(path.join(ROOT, "src/pages/LegalPage.jsx"), "utf8");
const legal = {};
for (const m of legalSrc.matchAll(/(\w+):\s*\{\s*title:\s*"([^"]+)",\s*body:\s*`([\s\S]*?)`,?\s*\}/g)) {
  legal[m[1]] = { title: m[2], body: m[3].replace(/\\(n|"|'|`|\\)/g, (_, c) => (c === "n" ? "\n" : c)) };
}
if (Object.keys(legal).length !== 5) die(`expected 5 legal pages in LegalPage.jsx, found ${Object.keys(legal).length}`);
if (calcs.length < 1 || CATEGORIES.length < 1) die("calculator or category registry came back empty");

// ------------------------------------------------------------------ helpers
const esc = (s) =>
  String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const link = (href, text) => `<a href="${esc(href)}">${esc(text)}</a>`;
const calcList = (list) =>
  `<ul>${list.map((c) => `<li>${link(`/${c.slug}`, c.name)} — ${esc(c.shortDescription)}</li>`).join("")}</ul>`;
// Site-wide links, added to every page (the React header/footer are not in the static HTML).
const siteNav = () =>
  `<nav aria-label="Site">${[
    link("/", "Home"),
    link("/calculators", "All calculators"),
    link("/categories", "Categories"),
    link("/about", "About"),
    link("/contact", "Contact"),
    ...Object.entries(legal).map(([slug, pg]) => link(`/legal/${slug}`, pg.title)),
  ].join(" · ")}</nav>`;
const wrap = (inner, width = "56rem") =>
  `<main style="max-width:${width};margin:0 auto;padding:2rem 1rem">${inner}${siteNav()}</main>`;

const breadcrumb = (items) => ({
  "@context": "https://schema.org",
  "@type": "BreadcrumbList",
  itemListElement: items.map((it, i) => ({ "@type": "ListItem", position: i + 1, name: it.name, item: `${SITE}${it.path}` })),
});
const faqLd = (items) =>
  items && items.length
    ? {
        "@context": "https://schema.org",
        "@type": "FAQPage",
        mainEntity: items.map((f) => ({ "@type": "Question", name: f.q, acceptedAnswer: { "@type": "Answer", text: f.a } })),
      }
    : null;
const websiteLd = {
  "@context": "https://schema.org",
  "@type": "WebSite",
  name: SITE_NAME,
  url: SITE,
  potentialAction: {
    "@type": "SearchAction",
    target: { "@type": "EntryPoint", urlTemplate: `${SITE}/calculators?q={search_term_string}` },
    "query-input": "required name=search_term_string",
  },
};

// Tag set and attribute names mirror src/lib/useSEO.js so it updates them in place.
function headTags({ title, description, path: p, keywords, jsonLd }) {
  const url = `${SITE}${p}`;
  const meta = (attr, key, val) => (val ? `<meta ${attr}="${key}" content="${esc(val)}">` : "");
  const items = (Array.isArray(jsonLd) ? jsonLd : jsonLd ? [jsonLd] : []).filter(Boolean);
  return [
    MARKER,
    `<title>${esc(title)}</title>`,
    meta("name", "description", description),
    keywords && keywords.length ? meta("name", "keywords", keywords.join(", ")) : "",
    meta("name", "robots", "index,follow,max-snippet:-1,max-image-preview:large"),
    meta("property", "og:site_name", SITE_NAME),
    meta("property", "og:title", title),
    meta("property", "og:description", description),
    meta("property", "og:type", "website"),
    meta("property", "og:locale", "en_US"),
    meta("name", "twitter:card", "summary"),
    meta("name", "twitter:title", title),
    meta("name", "twitter:description", description),
    `<link rel="canonical" href="${esc(url)}">`,
    meta("property", "og:url", url),
    ...items.map(
      (it) =>
        `<script type="application/ld+json" data-calcytub-jsonld="">${JSON.stringify(it).replace(/</g, "\\u003c")}</script>`
    ),
  ]
    .filter(Boolean)
    .join("");
}

// -------------------------------------------------------------------- pages
const pages = [];

pages.push({
  path: "/",
  title: "CalcyTub — All Your Calculators in One Place",
  description:
    "Free online calculators for finance, math, physics, chemistry, health and everyday life. Fast, accurate and mobile-friendly.",
  jsonLd: websiteLd,
  body: wrap(
    `<h1>All Your Calculators in One Place.</h1>` +
      `<p>Fast, accurate and easy-to-use calculators for finance, math, science, health, business and everyday life. Every calculation runs entirely in your browser — nothing is sent to a server.</p>` +
      `<h2>Popular Calculators</h2>${calcList(popular)}` +
      CATEGORIES.map((cat) => {
        const list = calcs.filter((c) => c.category === cat.slug);
        return `<section><h2>${link(`/${cat.slug}`, cat.name)}</h2><p>${esc(cat.tagline)}</p>${list.length ? calcList(list) : ""}</section>`;
      }).join("") +
      "",
    "72rem"
  ),
});

pages.push({
  path: "/calculators",
  title: `All Calculators — CalcyTub (${calcs.length})`,
  description: "Browse every free calculator on CalcyTub, grouped by category.",
  body: wrap(
    `<h1>All Calculators</h1><p>${calcs.length} free calculators, grouped by category.</p>` +
      CATEGORIES.filter((cat) => calcs.some((c) => c.category === cat.slug))
        .map((cat) => `<section><h2>${link(`/${cat.slug}`, cat.name)}</h2>${calcList(calcs.filter((c) => c.category === cat.slug))}</section>`)
        .join(""),
    "72rem"
  ),
});

pages.push({
  path: "/categories",
  title: "Calculator Categories — CalcyTub",
  description: "Explore CalcyTub calculators by category — finance, math, physics, chemistry, health and more.",
  jsonLd: breadcrumb([{ name: "Home", path: "/" }, { name: "Categories", path: "/categories" }]),
  body: wrap(
    `<h1>Browse by Category</h1><p>Explore calculators by topic. Each category is designed to grow to hundreds of tools.</p><ul>` +
      CATEGORIES.map((c) => {
        const n = calcs.filter((x) => x.category === c.slug).length;
        return `<li>${link(`/${c.slug}`, c.name)} — ${esc(c.tagline)}${c.comingSoon ? " (Coming soon)" : ` (${n} calculators)`}</li>`;
      }).join("") +
      `</ul>`,
    "72rem"
  ),
});

pages.push({
  path: "/compare",
  title: "Compare Calculators — CalcyTub",
  description:
    "Run two scenarios side-by-side. Compare loans, investments and other calculations to see which scenario works best for you.",
  body: wrap(
    `<h1>Compare Calculators</h1><p>Run two scenarios side-by-side. Compare loans, investments and other calculations to see which scenario works best for you.</p>` +
      `<p>${link("/calculators", "Browse all calculators")}</p>`
  ),
});

pages.push({
  path: "/articles",
  title: "Articles — CalcyTub",
  description: "Guides and explainers to help you understand calculators.",
  body: wrap(`<h1>Articles</h1><p>Guides and explainers to help you get more from CalcyTub.</p><p>${link("/calculators", "Browse all calculators")}</p>`),
});

pages.push({
  path: "/about",
  title: "About CalcyTub",
  description: "Free online calculators, built to be fast, accurate and private.",
  body: wrap(
    `<h1>About CalcyTub</h1>` +
      `<p>CalcyTub is a free, ad-supported library of everyday calculators for finance, math, science, health and business. Our goal is to provide accurate results, clear formulas and a great mobile experience — without asking you to sign up.</p>` +
      `<p>Every calculation runs entirely in your browser. We never store the numbers you type. If you spot an error or want to suggest a new calculator, please ${link("/contact", "contact us")}.</p>`,
    "48rem"
  ),
});

pages.push({
  path: "/contact",
  title: "Contact CalcyTub",
  description: "Get in touch with the CalcyTub team.",
  body: wrap(
    `<h1>Contact</h1><p>Have a suggestion, correction or partnership request? Send us an email — we read every message.</p>` +
      `<p>Please don't include sensitive personal, medical or financial information in your message.</p>`,
    "42rem"
  ),
});

for (const cat of CATEGORIES) {
  const list = calcs.filter((c) => c.category === cat.slug);
  pages.push({
    path: `/${cat.slug}`,
    title: `${cat.name} Calculators — CalcyTub`,
    description: `Free ${cat.name.toLowerCase()} calculators — ${cat.tagline}`,
    jsonLd: breadcrumb([{ name: "Home", path: "/" }, { name: "Categories", path: "/categories" }, { name: cat.name, path: `/${cat.slug}` }]),
    body: wrap(
      `<nav aria-label="Breadcrumb">${link("/", "Home")} › ${link("/categories", "Categories")} › <span>${esc(cat.name)}</span></nav>` +
        `<h1>${esc(cat.name)} Calculators</h1><p>${esc(cat.tagline)}</p>` +
        (list.length ? calcList(list) : `<p>No calculators in this category yet — we're actively adding new tools.</p>`),
      "72rem"
    ),
  });
}

for (const calc of calcs) {
  const cat = catBySlug[calc.category];
  const crumbs = [
    { name: "Home", path: "/" },
    { name: "Categories", path: "/categories" },
    ...(cat ? [{ name: cat.name, path: `/${calc.category}` }] : []),
    { name: calc.name, path: `/${calc.slug}` },
  ];
  const related = (calc.related || []).map((s) => calcBySlug[s]).filter(Boolean);
  pages.push({
    path: `/${calc.slug}`,
    title: calc.seoTitle || `${calc.name} — CalcyTub`,
    description: calc.metaDescription,
    keywords: calc.keywords,
    jsonLd: [
      {
        "@context": "https://schema.org",
        "@type": "WebApplication",
        name: calc.name,
        applicationCategory: "UtilitiesApplication",
        description: calc.metaDescription,
        offers: { "@type": "Offer", price: "0", priceCurrency: "USD" },
        operatingSystem: "Any",
      },
      breadcrumb(crumbs),
      faqLd(calc.faq),
    ],
    body: wrap(
      `<article>` +
        `<nav aria-label="Breadcrumb">${link("/", "Home")} › ${link("/categories", "Categories")} › ` +
        (cat ? `${link(`/${cat.slug}`, cat.name)} › ` : "") +
        `<span>${esc(calc.name)}</span></nav>` +
        `<header><h1>${esc(calc.name)}</h1><p>${esc(calc.shortDescription)}</p></header>` +
        `<section>` +
        (calc.formula ? `<h2>Formula</h2><p>${esc(calc.formula)}</p>` : "") +
        (calc.howItWorks ? `<h2>How It Works</h2><p>${esc(calc.howItWorks)}</p>` : "") +
        (calc.workedExample ? `<h2>Worked Example</h2><p>${esc(calc.workedExample)}</p>` : "") +
        (calc.assumptions?.length ? `<h2>Assumptions</h2><ul>${calc.assumptions.map((a) => `<li>${esc(a)}</li>`).join("")}</ul>` : "") +
        (calc.faq?.length ? `<h2>FAQ</h2>${calc.faq.map((f) => `<h3>${esc(f.q)}</h3><p>${esc(f.a)}</p>`).join("")}` : "") +
        (related.length ? `<h2>Related Calculators</h2>${calcList(related)}` : "") +
        (calc.disclaimer && DISCLAIMERS[calc.disclaimer] ? `<aside><strong>Disclaimer: </strong>${esc(DISCLAIMERS[calc.disclaimer])}</aside>` : "") +
        `</section></article>`
    ),
  });
}

for (const [slug, pg] of Object.entries(legal)) {
  pages.push({
    path: `/legal/${slug}`,
    title: `${pg.title} — CalcyTub`,
    description: pg.body.slice(0, 150),
    body: wrap(`<article><h1>${esc(pg.title)}</h1>${pg.body.split("\n\n").map((t) => `<p>${esc(t)}</p>`).join("")}</article>`, "48rem"),
  });
}

// ------------------------------------------------------------------- render
const templatePath = path.join(BUILD, "index.html");
if (!fs.existsSync(templatePath)) die(`${templatePath} not found. Run "craco build" first.`);
const template = fs.readFileSync(templatePath, "utf8");
if (template.includes(MARKER)) {
  console.log("Static pages already generated for this build — nothing to do.");
  process.exit(0);
}
if (!/<\/head>/i.test(template)) die("build/index.html has no </head>");
const rootRe = /<div id="root">\s*<\/div>/;
if (!rootRe.test(template)) die('build/index.html has no empty <div id="root"></div>');

const seen = new Set();
for (const pg of pages) {
  if (seen.has(pg.path)) die(`duplicate URL path ${pg.path}`);
  seen.add(pg.path);
}

const outFile = (p) =>
  p === "/" ? templatePath : path.join(BUILD, ...p.split("/").filter(Boolean)) + ".html";

const rendered = pages.map((pg) => ({
  pg,
  file: outFile(pg.path),
  html: template
    .replace(/<title>[\s\S]*?<\/title>/i, "")
    .replace(/<meta\s+name=["']description["'][^>]*>/i, "")
    .replace(/<\/head>/i, () => `${headTags(pg)}</head>`)
    .replace(rootRe, () => `<div id="root">${pg.body}</div>`),
}));

for (const { pg, file } of rendered) {
  if (pg.path !== "/" && fs.existsSync(file.slice(0, -5)) && fs.statSync(file.slice(0, -5)).isDirectory()) {
    die(`a folder named ${file.slice(0, -5)} already exists; ${pg.path} would clash with it`);
  }
}

for (const { file, html } of rendered) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, html);
}

// ------------------------------------------------------------- self-check
let bad = 0;
for (const { pg, file } of rendered) {
  const html = fs.readFileSync(file, "utf8");
  const ok =
    (html.match(/<title>/g) || []).length === 1 &&
    (html.match(/rel="canonical"/g) || []).length === 1 &&
    html.includes(`href="${SITE}${pg.path}"`) &&
    (html.match(/<h1>/g) || []).length === 1;
  if (!ok) {
    bad++;
    console.error(`  ✖ check failed: ${pg.path}`);
  }
}
if (bad) die(`${bad} generated page(s) failed the self-check`);

fs.rmSync(tmp, { recursive: true, force: true });
console.log(`✓ Generated ${rendered.length} static pages in ${BUILD}`);
console.log(`  ${calcs.length} calculators, ${CATEGORIES.length} categories, ${Object.keys(legal).length} legal, 7 other`);
console.log(`  SITE_URL = ${SITE}`);
