/**
 * reliefweb_multicountry.js (v7 — pure API, 7 countries)
 * Replaces browser scraping with ReliefWeb's public JSON API.
 * Fast (~7 HTTP requests), no Playwright, no pagination bugs.
 */
const { buildJobObject, normalizeCountry } = require("../_utils");
const { matchSector } = require("./generic_engine");

const API = "https://api.reliefweb.int/v1/jobs";
const APPNAME = "jobsphere";
const LIMIT = 100;
const MAX_AGE_DAYS = 90;

const COUNTRIES = {
  Uganda: "uga",
  Kenya: "ken",
  Tanzania: "tza",
  Rwanda: "rwa",
  "South Sudan": "ssd",
  Ethiopia: "eth",
  Ghana: "gha",
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function stripHtml(html) {
  return (html || "")
    .replace(/<[^>]*>?/gm, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, " ")
    .trim();
}

async function fetchCountry(iso3) {
  const params = new URLSearchParams({
    appname: APPNAME,
    profile: "full",
    limit: String(LIMIT),
    "filter[field]": "country.iso3",
    "filter[value]": iso3,
    "sort[]": "date.created:desc",
  });
  const res = await fetch(`${API}?${params.toString()}`);
  if (!res.ok) throw new Error(`ReliefWeb API ${res.status}`);
  const json = await res.json();
  return json.data || [];
}

function toJob(rec, country) {
  const f = rec.fields || {};
  const title = (f.title || "").trim();
  if (!title) return null;

  const body = stripHtml(f.body || "");
  const employer =
    (Array.isArray(f.source) && f.source[0] && f.source[0].name) ||
    "Not Specified";
  const cats = (f.career_categories || []).map((c) => c.name || c).join(", ");

  let sector = matchSector(`${title} ${cats}`, body);
  if (sector === "Not Specified") sector = "NGO & Development";

  const typeRaw = f.type || f.job_type || [];
  const type = Array.isArray(typeRaw)
    ? typeRaw.map((t) => t.name || t).join(", ") || "Not Specified"
    : typeof typeRaw === "string"
      ? typeRaw
      : "Not Specified";

  const created = f.date && f.date.created ? f.date.created : null;
  if (created) {
    const age = (Date.now() - Date.parse(created)) / 86400000;
    if (age > MAX_AGE_DAYS) return null; // skip stale/closed listings
  }

  const base = buildJobObject({
    title,
    url_link: f.url || `https://reliefweb.int/job/${rec.id}`,
    employer,
    description: body.slice(0, 1500) || "Not Specified",
    location: country,
    industry_sector: sector,
    type,
    amount: "Not Disclosed",
    time_added: created || new Date().toISOString(),
  });

  return Object.assign(base, {
    country: normalizeCountry(
      (Array.isArray(f.country) && f.country[0] && f.country[0].name) ||
        country,
      country,
    ),
  });
}

async function scrape() {
  const all = [];
  const seen = new Set();

  for (const [country, iso3] of Object.entries(COUNTRIES)) {
    try {
      const recs = await fetchCountry(iso3);
      let added = 0;
      for (const rec of recs) {
        const job = toJob(rec, country);
        if (!job) continue;
        if (seen.has(job.url_link)) continue; // multi-country jobs appear twice
        seen.add(job.url_link);
        all.push(job);
        added++;
      }
      console.error(`[reliefweb:${country}] ${added} jobs`);
      if (process.env.DEBUG_RW && recs[0]) {
        console.log(
          "[DEBUG_RW] sample fields:",
          Object.keys(recs[0].fields || {}),
        );
      }
    } catch (e) {
      console.error(`[reliefweb:${country}] failed:`, e.message);
    }
    await sleep(500); // be polite to the public API
  }

  console.error(`[reliefweb] total unique jobs: ${all.length}`);
  return all;
}

module.exports = { scrape };

if (require.main === module) {
  scrape().then((data) => {
    console.log(JSON.stringify(data.slice(0, 3), null, 2));
    console.log(`\nTotal jobs scraped: ${data.length}`);
  });
}
