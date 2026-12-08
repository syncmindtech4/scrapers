/**
 * scrapers/jobnetafrica.js
 * JobnetAfrica — senior/executive roles across Africa.
 * WordPress + Ezekia assignment list: no public REST API, cookie/JS pagination
 * => Playwright with consent dismissal + "More jobs" click-through.
 */
const {
  launchBrowser,
  blockHeavyResources,
  buildJobObject,
  normalizeCountry,
} = require("../_utils");
const { matchSector } = require("./generic_engine");

const LIST_URL = "https://jobnetafrica.com/jobs/";
const TARGET = [
  "Uganda",
  "Kenya",
  "Tanzania",
  "Rwanda",
  "South Sudan",
  "Ethiopia",
  "Ghana",
];
const MAX_CLICKS = 6;
const DETAIL_CONCURRENCY = 3;
const MAX_DESC = 1500;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const SECTOR_MAP = {
  pharmacy: "Healthcare",
  "international development": "NGO & Development",
  "logistics & transport": "Logistics & Transport",
  "ports & logistics": "Logistics & Transport",
  "financial services": "Banking & Finance",
  "recruitment & hr": "Human Resources & Admin",
  tourism: "Hospitality & Tourism",
  "agricultural supply chain": "Agriculture",
  "renewable energy": "Engineering & Construction",
  construction: "Engineering & Construction",
};

async function dismissConsent(page) {
  await page
    .evaluate(() => {
      const b = document.querySelector(
        '.cky-btn-accept, button[data-cky-tag="accept-button"], button[aria-label="Accept All"]',
      );
      if (b) b.click();
    })
    .catch(() => {});
}

async function readCards(page) {
  return page.evaluate(() => {
    const out = [];
    const seen = new Set();

    // Find the SMALLEST elements that contain a "Country:" label = the job cards
    const all = Array.from(
      document.querySelectorAll("div, article, li, section"),
    );
    const blocks = all.filter((el) => {
      const t = el.innerText || "";
      if (!/Country:/i.test(t)) return false;
      if (t.length > 700) return false; // too big = wrapper, not card
      if (el.querySelectorAll("div, article, li").length > 12) return false;
      return true;
    });

    for (const el of blocks) {
      const text = (el.innerText || "").trim();
      // link may live inside the card, or one/two levels up
      let a = el.querySelector("a[href]");
      let p = el.parentElement;
      for (let i = 0; i < 3 && !a && p; i++) {
        a = p.querySelector("a[href]");
        p = p.parentElement;
      }
      const href = a ? a.href : "";
      const key = href || text.slice(0, 80);
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ text, href });
    }
    return out;
  });
}

function parseCard(text, href) {
  const grab = (label) => {
    const m = text.match(new RegExp(label + ":\\s*([^\\n]+)", "i"));
    return m ? m[1].trim() : "";
  };
  const lines = text
    .split("\n")
    .map((s) => s.trim())
    .filter(Boolean);
  return {
    title: lines[0] || "",
    href,
    country: grab("Country"),
    sector: grab("Sector"),
    role: grab("Job Role"),
  };
}

async function clickMore(page) {
  return page.evaluate(() => {
    const el = Array.from(document.querySelectorAll("a, button")).find((x) =>
      /^more jobs$/i.test((x.textContent || "").trim()),
    );
    if (!el) return false;
    el.click();
    return true;
  });
}

async function scrapeDetail(context, url) {
  const page = await context.newPage();
  try {
    await blockHeavyResources(page);
    await page.goto(url, { waitUntil: "domcontentloaded", timeout: 30000 });
    await sleep(1500);
    await dismissConsent(page);
    return await page.evaluate((MAX_DESC) => {
      const clean = (s) => (s || "").replace(/\s+/g, " ").trim();
      const main =
        document.querySelector(
          "main, article, .entry-content, .fl-post-content",
        ) || document.body;
      const text = main.innerText || "";
      const grab = (re) => {
        const m = text.match(re);
        return m ? clean(m[1]) : "";
      };
      return {
        employer: grab(
          /(?:Company|Client|Employer|Organisation|Organization)\s*[:\n]\s*([^\n]{3,80})/i,
        ),
        country: grab(/Country\s*[:\n]\s*([^\n]{3,40})/i),
        sector: grab(/Sector\s*[:\n]\s*([^\n]{3,40})/i),
        type: grab(
          /(?:Contract|Employment Type|Job Type)\s*[:\n]\s*([^\n]{3,40})/i,
        ),
        salary: grab(
          /(?:Salary|Remuneration|Package)\s*[:\n]\s*([^\n]{3,80})/i,
        ),
        posted: grab(
          /(?:Posted|Published|Date posted)\s*[:\n]\s*([^\n]{3,40})/i,
        ),
        description: clean(text).slice(0, MAX_DESC * 2),
      };
    }, MAX_DESC);
  } catch (e) {
    return null;
  } finally {
    await page.close();
  }
}

async function scrape() {
  const { browser, context } = await launchBrowser();
  const cards = [];
  const seen = new Set();

  try {
    const page = await context.newPage();
    await blockHeavyResources(page);
    await page.goto(LIST_URL, {
      waitUntil: "domcontentloaded",
      timeout: 45000,
    });
    await sleep(2000);
    await dismissConsent(page);
    await page
      .waitForFunction(() => /Country:/i.test(document.body.innerText || ""), {
        timeout: 20000,
      })
      .catch(() => {});
    await page
      .evaluate(() => window.scrollTo(0, document.body.scrollHeight))
      .catch(() => {});
    await sleep(2000);

    for (let click = 0; click <= MAX_CLICKS; click++) {
      const raw = await readCards(page);
      let added = 0;
      for (const r of raw) {
        if (seen.has(r.href)) continue;
        seen.add(r.href);
        cards.push(parseCard(r.text, r.href));
        added++;
      }
      console.error(
        `[jobnetafrica] pass ${click}: ${raw.length} cards, ${added} new (total ${cards.length})`,
      );
      if (click === MAX_CLICKS) break;
      const before = seen.size;
      const clicked = await clickMore(page);
      if (!clicked) break;
      await sleep(2500);
      const after = await readCards(page);
      for (const r of after)
        if (!seen.has(r.href)) {
          seen.add(r.href);
          cards.push(parseCard(r.text, r.href));
        }
      if (seen.size === before) break; // no new jobs => last page
    }
    await page.close();

    // Keep only our target countries (site also lists DRC, Zambia, SA, etc.)
    const targeted = cards.filter((c) =>
      TARGET.includes(normalizeCountry(c.country, "")),
    );
    console.error(
      `[jobnetafrica] ${targeted.length}/${cards.length} jobs in target countries`,
    );
    if (!targeted.length) return [];

    const details = new Array(targeted.length).fill(null);
    let idx = 0;
    async function worker() {
      while (idx < targeted.length) {
        const i = idx++;
        details[i] = await scrapeDetail(context, targeted[i].href);
        await sleep(500);
      }
    }
    await Promise.all(Array.from({ length: DETAIL_CONCURRENCY }, worker));

    return targeted.map((c, i) => {
      const d = details[i] || {};
      const country = normalizeCountry(d.country || c.country, "");
      const desc = (d.description || "").slice(0, MAX_DESC);
      let sector = matchSector(
        `${c.title} ${c.sector || d.sector || ""}`,
        desc,
      );
      if (sector === "Not Specified") {
        sector =
          SECTOR_MAP[(c.sector || d.sector || "").toLowerCase()] ||
          c.sector ||
          "Not Specified";
      }
      const typeRaw = d.type || "";
      const type =
        /(full[- ]?time|part[- ]?time|contract|permanent|fixed[- ]?term|temporary)/i.test(
          typeRaw,
        )
          ? typeRaw
          : "Not Specified";
      let time_added = new Date().toISOString();
      if (d.posted) {
        const p = new Date(d.posted);
        if (!isNaN(p.getTime())) time_added = p.toISOString();
      }
      return Object.assign(
        buildJobObject({
          title: c.title,
          url_link: c.href,
          employer: d.employer || "Not Specified",
          description: desc || "Not Specified",
          location: country,
          industry_sector: sector,
          type,
          amount: d.salary || "Not Disclosed",
          time_added,
        }),
        { country },
      );
    });
  } catch (err) {
    console.error("[jobnetafrica] scrape failed:", err.message);
    return [];
  } finally {
    await browser.close();
  }
}

module.exports = { scrape };

if (require.main === module) {
  scrape().then((data) => {
    console.log(JSON.stringify(data.slice(0, 3), null, 2));
    console.log(`\nTotal jobs scraped: ${data.length}`);
  });
}
