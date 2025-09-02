"use client";

import React, { useEffect, useMemo, useState } from "react";
import { motion } from "framer-motion";
import { SlidersHorizontal, MapPin, AlertTriangle, Info, Search } from "lucide-react";

/**
 * Payment-First Vehicle Search (CO-aware demo)
 * - Distance slider & body-style chips
 * - ZIP -> state-aware APR cap (CO 21%)
 * - Credit tier guardrails (T1–T4)
 * - Year/mileage bands drive term caps and APR ranges
 * - Loads inventory from /public/data/inventory.json
 */

// --- Types ---
type CreditTier = "T1" | "T2" | "T3" | "T4";
type VehicleBand = "A" | "B" | "C" | "D";
type Body = "SUV" | "Truck" | "Car" | "Van";

type Vehicle = {
  vin: string;
  year: number;
  make: string;
  model: string;
  trim?: string;
  miles: number;
  price: number;
  body: Body;
  img?: string;
  lat: number;
  lon: number;
  city: string;
  state: string;
  dealer: string;
  updated_at?: string;
};

// --- ZIP mini DB (demo) ---
const ZIP_DB: Record<string, { lat: number; lon: number; state: string; city?: string }> = {
  "80751": { lat: 40.625, lon: -103.207, state: "CO", city: "Sterling" },
  "80202": { lat: 39.752, lon: -104.999, state: "CO", city: "Denver" },
  "80903": { lat: 38.838, lon: -104.822, state: "CO", city: "Colorado Springs" },
};

// --- Utilities / finance helpers ---
function toRad(d: number) { return (d * Math.PI) / 180; }
function haversineMiles(lat1: number, lon1: number, lat2: number, lon2: number) {
  const R = 3958.7613;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}
function formatMoney(n: number) {
  return n.toLocaleString(undefined, { style: "currency", currency: "USD", maximumFractionDigits: 0 });
}
function formatAPR(x: number) { return (x * 100).toFixed(2) + "%"; }

function getBand(year: number, miles: number): VehicleBand {
  const age = new Date().getFullYear() - year;
  if (age <= 2 || miles <= 40000) return "A";
  if (age <= 6 && miles <= 90000) return "B";
  if (age <= 10 || (miles > 90000 && miles <= 140000)) return "C";
  return "D";
}

const TERM_CAPS: Record<VehicleBand, Record<CreditTier, number>> = {
  A: { T1: 84, T2: 84, T3: 72, T4: 66 },
  B: { T1: 75, T2: 72, T3: 66, T4: 60 },
  C: { T1: 60, T2: 60, T3: 54, T4: 48 },
  D: { T1: 48, T2: 48, T3: 42, T4: 36 },
};

const BASE_APR: Record<VehicleBand, Record<CreditTier, number>> = {
  A: { T1: 0.0499, T2: 0.0649, T3: 0.0949, T4: 0.1499 },
  B: { T1: 0.0549, T2: 0.0749, T3: 0.1049, T4: 0.1649 },
  C: { T1: 0.0699, T2: 0.0949, T3: 0.1349, T4: 0.1999 },
  D: { T1: 0.0899, T2: 0.1249, T3: 0.1799, T4: 0.2499 },
};

function aprAdjust({
  ltv, miles, age, isOldEV = false,
}: { ltv: number; miles: number; age: number; isOldEV?: boolean }) {
  let add = 0;
  if (ltv > 1.25) add += 0.03; else if (ltv > 1.10) add += 0.015; else if (ltv > 0.95) add += 0.0075;
  if (miles > 150000) add += 0.02; else if (miles > 120000) add += 0.01; else if (miles > 90000) add += 0.005;
  if (age > 10) add += 0.01;
  if (isOldEV) add += 0.005;
  return add;
}

function monthlyPayment(amountFinanced: number, apr: number, months: number) {
  const r = apr / 12;
  if (r === 0) return amountFinanced / months;
  const f = (r * Math.pow(1 + r, months)) / (Math.pow(1 + r, months) - 1);
  return amountFinanced * f;
}

// --- State caps (demo) ---
function zipToState(zip: string): string | undefined {
  const rec = ZIP_DB[zip];
  if (rec) return rec.state;
  if (/^(80|81)\d{3}$/.test(zip)) return "CO";
  return undefined;
}
const STATE_CAPS: Record<string, { apr_cap: number; label: string }> = {
  CO: { apr_cap: 0.21, label: "Colorado cap 21%" },
};
function applyStateCap(apr: number, zip: string) {
  const state = zipToState(zip);
  if (!state) return { apr, state: undefined, cap: undefined, label: undefined };
  const rec = STATE_CAPS[state];
  if (!rec) return { apr, state, cap: undefined, label: undefined };
  return { apr: Math.min(apr, rec.apr_cap), state, cap: rec.apr_cap, label: rec.label };
}

// --- UI helpers ---
const BodyChip: React.FC<{ label: Body; active: boolean; onToggle: () => void }> = ({
  label, active, onToggle,
}) => (
  <button
    onClick={onToggle}
    className={`px-3 py-1 rounded-full text-sm border transition ${
      active ? "bg-black text-white border-black"
             : "bg-white text-gray-800 border-gray-300 hover:border-gray-500"
    }`}
  >
    {label}
  </button>
);

const TierSelect: React.FC<{ tier: CreditTier; setTier: (t: CreditTier) => void }> = ({ tier, setTier }) => (
  <div className="flex gap-2 flex-wrap">
    {(["T1","T2","T3","T4"] as CreditTier[]).map((t) => (
      <button
        key={t}
        onClick={() => setTier(t)}
        className={`px-3 py-1 rounded-full text-sm border transition ${
          tier===t ? "bg-black text-white border-black"
                   : "bg-white text-gray-800 border-gray-300 hover:border-gray-500"
        }`}
      >
        {t}
      </button>
    ))}
  </div>
);

/* ------------------------ NEW: Load inventory via fetch ------------------------ */

function normalizeVehicle(r: any): Vehicle {
  const fallback = ZIP_DB["80751"];

  const toNum = (val: any) => {
    if (typeof val === "number") return val;
    if (val == null) return 0;
    const cleaned = String(val).replace(/[^\d.]/g, "");
    const n = Number(cleaned);
    return Number.isFinite(n) ? n : 0;
  };

  return {
    vin: r.vin,
    year: toNum(r.year),
    make: r.make,
    model: r.model,
    trim: r.trim || undefined,
    miles: toNum(r.miles),
    price: toNum(r.price),
    body: (r.body as Body) ?? "SUV",
    img: r.photo || (Array.isArray(r.gallery) ? r.gallery[0] : undefined),
    city: r.city ?? "Sterling",
    state: r.state ?? "CO",
    lat: typeof r.lat === "number" ? r.lat : fallback.lat,
    lon: typeof r.lon === "number" ? r.lon : fallback.lon,
    dealer: r.dealer ?? "Korf Motors Sterling",
    updated_at: r.updated_at,
  };
}

export default function PaymentFirstSearchDemo() {
  // ---- Controls ----
  const [zip, setZip] = useState("80751");
  const [radius, setRadius] = useState(100);
  const [targetPmt, setTargetPmt] = useState(450);
  const [tier, setTier] = useState<CreditTier>("T2");
  const [bodies, setBodies] = useState<Body[]>(["SUV", "Truck", "Car", "Van"]);
  const [down, setDown] = useState(0);
  const [tradeEq, setTradeEq] = useState(0);
  const [negEq, setNegEq] = useState(0);

  const fees = 699;
  const taxRate = 0.044;

  // ---- Inventory ----
  const [inventory, setInventory] = useState<Vehicle[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        setLoading(true);
        setLoadError(null);
        const res = await fetch("/data/inventory.json", { cache: "no-store" });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const raw = await res.json();
        const mapped: Vehicle[] = (Array.isArray(raw) ? raw : []).map(normalizeVehicle);
        if (alive) setInventory(mapped);
      } catch (err: any) {
        if (alive) setLoadError(err?.message ?? "Failed to load inventory");
      } finally {
        if (alive) setLoading(false);
      }
    })();
    return () => { alive = false; };
  }, []);

  const origin = ZIP_DB[zip] || ZIP_DB["80751"];

  // ---- Computed list ----
  const list = useMemo(() => {
    if (!inventory.length) return [];
    return inventory
      .map((v) => {
        const dist = haversineMiles(origin.lat, origin.lon, v.lat, v.lon);

        const band = getBand(v.year, v.miles);
        let maxTerm = TERM_CAPS[band][tier];
        const age = new Date().getFullYear() - v.year;

        const taxableBase = Math.max(v.price - tradeEq + negEq, 0);
        const tax = taxableBase * taxRate;
        const amountFinanced = v.price + tax + fees - down - tradeEq + negEq;
        const ltv = amountFinanced / Math.max(v.price - tradeEq + negEq, 1);

        if (maxTerm >= 84 && amountFinanced < 25000) maxTerm = 75;
        if (maxTerm >= 72 && amountFinanced < 18000) maxTerm = Math.min(maxTerm, 66);
        if (ltv > 1.25) maxTerm = Math.max(36, maxTerm - 6);

        const base = BASE_APR[band][tier];
        let apr = base + aprAdjust({ ltv, miles: v.miles, age, isOldEV: v.make === "Tesla" && age > 6 });
        const capInfo = applyStateCap(apr, zip);
        apr = capInfo.apr;

        const aprLow = Math.max(apr - 0.01, 0.0299);
        const aprHigh = Math.min(apr + 0.015, 0.2999);
        const terms = Array.from(new Set([maxTerm, maxTerm - 6, maxTerm - 12].filter((m) => m >= 36))).sort((a,b)=>a-b);

        const payments = terms.map((m) => ({
          term: m,
          pmtLow: monthlyPayment(amountFinanced, aprLow, m),
          pmtHigh: monthlyPayment(amountFinanced, aprHigh, m),
        }));

        const best = payments.reduce((acc, p) => {
          const mid = (p.pmtLow + p.pmtHigh) / 2;
          const diff = Math.abs(mid - targetPmt);
          return diff < acc.diff ? { diff, p } : acc;
        }, { diff: Infinity, p: payments[0]});

        const withinBand = payments.some((p) => targetPmt >= p.pmtLow && targetPmt <= p.pmtHigh);

        return { v, dist, band, capInfo, payments, best: best.p, withinBand, aprLow, aprHigh };
      })
      .filter(({ v }) => bodies.includes(v.body))
      .filter(({ dist }) => dist <= radius)
      .sort((a, b) => {
        const aMid = (a.best.pmtLow + a.best.pmtHigh) / 2;
        const bMid = (b.best.pmtLow + b.best.pmtHigh) / 2;
        const aDiff = Math.abs(aMid - targetPmt);
        const bDiff = Math.abs(bMid - targetPmt);
        if (aDiff !== bDiff) return aDiff - bDiff;
        return a.dist - b.dist;
      });
  }, [
    inventory,
    origin.lat, origin.lon, zip,
    down, tradeEq, negEq, fees, taxRate,
    tier, targetPmt, radius, bodies
  ]);

  /* ----------------------------------- UI ----------------------------------- */

  return (
    <div className="min-h-screen bg-gradient-to-b from-white to-gray-50">
      <div className="max-w-6xl mx-auto p-4 md:p-8">
        <header className="flex items-center gap-3 mb-6">
          <motion.div initial={{ opacity: 0, y: -6 }} animate={{ opacity: 1, y: 0 }} className="p-2 rounded-2xl bg-black text-white">
            <SlidersHorizontal size={18} />
          </motion.div>
          <h1 className="text-2xl md:text-3xl font-semibold">Shop by Payment — Colorado-aware Demo</h1>
        </header>

        {/* Controls */}
        <div className="grid md:grid-cols-3 gap-4 mb-6">
          <div className="md:col-span-2 bg-white rounded-2xl shadow p-4 md:p-6">
            <div className="grid sm:grid-cols-2 gap-4">
              {/* ZIP + Radius */}
              <div>
                <label className="text-sm text-gray-600">ZIP Code</label>
                <div className="flex items-center gap-2 mt-1">
                  <MapPin size={16} className="text-gray-500" />
                  <input
                    value={zip}
                    onChange={(e) => setZip(e.target.value.replace(/[^\d]/g, "").slice(0,5))}
                    className="flex-1 px-3 py-2 rounded-xl border border-gray-300 focus:outline-none focus:ring-2 focus:ring-black"
                    placeholder="80751"
                  />
                </div>
                <p className="text-xs text-gray-500 mt-1">
                  Origin: {ZIP_DB[zip]?.city ?? "ZIP"}, {ZIP_DB[zip]?.state ?? "CO"} • Dist radius: {radius} mi
                </p>
              </div>

              <div>
                <label className="text-sm text-gray-600">Distance Radius (miles)</label>
                <input type="range" min={10} max={300} step={5} value={radius} onChange={(e) => setRadius(parseInt(e.target.value))} className="w-full" />
                <div className="text-sm">{radius} miles</div>
              </div>

              {/* Payment */}
              <div>
                <label className="text-sm text-gray-600">Target Payment</label>
                <input type="range" min={150} max={1200} step={10} value={targetPmt} onChange={(e) => setTargetPmt(parseInt(e.target.value))} className="w-full" />
                <div className="text-lg font-medium">{formatMoney(targetPmt)} / mo</div>
                <div className="flex gap-2 mt-2 text-xs">
                  {[300, 400, 500, 600].map((v) => (
                    <button key={v} onClick={() => setTargetPmt(v)} className="px-2 py-1 rounded-full border border-gray-300 hover:border-black">
                      ${v}
                    </button>
                  ))}
                </div>
              </div>

              {/* Credit Tier */}
              <div>
                <label className="text-sm text-gray-600">Estimated Credit Tier</label>
                <TierSelect tier={tier} setTier={setTier} />
                <p className="text-xs text-gray-500 mt-1">T1: 781+, T2: 661–780, T3: 601–660, T4: ≤600 (self-reported)</p>
              </div>

              {/* Down / Trade / Payoff */}
              <div>
                <label className="text-sm text-gray-600">Down Payment</label>
                <input type="number" value={down} onChange={(e) => setDown(parseFloat(e.target.value || "0"))} className="w-full px-3 py-2 rounded-xl border border-gray-300" />
              </div>
              <div>
                <label className="text-sm text-gray-600">Trade Equity (+)</label>
                <input type="number" value={tradeEq} onChange={(e) => setTradeEq(parseFloat(e.target.value || "0"))} className="w-full px-3 py-2 rounded-xl border border-gray-300" />
              </div>
              <div>
                <label className="text-sm text-gray-600">Negative Equity (−)</label>
                <input type="number" value={negEq} onChange={(e) => setNegEq(parseFloat(e.target.value || "0"))} className="w-full px-3 py-2 rounded-xl border border-gray-300" />
              </div>

              {/* Body styles */}
              <div>
                <label className="text-sm text-gray-600">Body Style</label>
                <div className="flex gap-2 flex-wrap mt-2">
                  {(["SUV","Truck","Car","Van"] as Body[]).map((b) => (
                    <BodyChip
                      key={b}
                      label={b}
                      active={bodies.includes(b)}
                      onToggle={() =>
                        setBodies((prev) =>
                          prev.includes(b) ? (prev.filter(x => x!== b) as Body[]) : [...prev, b]
                        )
                      }
                    />
                  ))}
                </div>
              </div>
            </div>
          </div>

          <div className="bg-white rounded-2xl shadow p-4 md:p-6 flex flex-col gap-3">
            <div className="flex items-center gap-2 text-gray-700">
              <Info size={16} />
              <span className="text-sm">
                Estimate only. Final terms depend on lender approval, credit profile, vehicle, and programs.
              </span>
            </div>
            {zipToState(zip) === "CO" && (
              <div className="flex items-center gap-2 text-xs text-emerald-700 bg-emerald-50 border border-emerald-200 rounded-xl px-3 py-2">
                <AlertTriangle size={14} />
                <span>Colorado cap applied where relevant (max APR 21%).</span>
              </div>
            )}
            <div className="text-xs text-gray-500">Tax {Math.round(taxRate*1000)/10}% • Fees ${fees} • ZIP {zip || "—"}</div>
            <button className="inline-flex items-center justify-center gap-2 px-4 py-2 rounded-xl bg-black text-white hover:opacity-90">
              <Search size={16} />
              Update Results
            </button>
          </div>
        </div>

        {/* Loading / Error */}
        {loading && (
          <div className="mb-4 text-sm text-gray-600">Loading inventory…</div>
        )}
        {loadError && (
          <div className="mb-4 text-sm text-red-600">Error: {loadError}</div>
        )}

        {/* Results */}
        <div className="flex items-center justify-between mb-3">
          <div className="text-sm text-gray-600">Showing {list.length} results within {radius} miles</div>
          <div className="text-sm text-gray-500">Sorted by best payment fit, then distance</div>
        </div>

        <div className="grid md:grid-cols-2 gap-4">
          {list.map(({ v, dist, band, capInfo, payments, best, withinBand, aprLow, aprHigh }) => (
            <motion.div key={v.vin} initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} className="bg-white rounded-2xl shadow overflow-hidden">
              <div className="aspect-[16/9] bg-gray-100" style={{ backgroundImage: `url(${v.img})`, backgroundSize: 'cover', backgroundPosition: 'center' }} />
              <div className="p-4 md:p-5">
                <div className="flex items-center justify-between">
                  <h3 className="text-lg font-semibold">{v.year} {v.make} {v.model}{v.trim?` • ${v.trim}`:""}</h3>
                  <div className="text-sm text-gray-500">{v.miles.toLocaleString()} mi</div>
                </div>
                <div className="text-gray-700 mt-1">{v.dealer} • {v.city}, {v.state} • {dist.toFixed(1)} mi</div>
                <div className="flex flex-wrap items-center gap-2 mt-3">
                  <span className="px-2 py-1 rounded-md bg-gray-100 text-gray-700 text-xs">{v.body}</span>
                  <span className="px-2 py-1 rounded-md bg-gray-100 text-gray-700 text-xs">Band {band}</span>
                  {capInfo.cap && (<span className="px-2 py-1 rounded-md bg-emerald-100 text-emerald-800 text-xs">CO 21% cap</span>)}
                </div>

                <div className="mt-3 flex flex-wrap gap-2">
                  {payments.map((p) => (
                    <span key={p.term} className={`px-3 py-1 rounded-full text-sm border ${p.term===best.term?"bg-black text-white border-black":"bg-white border-gray-300"}`}>
                      {p.term} mo: {formatMoney(p.pmtLow)}–{formatMoney(p.pmtHigh)}
                    </span>
                  ))}
                </div>

                <details className="mt-3 group">
                  <summary className="cursor-pointer text-sm text-gray-700 flex items-center gap-2">
                    Why this estimate?
                    <span className="text-gray-400 group-open:hidden">▸</span>
                    <span className="text-gray-400 hidden group-open:inline">▾</span>
                  </summary>
                  <div className="text-sm text-gray-600 mt-2 space-y-1">
                    <div>Credit tier: <b>{tier}</b> • Age: <b>{new Date().getFullYear()-v.year} yrs</b> • Miles: <b>{v.miles.toLocaleString()}</b></div>
                    <div>APR range: <b>{formatAPR(aprLow)}–{formatAPR(aprHigh)}</b> {capInfo.cap?"(capped)":""}</div>
                    <div>Amount financed includes tax & fees and your down/trade selections.</div>
                    <div className="text-xs text-gray-500">Estimates only; lender approval & programs will set final terms.</div>
                  </div>
                </details>

                <div className="mt-4 flex flex-wrap items-center gap-2">
                  <button className="px-4 py-2 rounded-xl bg-black text-white hover:opacity-90">View details</button>
                  <button className="px-4 py-2 rounded-xl border border-gray-300 hover:border-black">Text this deal</button>
                  {!withinBand && (
                    <span className="text-xs text-amber-700 bg-amber-50 border border-amber-200 rounded-lg px-2 py-1 inline-flex items-center gap-1">
                      <AlertTriangle size={12}/>Payment not in target; try shorter term or add down.
                    </span>
                  )}
                </div>
              </div>
            </motion.div>
          ))}
        </div>

        {(!loading && list.length === 0) && (
          <div className="mt-6 p-4 rounded-2xl border border-dashed border-gray-300 text-center text-gray-600">
            No matches under {formatMoney(targetPmt)} within {radius} miles. Try increasing radius, adding down, or selecting more body styles.
          </div>
        )}

        <div className="mt-10 text-xs text-gray-500 flex flex-col gap-1">
          <div>Demo config: tax {Math.round(taxRate*1000)/10}% • fees ${fees}. Replace with Admin values later.</div>
          <div>ZIP database & state caps are minimal for demo; swap for full datasets in production.</div>
        </div>
      </div>
    </div>
  );
}
