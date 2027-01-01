// Open Charge Map fetch and normalisation. Data © Open Charge Map contributors.
import { OCM_CONNECTION } from './engine.js';

const API = 'https://api.openchargemap.io/v3/poi/';
const CACHE_KEY = 'cw.ocmcache.v2';
const CACHE_MS = 24 * 3600 * 1000;

function readCache() {
  try { return JSON.parse(localStorage.getItem(CACHE_KEY)) || {}; } catch { return {}; }
}
function writeCache(c) {
  try { localStorage.setItem(CACHE_KEY, JSON.stringify(c)); } catch { /* full or blocked */ }
}

export async function fetchChargers({ lat, lng, radiusKm, key }) {
  const ck = `${lat.toFixed(3)},${lng.toFixed(3)},${radiusKm}`;
  const cache = readCache();
  if (cache[ck] && Date.now() - cache[ck].t < CACHE_MS) return { sites: cache[ck].sites, cached: true };

  const q = new URLSearchParams({
    output: 'json', countrycode: 'AU', latitude: lat, longitude: lng,
    distance: radiusKm, distanceunit: 'KM', maxresults: 300, compact: 'false', verbose: 'false',
  });
  if (key) q.set('key', key);
  const res = await fetch(API + '?' + q, { headers: { Accept: 'application/json' } });
  if (res.status === 401 || res.status === 403) throw new Error('OCM_KEY');
  if (!res.ok) throw new Error('Open Charge Map returned ' + res.status);
  const sites = (await res.json()).map(normalise).filter(Boolean);

  // keep the cache small: latest 8 searches
  const entries = Object.entries(cache).sort((a, b) => b[1].t - a[1].t).slice(0, 7);
  writeCache(Object.fromEntries([...entries, [ck, { t: Date.now(), sites }]]));
  return { sites, cached: false };
}

// Chargers within corridorKm of an encoded polyline (OCM's "polyline" search, one request).
export async function fetchChargersAlongRoute({ polyline, corridorKm, key }) {
  const ck = 'route:' + corridorKm + ':' + polyline.length + ':' + polyline.slice(0, 40) + polyline.slice(-40);
  const cache = readCache();
  if (cache[ck] && Date.now() - cache[ck].t < CACHE_MS) return { sites: cache[ck].sites, cached: true };
  const q = new URLSearchParams({
    output: 'json', countrycode: 'AU', polyline, distance: corridorKm, distanceunit: 'KM',
    maxresults: 1500, compact: 'false', verbose: 'false',
  });
  if (key) q.set('key', key);
  const res = await fetch(API + '?' + q, { headers: { Accept: 'application/json' } });
  if (res.status === 401 || res.status === 403) throw new Error('OCM_KEY');
  if (!res.ok) throw new Error('Open Charge Map returned ' + res.status);
  const sites = (await res.json()).map(normalise).filter(Boolean);
  const entries = Object.entries(cache).sort((a, b) => b[1].t - a[1].t).slice(0, 3);
  writeCache(Object.fromEntries([...entries, [ck, { t: Date.now(), sites }]]));
  return { sites, cached: false };
}

export function normalise(p) {
  const a = p.AddressInfo || {};
  if (a.Latitude == null) return null;
  const connectors = (p.Connections || []).map((c) => {
    const type = OCM_CONNECTION[c.ConnectionTypeID] || 'other';
    let current = c.CurrentTypeID === 30 ? 'DC' : c.CurrentTypeID === 10 || c.CurrentTypeID === 20 ? 'AC' : null;
    if (!current) current = ['ccs2', 'ccs1', 'chademo'].includes(type) ? 'DC' : 'AC';
    let kw = c.PowerKW;
    if (!kw && c.Amps && c.Voltage) kw = Math.round((c.Amps * c.Voltage * (c.CurrentTypeID === 20 ? 1.732 : 1)) / 100) / 10;
    const statusOk = c.StatusType ? c.StatusType.IsOperational !== false : true;
    return {
      type, current, kw: kw || null, qty: c.Quantity || 1,
      phases: c.CurrentTypeID === 10 ? 1 : c.CurrentTypeID === 20 ? 3 : null,
      ok: statusOk,
    };
  });
  const status = p.StatusType;
  return {
    id: p.ID,
    name: a.Title || 'Charger',
    address: [a.AddressLine1, a.Town, a.StateOrProvince, a.Postcode].filter(Boolean).join(', '),
    lat: a.Latitude, lng: a.Longitude,
    distanceKm: a.Distance,
    operator: (p.OperatorInfo && p.OperatorInfo.Title) || 'Unknown operator',
    operatorUrl: p.OperatorInfo && p.OperatorInfo.WebsiteURL,
    usageCost: p.UsageCost || '',
    usageType: (p.UsageType && p.UsageType.Title) || '',
    comments: [p.GeneralComments, a.AccessComments].filter(Boolean).join(' '),
    needsAccount: !!(p.UsageType && (p.UsageType.IsMembershipRequired || /membership/i.test(p.UsageType.Title || ''))),
    payAtLocation: !!(p.UsageType && (p.UsageType.IsPayAtLocation || /pay at/i.test(p.UsageType.Title || ''))),
    verified: p.DateLastVerified || p.DateLastConfirmed || p.DateLastStatusUpdate || null,
    restricted: p.UsageType ? /restricted|notice required/i.test(p.UsageType.Title || '') : false,
    operational: status ? status.IsOperational !== false : true,
    statusTitle: status ? status.Title : 'Unknown',
    points: p.NumberOfPoints || connectors.reduce((n, c) => n + c.qty, 0),
    updated: p.DateLastStatusUpdate || p.DateLastVerified || p.DateLastConfirmed || null,
    connectors,
  };
}

export async function geocode(text) {
  const q = new URLSearchParams({ q: text, format: 'json', countrycodes: 'au', limit: 1 });
  const res = await fetch('https://nominatim.openstreetmap.org/search?' + q, { headers: { Accept: 'application/json' } });
  if (!res.ok) throw new Error('Address lookup failed');
  const r = await res.json();
  if (!r.length) throw new Error('No match for "' + text + '"');
  return { lat: +r[0].lat, lng: +r[0].lon, label: r[0].display_name.split(',').slice(0, 2).join(',') };
}
