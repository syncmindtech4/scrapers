/**
 * scrapers/careerpoint_ke.js
 * CareerPoint Kenya — pure WordPress REST API (no browser).
 *
 * IMPORTANT: the site's `job` CPT is stale (last post 2025-10-27, listicles only).
 * Live vacancies are regular `posts`, filtered by job categories.
 */
const { buildJobObject, normalizeCountry } = require("../_utils");
const { matchSector } = require("./generic_engine");

const API = "https://www.careerpointkenya.co.ke/wp-json/wp/v2";
const MAX_AGE_DAYS = 60;
const PER_PAGE = 100;
const MAX_PAGES = 5;
const MAX_DESC = 1500;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const clean = (s) => (s || "").replace(/\s+/g, " ").trim();

function stripHtml(html) {
  return (html || "")
    .replace(/<[^>]*>?/gm, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#8217;|&rsquo;/g, "'")
    .replace(/&#8211;|&ndash;/g, "-")
    .replace(/\s+/g, " ")
    .trim();
}

/* ---------- category gate (self-maintaining) ---------- */
const BAD_CAT = new Set([
  "career-advice-in-kenya",
  "short-courses",
  "seo",
  "career-events-in-kenya",
  "cv-articles",
  "cv-advice",
  "cv-examples",
  "interview",
  "other-posts",
  "business-in-kenya",
  "personal-finance-advice-kenya",
  "life-success",
  "cover-letters-in-kenya",
  "trending-jobs-today",
]);
const JOB_CAT_RE =
  /(jobs?-in-kenya|jobs-in-nairobi|internships-in-kenya|other-professions)$/i;

async function loadCategories() {
  const map = new Map(); // id -> name
  const jobIds = new Set();
  for (let page = 1; page <= 3; page++) {
    const res = await fetch(
      `${API}/categories?per_page=100&page=${page}&_fields=id,name,slug`,
    );
    if (!res.ok) break;
    const rows = await res.json();
    if (!Array.isArray(rows) || !rows.length) break;
    for (const c of rows) {
      map.set(c.id, c.name);
      if (!BAD_CAT.has(c.slug) && JOB_CAT_RE.test(c.slug)) jobIds.add(c.id);
    }
    if (rows.length < 100) break;
    await sleep(300);
  }
  console.error(
    `[careerpoint] ${jobIds.size} job categories / ${map.size} total`,
  );
  return { map, jobIds };
}

/* ---------- title / employer ---------- */
const LISTICLE_RE =
  /^(top|hot|trending|latest|best|new)\b|\b(you shouldn'?t miss|apply now|in-demand|vacancies in kenya|jobs in kenya)\b|\b(advice|tips|guide|sample|template|how to|questions|answers)\b/i;

function splitTitle(raw) {
  const t = clean(raw);
  const m = t.match(/^(.*?)\s+(?:NGO\s+)?Jobs?\s+(.+)$/i);
  if (m) return { title: clean(m[1]), employer: clean(m[2]) };
  return { title: t, employer: "" };
}

const CITIES = [
  "Nairobi",
  "Mombasa",
  "Kisumu",
  "Nakuru",
  "Eldoret",
  "Thika",
  "Nyeri",
  "Kiambu",
  "Machakos",
  "Kajiado",
  "Kericho",
  "Meru",
  "Kakamega",
  "Kisii",
  "Bungoma",
  "Busia",
  "Garissa",
  "Malindi",
  "Kitale",
  "Embu",
  "Nanyuki",
  "Naivasha",
  "Athi River",
  "Ruiru",
  "Karen",
  "Westlands",
  "Industrial Area",
];

function canonCity(text) {
  const t = (text || "").toLowerCase();
  return CITIES.find((c) => t.includes(c.toLowerCase())) || null;
}

function validEmployer(e) {
  const r = clean(e)
    .replace(/\((?:internal|external|advert|re-?advertised)[^)]*\)/gi, "")
    .trim();
  if (!r || r.length < 2 || r.length > 70) return "";
  if (/\.\s/.test(r)) return "";
  if (/^[a-z]/.test(r)) return "";
  if ((r.match(/\(/g) || []).length !== (r.match(/\)/g) || []).length)
    return "";
  if (/\b(and|of|for|the|in|with|to)$/i.test(r)) return "";
  if (/^(kenya|nairobi|mombasa|jobs?|various|confidential)$/i.test(r))
    return "";
  if (
    /\b(is|are|seeking|looking|requires|shall|will)\b/i.test(r) &&
    !/\b(Ltd|Limited|Group|Bank|Company|Services|Solutions|Holdings|International|Organisation|Organization|Council|Commission|Authority|Agency|Institute|Hospital|School|University|Ministry|Foundation|Trust|Fund|PLC|Inc|Sacco|Cooperative)\b/i.test(
      r,
    )
  )
    return "";
  return r;
}

const GOOD_TYPE =
  /^(full[- ]?time|part[- ]?time|contract|internship|consultancy|temporary|permanent|volunteer|freelance)$/i;

/* ---------- fetch ---------- */
async function fetchPosts(jobIds, catMap) {
  const after = new Date(Date.now() - MAX_AGE_DAYS * 86400000).toISOString();
  const out = [];
  for (let page = 1; page <= MAX_PAGES; page++) {
    const url = `${API}/posts?per_page=${PER_PAGE}&page=${page}&orderby=date&order=desc&after=${after}&_fields=id,date,link,title,content,categories`;
    const res = await fetch(url);
    if (!res.ok) {
      console.error(`[careerpoint] posts page ${page} -> HTTP ${res.status}`);
      break;
    }
    const rows = await res.json();
    if (!Array.isArray(rows) || !rows.length) break;

    let kept = 0;
    for (const p of rows) {
      const cats = Array.isArray(p.categories) ? p.categories : [];
      if (!cats.some((id) => jobIds.has(id))) continue; // job-category gate
      const rawTitle = stripHtml(p.title && p.title.rendered);
      if (!rawTitle || rawTitle.length < 8) continue;
      if (LISTICLE_RE.test(rawTitle)) continue; // advice / aggregate posts
      out.push({
        rawTitle,
        url: (p.link || "").split("?")[0],
        date: p.date,
        body: stripHtml(p.content && p.content.rendered),
        catNames: cats
          .map((id) => catMap.get(id))
          .filter(Boolean)
          .join(", "),
      });
      kept++;
    }
    console.error(
      `[careerpoint] page ${page}: ${rows.length} posts, ${kept} jobs kept`,
    );
    if (rows.length < PER_PAGE) break;
    await sleep(400);
  }
  return out;
}

/* ---------- map ---------- */
function toJob(p) {
  const { title, employer: empFromTitle } = splitTitle(p.rawTitle);
  const body = p.body || "";
  const slug = (p.url || "").split("/").filter(Boolean).pop() || "";

  // country from title + slug only (body would false-positive on multi-country text)
  const country = normalizeCountry(`${p.rawTitle} ${slug}`, "Kenya");

  let employer = validEmployer(empFromTitle);
  if (!employer) {
    const m = body.match(
      /([A-Z][A-Za-z0-9&.,'()\- ]{3,60}?)\s+(?:is\s+(?:seeking|hiring|recruiting|looking)|invites|seeks|wishes)/,
    );
    employer = validEmployer(m && m[1]) || "Not Specified";
  }

  const location = canonCity(`${p.rawTitle} ${body}`) || country;
  const sector = matchSector(`${title} ${p.catNames}`, body);
  const tm = body.match(
    /\b(full[- ]?time|part[- ]?time|contract|internship|consultancy|temporary|permanent|volunteer|freelance)\b/i,
  );
  const type = tm && GOOD_TYPE.test(tm[1]) ? tm[1] : "Not Specified";
  const posted = Date.parse(p.date || "");

  return Object.assign(
    buildJobObject({
      title,
      url_link: p.url,
      employer,
      description: body.slice(0, MAX_DESC) || "Not Specified",
      location,
      industry_sector: sector,
      type,
      amount: "Not Disclosed",
      time_added: isNaN(posted)
        ? new Date().toISOString()
        : new Date(posted).toISOString(),
    }),
    { country },
  );
}

async function scrape() {
  try {
    const { map, jobIds } = await loadCategories();
    if (!jobIds.size) {
      console.error("[careerpoint] no job categories resolved — aborting");
      return [];
    }
    const posts = await fetchPosts(jobIds, map);
    const seen = new Set();
    const jobs = [];
    for (const p of posts) {
      if (!p.url || seen.has(p.url)) continue;
      seen.add(p.url);
      jobs.push(toJob(p));
    }
    console.error(`[careerpoint] total unique jobs: ${jobs.length}`);
    return jobs;
  } catch (e) {
    console.error("[careerpoint] scrape failed:", e.message);
    return [];
  }
}

module.exports = { scrape };

if (require.main === module) {
  scrape().then((d) => {
    console.log(JSON.stringify(d.slice(0, 3), null, 2));
    console.log(`\n✅ Total jobs scraped: ${d.length}`);
  });
}
