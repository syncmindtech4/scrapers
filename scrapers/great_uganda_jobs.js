/**
 * 6_greatugandajobs.js (v4 — dedupe /nav-*, hygiene, country tag)
 * Great Uganda Jobs — https://www.greatugandajobs.com/jobs/
 */
const {
  launchBrowser,
  blockHeavyResources,
  buildJobObject,
} = require("../_utils");
const { matchSector } = require("./generic_engine");

const LIST_URL = "https://www.greatugandajobs.com/jobs/";
const DETAIL_CONCURRENCY = 3;
const DETAIL_DELAY_MS = 600;
const MAX_DESC = 1200;
const MAX_PAGES = 20;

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
  "Soroti",
  "Kabale",
  "Kasese",
  "Moroto",
  "Mpigi",
  "Busia",
  "Tororo",
  "Iganga",
  "Mityana",
  "Luwero",
  "Masindi",
  "Buliisa",
  "Kiruhura",
  "Mitooma",
  "Amuria",
  "Kyotera",
  "Buikwe",
  "Namanve",
  "Kapeeka",
  "Kotido",
  "Nebbi",
  "Pallisa",
  "Kumi",
];
const GOOD_TYPE =
  /^(full[- ]?time|part[- ]?time|contract|internship|temporary|freelance|volunteer|permanent)$/i;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const clean = (s) => (s || "").replace(/\s+/g, " ").trim();
const canonicalUrl = (u) =>
  (u || "")
    .split("?")[0]
    .replace(/\/nav-\d+\/?$/i, "")
    .replace(/\/+$/, "");

function canonCity(text) {
  const t = (text || "").toLowerCase();
  return CITIES.find((c) => t.includes(c.toLowerCase())) || null;
}
function splitTitleEmployer(raw) {
  const t = clean(raw);
  const m = t.match(/^(.*?)\s+(?:job|tender|vacancy)\s+at\s+(.+)$/i);
  return m
    ? { title: m[1].trim(), employer: m[2].trim() }
    : { title: t, employer: "" };
}
function validEmployer(e) {
  const r = clean(e);
  if (!r || r.length < 3 || r.length > 70) return "";
  if (/\.\s/.test(r)) return "";
  if (/^(the|a|an|we|our|this|not specified)$/i.test(r)) return "";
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
    return await page.evaluate(
      ({ MAX_DESC }) => {
        const clean = (s) => (s || "").replace(/\s+/g, " ").trim();
        const h1 = document.querySelector("h1");
        const title = h1 ? clean(h1.textContent) : "";
        let text = document.body.innerText;
        text = text.replace(
          /LOG IN POST A JOB ADD CV ALERTS.*?Jobs by Categories L/gis,
          " ",
        );
        text = text.replace(
          /Home Jobseeker Back Add your CV.*?Whatsapp Group \(Join\)/gis,
          " ",
        );
        text = text.replace(/Via FB Page.*?Telegram Group \(Join\)/gis, " ");
        text = text.replace(
          /Employer Back Employer Control Panel.*?Posting Price/gis,
          " ",
        );
        text = text.replace(
          /does not and shall not discriminate.*?welcoming environment[^.]*\./gis,
          " ",
        );
        const dateMatch = text.match(
          /Date Posted:\s*(?:[A-Za-z]+,?\s*)?([A-Za-z]+\s+\d{1,2},?\s+\d{4})/i,
        );
        const lines = text
          .split("\n")
          .map((l) => l.trim())
          .filter((l) => l.length > 30);
        const valid = lines.filter((line) => {
          const lower = line.toLowerCase();
          return ![
            "whatsapp group",
            "join it",
            "follow it",
            "subscribe",
            "post a job",
            "upload job",
            "search cvs",
            "tenders in uganda",
            "weekly jobs",
            "related jobs",
            "jobs by categories",
            "24x7 live support",
          ].some((k) => lower.includes(k));
        });
        let description = valid.join(" ");
        const cut = description.search(
          /how to apply|application procedure|submit your application|send your cv|interested candidates|share this job|leave a reply|copyright|duty station/i,
        );
        if (cut > 50) description = description.substring(0, cut);
        return {
          title,
          datePosted: dateMatch ? dateMatch[1] : "",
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

async function scrape() {
  const { browser, context } = await launchBrowser();
  const listPage = await context.newPage();
  await blockHeavyResources(listPage);
  const allCards = [];
  const seenUrls = new Set();

  try {
    await listPage.goto(LIST_URL, {
      waitUntil: "domcontentloaded",
      timeout: 30000,
    });
    let currentPage = 1;
    while (currentPage <= MAX_PAGES) {
      console.error(`[greatugandajobs] scraping list page ${currentPage}...`);
      await listPage
        .waitForSelector(
          'a[href*="/jobs/job-detail/"], a[href*="/job-detail/"]',
          { timeout: 15000 },
        )
        .catch(() => {});
      const { jobs, nextPageUrl } = await listPage.evaluate(() => {
        const jobs = [];
        const seen = new Set();
        let links = Array.from(
          document.querySelectorAll(
            'a[href*="/jobs/job-detail/"], a[href*="/job-detail/"]',
          ),
        );
        if (!links.length)
          links = Array.from(document.querySelectorAll("a")).filter((a) =>
            /job at|tender at|vacancy at/i.test(a.textContent),
          );
        for (const link of links) {
          const url = (link.href || "")
            .split("?")[0]
            .replace(/\/nav-\d+\/?$/i, "")
            .replace(/\/+$/, "");
          if (!url || seen.has(url) || /\/jobs\/?$/.test(url)) continue;
          seen.add(url);
          const card =
            link.closest("div, li, tr, article, .job-item") ||
            link.parentElement;
          const text = card ? card.innerText || "" : "";
          const locEl = card && card.querySelector(".location, .job-location");
          const secEl =
            card && card.querySelector(".sector, .industry, .category");
          const typeEl =
            card && card.querySelector(".job-type, .employment-type");
          const timeEl = card && card.querySelector("time");
          jobs.push({
            rawTitle: link.textContent.trim(),
            url,
            location: locEl ? locEl.textContent.trim() : "",
            sector: secEl ? secEl.textContent.trim() : "",
            type: typeEl ? typeEl.textContent.trim() : "",
            time: timeEl
              ? timeEl.getAttribute("datetime") || timeEl.textContent.trim()
              : "",
            cardText: text.slice(0, 400),
          });
        }
        let nextLink = document.querySelector(
          'a[rel="next"], .pagination .next a, .nav-next a, a.next, li.next a',
        );
        if (!nextLink)
          nextLink = Array.from(document.querySelectorAll("a")).find((a) => {
            const t = a.textContent.trim().toLowerCase();
            const h = a.getAttribute("href") || "";
            return (
              t === "next" ||
              t === "›" ||
              t === "»" ||
              t.includes("next page") ||
              (h.includes("page=") && t.length < 15)
            );
          });
        const nextPageUrl =
          nextLink &&
          nextLink.href &&
          !nextLink.href.includes("#") &&
          nextLink.href !== window.location.href
            ? nextLink.href
            : "";
        return { jobs, nextPageUrl };
      });

      let newCount = 0;
      for (const j of jobs)
        if (!seenUrls.has(j.url)) {
          seenUrls.add(j.url);
          allCards.push(j);
          newCount++;
        }
      console.error(
        `[greatugandajobs] page ${currentPage}: ${jobs.length} jobs, ${newCount} new. Total: ${allCards.length}`,
      );
      if (!newCount || !nextPageUrl) break;
      await listPage.goto(nextPageUrl, {
        waitUntil: "domcontentloaded",
        timeout: 30000,
      });
      await sleep(1500);
      currentPage++;
    }
    await listPage.close();
    console.error(
      `[greatugandajobs] ${allCards.length} unique jobs. Fetching details...`,
    );

    const details = new Array(allCards.length).fill(null);
    let next = 0;
    async function worker() {
      while (next < allCards.length) {
        const i = next++;
        details[i] = await scrapeDetail(context, allCards[i].url);
        await sleep(DETAIL_DELAY_MS);
      }
    }
    await Promise.all(Array.from({ length: DETAIL_CONCURRENCY }, worker));

    return allCards
      .map((j, i) => {
        const d = details[i] || {};
        const split = splitTitleEmployer(j.rawTitle || d.title || "");
        const title = clean(split.title || d.title || "");
        if (!title || title === "Not Specified") return null; // drop empty-title rows
        const employer = validEmployer(split.employer) || "Not Specified";
        const desc = d.description || "Not Specified";
        const location =
          canonCity(j.location + " " + j.cardText + " " + desc) || "Uganda";
        const sector = matchSector(`${title} ${j.sector || ""}`, desc);
        const type = GOOD_TYPE.test(clean(j.type))
          ? clean(j.type)
          : "Not Specified";
        return Object.assign(
          buildJobObject({
            title,
            location,
            industry_sector: sector,
            type,
            amount: "Not Disclosed",
            time_added: toIso(j.time || d.datePosted),
            description: desc,
            url_link: j.url,
            employer,
          }),
          { country: "Uganda" },
        );
      })
      .filter(Boolean);
  } catch (err) {
    console.error("[greatugandajobs] scrape failed:", err.message);
    return [];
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
