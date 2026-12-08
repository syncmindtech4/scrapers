/**
 * 4_qsourcing_servtec.js (v6 — multi-country + hygiene + dedupe + employer recovery + age gate)
 * Q-Sourcing Servtec — UG / KE / TZ / RW / SS job boards
 *
 * v5: global URL dedupe in scrape() (fixes "ON CONFLICT DO UPDATE ... second time")
 * v6: (A) recover named client from "On behalf of our client X"
 *     (B) reject truncated employer fragments ("H3SE (Health", "Rules and Specifications (CR")
 *     (C) drop listings older than MAX_AGE_DAYS + strip recurring boilerplate from description
 */
const {
  launchBrowser,
  blockHeavyResources,
  buildJobObject,
  normalizeCountry,
} = require("../_utils");
const { matchSector } = require("./generic_engine");

const COUNTRIES = {
  Uganda: "https://qsourcing.com/jobs-in-uganda/",
  Kenya: "https://qsourcing.com/jobs-in-kenya/",
  Tanzania: "https://qsourcing.com/jobs-in-tanzania/",
  Rwanda: "https://qsourcing.com/jobs-in-rwanda/",
  "South Sudan": "https://qsourcing.com/jobs-in-south-sudan/",
};
const PREFIX_COUNTRY = {
  QSSU: "Uganda",
  QSSK: "Kenya",
  QSTL: "Tanzania",
  QSSR: "Rwanda",
  QSSS: "South Sudan",
};
const CITIES = [
  "Kampala",
  "Entebbe",
  "Wakiso",
  "Jinja",
  "Mbarara",
  "Gulu",
  "Arua",
  "Mbale",
  "Lira",
  "Hoima",
  "Fort Portal",
  "Mukono",
  "Masaka",
  "Namanve",
  "Kapeeka",
  "Nairobi",
  "Mombasa",
  "Kisumu",
  "Nakuru",
  "Eldoret",
  "Thika",
  "Dar es Salaam",
  "Dodoma",
  "Arusha",
  "Mwanza",
  "Mbeya",
  "Kigali",
  "Juba",
];
const GOOD_TYPE =
  /^(full[- ]?time|part[- ]?time|contract|internship|temporary|freelance|volunteer|permanent)$/i;
const DETAIL_CONCURRENCY = 3;
const DETAIL_DELAY_MS = 600;
const MAX_DESC = 1200;
const MAX_PAGES = 5;
const MAX_AGE_DAYS = 120; // v6 (C): skip listings older than this

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const clean = (s) => (s || "").replace(/\s+/g, " ").trim();
// one canonical form per job URL (no query string, no trailing slash)
const canonicalUrl = (u) => (u || "").split("?")[0].replace(/\/+$/, "");

function canonCity(text) {
  const t = (text || "").toLowerCase();
  return CITIES.find((c) => t.includes(c.toLowerCase())) || null;
}

function validEmployer(e) {
  const r = clean(e);
  if (!r || r.length < 3 || r.length > 70) return "";
  // v6 (B): reject truncated fragments and mid-sentence captures
  if ((r.match(/\(/g) || []).length !== (r.match(/\)/g) || []).length)
    return "";
  if (/^[a-z]/.test(r)) return "";
  if (/\b(and|of|for|the|in|with|to)$/i.test(r)) return "";
  if (/\.\s/.test(r)) return "";
  if (/^(the|a|an|we|our|this|not specified|our client)/i.test(r)) return "";
  if (
    /\b(is|are|seeking|looking|requires|shall|will)\b/i.test(r) &&
    !/\b(Ltd|Limited|Group|Bank|Company|Services|Solutions|Holdings|International|Organisation|Organization|Council|Commission|Authority|Agency|Institute|Hospital|School|University|Ministry|Foundation|Trust|Fund|PLC|Inc)\b/i.test(
      r,
    )
  )
    return "";
  return r;
}

function toIso(v) {
  const t = Date.parse(v || "");
  return isNaN(t) ? new Date().toISOString() : new Date(t).toISOString();
}

async function scrapeDetail(context, url) {
  const page = await context.newPage();
  try {
    await blockHeavyResources(page);
    await page.goto(url, { waitUntil: "domcontentloaded", timeout: 30000 });
    await page
      .waitForSelector(".job_description, .entry-content, main, article", {
        timeout: 10000,
      })
      .catch(() => {});
    return await page.evaluate(
      ({ MAX_DESC }) => {
        const clean = (s) => (s || "").replace(/\s+/g, " ").trim();
        const el = document.querySelector(
          ".job_description, .entry-content, main article, .job-details, .content",
        );
        const fullText = el
          ? clean(el.innerText)
          : clean(document.body.innerText);

        let employer = "";

        // v6 (A): named client — "On behalf of our client Total Energies, we are looking..."
        const behalf = fullText.match(
          /on behalf of our client[,\s]+([A-Z][A-Za-z0-9&.\-' ]{2,50}?)(?=\s*,|\s+we\b|\s+is\b|\s+in\b|\.)/i,
        );
        if (behalf) employer = behalf[1];

        if (!employer) {
          const client = fullText.match(
            /our client[,:\s]+([A-Z][A-Za-z0-9\s.\-&()]{2,60}?)(?:,\s*in the|\s+is\s+looking|\s+in\s+the|\s+is\s+a)/i,
          );
          if (client) employer = client[1];
        }
        if (!employer) {
          const c = fullText.match(
            /Company[:\s]+([A-Z][A-Za-z0-9\s.\-&()]{2,60})/,
          );
          if (c) employer = c[1];
        }
        if (!employer) {
          const p = fullText.match(
            /Job purpose\s+([A-Z][A-Za-z0-9\s.\-&()]{2,60}?)(?:\s+sells|\s+operates|\s+is\s+a|\s+is\s+an|\s+provides|\s+offers|\.)/i,
          );
          if (p) employer = p[1];
        }
        if (!employer) {
          const p = fullText.match(
            /(?:Client Profile|About the Company|About our client|Company Profile)[:\s]+([A-Z][A-Za-z0-9\s.\-&()]{2,60}?)(?:\.|\n)/i,
          );
          if (p) employer = p[1];
        }

        let sector = "";
        const s = fullText.match(
          /in the ([A-Za-z0-9\s\-()]{2,40}?)(?:\s+sector|\s+industry)/i,
        );
        if (s) sector = s[1];
        if (!sector) {
          const i = fullText.match(/Industry[:\s]+([A-Za-z0-9\s\-()]{2,40})/i);
          if (i) sector = i[1];
        }

        // v6 (C): strip recurring boilerplate AFTER employer extraction
        const description = fullText
          .replace(
            /Q[\s-]?Sourcing (?:Tanzania )?Limited[^.]*?South Sudan\.\s*/gi,
            "",
          )
          .replace(
            /^(?:Full Time|Part Time|Contract)?\s*[A-Za-z ,]*?Posted \d+ \w+ ago\s*/i,
            "",
          )
          .replace(/^Website\s+Q[\s-]?SOURCING[^\n]*?(?=About this job)/i, "");

        return {
          employerRaw: clean(employer),
          sectorRaw: clean(sector),
          description: clean(description).slice(0, MAX_DESC) || "Not Specified",
        };
      },
      { MAX_DESC },
    );
  } catch (e) {
    return null;
  } finally {
    await page.close();
  }
}

async function scrapeCountry(context, country, listUrl) {
  const listPage = await context.newPage();
  await blockHeavyResources(listPage);
  const cards = [];
  const seen = new Set();
  try {
    await listPage.goto(listUrl, {
      waitUntil: "domcontentloaded",
      timeout: 30000,
    });
    let page = 1;
    while (page <= MAX_PAGES) {
      await listPage
        .waitForSelector("li.job_listing", { timeout: 15000 })
        .catch(() => {});
      const { jobs, nextPageUrl } = await listPage.evaluate(() => {
        const jobs = Array.from(document.querySelectorAll("li.job_listing"))
          .map((card) => {
            const a = card.querySelector("a");
            const h3 = card.querySelector("h3");
            const get = (sel) => {
              const e = card.querySelector(sel);
              return e ? e.textContent.trim() : "";
            };
            const t = card.querySelector("time");
            return {
              title: h3 ? h3.textContent.trim() : "",
              company: get(".company"),
              location: get(".location"),
              type: get(".job-type"),
              datetime: t
                ? t.getAttribute("datetime") || t.textContent.trim()
                : "",
              url: a ? a.href.split("?")[0].replace(/\/+$/, "") : "",
            };
          })
          .filter((j) => j.url && j.title);
        let next = document.querySelector(
          '.pagination .next a, a.next, .job_listings_pagination .next a, a[rel="next"], .nav-next a',
        );
        if (!next)
          next = Array.from(document.querySelectorAll("a")).find((a) =>
            /next|»|›/i.test(a.textContent.trim()),
          );
        return { jobs, nextPageUrl: next && next.href ? next.href : "" };
      });
      let added = 0;
      for (const j of jobs)
        if (!seen.has(j.url)) {
          seen.add(j.url);
          cards.push(j);
          added++;
        }
      console.error(
        `[qsourcing:${country}] page ${page}: ${jobs.length} jobs, ${added} new`,
      );
      if (!added || !nextPageUrl) break;
      await listPage.goto(nextPageUrl, {
        waitUntil: "domcontentloaded",
        timeout: 30000,
      });
      await sleep(1500);
      page++;
    }
  } finally {
    await listPage.close();
  }

  console.error(
    `[qsourcing:${country}] ${cards.length} unique jobs. Fetching details...`,
  );
  const details = new Array(cards.length).fill(null);
  let next = 0;
  async function worker() {
    while (next < cards.length) {
      const i = next++;
      details[i] = await scrapeDetail(context, cards[i].url);
      await sleep(DETAIL_DELAY_MS);
    }
  }
  await Promise.all(Array.from({ length: DETAIL_CONCURRENCY }, worker));

  let stale = 0; // v6 (C)
  const mapped = cards
    .map((j, i) => {
      // v6 (C): drop dead listings before they reach the DB
      const posted = Date.parse(j.datetime || "");
      if (!isNaN(posted) && (Date.now() - posted) / 86400000 > MAX_AGE_DAYS) {
        stale++;
        return null;
      }

      const d = details[i] || {};
      const desc = d.description || "Not Specified";
      const employer =
        validEmployer(d.employerRaw) ||
        validEmployer(j.company) ||
        "Not Specified";
      const prefix = (j.title.match(/^([A-Z]{4})-/) || [])[1];
      const detected =
        PREFIX_COUNTRY[prefix] || normalizeCountry(j.location, "") || country;
      const location = canonCity(j.location + " " + desc) || detected;
      const sector = matchSector(`${j.title} ${d.sectorRaw || ""}`, desc);
      const type = GOOD_TYPE.test(clean(j.type))
        ? clean(j.type)
        : "Not Specified";
      return Object.assign(
        buildJobObject({
          title: clean(j.title),
          location,
          industry_sector: sector,
          type,
          amount: "Not Disclosed",
          time_added: toIso(j.datetime),
          description: desc,
          url_link: j.url,
          employer,
        }),
        { country: detected },
      );
    })
    .filter(Boolean);

  if (stale)
    console.error(
      `[qsourcing:${country}] dropped ${stale} listing(s) older than ${MAX_AGE_DAYS} days`,
    );
  return mapped;
}

async function scrape() {
  const { browser, context } = await launchBrowser();
  const all = [];
  const seenUrl = new Set(); // GLOBAL across all countries
  let dupes = 0;
  try {
    for (const [country, url] of Object.entries(COUNTRIES)) {
      try {
        const jobs = await scrapeCountry(context, country, url);
        let added = 0;
        for (const j of jobs) {
          const key = canonicalUrl(j.url_link);
          if (!key || seenUrl.has(key)) {
            dupes++;
            continue; // first country wins
          }
          seenUrl.add(key);
          all.push(j);
          added++;
        }
        console.error(
          `[qsourcing:${country}] +${added} unique (running total ${all.length})`,
        );
      } catch (e) {
        console.error(`[qsourcing:${country}] failed:`, e.message);
      }
    }
    console.error(
      `[qsourcing] TOTAL unique: ${all.length} (${dupes} cross-country duplicates dropped)`,
    );
    return all;
  } finally {
    await browser.close();
  }
}

module.exports = { scrape };
if (require.main === module) {
  scrape().then((d) => {
    console.log(JSON.stringify(d.slice(0, 2), null, 2));
    console.log(`\n✅ Total jobs scraped: ${d.length}`);
  });
}
