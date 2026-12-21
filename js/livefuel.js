// Live fuel prices published next to the app by the GitHub Action:
// data/fuel-qld.json (scripts/build-qld-fuel.mjs) and data/fuel-nsw.json (scripts/build-nsw-fuel.mjs).
// Each file is absent until its secrets are set, and the app works without either.
import { haversineKm } from './engine.js';

export const utc = (ts) => new Date(/Z|[+-]\d\d:?\d\d$/.test(ts) ? ts : ts + 'Z');

export const LIVE_SOURCES = {
  qld: { file: 'data/fuel-qld.json', short: 'QLD', label: 'QLD Fuel Price Reporting' },
  nsw: { file: 'data/fuel-nsw.json', short: 'NSW', label: 'NSW FuelCheck' },
};
export const isLive = (f) => !!f && f.source in LIVE_SOURCES;

async function loadOne(key, url) {
  try {
    const res = await fetch(url, { cache: 'no-cache' });
    if (!res.ok) return null;
    const d = await res.json();
    if (!d || !Array.isArray(d.stations)) return null;
    const stations = d.stations.map((s) => ({
      id: s.id, name: s.n, brand: s.b, address: s.a, lat: s.lat, lng: s.lng, source: key,
      grades: Object.fromEntries(['E10', '91', '95', '98'].map((g) => [g, s.p[g] ? true : null])),
      live: Object.fromEntries(Object.entries(s.p).map(([g, [price, at]]) => [g, { price, at: utc(at).toISOString() }])),
    }));
    return { key, updated: d.updated, stations };
  } catch { return null; }
}

// Returns { feeds: [{key, updated, count}], stations } or null when no file is published.
export async function loadLivePrices(base = '') {
  const got = (await Promise.all(Object.entries(LIVE_SOURCES).map(([k, s]) => loadOne(k, base + s.file)))).filter(Boolean);
  if (!got.length) return null;
  return {
    feeds: got.map((g) => ({ key: g.key, updated: g.updated, count: g.stations.length })),
    stations: got.flatMap((g) => g.stations),
  };
}

// Live stations near a point, plus OSM stations that aren't the same station (within 150 m).
export function mergeStations(liveNear, osm) {
  const out = [...liveNear];
  for (const o of osm) {
    if (!liveNear.some((q) => haversineKm(q.lat, q.lng, o.lat, o.lng) < 0.15)) out.push(o);
  }
  return out;
}

// One price per grade from live stations: median, cheapest or nearest.
export function livePick(stations, grade, how) {
  const xs = stations.filter((s) => s.live && s.live[grade]);
  if (!xs.length) return null;
  if (how === 'nearest') {
    const s = xs.slice().sort((a, b) => a.distanceKm - b.distanceKm)[0];
    return { price: s.live[grade].price, n: 1, name: s.name };
  }
  const ps = xs.map((s) => s.live[grade].price).sort((a, b) => a - b);
  if (how === 'cheapest') return { price: ps[0], n: ps.length };
  const m = ps.length >> 1;
  return { price: ps.length % 2 ? ps[m] : Math.round(((ps[m - 1] + ps[m]) / 2) * 1000) / 1000, n: ps.length };
}

export function ago(iso, now = Date.now()) {
  const m = Math.round((now - new Date(iso)) / 60000);
  if (m < 1) return 'just now';
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 48) return `${h} h ago`;
  return `${Math.round(h / 24)} days ago`;
}
