/**
 * scrapers/zoomtanzania.js (DOM edition)
 * zoomtanzania.net — API is WAF-blocked; scrape rendered cards + detail pages.
 */
const {
  launchBrowser,
  blockHeavyResources,
  buildJobObject,
} = require("../_utils");
const { matchSector } = require("./generic_engine");

const LIST = "https://www.zoomtanzania.net/jobs/";
const MAX_CLICKS = 8;
const MAX_DESC = 1500;
const DETAIL_CONCURRENCY = 3;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const clean = (s) => (s || "").replace(/\s+/g, " ").trim();

async function readCards(page) {
  return page.evaluate(() => {
    const out = [],
      seen = new Set();
    for (const a of document.querySelectorAll('a[href*="/jobs/"]')) {
      const href = a.href.split("?")[0];
      // detail URLs are /jobs/<category>/<slug>/  (2+ segments after /jobs/)
      if (!/\/jobs\/[^/]+\/[^/]+\/?$/.test(href)) continue;
      if (seen.has(href)) continue;
      const card =
        a.closest("article, li, div[class*='card'], div[class*='job']") ||
        a.parentElement;
      const text = (card?.innerText || "").trim();
      if (text.length < 20) continue;
      seen.add(href);
      out.push({ href, text: text.slice(0, 600) });
    }
    return out;
  });
}

function parseCard(text, href) {
  const lines = text
    .split("\n")
    .map((s) => s.trim())
    .filter(Boolean);
  const grab = (re) => {
    const m = text.match(re);
    return m ? m[1].trim() : "";
  };
  const days = grab(/(\d+)\s*days?\s*left to apply/i);
  let deadline = null;
  if (days)
    deadline = new Date(
      Date.now() + parseInt(days, 10) * 86400000,
    ).toISOString();
  return {
    title: lines[0] || "",
    employer: grab(/^by\s+(.+)$/im) || "Not Specified",
    sector: grab(/^in\s+(.+)$/im),
    type: grab(
      /\b(Full Time|Part Time|Internship|Remote|Volunteer|Contract|Trainee)\b/i,
    ),
    location: grab(
      /\b(Dar es Salaam|Dodoma|Arusha|Mwanza|Mbeya|Tanga|Morogoro|Iringa|Kigoma|Mtwara|Zanzibar|Tabora|Singida|Songwe|Geita|Mara|Kagera|Rukwa|Lindi|Manyara|Njombe|Pwani|Shinyanga|Simiyu|Katavi|Kilimanjaro|Bukoba|Musoma)\b/i,
    ),
    deadline,
    href,
  };
}

async function scrapeDetail(context, url) {
  const p = await context.newPage();
  try {
    await blockHeavyResources(p);
    await p.goto(url, { waitUntil: "domcontentloaded", timeout: 30000 });
    await sleep(1200);
    return await p.evaluate((MAX) => {
      const el =
        document.querySelector(
          "main, article, .entry-content, .job-description",
        ) || document.body;
      return (el.innerText || "").replace(/\s+/g, " ").trim().slice(0, MAX);
    }, MAX_DESC);
  } catch {
    return "";
  } finally {
    await p.close().catch(() => {});
  }
}

async function scrape() {
  const { browser, context } = await launchBrowser();
  const cards = [],
    seen = new Set();
  try {
    const page = await context.newPage();
    await blockHeavyResources(page);
    await page.goto(LIST, { waitUntil: "domcontentloaded", timeout: 45000 });
    await sleep(3500);
    console.error(`[zoomtanzania] page title: "${await page.title()}"`);

    for (let i = 0; i <= MAX_CLICKS; i++) {
      const raw = await readCards(page);
      let added = 0;
      for (const r of raw) {
        if (seen.has(r.href)) continue;
        seen.add(r.href);
        cards.push(parseCard(r.text, r.href));
        added++;
      }
      console.error(
        `[zoomtanzania] pass ${i}: ${raw.length} cards, ${added} new (total ${cards.length})`,
      );
      if (i === MAX_CLICKS) break;
      const before = seen.size;
      const clicked = await page.evaluate(() => {
        const el = Array.from(document.querySelectorAll("button, a")).find(
          (x) =>
            /load more|more jobs|show more/i.test((x.textContent || "").trim()),
        );
        if (!el) return false;
        el.click();
        return true;
      });
      if (!clicked) break;
      await sleep(3000);
      if (seen.size === before) {
        const again = await readCards(page);
        for (const r of again)
          if (!seen.has(r.href)) {
            seen.add(r.href);
            cards.push(parseCard(r.text, r.href));
          }
        if (seen.size === before) break;
      }
    }
    await page.close();
    if (!cards.length) return [];

    const details = new Array(cards.length).fill("");
    let idx = 0;
    await Promise.all(
      Array.from({ length: DETAIL_CONCURRENCY }, async () => {
        while (idx < cards.length) {
          const i = idx++;
          details[i] = await scrapeDetail(context, cards[i].href);
          await sleep(400);
        }
      }),
    );

    return cards
      .map((c, i) => {
        if (!c.title || c.title.length < 4) return null;
        const body = details[i] || "";
        return Object.assign(
          buildJobObject({
            title: clean(c.title),
            url_link: c.href,
            employer: clean(c.employer) || "Not Specified",
            description: body || "Not Specified",
            location: c.location || "Tanzania",
            industry_sector: matchSector(`${c.title} ${c.sector}`, body),
            type: c.type || "Not Specified",
            amount: /negotiable/i.test(body) ? "Negotiable" : "Not Disclosed",
            time_added: new Date().toISOString(),
          }),
          { country: "Tanzania" },
        );
      })
      .filter(Boolean);
  } catch (e) {
    console.error("[zoomtanzania] failed:", e.message);
    return [];
  } finally {
    await browser.close().catch(() => {});
  }
}

module.exports = { scrape };
if (require.main === module) {
  scrape().then((d) => {
    console.log(JSON.stringify(d.slice(0, 3), null, 2));
    console.log(`\n✅ ${d.length} jobs`);
  });
}
