import fs from "fs/promises";
import path from "path";
import pLimit from "p-limit";
import { chromium, Page } from "playwright";
import { load as loadHTML } from "cheerio";
import type { CheerioAPI } from "cheerio";

/** ====== CONFIG ====== */
const BASE = "https://www.tonypeckhamkorfmotor.com";
const SRP = `${BASE}/cars-for-sale`; // paginated
const STORE = {
  dealer: "Korf Motors Sterling",
  city: "Sterling",
  state: "CO",
  lat: 40.625,
  lon: -103.207,
};
const MAX_PAGES = 50;
const CONCURRENCY = 3;
const VISIT_DELAY_MS = 250;

/** ====== TYPES ====== */
type Out = {
  vin: string;
  year: number;
  make: string;
  model: string;
  trim?: string;
  miles: number;
  price: number;
  body: "SUV" | "Truck" | "Car" | "Van";
  dealer: string;
  city: string;
  state: string;
  lat: number;
  lon: number;
  url: string;
  photo?: string;
  gallery?: string[];
  drivetrain?: string;
  transmission?: string;
  engine?: string;
  exteriorColor?: string;
  interiorColor?: string;
  history?: {
    oneOwner?: boolean;
    accidents?: number;
    salvageOrTotalLoss?: boolean;
    regularMaintenance?: boolean;
    carfaxUrl?: string;
  };
  stockNumber?: string;
  fuelType?: string;
  mpgCombined?: number;
  features?: string[];
  updated_at: string;
};

/** ====== HELPERS ====== */
function sleep(ms: number) {
  return new Promise((r) => setTimeout(r, ms));
}
function num(x?: string) {
  return x ? Number(x.replace(/[^\d.]/g, "")) : 0;
}
function inferBodyFrom(title: string): Out["body"] {
  const s = title.toLowerCase();
  if (s.includes("truck") || s.includes("pickup")) return "Truck";
  if (s.includes("van")) return "Van";
  if (s.includes("suv") || s.includes("crossover")) return "SUV";
  return "Car";
}
function extractSpecValue($: CheerioAPI, labelPattern: string): string {
  const re = new RegExp(labelPattern + "\\s*[:\\-]\\s*(.+?)\\s*(?:\\||\\r|\\n|$)", "i");
  const t = $("body").text().replace(/\s+/g, " ");
  const m = t.match(re);
  return (m?.[1] || "").trim();
}
function extractList($: CheerioAPI, sectionLabelPatterns: string[]): string[] {
  const body = $("body").text();
  const has = sectionLabelPatterns.some((p) => new RegExp(p, "i").test(body));
  if (!has) return [];
  const items = new Set<string>();
  $("li, .feature, .option, .equipment").each((_, el) => {
    const txt = $(el).text().trim();
    if (txt && txt.length < 120) items.add(txt);
  });
  return Array.from(items).slice(0, 80);
}
function findImages($: CheerioAPI): string[] {
  const set = new Set<string>();
  $('img[src*="http"]').each((_, img) => {
    const src = $(img).attr("src")!;
    if (src && !/logo|icon|placeholder|spinner/i.test(src)) set.add(src);
  });
  return Array.from(set).slice(0, 12);
}

/** ====== GET VEHICLE LINKS ====== */
async function getSRPPageVDPLinks(page: Page, url: string): Promise<string[]> {
  await page.setExtraHTTPHeaders({
    "user-agent":
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36",
  });

  await page.goto(url, { waitUntil: "networkidle" });

  const hrefs: string[] = await page.$$eval("a", (as) =>
    as
      .map((a) => (a as HTMLAnchorElement).href || "")
      .filter(Boolean)
  );

  const patterns = [
    /\/details\//i,
    /\/vehicle[-_]details/i,
    /\/inventory\/\d/i,
    /\/listing\//i,
    /\/used-.*\/\d/i,
    /\/new-.*\/\d/i,
    /\/view\/\d/i,
  ];

  const links = new Set<string>();
  for (const href of hrefs) {
    if (!href.startsWith("http")) continue;
    if (patterns.some((re) => re.test(href))) {
      links.add(href.split("?")[0]);
    }
  }

  return Array.from(links);
}

/** Discover likely SRP (inventory) pages by crawling the homepage */
async function discoverSRPCandidates(): Promise<string[]> {
  const browser = await chromium.launch();
  const page = await browser.newPage();

  // Load homepage
  await page.setExtraHTTPHeaders({
    "user-agent":
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124 Safari/537.36",
  });
  await page.goto(BASE, { waitUntil: "domcontentloaded" });

  // Collect all internal links
  const hrefs: string[] = await page.$$eval("a", (as) =>
    as
      .map((a) => (a as HTMLAnchorElement).href || "")
      .filter(Boolean)
  );

  await browser.close();

  // Heuristics for SRP pages
  const srpWords = [
    "inventory",
    "cars-for-sale",
    "search",
    "used",
    "preowned",
    "pre-owned",
    "new",
    "vehicles",
    "browse",
    "shop",
    "all-cars",
  ];

  const candidates = new Set<string>();
  for (const href of hrefs) {
    if (!href.startsWith(BASE)) continue; // internal only
    const path = href.toLowerCase();
    if (srpWords.some((w) => path.includes(w))) {
      candidates.add(href.split("?")[0]);
    }
  }

  // Always include the ones we know
  candidates.add(`${BASE}/cars-for-sale`);
  candidates.add(`${BASE}/inventory`);
  candidates.add(`${BASE}/search`);
  candidates.add(`${BASE}/used-cars`);

  return Array.from(candidates);
}

/** Extract VDP links from a single SRP page (after lazy load) */
async function harvestVDPLinksFromSRPPage(page: Page, url: string): Promise<string[]> {
  await page.setExtraHTTPHeaders({
    "user-agent":
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124 Safari/537.36",
  });

  await page.goto(url, { waitUntil: "domcontentloaded" });

  // Try cookie banner
  try {
    await page.getByRole("button", { name: /accept|agree|ok/i }).click({ timeout: 1200 });
  } catch {}

  // Auto-scroll to trigger lazy results
  await page.evaluate(async () => {
    await new Promise<void>((resolve) => {
      let y = 0;
      const step = () => {
        y += 800;
        window.scrollTo(0, y);
        if (y > document.body.scrollHeight * 0.95) return resolve();
        setTimeout(step, 200);
      };
      step();
    });
  });
  await page.waitForTimeout(1000);

  // Collect all anchors
  const hrefs: string[] = await page.$$eval("a", (as) =>
    as
      .map((a) => (a as HTMLAnchorElement).href || "")
      .filter(Boolean)
      .map((h) => h.split("#")[0])
  );

  // Patterns for VDPs (include external hosts)
  const patterns = [
    /\/details\//i,
    /\/vehicle[-_]details/i,
    /\/inventory\/\d/i,
    /\/listing\//i,
    /\/view\/\d/i,
    /carsforsale\.com\/vehicle/i,
  ];

  const links = new Set<string>();
  for (const href of hrefs) {
    if (!href.startsWith("http")) continue;
    if (patterns.some((re) => re.test(href))) links.add(href.split("?")[0]);
  }

  // If nothing found, write debug snapshot once
  if (links.size === 0) {
    const outDir = path.join(process.cwd(), "public", "data", "_debug");
    await fs.mkdir(outDir, { recursive: true });
    const stamp = Date.now();
    await page.screenshot({ path: path.join(outDir, `srp-${stamp}.png`), fullPage: true });
    await fs.writeFile(path.join(outDir, `srp-${stamp}.html`), await page.content(), "utf8");
    await fs.writeFile(path.join(outDir, `srp-${stamp}-links.txt`), hrefs.join("\n"), "utf8");
    console.log(`DEBUG: wrote _debug/srp-${stamp}.{png,html,links.txt}`);
  }

  return Array.from(links);
}

/** Full collector: discover SRPs, paginate each, and gather VDP links */
async function getAllVDPLinks(): Promise<string[]> {
  const srpBases = await discoverSRPCandidates();
  console.log("SRP candidates:", srpBases);

  const browser = await chromium.launch();
  const page = await browser.newPage();

  const all = new Set<string>();

  for (const srpBase of srpBases) {
    let pageNum = 1;

    for (;;) {
      // 1) Try query pagination (?page= & &page=)
      const urlForms =
        pageNum === 1
          ? [srpBase]
          : [`${srpBase}?page=${pageNum}`, `${srpBase}&page=${pageNum}`];

      let foundOnThisPage = 0;

      for (const url of urlForms) {
        try {
          console.log("SRP:", url);
          const links = await harvestVDPLinksFromSRPPage(page, url);
          links.forEach((l) => all.add(l));
          foundOnThisPage = Math.max(foundOnThisPage, links.length);
        } catch {
          // ignore this form
        }
      }

      // 2) If query pagination didn’t work and this is the first page, try a "Next" button
      if (pageNum === 1 && foundOnThisPage === 0) {
        try {
          await page.goto(srpBase, { waitUntil: "domcontentloaded" });
          // Try common next selectors
          const nextCandidates = [
            'a[rel="next"]',
            'a[aria-label*="next" i]',
            'button[aria-label*="next" i]',
            'a:has-text("Next")',
            'button:has-text("Next")',
            'a.pagination__next',
            'a.next',
          ];

          let clicked = false;
          for (const sel of nextCandidates) {
            const el = await page.$(sel);
            if (el) {
              const page1Links = await harvestVDPLinksFromSRPPage(page, srpBase);
              page1Links.forEach((l) => all.add(l));
              await el.click();
              await page.waitForTimeout(800);
              const url2 = page.url();
              console.log("SRP (clicked next):", url2);
              const page2Links = await harvestVDPLinksFromSRPPage(page, url2);
              page2Links.forEach((l) => all.add(l));
              clicked = true;
              break;
            }
          }
          if (clicked) break; // We handled page 1 + next already; move to next base
        } catch {
          // ignore
        }
      }

      if (foundOnThisPage === 0) break;
      pageNum++;
      if (pageNum > MAX_PAGES) break;
      await sleep(300);
    }
  }

  await browser.close();
  return Array.from(all);
}

/** ====== MAIN SCRAPER ====== */
async function main() {
  console.log("Collecting vehicle detail URLs…");
  const vdpLinks = await getAllVDPLinks();
  console.log(`Found ${vdpLinks.length} detail pages`);

  const limit = pLimit(CONCURRENCY);
  const rows = (
    await Promise.all(
      vdpLinks.map((link) =>
        limit(async () => {
          const v = await parseVDP(link);
          await sleep(VISIT_DELAY_MS);
          return v;
        })
      )
    )
  ).filter(Boolean) as Out[];

  const byVin = new Map<string, Out>();
  for (const r of rows) {
    if (!r.vin) continue;
    if (!byVin.has(r.vin)) byVin.set(r.vin, r);
  }
  const deduped = Array.from(byVin.values());

  const outDir = path.join(process.cwd(), "public", "data");
  await fs.mkdir(outDir, { recursive: true });
  const outPath = path.join(outDir, "inventory.json");
  await fs.writeFile(outPath, JSON.stringify(deduped, null, 2));
  console.log(`Saved ${deduped.length} vehicles ⇒ ${outPath}`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
