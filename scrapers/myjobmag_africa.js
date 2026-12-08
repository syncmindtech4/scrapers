/**
 * scrapers/myjobmag_africa.js
 * Multi-country wrapper for MyJobMag (Kenya, Ghana, Uganda)
 * Includes strict filtering to remove navigation/category pages.
 */
const { scrapeGeneric } = require("./generic_engine");

const COUNTRIES = {
  Kenya: "https://www.myjobmag.co.ke/",
  Ghana: "https://www.myjobmagghana.com/",
  Uganda: "https://www.myjobmag.co.ug/",
};

async function scrape() {
  const allJobs = [];
  for (const [country, url] of Object.entries(COUNTRIES)) {
    try {
      console.error(`[myjobmag] Starting scrape for ${country}...`);
      const jobs = await scrapeGeneric({
        sourceId: "myjobmag",
        listUrl: url,
        maxPages: 3,
        country: country,
      });

      // 🧹 FILTER OUT NAVIGATION AND CATEGORY PAGES
      // const cleanJobs = jobs.filter((j) => {
      //   const t = j.title.toLowerCase();
      //   const u = j.url_link;
      //   if (
      //     t.startsWith("jobs by") ||
      //     t.startsWith("search jobs") ||
      //     t.startsWith("jobs in ") ||
      //     t === "job descriptions" ||
      //     t === "students jobs online"
      //   )
      //     return false;
      //   if (
      //     u.includes("/jobs-by-") ||
      //     u.includes("/jobs-location") ||
      //     u.includes("/jobs-region") ||
      //     u.includes("/job-titles") ||
      //     u.includes("/blog/")
      //   )
      //     return false;
      //   return true;
      // });
      const cleanJobs = jobs.filter((j) =>
        /\/job\/[^/]+\/?$/.test(j.url_link.split("?")[0]),
      );

      allJobs.push(...cleanJobs);
    } catch (e) {
      console.error(`[myjobmag:${country}] failed:`, e.message);
    }
  }
  return allJobs;
}

module.exports = { scrape };
