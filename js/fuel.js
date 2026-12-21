// Fuel station locations from OpenStreetMap (Overpass API). Prices are not in OSM:
// the user enters what the board shows, until a state fuel-price feed is wired in.
import { haversineKm } from './engine.js';

const OVERPASS = 'https://overpass-api.de/api/interpreter';
const CACHE_KEY = 'cw.fuelcache.v1';
const CACHE_MS = 6 * 3600 * 1000;
const GRADE_TAGS = { E10: 'fuel:e10', 91: 'fuel:octane_91', 95: 'fuel:octane_95', 98: 'fuel:octane_98' };

function readCache() { try { return JSON.parse(localStorage.getItem(CACHE_KEY)) || {}; } catch { return {}; } }
function writeCache(c) { try { localStorage.setItem(CACHE_KEY, JSON.stringify(c)); } catch { /* ignore */ } }

export async function fetchFuelStations({ lat, lng, radiusKm }) {
  const r = Math.min(radiusKm, 20) * 1000; // keep Overpass queries light
  const ck = `${lat.toFixed(3)},${lng.toFixed(3)},${r}`;
  const cache = readCache();
  if (cache[ck] && Date.now() - cache[ck].t < CACHE_MS) return cache[ck].stations.map((s) => ({ ...s, distanceKm: haversineKm(lat, lng, s.lat, s.lng) }));
  const q = `[out:json][timeout:25];(node["amenity"="fuel"](around:${r},${lat},${lng});way["amenity"="fuel"](around:${r},${lat},${lng}););out center tags;`;
  const stations = await overpass(q);
  const entries = Object.entries(cache).sort((a, b) => b[1].t - a[1].t).slice(0, 5);
  writeCache(Object.fromEntries([...entries, [ck, { t: Date.now(), stations }]]));
  return stations.map((s) => ({ ...s, distanceKm: haversineKm(lat, lng, s.lat, s.lng) }));
}

async function overpass(q) {
  const res = await fetch(OVERPASS, {
    method: 'POST', body: 'data=' + encodeURIComponent(q),
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
  });
  if (!res.ok) throw new Error('Fuel station lookup returned ' + res.status);
  return ((await res.json()).elements || []).map(normaliseFuel).filter(Boolean);
}

// Fuel stations within corridorKm (capped at 5) of a route given as [{lat,lng}].
export async function fetchFuelAlongRoute({ points, corridorKm }) {
  const r = Math.min(corridorKm, 5) * 1000;
  const line = points.map((p) => `${p.lat.toFixed(5)},${p.lng.toFixed(5)}`).join(',');
  const q = `[out:json][timeout:90];(node["amenity"="fuel"](around:${r},${line});way["amenity"="fuel"](around:${r},${line}););out center tags;`;
  return overpass(q);
}

export function normaliseFuel(e) {
  const t = e.tags || {};
  const lat = e.lat ?? (e.center && e.center.lat);
  const lng = e.lon ?? (e.center && e.center.lon);
  if (lat == null || lng == null) return null;
  if (t.access === 'private') return null;
  const grades = {};
  for (const [g, tag] of Object.entries(GRADE_TAGS)) grades[g] = t[tag] === 'yes' ? true : t[tag] === 'no' ? false : null;
  return {
    id: `${e.type[0]}${e.id}`,
    name: t.name || t.brand || 'Fuel station',
    brand: t.brand || t.operator || '',
    address: [t['addr:housenumber'] && t['addr:street'] ? `${t['addr:housenumber']} ${t['addr:street']}` : t['addr:street'], t['addr:suburb'] || t['addr:city']].filter(Boolean).join(', '),
    lat, lng, grades,
    hours: t.opening_hours || '',
  };
}
