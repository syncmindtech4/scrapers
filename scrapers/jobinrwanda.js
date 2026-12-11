/**
 * scrapers/jobinrwanda.js — Job in Rwanda (Drupal)
 * List: /jobs/all  |  Detail: /job/<slug>  (both public)
 * Filters out Tender / Other; keeps Job + Consultancy.
 */
const {
  launchBrowser,
  blockHeavyResources,
  buildJobObject,
} = require("../_utils");

const BASE = "https://www.jobinrwanda.com";
const LIST = `${BASE}/jobs/all`;
const KEEP_TYPES = new Set(["job", "consultancy"]); // drop tender + other (courses)
const MAX_PAGES = 6;
const MAX_DESC = 1500;
const DETAIL_CONCURRENCY = 3;
const EMIT_DEADLINE = false; // flip AFTER adding the deadline column

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const clean = (s) => (s || "").replace(/\s+/g, " ").trim();
const canonicalUrl = (u) => (u || "").split("?")[0].replace(/\/+$/, "");

/** dd-mm-yyyy → ISO (end of day for deadlines) */
function parseDMY(s, endOfDay = false) {
  const m = clean(s).match(/(\d{2})-(\d{2})-(\d{4})/);
  if (!m) return null;
  const d = new Date(
    Date.UTC(
      +m[3],
      +m[2] - 1,
      +m[1],
      endOfDay ? 23 : 0,
      endOfDay ? 59 : 0,
      endOfDay ? 59 : 0,
    ),
  );
  return isNaN(d.getTime()) ? null : d.toISOString();
}

const DISTRICTS = [
  "Kigali",
  "Huye",
  "Musanze",
  "Rubavu",
  "Rusizi",
  "Nyagatare",
  "Muhanga",
  "Rwamagana",
  "Bugesera",
  "Kayonza",
  "Kirehe",
  "Ngoma",
  "Gatsibo",
  "Burera",
  "Gakenke",
  "Rulindo",
  "Gicumbi",
  "Nyanza",
  "Gisagara",
  "Nyaruguru",
  "Nyamagabe",
  "Huye",
  "Kamonyi",
  "Karongi",
  "Rutsiro",
  "Nyamasheke",
  "Ngororero",
  "Nyabihu",
  "Musanze",
  "Gahondogo",
  "Kicukiro",
  "Gasabo",
  "Nyarugenge",
];

function canonDistrict(text) {
  const t = (text || "").toLowerCase();
  const hit = DISTRICTS.find((d) => t.includes(d.toLowerCase()));
  return hit || null;
}

/* compact title-first sector matcher (local: immune to generic_engine signature drift) */
function matchSector(title, desc) {
  const rules = [
    [
      /\b(teacher\w*|lecturer\w*|professor\w*|tutorial assistant|tutor\w*|faculty|examiner\w*)\b/i,
      "Education & Training",
    ],
    [
      /\b(health\s*(?:&|and)\s*safety|hse|qhse|safety officer|security|guard\w*|internal audit\w*|auditor|audit|compliance|forensic)\b/i,
      "Security",
    ],
    [
      /\b(agronom\w*|agricultur\w*|agribusiness|livestock|poultry|dairy|seed|farm\w*|veterinar\w*|horticultur\w*)\b/i,
      "Agriculture",
    ],
    [
      /\b(driver\w*|fleet|logistic\w*|warehouse\w*|storekeeper|inventory|cargo|freight|customs|transport\w*|supply chain|procurement|purchasing)\b/i,
      "Logistics & Transport",
    ],
    [
      /\b(bank\w*|financ\w*|accountan\w*|accounting|tax\w*|cfo|treasury|credit|loan\w*|sacco|microfinance|payroll|teller|cashier|underwriter\w*)\b/i,
      "Banking & Finance",
    ],
    [
      /\b(\bIT\b|ict|software|developer\w*|full[- ]stack|data scien\w*|data engineer\w*|machine learning|cyber\w*|network\w*|database|systems? admin\w*|mhealth)\b/i,
      "IT & Technology",
    ],
    [
      /\b(engineer\w*|construction|architect\w*|surveyor\w*|mechanic\w*|electric\w*|technician\w*|hvac|plumber\w*|welder\w*|maintenance|production|manufactur\w*|factory)\b/i,
      "Engineering & Construction",
    ],
    [
      /\b(nurse|doctor|medical|clinical|patholog\w*|radiolog\w*|dentist|dental|pharmac\w*|laboratory|laborator\w*|health|midwif\w*|nutrition|general practitioner)\b/i,
      "Healthcare",
    ],
    [
      /\b(hotel\w*|hospitality|chef|cook|waiter\w*|waitress|barista|catering|restaurant\w*|tea maker|housekeeping|tourism)\b/i,
      "Hospitality & Tourism",
    ],
    [
      /\b(sales|marketing|business development|brand\w*|merchandis\w*|telemarket\w*|commercial|retail|customer relationship)\b/i,
      "Sales & Marketing",
    ],
    [
      /\b(hr|human resource\w*|recruit\w*|talent|people & culture|admin\w*|secretar\w*|office manager|front desk|reception\w*|personal assistant)\b/i,
      "Human Resources & Admin",
    ],
    [/\b(legal|lawyer|counsel|paralegal|advocate|law officer)\b/i, "Legal"],
    [
      /\b(ngo|program(?:me)? (?:officer|manager|assistant)|project (?:officer|manager|assistant|coordinator)|monitoring|evaluation|mel\b|meal\b|merl|humanitarian|refugee|protection|safeguarding|community|grants?|partnerships?)\b/i,
      "NGO & Development",
    ],
    [
      /\b(customer (?:care|service|support)|call cent(?:re|er)|client relations)\b/i,
      "Customer Service",
    ],
    [
      /\b(graphic design\w*|designer|videograph\w*|photograph\w*|content creat\w*|journalis\w*|communications?)\b/i,
      "Sales & Marketing",
    ],
  ];
  const t = ` ${(title || "").toLowerCase()} `;
  for (const [re, v] of rules) if (re.test(t)) return v;
  const d = ` ${(desc || "").toLowerCase()} `;
  for (const [re, v] of rules) if (re.test(d)) return v;
  return "Not Specified";
}

const GOOD_TYPE =
  /^(full[- ]?time|part[- ]?time|contract|internship|consultancy|temporary|permanent|volunteer|freelance)$/i;

async function readCards(page) {
  return page.evaluate(() => {
    const out = [],
      seen = new Set();
    for (const a of document.querySelectorAll('a[href*="/job/"]')) {
      const href = a.href.split("?")[0];
      if (!/\/job\/[^/]+\/?$/.test(href)) continue;
      if (seen.has(href)) continue;
      const card =
        a.closest(
          "article, li, div[class*='views-row'], div[class*='card'], div[class*='job']",
        ) || a.parentElement;
      const text = (card?.innerText || "").trim();
      if (!/Deadline/i.test(text)) continue;
      seen.add(href);
      out.push({ href, text: text.slice(0, 800) });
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
  const metaLine = lines.find((l) => l.includes("|")) || "";
  const parts = metaLine
    .split("|")
    .map((s) => s.trim())
    .filter(Boolean);
  const type =
    (text.match(/^\s*(Job|Tender|Consultancy|Other)\s*$/im) || [])[1] || "";
  return {
    href: canonicalUrl(href),
    title: lines[0] || "",
    employer: parts[0] || "",
    locationRaw: parts[1] || "",
    published: grab(/Published on\s*(\d{2}-\d{2}-\d{4})/i),
    deadline: grab(/Deadline\s*(\d{2}-\d{2}-\d{4})/i),
    experience: grab(
      /(Entry level[^|\n]*|Mid career[^|\n]*|Senior \([^|\n]*\))/i,
    ),
    type,
  };
}

async function scrapeDetail(context, url) {
  const p = await context.newPage();
  try {
    await blockHeavyResources(p);
    await p.goto(url, { waitUntil: "domcontentloaded", timeout: 30000 });
    await sleep(900);
    return await p.evaluate((MAX) => {
      const el =
        document.querySelector(
          "main, article, .region-content, .node__content",
        ) || document.body;
      const text = (el.innerText || "").replace(/\s+/g, " ").trim();
      const ct = text.match(/Contract Type\s*[:\-]?\s*([^.;\n]{3,60})/i);
      return {
        description: text.slice(0, MAX),
        contractType: ct ? ct[1].trim() : "",
      };
    }, MAX_DESC);
  } catch {
    return null;
  } finally {
    await p.close().catch(() => {});
  }
}

async function scrape() {
  const { browser, context } = await launchBrowser();
  const cards = [];
  const seen = new Set();
  const stats = { wrongType: 0, closed: 0, noTitle: 0, dupe: 0 };

  try {
    const page = await context.newPage();
    await blockHeavyResources(page);
    await page.goto(LIST, { waitUntil: "domcontentloaded", timeout: 45000 });
    await sleep(3000);
    console.error(`[jobinrwanda] page title: "${await page.title()}"`);

    for (let i = 0; i < MAX_PAGES; i++) {
      const raw = await readCards(page);
      let added = 0;
      for (const r of raw) {
        const c = parseCard(r.text, r.href);
        if (seen.has(c.href)) continue;
        seen.add(c.href);
        cards.push(c);
        added++;
      }
      console.error(
        `[jobinrwanda] page ${i}: ${raw.length} cards, ${added} new (total ${cards.length})`,
      );
      if (!added) break;
      const moved = await page
        .evaluate(() => {
          const n = document.querySelector(
            "li.pager__item--next a, a[rel='next'], .pager-next a",
          );
          if (!n) return false;
          n.click();
          return true;
        })
        .catch(() => false);
      if (!moved) break;
      await sleep(2000);
    }
    await page.close();

    const keep = cards.filter((c) => {
      if (!c.title || c.title.length < 4) {
        stats.noTitle++;
        return false;
      }
      if (!KEEP_TYPES.has((c.type || "").toLowerCase())) {
        stats.wrongType++;
        return false;
      }
      const dl = parseDMY(c.deadline, true);
      if (dl && Date.parse(dl) < Date.now() - 86400000) {
        stats.closed++;
        return false;
      }
      return true;
    });
    console.error(
      `[jobinrwanda] ${keep.length}/${cards.length} are open jobs/consultancies`,
    );
    if (!keep.length) return [];

    const details = new Array(keep.length).fill(null);
    let idx = 0;
    await Promise.all(
      Array.from({ length: DETAIL_CONCURRENCY }, async () => {
        while (idx < keep.length) {
          const i = idx++;
          details[i] = await scrapeDetail(context, keep[i].href);
          await sleep(400);
        }
      }),
    );

    const out = [];
    const seenUrl = new Set();
    keep.forEach((c, i) => {
      const d = details[i] || {};
      if (seenUrl.has(c.href)) {
        stats.dupe++;
        return;
      }
      seenUrl.add(c.href);
      const body = d.description || "";
      const deadlineIso = parseDMY(c.deadline, true);
      const publishedIso = parseDMY(c.published);
      const ct = GOOD_TYPE.test(clean(d.contractType))
        ? clean(d.contractType)
        : c.type.toLowerCase() === "consultancy"
          ? "Consultancy"
          : "Not Specified";

      const job = buildJobObject({
        title: clean(c.title),
        url_link: c.href,
        employer: clean(c.employer) || "Not Specified",
        description: body.slice(0, MAX_DESC) || "Not Specified",
        location:
          canonDistrict(c.locationRaw) || canonDistrict(c.title) || "Rwanda",
        industry_sector: matchSector(c.title, body),
        type: ct,
        amount: "Not Disclosed",
        time_added: publishedIso || new Date().toISOString(),
      });
      const rec = Object.assign(job, { country: "Rwanda" });
      if (EMIT_DEADLINE && deadlineIso) rec.deadline = deadlineIso;
      out.push(rec);
    });

    console.error(
      `[jobinrwanda] TOTAL ${out.length} | dropped: tender/other=${stats.wrongType} closed=${stats.closed} untitled=${stats.noTitle} dupes=${stats.dupe}`,
    );
    return out;
  } catch (e) {
    console.error("[jobinrwanda] scrape failed:", e.message);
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
