// Route corridor helpers: driving route from OSRM, polyline encoding for Open Charge Map,
// and projecting a site onto the route to get "km along" and "km off route".
import { haversineKm } from './engine.js';

const OSRM = 'https://router.project-osrm.org/route/v1/driving/';

export async function fetchRoute(from, to) {
  const url = `${OSRM}${from.lng},${from.lat};${to.lng},${to.lat}?overview=full&geometries=geojson&annotations=duration`;
  const res = await fetch(url);
  if (!res.ok) throw new Error('Route lookup returned ' + res.status);
  const j = await res.json();
  if (j.code !== 'Ok' || !j.routes || !j.routes.length) throw new Error('No driving route found');
  const r = j.routes[0];
  const pts = r.geometry.coordinates.map(([lng, lat]) => ({ lat, lng }));
  // cumulative minutes at each point, from OSRM's per-segment durations
  const durs = r.legs && r.legs.length === 1 && r.legs[0].annotation && r.legs[0].annotation.duration;
  if (durs && durs.length === pts.length - 1) {
    let t = 0;
    pts[0].t = 0;
    durs.forEach((d, i) => { t += d / 60; pts[i + 1].t = t; });
  }
  const points = thin(pts, 0.5);
  const km = points[points.length - 1].km;
  if (points.some((p) => p.t == null)) for (const p of points) p.t = (p.km / km) * (r.duration / 60); // even pace fallback
  return { points, km: r.distance / 1000, minutes: r.duration / 60 };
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
