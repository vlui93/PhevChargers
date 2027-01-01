import {
  GRADES, PLUG_NAMES, BAND_NAMES, SORTS, BRAND_NAMES, speedBand, evaluate, breakEven, sortRows, brandInfo,
} from './engine.js';
import { VEHICLES } from './data.js';
import { resolvePrice } from './pricing.js';
import { loadShared, unshared, sharedFileText, SHARED_EDIT } from './shared.js';
import { fetchChargers, fetchChargersAlongRoute, geocode } from './ocm.js';
import { fetchFuelStations, fetchFuelAlongRoute } from './fuel.js';
import { fetchRoute, thin, encodePolyline, projectOnRoute } from './route.js';
import { buildSegments, planTrip, googleMapsUrl } from './trip.js';
import { loadLivePrices, mergeStations, livePick, ago, isLive, LIVE_SOURCES } from './livefuel.js';
import { haversineKm } from './engine.js';

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const c = (dollars) => (dollars == null ? '–' : `${Math.round(dollars * 100)}c`);
const money = (d) => (d == null ? '–' : `$${d.toFixed(2)}`);
const mins = (m) => (m == null ? '–' : m >= 90 ? `${Math.floor(m / 60)} h ${Math.round(m % 60)} min` : `${Math.round(m)} min`);

// ---------- persistent state ----------
const SKEY = 'cw.settings.v1', OKEY = 'cw.overrides.v1', FKEY = 'cw.fuelprices.v1';
const DEFAULTS = {
  vehicleId: 'rav4phev2026',
  vehicle: { ...VEHICLES.rav4phev2026 },
  fuel: { grade: '95', prices: { E10: 1.80, 91: 1.85, 95: 2.00, 98: 2.10 }, setOn: null, auto: true, autoStat: 'median' },
  fuelSort: 'near',
  plan: { from: 20, to: 80, stayMin: 0 },
  ocmKey: '',
  memberships: { tesla: false, chargefox: false },
  valueOfTime: 30,
  filters: {
    plugs: ['type2', 'ccs2'], current: 'both', bands: ['ac', 'dc50', 'fast', 'ultra'],
    maxC: '', cheaperOnly: false, hideUnknown: false, hideDown: true, hideRestricted: true, hideAccount: false,
    operator: '', batteryFriendly: false, hideBrandLocked: true,
  },
  ownedBrands: ['Toyota'],
  mapLayers: { chargers: true, fuel: true },
  fuelOnlyMyGrade: false,
  mode: 'place',
  route: { from: 'Sydney NSW', to: 'Brisbane QLD', corridorKm: 5, planned: false },
  trip: { maxMin: 30, minSave: 1 },
  sort: 'saving', view: 'list', radiusKm: 10, lastPlace: '',
};
const load = (k, d) => { try { const v = JSON.parse(localStorage.getItem(k)); return v ? v : d; } catch { return d; } };
const merge = (d, s) => { const o = { ...d }; for (const k in s) o[k] = d[k] && typeof d[k] === 'object' && !Array.isArray(d[k]) ? merge(d[k], s[k]) : s[k]; return o; };
const S = merge(DEFAULTS, load(SKEY, {}));
let overrides = load(OKEY, {});
let fuelOverrides = load(FKEY, {});
const save = () => { try { localStorage.setItem(SKEY, JSON.stringify(S)); localStorage.setItem(OKEY, JSON.stringify(overrides)); localStorage.setItem(FKEY, JSON.stringify(fuelOverrides)); } catch { /* ignore */ } };

let sites = [];
let center = null;
let rows = [];
let map = null, markerLayer = null;
let fuelStations = [], fuelStatus = '';
let hiddenBrand = 0;
let routeInfo = null, stopIds = new Map(), tripPlan = null;
let live = null;
let shared = { map: {}, entries: [] };

// ---------- pricing ----------
function priceFor(site, conn) {
  return resolvePrice(site, conn, { override: overrides[`${site.id}:${conn.current}`], shared: shared.map[`${site.id}:${conn.current}`], memberships: S.memberships });
}

const CONF = {
  user: ['You verified', 'good'], shared: ['Checked price', 'good'], sharedOld: ['Checked over 6 months ago', 'mid'], official: ['Official rate', 'good'], parsed: ['Listed price', 'mid'],
  indicative: ['Estimated from network', 'mid'], old: ['Old listing', 'bad'], unknown: ['Price unknown', 'bad'],
};

// ---------- build rows ----------
function options(site) {
  const f = S.filters, v = S.vehicle, seen = new Set(), out = [];
  for (const conn of site.connectors) {
    if (!f.plugs.includes(conn.type)) continue;
    if (!v.plugs.includes(conn.type)) continue; // the car can't take it
    if (f.current !== 'both' && conn.current !== f.current) continue;
    const band = speedBand(conn.current, conn.kw);
    if (!f.bands.includes(band)) continue;
    if (f.hideDown && !conn.ok) continue;
    const k = `${conn.type}|${conn.current}|${conn.kw}`;
    if (seen.has(k)) { out.find((o) => o.key === k).qty += conn.qty; continue; }
    seen.add(k);
    const price = priceFor(site, conn);
    const ev = evaluate(conn, price.tariff, v, S.plan, S.fuel);
    ev.valueScore = ev.cost == null ? null : ev.cost + (ev.minutes / 60) * S.valueOfTime;
    out.push({ key: k, conn, band, price, qty: conn.qty, ...ev });
  }
  return out.filter((o) => {
    if (f.hideUnknown && o.cost == null) return false;
    if (f.maxC !== '' && o.cPerKwh != null && o.cPerKwh > +f.maxC) return false;
    if (f.maxC !== '' && o.cPerKwh == null && f.hideUnknown) return false;
    if (f.cheaperOnly && !o.cheaperThanPetrol) return false;
    return true;
  });
}

function buildRows() {
  const f = S.filters;
  rows = [];
  hiddenBrand = 0;
  for (const site of sites) {
    if (f.hideRestricted && site.restricted) continue;
    if (f.hideAccount && site.needsAccount) continue;
    site._brand = brandInfo(site, S.ownedBrands);
    if (f.hideBrandLocked && site._brand && site._brand.locked) { hiddenBrand++; continue; }
    if (f.hideDown && !site.operational) continue;
    if (f.operator && site.operator !== f.operator) continue;
    const opts = options(site);
    if (!opts.length) continue;
    const sorted = sortRows(opts.map((o) => ({ ...o, distanceKm: site.distanceKm, alongKm: site.alongKm })), S.sort === 'along' ? 'saving' : S.sort);
    let best = sorted[0];
    if (f.batteryFriendly) best = sorted.find((o) => o.conn.current === 'AC' && o.cost != null) || best;
    const bestAC = sortRows(sorted.filter((o) => o.conn.current === 'AC'), S.sort)[0] || null;
    const bestDC = sortRows(sorted.filter((o) => o.conn.current === 'DC'), S.sort)[0] || null;
    rows.push({ site, opts: sorted, best, bestAC, bestDC, ...best, distanceKm: site.distanceKm, alongKm: site.alongKm });
  }
  rows = sortRows(rows, S.sort);
  tripPlan = routeInfo ? makePlan() : null;
  stopIds = new Map(tripPlan ? tripPlan.stops.map((s, i) => [s.cand.id, i + 1]) : []);
  if (f.batteryFriendly) rows.sort((a, b) => (a.best.conn.current === 'AC' ? 0 : 1) - (b.best.conn.current === 'AC' ? 0 : 1));
}

// ---------- render ----------
function vsPetrol(o) {
  if (o.saving == null) return '';
  const g = S.fuel.grade;
  return o.saving >= 0
    ? `<span class="vs good">Saves ${money(o.saving)} vs ${esc(g)}</span>`
    : `<span class="vs bad">${money(-o.saving)} more than ${esc(g)}</span>`;
}

function badges(site, o) {
  const b = [];
  if (o.price.tariff && o.price.tariff.perKwh === 0 && !o.price.tariff.perMin && !o.price.tariff.sessionFee) b.push(['Free', 'good']);
  if (o.price.tariff && o.price.tariff.freeKwh) b.push([`First ${o.price.tariff.freeKwh} kWh free`, 'good']);
  const [cl, ct] = CONF[o.price.confidence];
  if (o.price.confidence !== 'user' && o.price.confidence !== 'official') b.push([cl, ct]);
  if (o.price.freeClaim) b.push([o.price.freeClaim === 'undated' ? '“Free” claim not confirmed' : `Listed free in ${o.price.freeClaim}, not confirmed`, 'bad']);
  if (site.needsAccount) b.push(['App or membership needed', 'mid']);
  if (o.price.tariff && o.price.tariff.low != null) b.push([`From ${Math.round(o.price.tariff.low * 100)}c, varies`, 'mid']);
  if (o.price.tariff && o.price.tariff.perMin) b.push(['Per-minute pricing', 'mid']);
  if (o.idle > 0) b.push([`Idle fee ${money(o.idle)}`, 'bad']);
  if (stopIds.has(site.id)) b.push([`Planned stop ${stopIds.get(site.id)}`, 'good']);
  if (site._brand) b.push(site._brand.locked ? [site._brand.note, 'bad'] : site._brand.brand === 'Tesla' ? ['Tesla app', 'mid'] : [`${site._brand.brand} site`, 'mid']);
  if (site.points <= 1) b.push(['Single plug', 'mid']);
  if (o.limitedByStay) b.push(['Won’t reach target in your stay', 'mid']);
  return b.map(([t, k]) => `<span class="tag ${k}">${esc(t)}</span>`).join('');
}

function powerLine(o) {
  const rated = o.conn.kw ? `${o.conn.kw} kW` : '? kW';
  return `${o.conn.current} ${PLUG_NAMES[o.conn.type]} ${rated} → ${Math.round(o.kw)} kW for you`;
}

function where(x) {
  if (routeInfo && x.alongKm != null) return `${Math.round(x.alongKm)} km from ${esc(routeInfo.fromLabel)} · ${x.offKm.toFixed(1)} km off route`;
  return x.distanceKm != null ? x.distanceKm.toFixed(1) + ' km' : '';
}

function rowHtml(r, o = r.best) {
  const s = r.site;
  const cls = o.cheaperThanPetrol == null ? 'unk' : o.cheaperThanPetrol ? 'good' : 'bad';
  return `<article class="row" data-id="${s.id}" tabindex="0">
    <div class="price ${cls}"><b>${o.cPerKwh == null ? '?' : Math.round(o.cPerKwh)}</b><span>c/kWh</span></div>
    <div class="main">
      <h3>${esc(s.name)}</h3>
      <p class="sub">${esc(s.operator)} · ${where(s)}</p>
      <p class="pw">${esc(powerLine(o))} · ${o.qty} plug${o.qty > 1 ? 's' : ''}</p>
      <p class="tags">${badges(s, o)}</p>
    </div>
    <div class="side"><b>${money(o.cost)}</b><span>${mins(o.minutes)}</span>${vsPetrol(o)}</div>
  </article>`;
}

function renderFuel() {
  const v = S.vehicle, g = S.fuel.grade, p = S.fuel.prices[g];
  const ac = breakEven(p, v, 'AC'), dc = breakEven(p, v, 'DC');
  $('be').innerHTML = p
    ? `Charging beats <b>${esc(g)}</b> below <b>${c(ac)}/kWh</b> on AC and <b>${c(dc)}/kWh</b> on DC`
    : 'Enter a price for your grade to see the break-even';
  $('beAll').innerHTML = `<tr><th>Grade</th><th>$/L</th><th>AC</th><th>DC</th></tr>` + GRADES.map((x) => {
    const px = S.fuel.prices[x];
    return `<tr class="${x === g ? 'on' : ''}"><td>${x}</td><td>${px ? px.toFixed(2) : '–'}</td><td>${c(breakEven(px, v, 'AC'))}</td><td>${c(breakEven(px, v, 'DC'))}</td></tr>`;
  }).join('');
  $('fuelDate').textContent = S.fuel.setOn ? `Prices ${/^\d{4}-/.test(S.fuel.setOn) ? 'set ' : ''}${S.fuel.setOn}.` : 'Sample prices. Type today’s pump prices.';
  for (const x of GRADES) $('g' + x).closest('.g').classList.toggle('on', x === g);
}

function renderResults() {
  buildRows();
  const n = rows.length;
  if (!sites.length) {
    $('status').textContent = center ? 'No chargers found here.' : 'Search a suburb or tap Near me.';
  } else {
    $('status').textContent = `${n} site${n === 1 ? '' : 's'} match · ${sites.length} within ` +
      (routeInfo ? `${S.route.corridorKm} km of the route` : `${S.radiusKm} km` + (center && center.label ? ` of ${center.label}` : '')) +
      (hiddenBrand ? ` · ${hiddenBrand} brand-only hidden` : '');
  }
  let sect = -1;
  const withSections = (r) => {
    if (!routeInfo || S.sort !== 'along') return rowHtml(r);
    const b = Math.floor(r.alongKm / 100);
    const h = b !== sect ? `<h3 class="sect">${b * 100}–${b * 100 + 100} km</h3>` : '';
    sect = b;
    return h + rowHtml(r);
  };
  $('list').innerHTML = rows.map(withSections).join('') || (sites.length ? '<p class="empty">Nothing matches these filters. Loosen them in Filters.</p>' : '');
  const col = (cur) => sortRows(rows.filter((r) => (cur === 'AC' ? r.bestAC : r.bestDC)).map((r) => ({ ...r, ...(cur === 'AC' ? r.bestAC : r.bestDC) })), S.sort);
  $('colAC').innerHTML = col('AC').map((r) => rowHtml(r, cur(r, 'AC'))).join('') || '<p class="empty">No AC options</p>';
  $('colDC').innerHTML = col('DC').map((r) => rowHtml(r, cur(r, 'DC'))).join('') || '<p class="empty">No DC options</p>';
  renderFuelList();
  renderTrip();
  if (S.view === 'map') drawMap();
  renderOperators();
}
const cur = (r, k) => (k === 'AC' ? r.bestAC : r.bestDC);

function makePlan() {
  const v = S.vehicle, fuelPrice = S.fuel.prices[S.fuel.grade];
  if (!fuelPrice) return null;
  // each site's cheapest known option is its candidate
  const cands = [];
  for (const r of rows) {
    const o = r.opts.filter((x) => x.cost != null).sort((p, q) => p.cPerKwh - q.cPerKwh)[0];
    if (o) cands.push({ id: r.site.id, alongKm: r.site.alongKm, offKm: r.site.offKm, lat: r.site.lat, lng: r.site.lng, row: r, opt: o });
  }
  const chargeAt = (c, from, to) => {
    const e = evaluate(c.opt.conn, c.opt.price.tariff, v, { from, to, stayMin: S.trip.maxMin }, S.fuel);
    return e.cost == null ? null : { kWhBattery: e.kWhBattery, cost: e.cost, minutes: e.minutes, kw: e.kw };
  };
  if (!routeInfo.segs) routeInfo.segs = buildSegments(routeInfo.points, v);
  return planTrip({
    segs: routeInfo.segs, totalKm: routeInfo.points[routeInfo.points.length - 1].km, v,
    startPct: S.plan.from, targetPct: S.plan.to, fuelPrice, cands, chargeAt, minSaving: S.trip.minSave,
  });
}

function renderTrip() {
  const el = $('trip');
  if (!routeInfo || S.mode !== 'route') { el.hidden = true; return; }
  el.hidden = false;
  const g = S.fuel.grade, p = tripPlan;
  const hm = (m) => (m < 60 ? `${Math.round(m)} min` : `${Math.floor(m / 60)} h ${String(Math.round(m % 60)).padStart(2, '0')} min`);
  const gmaps = googleMapsUrl(routeInfo.fromPos, routeInfo.toPos, p ? p.stops.map((s) => s.cand) : []);
  const controls = `<div class="tctl">
      <label>Max time per stop<select id="tMax">${[15, 20, 30, 45, 60].map((m) => `<option value="${m}" ${m === S.trip.maxMin ? 'selected' : ''}>${m} min</option>`).join('')}</select></label>
      <label>Stop only if it saves at least<select id="tSave">${[0.5, 1, 2, 5].map((d) => `<option value="${d}" ${d === S.trip.minSave ? 'selected' : ''}>${money(d)}</option>`).join('')}</select></label>
    </div>`;
  let body;
  if (!p) body = `<p>Enter a price for ${esc(g)} to plan stops.</p>`;
  else {
    const stops = p.stops.map((s, i) => {
      const site = s.cand.row.site;
      return `<li><div class="sh"><b>${i + 1}. <a href="#" data-stop="${site.id}">${esc(site.name)}</a></b><span>${Math.round(s.cand.alongKm)} km · ${hm(s.atMin)} in</span></div>
        <div class="sd">${esc(powerLine(s.cand.opt))} · ${Math.round(s.cand.opt.cPerKwh)}c/kWh</div>
        <div class="sd">Arrive ${Math.round(s.arrPct)}% → leave ${Math.round(s.leavePct)}% · ${Math.round(s.charge.minutes)} min · ${money(s.charge.cost)}${s.detour > 0.05 ? ` + ${money(s.detour)} detour` : ''} · <span class="good">saves ${money(s.net)}</span></div>
        <div class="sd"><a href="https://www.google.com/maps/dir/?api=1&destination=${site.lat},${site.lng}" target="_blank" rel="noopener">Navigate to this stop</a></div></li>`;
    }).join('');
    const flat = p.base.flatAt == null ? `Your ${S.plan.from}% battery lasts the whole trip.`
      : `Without charging, your ${S.plan.from}% battery runs out at about ${Math.round(p.base.flatAt)} km (${hm(p.base.flatAtMin)} in), then it’s petrol.`;
    body = `<div class="cmp">
        <div><span>Hybrid only</span><b>${money(p.base.cost)}</b><small>${p.base.litres.toFixed(1)} L of ${esc(g)}</small></div>
        <div class="${p.stops.length ? 'win' : ''}"><span>With this plan</span><b>${money(p.plan.total)}</b><small>${money(p.plan.petrolCost)} petrol + ${money(p.plan.chargeCost)} charging</small></div>
        <div><span>You save</span><b class="${p.saving > 0 ? 'good' : ''}">${money(Math.max(0, p.saving))}</b><small>${p.stops.length} stop${p.stops.length === 1 ? '' : 's'} · ${Math.round(p.plan.chargeMin)} min charging</small></div>
      </div>
      <p>${flat}</p>
      ${p.stops.length ? `<ol class="stops">${stops}</ol><p class="sub">Arrive with about ${Math.round(p.plan.arrivePct)}% battery. Each stop is chosen for what it saves on the rest of the trip, after the charge cost and the detour. Stops are at least 40 km apart.</p>`
        : `<p>No charger on this route saves you ${money(S.trip.minSave)} or more against ${esc(g)}, so driving on hybrid is cheapest. Lower the minimum saving or allow longer stops to see marginal options.</p>`}`;
  }
  el.innerHTML = `<h2>${esc(routeInfo.fromLabel)} → ${esc(routeInfo.toLabel)}</h2>
    <p class="big"><b>${Math.round(routeInfo.km)} km</b> · about ${hm(routeInfo.minutes)} driving</p>
    ${controls}${body}
    <div class="nav"><a id="gmapsTrip" class="btn primary" href="${esc(gmaps)}" target="_blank" rel="noopener">Open route${p && p.stops.length ? ' with stops' : ''} in Google Maps</a></div>
    <p class="hint">EV use is modelled as ${S.vehicle.evKwhPer100} kWh/100km up to 60 km/h, rising ${S.vehicle.evSpeedPct ?? 6}% per 10 km/h above that. Petrol use rises ${S.vehicle.petrolSpeedPct ?? 5}% per 10 km/h. Tune both in Settings.</p>`;
  el.querySelectorAll('[data-stop]').forEach((a) => (a.onclick = (e) => { e.preventDefault(); openDetail(a.dataset.stop); }));
  $('tMax').onchange = () => { S.trip.maxMin = +$('tMax').value; save(); renderResults(); };
  $('tSave').onchange = () => { S.trip.minSave = +$('tSave').value; save(); renderResults(); };
}

function renderOperators() {
  const ops = [...new Set(sites.map((s) => s.operator))].sort();
  const sel = $('fOperator');
  const keep = S.filters.operator;
  sel.innerHTML = '<option value="">All operators</option>' + ops.map((o) => `<option ${o === keep ? 'selected' : ''}>${esc(o)}</option>`).join('');
}

function render() { renderFuel(); renderResults(); }

// ---------- map ----------
function drawMap() {
  if (!window.L) { $('map').textContent = 'Map library did not load.'; return; }
  if (!map) {
    map = L.map('map');
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '© OpenStreetMap contributors' }).addTo(map);
    markerLayer = L.layerGroup().addTo(map);
  }
  markerLayer.clearLayers();
  const pts = [];
  if (routeInfo) {
    const line = routeInfo.points.map((p) => [p.lat, p.lng]);
    L.polyline(line, { color: '#1d2bd8', weight: 5, opacity: 0.7, className: 'routeline' }).addTo(markerLayer);
  }
  if (center) { L.circleMarker([center.lat, center.lng], { radius: 6, color: '#1d2bd8', fillOpacity: 1 }).addTo(markerLayer).bindTooltip('You / search point'); pts.push([center.lat, center.lng]); }
  if (S.mapLayers.chargers) for (const r of rows) {
    const o = r.best;
    const col = o.cheaperThanPetrol == null ? '#8a8f98' : o.cheaperThanPetrol ? '#12804a' : '#c62828';
    const m = L.circleMarker([r.site.lat, r.site.lng], { radius: 9, color: '#fff', weight: 2, fillColor: col, fillOpacity: 0.95 }).addTo(markerLayer);
    m.bindTooltip(`${r.site.name}: ${o.cPerKwh == null ? '?' : Math.round(o.cPerKwh) + 'c/kWh'}`);
    m.on('click', () => openDetail(r.site.id));
    pts.push([r.site.lat, r.site.lng]);
  }
  if (S.mapLayers.fuel) for (const f of visibleFuel()) {
    const px = stationPrice(f);
    const m = L.circleMarker([f.lat, f.lng], { radius: 7, color: '#f2b84b', weight: 3, fillColor: '#0b1f4b', fillOpacity: 1, className: 'fuelpin' }).addTo(markerLayer);
    m.bindTooltip(`${f.name}${px ? ` · ${S.fuel.grade} $${px.toFixed(2)}` : ''}`);
    m.on('click', () => openFuelDetail(f.id));
    pts.push([f.lat, f.lng]);
  }
  const fit = routeInfo ? routeInfo.points.map((p) => [p.lat, p.lng]) : pts;
  setTimeout(() => { map.invalidateSize(); if (fit.length) map.fitBounds(fit, { padding: [24, 24], maxZoom: 15 }); }, 50);
}

// ---------- fuel stations ----------
function priceInfo(f, g = S.fuel.grade) {
  const ov = fuelOverrides[f.id], mine = ov && ov.prices[g];
  const lv = f.live && f.live[g];
  if (lv && (!mine || !ov.ts || ov.ts < lv.at)) return { price: lv.price, src: 'live', at: lv.at };
  if (mine) return { price: mine, src: 'you', at: ov.ts || ov.date };
  return null;
}
const stationPrice = (f, g = S.fuel.grade) => { const i = priceInfo(f, g); return i ? i.price : null; };
function visibleFuel() {
  const g = S.fuel.grade;
  return fuelStations
    .filter((f) => !S.fuelOnlyMyGrade || f.grades[g] !== false)
    .filter((f) => !S.fuelOnlyMyGrade || f.grades[g] === true || stationPrice(f))
    .sort((a, b) => {
      if (S.fuelSort === 'cheap') { const x = stationPrice(a), y = stationPrice(b); if (x != null || y != null) return x == null ? 1 : y == null ? -1 : x - y || a.distanceKm - b.distanceKm; }
      return routeInfo ? a.alongKm - b.alongKm : a.distanceKm - b.distanceKm;
    });
}
function gradesText(f) {
  const yes = GRADES.filter((g) => f.grades[g] === true);
  return yes.length ? 'Sells ' + yes.join(', ') : 'Grades not listed';
}
function fuelRowHtml(f) {
  const g = S.fuel.grade, px = stationPrice(f), mine = S.fuel.prices[g];
  let cmp = '';
  if (px && mine) {
    const d = Math.round((px - mine) * 100);
    cmp = d === 0 ? `<span class="vs">Same as your ${esc(g)} price</span>` : d < 0 ? `<span class="vs good">${-d}c/L below your ${esc(g)} price</span>` : `<span class="vs bad">${d}c/L above your ${esc(g)} price</span>`;
  }
  const be = px ? `Charging beats this below ${c(breakEven(px, S.vehicle, 'AC'))} AC / ${c(breakEven(px, S.vehicle, 'DC'))} DC` : '';
  return `<article class="row fuelrow" data-fuel="${esc(f.id)}" tabindex="0">
    <div class="price fuel"><b>${px ? px.toFixed(2) : '?'}</b><span>${esc(g)} $/L</span></div>
    <div class="main">
      <h3>${esc(f.name)}</h3>
      <p class="sub">${esc(f.brand && f.brand !== f.name ? f.brand + ' · ' : '')}${where(f)}${f.address ? ' · ' + esc(f.address) : ''}</p>
      <p class="pw">${esc(gradesText(f))}</p>
      ${be ? `<p class="sub">${be}</p>` : ''}
    </div>
    <div class="side">${priceTag(f)}${cmp}</div>
  </article>`;
}
function priceTag(f) {
  const i = priceInfo(f);
  if (!i) return isLive(f) ? `<span>No ${esc(S.fuel.grade)} reported</span>` : '<span>Tap to add price</span>';
  return i.src === 'live' ? `<span class="tag good">Live · ${esc(ago(i.at))}</span>` : `<span class="tag mid">Your price · ${esc(String(i.at).slice(0, 10))}</span>`;
}
function renderFuelList() {
  const list = visibleFuel();
  $('fuelStatus').textContent = fuelStatus || (routeInfo ? `${list.length} fuel station${list.length === 1 ? '' : 's'} within ${Math.min(S.route.corridorKm, 5)} km of the route, in driving order`
    : center ? `${list.length} fuel station${list.length === 1 ? '' : 's'} within ${Math.min(S.radiusKm, 20)} km` : 'Search a suburb or tap Near me.') +
    (live && (center || routeInfo) && !fuelStatus ? ` · ${fuelStations.filter(isLive).length} with live prices` : '');
  $('fuelList').innerHTML = list.map(fuelRowHtml).join('') || ((center || routeInfo) && !fuelStatus ? '<p class="empty">No fuel stations found.</p>' : '');
}
function openFuelDetail(id) {
  const f = fuelStations.find((x) => x.id === id);
  if (!f) return;
  const saved = Object.fromEntries(GRADES.map((g) => [g, stationPrice(f, g)]).filter(([, v]) => v));
  const nav = `${f.lat},${f.lng}`;
  $('dBody').innerHTML = `
    <h2>${esc(f.name)}</h2>
    <p class="sub">${esc([f.brand, f.address].filter(Boolean).join(' · '))}${f.hours ? ' · Hours: ' + esc(f.hours) : ''}</p>
    <p class="sub">${esc(gradesText(f))} (${isLive(f) ? LIVE_SOURCES[f.source].label : 'from OpenStreetMap'})</p>
    ${f.live && Object.keys(f.live).length ? `<h3>Live prices</h3><table class="opts">${GRADES.filter((g) => f.live[g]).map((g) => `<tr><td>${g}</td><td><b>$${f.live[g].price.toFixed(3)}</b></td><td>${esc(ago(f.live[g].at))}</td></tr>`).join('')}</table>` : ''}
    <div class="nav">
      <a class="btn primary" href="https://www.google.com/maps/dir/?api=1&destination=${nav}" target="_blank" rel="noopener">Google Maps</a>
      <a class="btn" href="https://maps.apple.com/?daddr=${nav}" target="_blank" rel="noopener">Apple Maps</a>
    </div>
    <h3>${f.live ? 'Board price different?' : 'Board prices here'}</h3>
    <p class="sub">Type what the sign shows, in $/L. Saved on this device${f.live ? ', and used until a newer live price arrives' : ''}.</p>
    <form id="fpForm" class="ov">
      ${GRADES.map((g) => `<label>${g}<input id="fp${g}" type="number" step="0.001" min="0" inputmode="decimal" value="${saved[g] ?? ''}"></label>`).join('')}
      <div class="ovb"><button class="btn primary" type="submit">Save prices</button>
      <button class="btn" type="button" id="fpUse">Save and use as my fuel prices</button>
      <button class="btn ghost" type="button" id="fpClear">Clear</button></div>
    </form>
    <p id="fpBe" class="be"></p>`;
  const read = () => Object.fromEntries(GRADES.map((g) => [g, parseFloat($('fp' + g).value)]).filter(([, v]) => Number.isFinite(v) && v > 0));
  const showBe = () => {
    const px = read()[S.fuel.grade];
    $('fpBe').innerHTML = px ? `At $${px.toFixed(2)} for ${esc(S.fuel.grade)}, charging beats this station below <b>${c(breakEven(px, S.vehicle, 'AC'))}/kWh</b> AC and <b>${c(breakEven(px, S.vehicle, 'DC'))}/kWh</b> DC.` : '';
  };
  const store = () => { const p = read(); if (Object.keys(p).length) fuelOverrides[f.id] = { prices: p, date: today(), ts: new Date().toISOString() }; else delete fuelOverrides[f.id]; save(); };
  $('fpForm').oninput = showBe;
  $('fpForm').onsubmit = (e) => { e.preventDefault(); store(); render(); $('detail').close(); };
  $('fpUse').onclick = () => {
    store();
    const p = read();
    for (const g of GRADES) if (p[g]) { S.fuel.prices[g] = p[g]; $('p' + g).value = p[g]; }
    S.fuel.setOn = `${today()} at ${f.name}`;
    S.fuel.auto = false; $('autoFuel').checked = false;
    save(); render(); $('detail').close();
  };
  $('fpClear').onclick = () => { delete fuelOverrides[f.id]; save(); render(); $('detail').close(); };
  showBe();
  if (!$('detail').open) $('detail').showModal();
}

// ---------- detail ----------
function openDetail(id) {
  const r = rows.find((x) => x.site.id === +id);
  if (!r) return;
  const s = r.site, v = S.vehicle, g = S.fuel.grade;
  const optRows = r.opts.map((o) => `<tr>
      <td>${esc(powerLine(o))}<br><small>${o.qty} plug${o.qty > 1 ? 's' : ''} · ${esc(BAND_NAMES[o.band])}</small></td>
      <td><b>${o.cPerKwh == null ? '?' : Math.round(o.cPerKwh) + 'c'}</b></td>
      <td>${money(o.cost)}<br><small>${mins(o.minutes)}</small></td>
      <td>${o.saving == null ? '–' : o.saving >= 0 ? `<span class="good">Saves ${money(o.saving)}</span>` : `<span class="bad">Costs ${money(-o.saving)} more</span>`}</td></tr>`).join('');
  const o = r.best, t = o.price.tariff;
  const parts = t ? [
    t.perKwh != null ? `${c(t.perKwh)}/kWh` : null, t.perMin ? `${c(t.perMin)}/min` : null,
    t.sessionFee ? `${money(t.sessionFee)} session fee` : null, t.freeKwh ? `first ${t.freeKwh} kWh free` : null,
    t.idlePerMin ? `idle ${c(t.idlePerMin)}/min after ${t.idleGraceMin || 0} min` : null,
  ].filter(Boolean).join(' + ') : 'unknown';
  const maths = o.cost == null ? 'Price unknown, so no cost yet. Add the price from the operator’s app below.' :
    `${S.plan.from}→${S.plan.to}% of ${v.usableKwh} kWh = ${o.kWhBattery.toFixed(1)} kWh into the battery, ${o.kWhCharger.toFixed(1)} kWh billed at the charger (${Math.round((o.conn.current === 'AC' ? v.effAc : v.effDc) * 100)}% efficiency). ` +
    `At ${Math.round(o.kw)} kW that takes ${mins(o.minutes)} and costs ${money(o.cost)}, or ${Math.round(o.cPerKwh)}c per kWh. ` +
    `It adds about ${Math.round(o.km)} km of EV range. The same ${Math.round(o.km)} km on ${esc(g)} at $${(S.fuel.prices[g] || 0).toFixed(2)}/L and ${v.petrolLPer100} L/100km costs ${money(o.petrolCost)}.`;
  const nav = `${s.lat},${s.lng}`;
  $('dBody').innerHTML = `
    <h2>${esc(s.name)}</h2>
    <p class="sub">${esc(s.operator)} · ${esc(s.address)}</p>
    <p class="sub">${esc(s.usageType)}${s.updated ? ' · OCM updated ' + esc(s.updated.slice(0, 10)) : ''} · Status: ${esc(s.statusTitle)}</p>
    <div class="nav">
      <a class="btn primary" href="https://www.google.com/maps/dir/?api=1&destination=${nav}" target="_blank" rel="noopener">Google Maps</a>
      <a class="btn" href="https://maps.apple.com/?daddr=${nav}" target="_blank" rel="noopener">Apple Maps</a>
      <a class="btn" href="https://map.openchargemap.io/?id=${s.id}" target="_blank" rel="noopener">Open Charge Map</a>
    </div>
    <h3>Options for your car</h3>
    <div class="scroll"><table class="opts"><tr><th>Connector</th><th>c/kWh</th><th>Session</th><th>vs ${esc(g)}</th></tr>${optRows}</table></div>
    <h3>How this is worked out</h3>
    <p>${maths}</p>
    <p class="sub">Price used: ${esc(parts)}. Source: ${esc(o.price.label)}${o.price.checked ? ' · ' + esc(o.price.checked) : ''}${o.price.source ? ` · <a href="${esc(o.price.source)}" target="_blank" rel="noopener">where from</a>` : ''}${o.price.note ? '. ' + esc(o.price.note) : ''}</p>
    ${s.usageCost ? `<p class="sub">Listed on OCM: “${esc(s.usageCost)}”</p>` : ''}
    <h3>Update price</h3>
    <p class="sub">Copy what the operator’s app shows. It’s saved on this device. To use it on your other devices too, go to Settings → Shared prices.</p>
    <form id="ovForm" class="ov" data-id="${s.id}">
      <label>Type<select id="ovCur"><option>DC</option><option>AC</option></select></label>
      <label>c/kWh<input id="ovKwh" type="number" step="0.1" min="0" inputmode="decimal"></label>
      <label>c/min<input id="ovMin" type="number" step="0.1" min="0" inputmode="decimal"></label>
      <label>Session $<input id="ovFee" type="number" step="0.01" min="0" inputmode="decimal"></label>
      <label>Idle c/min<input id="ovIdle" type="number" step="0.1" min="0" inputmode="decimal"></label>
      <label>Grace min<input id="ovGrace" type="number" step="1" min="0" inputmode="numeric"></label>
      <div class="ovb"><button class="btn primary" type="submit">Save price</button><button class="btn" type="button" id="ovClear">Clear my price</button></div>
    </form>`;
  const dcFirst = r.bestDC && (!r.bestAC || o.conn.current === 'DC');
  $('ovCur').value = dcFirst ? 'DC' : 'AC';
  fillOverride(s.id);
  $('ovCur').onchange = () => fillOverride(s.id);
  $('ovForm').onsubmit = (e) => {
    e.preventDefault();
    const n = (id) => ($(id).value === '' ? null : +$(id).value);
    const k = `${s.id}:${$('ovCur').value}`;
    const perKwh = n('ovKwh'), perMin = n('ovMin');
    if (perKwh == null && perMin == null) { $('ovKwh').focus(); return; }
    overrides[k] = {
      perKwh: perKwh == null ? null : perKwh / 100, perMin: perMin == null ? null : perMin / 100,
      sessionFee: n('ovFee'), idlePerMin: n('ovIdle') == null ? null : n('ovIdle') / 100, idleGraceMin: n('ovGrace'), date: today(), name: s.name,
    };
    save(); render(); openDetail(s.id);
  };
  $('ovClear').onclick = () => { delete overrides[`${s.id}:${$('ovCur').value}`]; save(); render(); openDetail(s.id); };
  if (!$('detail').open) $('detail').showModal();
}

function fillOverride(id) {
  const k = `${id}:${$('ovCur').value}`, ov = overrides[k] || shared.map[k] || {};
  const x = (v, m = 100) => (v == null ? '' : +(v * m).toFixed(2));
  $('ovKwh').value = x(ov.perKwh); $('ovMin').value = x(ov.perMin);
  $('ovFee').value = x(ov.sessionFee, 1); $('ovIdle').value = x(ov.idlePerMin); $('ovGrace').value = ov.idleGraceMin ?? '';
}

// ---------- shared charger prices ----------
function renderShared() {
  const n = unshared(overrides, shared.map).length, t = shared.entries.length;
  $('shInfo').textContent = `${t} price${t === 1 ? '' : 's'} in the shared file. ${n ? `${n} on this device to add.` : 'Nothing new on this device.'}`;
  $('shSteps').hidden = !n;
  $('shOpen').href = SHARED_EDIT;
}
async function copyShared() {
  const text = sharedFileText(shared.entries, overrides, shared.map, (id) => (sites.find((x) => x.id === id) || {}).name);
  $('shText').value = text;
  $('shText').hidden = false;
  try { await navigator.clipboard.writeText(text); $('shDone').textContent = 'Copied. Now open the file, replace everything in it, and commit.'; }
  catch { $('shText').select(); $('shDone').textContent = 'Copy the text below, then open the file and replace everything in it.'; }
}

// ---------- live fuel ----------
function autoFuel() {
  if (!live || !S.fuel.auto) return;
  const pool = fuelStations.filter((f) => isLive(f) && (routeInfo || f.distanceKm <= 5));
  const set = {};
  let n = 0, who = '';
  for (const g of GRADES) {
    const pk = livePick(pool, g, S.fuel.autoStat);
    if (pk) { set[g] = pk.price; n = Math.max(n, pk.n); who = pk.name || who; }
  }
  if (!Object.keys(set).length) return;
  for (const g of GRADES) if (set[g]) { S.fuel.prices[g] = set[g]; $('p' + g).value = set[g]; }
  const where = routeInfo ? 'along the route' : 'within 5 km';
  S.fuel.setOn = S.fuel.autoStat === 'nearest' ? `from live price at ${who}` : `from the live ${S.fuel.autoStat} of ${n} station${n === 1 ? '' : 's'} ${where}`;
  save();
  renderFuel();
  renderResults();
}

function renderLive() {
  $('liveRow').hidden = !live;
  if (!live) return;
  $('liveAge').textContent = live.feeds.map((f) => `${LIVE_SOURCES[f.key].short} updated ${ago(f.updated)}`).join(' · ');
  for (const f of live.feeds) $(f.key + 'Credit').hidden = false;
}

// ---------- search ----------
async function loadFuel(pos) {
  fuelStatus = 'Loading fuel stations…';
  renderFuelList();
  const r = Math.min(S.radiusKm, 20);
  const near = live ? live.stations.map((q) => ({ ...q, distanceKm: haversineKm(pos.lat, pos.lng, q.lat, q.lng) })).filter((q) => q.distanceKm <= r) : [];
  let osm = [];
  try { osm = await fetchFuelStations({ lat: pos.lat, lng: pos.lng, radiusKm: S.radiusKm }); fuelStatus = ''; }
  catch (e) { fuelStatus = near.length ? '' : 'Could not load fuel stations: ' + e.message; }
  fuelStations = mergeStations(near, osm);
  autoFuel();
  renderFuelList();
  if (S.view === 'map') drawMap();
}

const annotate = (x) => { const p = projectOnRoute(routeInfo.points, x.lat, x.lng); x.alongKm = p.alongKm; x.offKm = p.offKm; x.distanceKm = p.offKm; return x; };

async function planRoute() {
  const from = $('rFrom').value.trim(), to = $('rTo').value.trim();
  if (!from || !to) return;
  S.route.from = from; S.route.to = to; S.route.planned = true; save();
  center = null; sites = []; fuelStations = []; routeInfo = null;
  try {
    $('status').textContent = 'Finding ' + from + '…';
    const a = await geocode(from);
    $('status').textContent = 'Finding ' + to + '…';
    const b = await geocode(to);
    $('status').textContent = 'Working out the route…';
    const r = await fetchRoute(a, b);
    routeInfo = { ...r, fromLabel: a.label.split(',')[0], toLabel: b.label.split(',')[0], fromPos: a, toPos: b };
  } catch (e) { render(); $('status').textContent = e.message; return; }
  loadFuelRoute();
  await loadRouteChargers();
}

async function loadRouteChargers() {
  const corridor = S.route.corridorKm;
  // keep the encoded route short enough for a GET request
  let step = 2, poly = encodePolyline(thin(routeInfo.points, step));
  while (poly.length > 1800 && step < 40) { step *= 1.5; poly = encodePolyline(thin(routeInfo.points, step)); }
  $('status').textContent = 'Loading chargers along the route…';
  try {
    const { sites: s, cached } = await fetchChargersAlongRoute({ polyline: poly, corridorKm: corridor + 1, key: S.ocmKey });
    sites = s.map(annotate).filter((x) => x.offKm <= corridor);
    if (S.sort !== 'along' && !S.route.sortChosen) { S.sort = 'along'; $('sort').value = 'along'; }
    render();
    if (cached) $('status').textContent += ' (cached, under 24 h old)';
  } catch (e) {
    sites = [];
    render();
    $('status').textContent = e.message === 'OCM_KEY' ? 'Open Charge Map needs an API key. Add your free key in Settings.' : 'Could not load chargers: ' + e.message;
    if (e.message === 'OCM_KEY') openSettings();
  }
}

async function loadFuelRoute() {
  fuelStatus = 'Loading fuel stations along the route…';
  renderFuelList();
  try {
    const lim = Math.min(S.route.corridorKm, 5);
    const lats = routeInfo.points.map((p) => p.lat), lngs = routeInfo.points.map((p) => p.lng);
    const box = [Math.min(...lats) - 0.1, Math.max(...lats) + 0.1, Math.min(...lngs) - 0.1, Math.max(...lngs) + 0.1];
    const near = live ? live.stations.filter((q) => q.lat >= box[0] && q.lat <= box[1] && q.lng >= box[2] && q.lng <= box[3]).map((q) => annotate({ ...q })).filter((x) => x.offKm <= lim) : [];
    let osm = [];
    try { osm = (await fetchFuelAlongRoute({ points: thin(routeInfo.points, 2), corridorKm: S.route.corridorKm })).map(annotate).filter((x) => x.offKm <= lim); }
    catch (e) { if (!near.length) throw e; }
    fuelStations = mergeStations(near, osm);
    fuelStatus = '';
  } catch (e) { fuelStations = []; fuelStatus = 'Could not load fuel stations: ' + e.message; }
  autoFuel();
  renderFuelList();
  if (S.view === 'map') drawMap();
}

function setMode(m) {
  S.mode = m; save();
  document.querySelectorAll('.mode button').forEach((b) => b.setAttribute('aria-pressed', b.dataset.mode === m));
  $('searchForm').hidden = m !== 'place';
  $('routeForm').hidden = m !== 'route';
  const keep = $('sort').value;
  $('sort').innerHTML = Object.entries(SORTS).filter(([k]) => m === 'route' || k !== 'along').map(([k, v]) => `<option value="${k}">${v.label}</option>`).join('');
  if (m !== 'route' && S.sort === 'along') S.sort = 'saving';
  $('sort').value = S.sort || keep;
  if (m === 'place' && routeInfo) { routeInfo = null; sites = []; fuelStations = []; render(); }
  if (m === 'route' && !routeInfo) { center = null; sites = []; fuelStations = []; render(); }
}

async function search(pos) {
  center = pos;
  routeInfo = null;
  loadFuel(pos);
  $('status').textContent = 'Loading chargers…';
  try {
    const { sites: s, cached } = await fetchChargers({ lat: pos.lat, lng: pos.lng, radiusKm: S.radiusKm, key: S.ocmKey });
    sites = s;
    render();
    if (cached) $('status').textContent += ' (cached, under 24 h old)';
  } catch (e) {
    sites = [];
    render();
    $('status').textContent = e.message === 'OCM_KEY'
      ? 'Open Charge Map needs an API key. Add your free key in Settings.'
      : 'Could not load chargers: ' + e.message;
    if (e.message === 'OCM_KEY') openSettings();
  }
}

async function searchPlace() {
  const text = $('place').value.trim();
  if (!text) return;
  S.lastPlace = text; save();
  $('status').textContent = 'Finding ' + text + '…';
  try { await search(await geocode(text)); } catch (e) { $('status').textContent = e.message; }
}

function nearMe() {
  if (!navigator.geolocation) { $('status').textContent = 'Location is not available in this browser.'; return; }
  $('status').textContent = 'Getting your location…';
  navigator.geolocation.getCurrentPosition(
    (p) => search({ lat: p.coords.latitude, lng: p.coords.longitude, label: 'you' }),
    (err) => { $('status').textContent = 'Location blocked: ' + err.message + '. Type a suburb instead.'; },
    { enableHighAccuracy: true, timeout: 15000, maximumAge: 60000 },
  );
}

// ---------- settings ----------
const VFIELDS = ['usableKwh', 'acMaxKw', 'dcMaxKw', 'dcAvgKw', 'evKwhPer100', 'petrolLPer100', 'effAc', 'effDc', 'evSpeedPct', 'petrolSpeedPct'];
function openSettings() {
  $('sKey').value = S.ocmKey;
  $('sVehicle').value = S.vehicleId;
  for (const f of VFIELDS) $('v_' + f).value = S.vehicle[f];
  $('sTesla').checked = S.memberships.tesla;
  $('sFox').checked = S.memberships.chargefox;
  $('sVot').value = S.valueOfTime;
  $('sBrands').innerHTML = BRAND_NAMES.map((b) => `<label class="chip"><input type="checkbox" name="ownBrand" value="${esc(b)}" ${S.ownedBrands.includes(b) ? 'checked' : ''}>${esc(b)}</label>`).join('');
  renderShared();
  loadShared().then((s) => { if (s) { shared = s; renderShared(); } });
  if (!$('settings').open) $('settings').showModal();
}

// ---------- wire up ----------
function bind() {
  $('shCopy').onclick = copyShared;
  // fuel
  for (const g of GRADES) {
    $('g' + g).checked = S.fuel.grade === g;
    $('g' + g).onchange = () => { S.fuel.grade = g; save(); render(); };
    $('p' + g).value = S.fuel.prices[g] ?? '';
    $('p' + g).oninput = (e) => {
      const v = parseFloat(e.target.value);
      S.fuel.prices[g] = Number.isFinite(v) && v > 0 ? v : null;
      S.fuel.setOn = today();
      S.fuel.auto = false; $('autoFuel').checked = false;
      save(); render();
    };
  }
  // live fuel
  $('autoFuel').checked = S.fuel.auto;
  $('autoStat').value = S.fuel.autoStat;
  $('autoFuel').onchange = () => { S.fuel.auto = $('autoFuel').checked; save(); autoFuel(); };
  $('autoStat').onchange = () => { S.fuel.autoStat = $('autoStat').value; S.fuel.auto = true; $('autoFuel').checked = true; save(); autoFuel(); };
  $('fuelSort').value = S.fuelSort;
  $('fuelSort').onchange = () => { S.fuelSort = $('fuelSort').value; save(); renderFuelList(); };
  // plan
  $('from').value = S.plan.from; $('to').value = S.plan.to; $('stay').value = S.plan.stayMin;
  const planIn = () => {
    const from = Math.min(100, Math.max(0, +$('from').value || 0));
    const to = Math.min(100, Math.max(0, +$('to').value || 0));
    S.plan = { from, to, stayMin: +$('stay').value };
    save(); renderResults();
  };
  for (const id of ['from', 'to', 'stay']) $(id).oninput = planIn;
  // search
  $('place').value = S.lastPlace;
  $('searchForm').onsubmit = (e) => { e.preventDefault(); searchPlace(); };
  $('near').onclick = nearMe;
  $('radius').value = S.radiusKm;
  $('radius').onchange = () => { S.radiusKm = +$('radius').value; save(); if (center) search(center); };
  // route mode
  $('rFrom').value = S.route.from; $('rTo').value = S.route.to; $('corridor').value = S.route.corridorKm;
  $('routeForm').onsubmit = (e) => { e.preventDefault(); planRoute(); };
  $('rSwap').onclick = () => { const a = $('rFrom').value; $('rFrom').value = $('rTo').value; $('rTo').value = a; };
  $('corridor').onchange = () => { S.route.corridorKm = +$('corridor').value; save(); if (routeInfo) { loadFuelRoute(); loadRouteChargers(); } };
  document.querySelectorAll('.mode button').forEach((b) => (b.onclick = () => setMode(b.dataset.mode)));
  // filters
  const F = S.filters;
  document.querySelectorAll('[name=plug]').forEach((el) => {
    el.checked = F.plugs.includes(el.value);
    el.onchange = () => { F.plugs = [...document.querySelectorAll('[name=plug]:checked')].map((x) => x.value); save(); renderResults(); };
  });
  document.querySelectorAll('[name=current]').forEach((el) => {
    el.checked = F.current === el.value;
    el.onchange = () => { F.current = el.value; save(); renderResults(); };
  });
  document.querySelectorAll('[name=band]').forEach((el) => {
    el.checked = F.bands.includes(el.value);
    el.onchange = () => { F.bands = [...document.querySelectorAll('[name=band]:checked')].map((x) => x.value); save(); renderResults(); };
  });
  const bool = { fCheaper: 'cheaperOnly', fUnknown: 'hideUnknown', fDown: 'hideDown', fRestricted: 'hideRestricted', fAccount: 'hideAccount', fBattery: 'batteryFriendly', fBrand: 'hideBrandLocked' };
  for (const [id, k] of Object.entries(bool)) {
    $(id).checked = F[k];
    $(id).onchange = () => { F[k] = $(id).checked; save(); renderResults(); };
  }
  $('fMax').value = F.maxC;
  $('fMax').oninput = () => { F.maxC = $('fMax').value; save(); renderResults(); };
  $('fOperator').onchange = () => { F.operator = $('fOperator').value; save(); renderResults(); };
  $('fReset').onclick = () => { S.filters = JSON.parse(JSON.stringify(DEFAULTS.filters)); S.filters.plugs = [...S.vehicle.plugs]; save(); location.reload(); };
  // sort and view
  $('sort').innerHTML = Object.entries(SORTS).map(([k, v]) => `<option value="${k}">${v.label}</option>`).join('');
  $('sort').value = S.sort;
  $('sort').onchange = () => { S.sort = $('sort').value; if (S.mode === 'route') S.route.sortChosen = true; save(); renderResults(); };
  const setView = (v) => {
    S.view = v; save();
    document.querySelectorAll('.tabs:not(.mode) button').forEach((b) => b.setAttribute('aria-pressed', b.dataset.view === v));
    $('list').hidden = v !== 'list'; $('split').hidden = v !== 'split'; $('mapWrap').hidden = v !== 'map'; $('fuelView').hidden = v !== 'fuel';
    $('status').hidden = v === 'fuel'; $('sort').hidden = v === 'fuel';
    if (v === 'map') drawMap();
  };
  document.querySelectorAll('.tabs:not(.mode) button').forEach((b) => (b.onclick = () => setView(b.dataset.view)));
  setView(S.view);
  setMode(S.mode);
  $('layChargers').checked = S.mapLayers.chargers; $('layFuel').checked = S.mapLayers.fuel;
  $('layChargers').onchange = () => { S.mapLayers.chargers = $('layChargers').checked; save(); drawMap(); };
  $('layFuel').onchange = () => { S.mapLayers.fuel = $('layFuel').checked; save(); drawMap(); };
  $('fuelMyGrade').checked = S.fuelOnlyMyGrade;
  $('fuelMyGrade').onchange = () => { S.fuelOnlyMyGrade = $('fuelMyGrade').checked; save(); renderFuelList(); if (S.view === 'map') drawMap(); };
  // rows
  document.addEventListener('click', (e) => { const r = e.target.closest('.row'); if (!r) return; if (r.dataset.fuel) openFuelDetail(r.dataset.fuel); else openDetail(r.dataset.id); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target.classList?.contains('row')) { if (e.target.dataset.fuel) openFuelDetail(e.target.dataset.fuel); else openDetail(e.target.dataset.id); } });
  // dialogs
  document.querySelectorAll('dialog .close').forEach((b) => (b.onclick = () => b.closest('dialog').close()));
  $('openSettings').onclick = openSettings;
  $('sVehicle').onchange = () => { const p = VEHICLES[$('sVehicle').value]; for (const f of VFIELDS) $('v_' + f).value = p[f]; };
  $('settingsForm').onsubmit = (e) => {
    e.preventDefault();
    S.ocmKey = $('sKey').value.trim();
    S.vehicleId = $('sVehicle').value;
    S.vehicle = { ...VEHICLES[S.vehicleId] };
    for (const f of VFIELDS) { const v = parseFloat($('v_' + f).value); if (Number.isFinite(v) && v > 0) S.vehicle[f] = v; }
    S.memberships = { tesla: $('sTesla').checked, chargefox: $('sFox').checked };
    S.valueOfTime = +$('sVot').value || 0;
    S.ownedBrands = [...document.querySelectorAll('[name=ownBrand]:checked')].map((x) => x.value);
    if (routeInfo) routeInfo.segs = null;
    save(); $('settings').close(); $('vehName').textContent = S.vehicle.name;
    if (center && !sites.length) search(center); else render();
  };
  $('vehName').textContent = S.vehicle.name;
}

bind();
render();
{
  const [l, s] = await Promise.all([loadLivePrices(), loadShared()]);
  live = l;
  if (s) shared = s;
}
renderLive();
if (S.mode === 'route' && S.route.planned && S.ocmKey) planRoute();
else if (S.mode === 'place' && S.lastPlace && S.ocmKey) searchPlace();
