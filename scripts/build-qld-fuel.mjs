// Builds data/fuel-qld.json from the Queensland Fuel Price Reporting API.
// Runs in GitHub Actions with the QLD_FUEL_TOKEN secret, so the token never reaches the browser.
//
//   QLD_FUEL_TOKEN=... node scripts/build-qld-fuel.mjs            -> fetch live
//   QLD_FUEL_FIXTURE_DIR=test/qld node scripts/build-qld-fuel.mjs  -> build from saved JSON
//
// With neither set it writes nothing and exits 0, so the site still deploys without prices.
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import path from 'node:path';

const HOST = 'https://fppdirectapi-prod.fuelpricesqld.com.au';
const Q = 'countryId=21&geoRegionLevel=3&geoRegionId=1';
const PATHS = {
  brands: '/Subscriber/GetCountryBrands?countryId=21',
  fuels: '/Subscriber/GetCountryFuelTypes?countryId=21',
  sites: `/Subscriber/GetFullSiteDetails?${Q}`,
  prices: `/Price/GetSitesPrices?${Q}`,
};
// Fallback IDs in case fuel names change. Names are matched first.
const DEFAULT_IDS = { E10: 12, 91: 2, 95: 5, 98: 8 };

export function gradeOf(name) {
  const n = String(name || '').toUpperCase().trim();
  if (/^E10\b|E10 UNLEADED|UNLEADED E10/.test(n)) return 'E10';
  if (/^(ULP|UNLEADED|UNLEADED 91|U91)$/.test(n)) return '91';
  if (/95/.test(n) && /PULP|PREMIUM|RON|95/.test(n) && !/DIESEL/.test(n)) return '95';
  if (/98/.test(n) && !/DIESEL/.test(n)) return '98';
  return null;
}

export function buildDataset({ brands, fuels, sites, prices }, now = new Date()) {
  const brandName = new Map((brands.Brands || []).map((b) => [String(b.BrandId), b.Name]));
  const fuelGrade = new Map();
  for (const f of fuels.Fuels || []) { const g = gradeOf(f.Name); if (g) fuelGrade.set(String(f.FuelId), g); }
  if (!fuelGrade.size) for (const [g, id] of Object.entries(DEFAULT_IDS)) fuelGrade.set(String(id), g);

  const byId = new Map();
  for (const s of sites.S || []) {
    const lat = +s.Lat, lng = +s.Lng;
    if (!lat || !lng) continue;
    byId.set(String(s.S), {
      id: 'q' + s.S, n: s.N || 'Fuel station', b: brandName.get(String(s.B)) || '', a: s.A || '',
      lat: Math.round(lat * 1e5) / 1e5, lng: Math.round(lng * 1e5) / 1e5, p: {},
    });
  }
  for (const p of prices.SitePrices || []) {
    const st = byId.get(String(p.SiteId));
    const g = fuelGrade.get(String(p.FuelId));
    if (!st || !g || !p.Price || p.Price >= 9999) continue;
    const dollars = Math.round(p.Price) / 1000; // tenths of a cent -> $/L
    const prev = st.p[g];
    if (!prev || p.TransactionDateUtc > prev[1]) st.p[g] = [dollars, p.TransactionDateUtc];
  }
  const stations = [...byId.values()].filter((s) => Object.keys(s.p).length);
  return {
    updated: now.toISOString(),
    source: 'Queensland Government Fuel Price Reporting',
    count: stations.length,
    stations,
  };
}

async function get(token, p) {
  const res = await fetch(HOST + p, { headers: { Authorization: `FPDAPI SubscriberToken=${token}`, 'Content-Type': 'application/json' } });
  if (!res.ok) throw new Error(`${p} returned ${res.status}`);
  return res.json();
}

async function main() {
  const out = path.resolve(process.argv[2] || 'data/fuel-qld.json');
  const token = process.env.QLD_FUEL_TOKEN;
  const fixture = process.env.QLD_FUEL_FIXTURE_DIR;
  let raw;
  if (fixture) {
    raw = {};
    for (const k of Object.keys(PATHS)) raw[k] = JSON.parse(await readFile(path.join(fixture, k + '.json'), 'utf8'));
  } else if (token) {
    raw = {};
    for (const [k, p] of Object.entries(PATHS)) raw[k] = await get(token, p);
  } else {
    console.log('No QLD_FUEL_TOKEN set: skipping live fuel prices.');
    return;
  }
  const data = buildDataset(raw);
  await mkdir(path.dirname(out), { recursive: true });
  await writeFile(out, JSON.stringify(data));
  console.log(`Wrote ${data.count} stations to ${out}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((e) => { console.error(e.message); process.exit(1); });
}
