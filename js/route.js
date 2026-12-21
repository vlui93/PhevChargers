// Route corridor helpers: driving route from OSRM, polyline encoding for Open Charge Map,
// and projecting a site onto the route to get "km along" and "km off route".
import { haversineKm } from './engine.js';

const OSRM = 'https://router.project-osrm.org/route/v1/driving/';

export async function fetchRoute(from, to) {
  const url = `${OSRM}${from.lng},${from.lat};${to.lng},${to.lat}?overview=full&geometries=geojson`;
  const res = await fetch(url);
  if (!res.ok) throw new Error('Route lookup returned ' + res.status);
  const j = await res.json();
  if (j.code !== 'Ok' || !j.routes || !j.routes.length) throw new Error('No driving route found');
  const r = j.routes[0];
  const pts = r.geometry.coordinates.map(([lng, lat]) => ({ lat, lng }));
  return { points: thin(pts, 0.5), km: r.distance / 1000, minutes: r.duration / 60 };
}

// Keeps points at least minKm apart (plus the last), and adds cumulative km.
export function thin(points, minKm) {
  const out = [];
  let km = 0;
  for (const p of points) {
    const last = out[out.length - 1];
    if (!last) { out.push({ ...p, km: 0 }); continue; }
    const d = haversineKm(last.lat, last.lng, p.lat, p.lng);
    if (d >= minKm) { km += d; out.push({ ...p, km }); }
  }
  const end = points[points.length - 1];
  const last = out[out.length - 1];
  if (end && last && (last.lat !== end.lat || last.lng !== end.lng)) {
    out.push({ ...end, km: km + haversineKm(last.lat, last.lng, end.lat, end.lng) });
  }
  return out;
}

// Google encoded polyline algorithm, precision 5.
export function encodePolyline(points) {
  let out = '', pLat = 0, pLng = 0;
  const enc = (v) => {
    v = v < 0 ? ~(v << 1) : v << 1;
    let s = '';
    while (v >= 0x20) { s += String.fromCharCode((0x20 | (v & 0x1f)) + 63); v >>= 5; }
    return s + String.fromCharCode(v + 63);
  };
  for (const p of points) {
    const lat = Math.round(p.lat * 1e5), lng = Math.round(p.lng * 1e5);
    out += enc(lat - pLat) + enc(lng - pLng);
    pLat = lat; pLng = lng;
  }
  return out;
}

// Nearest point on the route. Returns { alongKm, offKm }.
export function projectOnRoute(route, lat, lng) {
  const kx = 111.32 * Math.cos((lat * Math.PI) / 180), ky = 110.57;
  let best = { offKm: Infinity, alongKm: 0 };
  for (let i = 0; i < route.length - 1; i++) {
    const a = route[i], b = route[i + 1];
    const ax = (a.lng - lng) * kx, ay = (a.lat - lat) * ky;
    const bx = (b.lng - lng) * kx, by = (b.lat - lat) * ky;
    const dx = bx - ax, dy = by - ay;
    const len2 = dx * dx + dy * dy;
    let t = len2 ? -(ax * dx + ay * dy) / len2 : 0;
    t = Math.max(0, Math.min(1, t));
    const px = ax + t * dx, py = ay + t * dy;
    const d = Math.sqrt(px * px + py * py);
    if (d < best.offKm) best = { offKm: d, alongKm: a.km + t * (b.km - a.km) };
  }
  return best;
}

// Picks up to n good stops spaced at least gapKm apart along the route.
export function pickStops(rows, n = 3, gapKm = 120) {
  const cands = rows.filter((r) => r.saving != null && r.saving > 0).sort((a, b) => b.saving - a.saving);
  const out = [];
  for (const r of cands) {
    if (out.every((o) => Math.abs(o.alongKm - r.alongKm) >= gapKm)) out.push(r);
    if (out.length >= n) break;
  }
  return out.sort((a, b) => a.alongKm - b.alongKm);
}
