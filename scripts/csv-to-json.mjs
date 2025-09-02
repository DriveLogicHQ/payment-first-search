// scripts/csv-to-json.mjs
// Usage: node scripts/csv-to-json.mjs data/korf_inventory_upload.csv public/data/inventory.json

import fs from "fs/promises";
import path from "path";

/** -------- Small CSV parser (handles quotes & commas inside quotes) -------- */
function parseCSV(text) {
  const rows = [];
  let row = [];
  let cur = "";
  let i = 0;
  let inQuotes = false;

  // Normalize newlines
  text = text.replace(/\r\n/g, "\n").replace(/\r/g, "\n");

  while (i < text.length) {
    const ch = text[i];

    if (inQuotes) {
      if (ch === '"') {
        // Escaped quote ("")
        if (text[i + 1] === '"') {
          cur += '"';
          i += 2;
          continue;
        }
        inQuotes = false;
        i++;
        continue;
      }
      cur += ch;
      i++;
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
      i++;
      continue;
    }
    if (ch === ",") {
      row.push(cur);
      cur = "";
      i++;
      continue;
    }
    if (ch === "\n") {
      row.push(cur);
      rows.push(row);
      row = [];
      cur = "";
      i++;
      continue;
    }
    cur += ch;
    i++;
  }
  // last cell
  row.push(cur);
  rows.push(row);

  // Trim trailing empty row if file ended with newline
  if (rows.length && rows[rows.length - 1].length === 1 && rows[rows.length - 1][0] === "") {
    rows.pop();
  }

  return rows;
}

const toNumber = (v) => {
  if (v == null) return undefined;
  const s = String(v).trim().replace(/[, ]+/g, "");
  if (s === "" || s.toLowerCase() === "nan") return undefined;
  const n = Number(s);
  return Number.isFinite(n) ? n : undefined;
};

const toBool = (v) => {
  if (v == null) return undefined;
  const s = String(v).trim().toLowerCase();
  if (["true", "1", "yes", "y"].includes(s)) return true;
  if (["false", "0", "no", "n"].includes(s)) return false;
  return undefined;
};

const pickFirst = (...vals) => vals.find((x) => {
  const s = (x ?? "").toString().trim();
  return s.length > 0;
});

/** Map one CSV row to the site’s inventory JSON shape */
function mapRow(h, r) {
  const get = (name) => {
    const key = Object.keys(h).find((k) => k === name || k.toLowerCase() === name.toLowerCase());
    return key ? r[h[key]] : undefined;
  };

  // Collect photos (photo1, photo2, photo3, … if present)
  const photoCols = Object.keys(h)
    .filter((k) => /^photo\d+$/i.test(k))
    .sort((a, b) => {
      const na = Number(a.match(/\d+/)?.[0] ?? 0);
      const nb = Number(b.match(/\d+/)?.[0] ?? 0);
      return na - nb;
    });

  const gallery = photoCols
    .map((k) => (get(k) || "").trim())
    .filter(Boolean);

  const photo = gallery[0];

  // Carfax flags
  const carfax = {
    oneOwner: toBool(get("carfax_one_owner")),
    accidents: toBool(get("carfax_no_accidents")) === true ? 0 : undefined, // if "no accidents" is true, set 0
    salvageOrTotalLoss: toBool(get("carfax_salvage_or_total_loss")),
    regularMaintenance: toBool(get("carfax_regular_maintenance")),
    carfaxUrl: pickFirst(get("carfax_url")),
  };

  // Remove undefined props in history
  Object.keys(carfax).forEach((k) => carfax[k] === undefined && delete carfax[k]);

  const out = {
    vin: (get("vin") || "").trim(),
    year: toNumber(get("year")),
    make: pickFirst(get("make")),
    model: pickFirst(get("model")),
    trim: pickFirst(get("trim")) || undefined,

    miles: toNumber(get("miles")) ?? 0,
    price: toNumber(get("price")) ?? 0,
    body: (pickFirst(get("body")) || "Car").trim(),

    dealer: pickFirst(get("dealer")),
    city: pickFirst(get("city")),
    state: pickFirst(get("state")),
    lat: toNumber(get("lat")),
    lon: toNumber(get("lon")),

    url: pickFirst(get("url")) || "",
    photo,
    gallery: gallery.length ? gallery : undefined,

    drivetrain: pickFirst(get("drivetrain")) || undefined,
    transmission: pickFirst(get("transmission")) || undefined,
    engine: pickFirst(get("engine")) || undefined,
    exteriorColor: pickFirst(get("exteriorColor")),
    interiorColor: pickFirst(get("interiorColor")),

    stockNumber: pickFirst(get("stockNumber")),
    fuelType: pickFirst(get("fuelType")),
    mpgCombined: toNumber(get("mpgCombined")),
    features: undefined, // reserved if you add a features column later

    history: Object.keys(carfax).length ? carfax : undefined,
    updated_at: new Date().toISOString(),
  };

  // Strip undefined keys
  Object.keys(out).forEach((k) => out[k] === undefined && delete out[k]);

  return out;
}

/** Main */
async function main() {
  const [,, inCsvArg, outJsonArg] = process.argv;
  if (!inCsvArg || !outJsonArg) {
    console.error("Usage: node scripts/csv-to-json.mjs <input.csv> <output.json>");
    process.exit(1);
  }

  const csvPath = path.resolve(inCsvArg);
  const jsonPath = path.resolve(outJsonArg);

  const csvRaw = await fs.readFile(csvPath, "utf8");
  const table = parseCSV(csvRaw);

  if (!table.length) {
    console.error("CSV appears empty.");
    process.exit(1);
  }

  const headers = table[0].map((h) => (h || "").trim());
  const headerIndex = Object.fromEntries(headers.map((h, i) => [h, i]));

  const rows = table.slice(1).filter((r) => r.join("").trim().length > 0);

  const items = rows
    .map((r) => mapRow(headerIndex, r))
    // sanity: keep only items with a vin and (year/make/model)
    .filter((v) => v.vin && (v.year || (v.make && v.model)));

  // Deduplicate by VIN (first occurrence wins)
  const byVin = new Map();
  for (const v of items) {
    if (!byVin.has(v.vin)) byVin.set(v.vin, v);
  }

  const finalList = Array.from(byVin.values());

  await fs.mkdir(path.dirname(jsonPath), { recursive: true });
  await fs.writeFile(jsonPath, JSON.stringify(finalList, null, 2), "utf8");

  console.log(`Wrote ${finalList.length} vehicles → ${jsonPath}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
