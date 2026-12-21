// Builds data/fuel-nsw.json from the NSW FuelCheck API (api.nsw.gov.au, "Fuel API").
// Runs in GitHub Actions with the NSW_FUEL_KEY and NSW_FUEL_SECRET secrets, so they never reach the browser.
//
//   NSW_FUEL_KEY=... NSW_FUEL_SECRET=... node scripts/build-nsw-fuel.mjs     -> fetch live
//   NSW_FUEL_FIXTURE=test/nsw/prices.json node scripts/build-nsw-fuel.mjs  -> build from saved JSON
//
// The free plan allows 2,500 calls a month and each refresh costs 2 (token + prices).
// With NSW_FUEL_REUSE_URL set, a published copy younger than NSW_FUEL_MIN_AGE_MIN (default 55)
// is reused instead of calling the API, so a 30-minute schedule refreshes NSW about hourly.
// If the API fails, the previous copy is reused. Without keys it writes nothing and exits 0.
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { randomUUID } from 'node:crypto';
import path from 'node:path';

const HOST = 'https://api.onegov.nsw.gov.au';
const GRADE = { E10: 'E10', U91: '91', P95: '95', P98: '98' };

// FuelCheck reports times as Sydney local time, "dd/MM/yyyy HH:mm:ss".
function sydneyOffsetMs(utcMs) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-AU', {
    timeZone: 'Australia/Sydney', hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
  }).formatToParts(new Date(utcMs)).map((p) => [p.type, p.value]));
  return Date.UTC(+parts.year, parts.month - 1, +parts.day, +parts.hour, +parts.minute, +parts.second) - utcMs;
}
export function sydneyToUtc(s) {
  const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})\s+(\d{1,2}):(\d{2})(?::(\d{2}))?/.exec(String(s || ''));
  if (!m) { const d = new Date(s); return isNaN(d) ? null : d.toISOString(); }
  const local = Date.UTC(+m[3], m[2] - 1, +m[1], +m[4], +m[5], +(m[6] || 0));
  let utc = local - sydneyOffsetMs(local);
  utc = local - sydneyOffsetMs(utc); // second pass settles daylight-saving edges
  return new Date(utc).toISOString();
}

export function buildNswDataset({ stations = [], prices = [] }, now = new Date()) {
  const byCode = new Map();
  for (const s of stations) {
    const loc = s.location || {};
    const lat = +loc.latitude, lng = +loc.longitude;
    if (!lat || !lng) continue;
    byCode.set(String(s.code), {
      id: 'n' + s.code, n: s.name || 'Fuel station', b: s.brand || '', a: s.address || '',
      st: s.state || 'NSW', lat: Math.round(lat * 1e5) / 1e5, lng: Math.round(lng * 1e5) / 1e5, p: {},
    });
  }
  for (const p of prices) {
    const st = byCode.get(String(p.stationcode));
    const g = GRADE[String(p.fueltype || '').toUpperCase()];
    const c = +p.price;
    if (!st || !g || !c || c <= 0 || c >= 999) continue;
    const at = sydneyToUtc(p.lastupdated) || now.toISOString();
    const prev = st.p[g];
    if (!prev || at > prev[1]) st.p[g] = [Math.round(c * 10) / 1000, at]; // cents/L -> $/L
  }
  const out = [...byCode.values()].filter((s) => Object.keys(s.p).length);
  return { updated: now.toISOString(), source: 'NSW FuelCheck', count: out.length, stations: out };
}

function stamp(d = new Date()) {
  // dd/MM/yyyy hh:mm:ss AM in UTC, as the API asks for
  const z = (n) => String(n).padStart(2, '0');
  const h = d.getUTCHours();
  return `${z(d.getUTCDate())}/${z(d.getUTCMonth() + 1)}/${d.getUTCFullYear()} ${z(h % 12 || 12)}:${z(d.getUTCMinutes())}:${z(d.getUTCSeconds())} ${h < 12 ? 'AM' : 'PM'}`;
}

async function fetchLive(key, secret) {
  const basic = Buffer.from(`${key}:${secret}`).toString('base64');
  const t = await fetch(`${HOST}/oauth/client_credential/accesstoken?grant_type=client_credentials`, { headers: { Authorization: `Basic ${basic}` } });
  if (!t.ok) throw new Error(`token request returned ${t.status}`);
  const { access_token: token } = await t.json();
  if (!token) throw new Error('token response had no access_token');
  const r = await fetch(`${HOST}/FuelPriceCheck/v2/fuel/prices`, {
    headers: {
      Authorization: `Bearer ${token}`, apikey: key, 'Content-Type': 'application/json; charset=utf-8',
      transactionid: randomUUID(), requesttimestamp: stamp(),
    },
  });
  if (!r.ok) throw new Error(`prices request returned ${r.status}`);
  return r.json();
}

async function previous(url) {
  if (!url) return null;
  try {
    const r = await fetch(url, { cache: 'no-store' });
    if (!r.ok) return null;
    const d = await r.json();
    return d && Array.isArray(d.stations) && d.updated ? d : null;
  } catch { return null; }
}

async function main() {
  const out = path.resolve(process.argv[2] || 'data/fuel-nsw.json');
  const { NSW_FUEL_KEY: key, NSW_FUEL_SECRET: secret, NSW_FUEL_FIXTURE: fixture, NSW_FUEL_REUSE_URL: reuse } = process.env;
  const minAge = +(process.env.NSW_FUEL_MIN_AGE_MIN || 55);
  let data;
  if (fixture) {
    data = buildNswDataset(JSON.parse(await readFile(fixture, 'utf8')));
  } else if (key && secret) {
    const prev = await previous(reuse);
    const age = prev ? (Date.now() - new Date(prev.updated)) / 60000 : Infinity;
    if (age < minAge) {
      data = prev;
      console.log(`Reusing NSW prices from ${Math.round(age)} min ago (saves API calls).`);
    } else {
      try { data = buildNswDataset(await fetchLive(key, secret)); }
      catch (e) {
        if (!prev) throw e;
        console.warn(`NSW API failed (${e.message}); republishing the copy from ${Math.round(age)} min ago.`);
        data = prev;
      }
    }
  } else {
    console.log('No NSW_FUEL_KEY / NSW_FUEL_SECRET set: skipping NSW fuel prices.');
    return;
  }
  await mkdir(path.dirname(out), { recursive: true });
  await writeFile(out, JSON.stringify(data));
  console.log(`Wrote ${data.count} NSW stations to ${out}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((e) => { console.error(e.message); process.exit(1); });
}
