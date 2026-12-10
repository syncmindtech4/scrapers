/**
 * scrapers/ajira_tz.js (v2 — fixed pagination + deadline capture)
 * Ajira Portal (PSRS), Tanzania public service
 * Source: https://portal.ajira.go.tz/vacancies  (NOT ajira.go.tz)
 * DataTable listing; no public detail page (action = "Login to Apply").
 *
 * v2 changes:
 * - Multi-strategy pagination (select dropdown + link/button fallbacks)
 * - Robust "next page" clicking with disabled-state detection
 * - Deadline capture enabled (EMIT_DEADLINE = true)
 * - Better logging to track pagination progress
 */
const {
  launchBrowser,
  blockHeavyResources,
  buildJobObject,
} = require("../_utils");
const { matchSector } = require("./generic_engine");

const BASE = "https://portal.ajira.go.tz";
const LIST = `${BASE}/vacancies`;
const EMIT_DEADLINE = true; // set to true after adding the deadline column
const MAX_PAGES = 10;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const clean = (s) => (s || "").replace(/\s+/g, " ").trim();
const slug = (s) =>
  clean(s)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 80);

const CITIES = [
  "Dar es Salaam",
  "Dodoma",
  "Arusha",
  "Mwanza",
  "Mbeya",
  "Tanga",
  "Morogoro",
  "Iringa",
  "Kigoma",
  "Mtwara",
  "Musoma",
  "Bukoba",
  "Songea",
  "Moshi",
  "Shinyanga",
  "Singida",
  "Tabora",
  "Sumbawanga",
  "Babati",
  "Lindi",
  "Geita",
  "Katavi",
  "Kagera",
  "Manyara",
  "Mara",
  "Njombe",
  "Pemba",
  "Pwani",
  "Rukwa",
  "Ruvuma",
  "Simiyu",
  "Songwe",
  "Kilimanjaro",
  "Zanzibar",
  "Kibaha",
  "Bagamoyo",
];
const canonCity = (t) => {
  const s = (t || "").toLowerCase();
  return CITIES.find((c) => s.includes(c.toLowerCase())) || null;
};

/** dd/mm/yyyy → ISO */
function parseCloseDate(s) {
  const m = clean(s).match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (!m) return null;
  const d = new Date(Date.UTC(+m[3], +m[2] - 1, +m[1], 23, 59, 59));
  return isNaN(d.getTime()) ? null : d.toISOString();
}

/** prefer the English parenthetical in bilingual titles */
function sectorSignal(title) {
  const paren = title.match(/\(([^)]{6,})\)\s*$/);
  return paren ? `${paren[1]} ${title}` : title;
}

async function readRows(page) {
  return page.evaluate(() => {
    const out = [];
    for (const tr of document.querySelectorAll("table tbody tr")) {
      const td = tr.querySelectorAll("td");
      if (td.length < 4) continue;
      const a = td[td.length - 1].querySelector("a[href]");
      out.push({
        advert: (td[1].innerText || "").trim(),
        employer: (td[2].innerText || "").trim(),
        close: (td[3].innerText || "").trim(),
        href: a ? a.href : "",
      });
    }
    return out;
  });
}

/** Try to set DataTables page length to 50 (or highest available) */
async function setMaxPageSize(page) {
  const result = await page.evaluate(() => {
    // Strategy 1: Standard DataTables <select> dropdown
    const sel = document.querySelector(
      'select[name$="_length"], .dataTables_length select, select.dt-input',
    );
    if (sel && sel.options && sel.options.length) {
      const nums = Array.from(sel.options)
        .map((o) => parseInt(o.value, 10))
        .filter((n) => !isNaN(n) && n > 0);
      if (nums.length) {
        const max = Math.max(...nums);
        sel.value = String(max);
        sel.dispatchEvent(new Event("change", { bubbles: true }));
        sel.dispatchEvent(new Event("input", { bubbles: true }));
        return { method: "select", value: max };
      }
    }

    // Strategy 2: Link/button-style page length control ("Show: 5 10 25 50")
    const candidates = Array.from(
      document.querySelectorAll("a, button, li, span"),
    );
    const el = candidates.find((x) =>
      /^(50|100|all|-1)$/i.test((x.textContent || "").trim()),
    );
    if (el) {
      el.click();
      return { method: "click", text: el.textContent.trim() };
    }

    return { method: "none" };
  });
  console.error(`[ajira] setMaxPageSize: ${JSON.stringify(result)}`);
  return result.method !== "none";
}

/** Click the "Next" pagination button, respecting disabled state */
async function clickNext(page, pageNo) {
  return page
    .evaluate((n) => {
      const live = (el) => {
        const cls =
          (el.className || "") +
          " " +
          ((el.parentElement && el.parentElement.className) || "");
        return (
          !/disabled/i.test(cls) &&
          el.getAttribute("aria-disabled") !== "true" &&
          !el.disabled &&
          !el.classList.contains("disabled")
        );
      };
      const cands = Array.from(
        document.querySelectorAll("a, button, li, span"),
      );

      // Strategy 1: "Next" / "›" / "»" button
      const next = cands.find(
        (el) =>
          live(el) &&
          /^(next|›|»|next page|next »)$/i.test((el.textContent || "").trim()),
      );
      if (next) {
        next.click();
        return { method: "next", text: next.textContent.trim() };
      }

      // Strategy 2: Click specific page number
      const num = cands.find(
        (el) => live(el) && (el.textContent || "").trim() === String(n),
      );
      if (num) {
        num.click();
        return { method: "number", page: n };
      }

      return { method: "none" };
    }, pageNo)
    .catch(() => ({ method: "error" }));
}

async function scrape() {
  const { browser, context } = await launchBrowser();
  const rows = [];
  const seen = new Set();

  try {
    const page = await context.newPage();
    await blockHeavyResources(page);
    await page.goto(LIST, { waitUntil: "domcontentloaded", timeout: 45000 });
    await sleep(3500);
    console.error(`[ajira] page title: "${await page.title()}"`);

    // Attempt to increase page size
    await setMaxPageSize(page);
    await sleep(2000);

    // Pagination loop
    for (let i = 0; i < MAX_PAGES; i++) {
      const batch = await readRows(page);
      let added = 0;
      for (const r of batch) {
        const key = `${r.advert}|${r.employer}|${r.close}`;
        if (seen.has(key)) continue;
        seen.add(key);
        rows.push(r);
        added++;
      }
      console.error(
        `[ajira] pass ${i}: ${batch.length} rows, ${added} new (total ${rows.length})`,
      );

      // If no new rows on pass > 0, we've likely exhausted the pages
      if (i > 0 && added === 0) {
        console.error("[ajira] no new rows on this pass — stopping pagination");
        break;
      }

      // Try to click next
      const result = await clickNext(page, i + 2);
      if (result.method === "none" || result.method === "error") {
        console.error("[ajira] no more pages available — stopping pagination");
        break;
      }
      console.error(`[ajira] navigated: ${JSON.stringify(result)}`);
      await sleep(2000);
    }
    await page.close();

    // Build job objects
    const jobs = [];
    for (const r of rows) {
      const title = clean(r.advert.replace(/Number of Posts:\s*\d+/i, ""));
      if (!title || title.length < 4) continue;

      const closeIso = parseCloseDate(r.close);
      if (closeIso && Date.parse(closeIso) < Date.now() - 86400000) continue; // closed

      const posts =
        (r.advert.match(/Number of Posts:\s*(\d+)/i) || [])[1] || "1";
      const employer = clean(r.employer) || "Not Specified";
      const url =
        /^https?:/.test(r.href) && !/auth\/login/i.test(r.href)
          ? r.href.split("?")[0]
          : `${LIST}#${slug(title)}-${(r.close || "").replace(/\//g, "")}`;

      const description =
        `${title}. Employer: ${employer}. Number of posts: ${posts}. ` +
        `Application deadline: ${r.close || "not stated"}. ` +
        `Advertised by the Public Service Recruitment Secretariat (PSRS) on the Ajira Portal. ` +
        `Full requirements and application are available on the official portal.`;

      const job = buildJobObject({
        title,
        url_link: url,
        employer,
        description,
        location: canonCity(`${title} ${employer}`) || "Tanzania",
        industry_sector: matchSector(sectorSignal(title), description),
        type: /\b(intern|internship|temporary|contract)\b/i.test(title)
          ? "Contract"
          : "Not Specified",
        amount: "Not Disclosed",
        time_added: new Date().toISOString(),
      });

      const out = Object.assign(job, { country: "Tanzania" });
      if (EMIT_DEADLINE && closeIso) out.deadline = closeIso;
      jobs.push(out);
    }

    console.error(`[ajira] TOTAL ${jobs.length} open adverts`);
    return jobs;
  } catch (e) {
    console.error("[ajira] scrape failed:", e.message);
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
