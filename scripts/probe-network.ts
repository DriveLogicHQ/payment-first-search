import fs from "fs/promises";
import path from "path";
import { chromium } from "playwright";

(async () => {
  // 1) Persist session so CAPTCHA only needs solving once
  const userDataDir = path.join(process.cwd(), ".playwright-session");
  const context = await chromium.launchPersistentContext(userDataDir, {
    headless: false, // Keep browser open to solve puzzle if needed
    args: [
      "--disable-blink-features=AutomationControlled",
      "--no-sandbox",
      "--disable-setuid-sandbox",
      "--disable-dev-shm-usage",
      "--disable-extensions",
      "--disable-gpu",
    ],
  });

  const page = await context.newPage();

  // 2) Prepare debug storage
  const outDir = path.join(process.cwd(), "public", "data", "_debug", "responses");
  await fs.mkdir(outDir, { recursive: true });

  // 3) Capture any JSON/XHR/FETCH requests that might contain inventory
  page.on("response", async (res) => {
    try {
      const url = res.url();
      const ct = res.headers()["content-type"] || "";

      // Filter: JSON or likely vehicle endpoints
      const looksRelevant =
        /(inventory|vehicle|listing|cars-for-sale|search|autos|stock|vdp|data)/i.test(url) ||
        ct.includes("application/json");

      if (!looksRelevant) return;

      // Grab body
      const buffer = await res.body();
      const safeName = url.replace(/[^a-z0-9]/gi, "_").slice(0, 200);
      const filePath = path.join(outDir, `${safeName}.body.txt`);

      await fs.writeFile(filePath, buffer);
      console.log("Captured:", url);
    } catch (err) {
      console.error("Failed saving response:", err);
    }
  });

  // 4) Navigate to the main SRP page
  console.log("Opening Korf Motors SRP… Solve CAPTCHA if it appears!");
  await page.goto("https://www.tonypeckhamkorfmotor.com/cars-for-sale", {
    waitUntil: "networkidle",
  });

  // 5) Allow time for all XHRs to load
  console.log("Waiting for network calls...");
  await page.waitForTimeout(10000);

  // Save a screenshot for reference
  await page.screenshot({
    path: path.join(process.cwd(), "public", "data", "_debug", "probe-network.png"),
    fullPage: true,
  });

  console.log("Done! Check public/data/_debug/responses for saved API calls.");
  await context.close();
})();
