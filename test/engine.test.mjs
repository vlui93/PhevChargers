import test from 'node:test';
import assert from 'node:assert/strict';
import { deliveredKw, evaluate, breakEven, sortRows, speedBand } from '../js/engine.js';
import { VEHICLES, networkTariff } from '../js/data.js';
import { parseUsageCost, resolvePrice } from '../js/pricing.js';

const v = VEHICLES.rav4phev2026;
const plan = { from: 20, to: 80, stayMin: 0 };
const fuel95 = { grade: '95', prices: { E10: 1.8, 91: 1.85, 95: 2.0, 98: 2.1 } };
const fuel91 = { ...fuel95, grade: '91' };
const dc = (kw) => ({ type: 'ccs2', current: 'DC', kw, qty: 1 });
const ac = (kw, phases = 3) => ({ type: 'type2', current: 'AC', kw, qty: 1, phases });

test('1. 350 kW at 45c beats 50 kW at 55c, same charge time', () => {
  const a = evaluate(dc(350), { perKwh: 0.45 }, v, plan, fuel95);
  const b = evaluate(dc(50), { perKwh: 0.55 }, v, plan, fuel95);
  assert.equal(a.kw, 30);
  assert.equal(b.kw, 30);
  assert.equal(Math.round(a.minutes), Math.round(b.minutes));
  const sorted = sortRows([{ ...b, id: 'b' }, { ...a, id: 'a' }], 'cpkwh');
  assert.equal(sorted[0].id, 'a');
});

test('2. per-minute DC tariff costs the RAV4 more per kWh than the headline suggests', () => {
  const r = evaluate(dc(150), { perKwh: 0.3, perMin: 0.2 }, v, plan, fuel95);
  // 30 kW at the battery = 0.5 kWh/min, so 20c/min adds about 37c/kWh billed (after 93% efficiency)
  assert.ok(r.cPerKwh > 60, `got ${r.cPerKwh}`);
});

test('3. 22 kW AC delivers 11 kW, single-phase 7 kW post delivers 7 kW', () => {
  assert.equal(deliveredKw(ac(22), v), 11);
  assert.equal(deliveredKw(ac(7, 1), v), 7);
  assert.equal(deliveredKw(ac(22, 1), v), 7.4);
});

test('4. 91 at $1.85: 50c DC is dearer than petrol, 40c AC is cheaper', () => {
  const d = evaluate(dc(50), { perKwh: 0.5 }, v, plan, fuel91);
  const a = evaluate(ac(22), { perKwh: 0.4 }, v, plan, fuel91);
  assert.equal(d.cheaperThanPetrol, false);
  assert.equal(a.cheaperThanPetrol, true);
});

test('5. break-even moves with grade and price', () => {
  assert.equal(Math.round(breakEven(2.0, v, 'AC') * 100), 47);
  assert.equal(Math.round(breakEven(2.0, v, 'DC') * 100), 50);
  assert.equal(Math.round(breakEven(1.85, v, 'AC') * 100), 43);
  assert.ok(breakEven(2.1, v, 'DC') > breakEven(2.0, v, 'DC'));
  const at95 = evaluate(dc(50), { perKwh: 0.5 }, v, plan, fuel95);
  const at98 = evaluate(dc(50), { perKwh: 0.5 }, v, plan, { ...fuel95, grade: '98' });
  assert.equal(at98.cheaperThanPetrol, true);
  assert.ok(at98.saving > at95.saving);
});

test('session fee, idle fee, free kWh and unknown price', () => {
  const fee = evaluate(dc(50), { perKwh: 0.5, sessionFee: 1 }, v, plan, fuel95);
  assert.ok(fee.cPerKwh > 50);
  const idle = evaluate(ac(22), { perKwh: 0.3, idlePerMin: 0.1, idleGraceMin: 10 }, v, { ...plan, stayMin: 600 }, fuel95);
  assert.ok(idle.idle > 0);
  const jolt = evaluate(dc(75), { perKwh: null, freeKwh: 7 }, v, { from: 50, to: 80, stayMin: 0 }, fuel95);
  assert.equal(jolt.cost, 0);
  const unk = evaluate(dc(75), null, v, plan, fuel95);
  assert.equal(unk.cost, null);
  assert.equal(sortRows([{ ...unk, distanceKm: 1 }, { ...fee, distanceKm: 9 }], 'cpkwh')[1].cost, null);
});

test('stay limit caps energy on slow chargers', () => {
  const r = evaluate(ac(7, 1), { perKwh: 0.3 }, v, { from: 20, to: 80, stayMin: 30 }, fuel95);
  assert.equal(r.limitedByStay, true);
  assert.equal(r.minutes, 30);
});

test('usage cost parser', () => {
  assert.deepEqual(parseUsageCost('$0.55/kWh'), { perKwh: 0.55 });
  assert.deepEqual(parseUsageCost('55c per kWh'), { perKwh: 0.55 });
  assert.deepEqual(parseUsageCost('Free'), { perKwh: 0, free: true });
  assert.deepEqual(parseUsageCost('$0.30 per kWh + $1 connection fee'), { perKwh: 0.3, sessionFee: 1 });
  assert.deepEqual(parseUsageCost('AUD 0.60/kWh, idle $0.40/min'), { perKwh: 0.6, idlePerMin: 0.4 });
  assert.equal(parseUsageCost('Pay at location'), null);
  assert.equal(parseUsageCost(''), null);
});

test('network tariffs: band by rated power, memberships', () => {
  assert.equal(networkTariff('Evie Networks', 'DC', 50).tariff.perKwh, 0.58);
  assert.equal(networkTariff('Evie Networks', 'DC', 350).tariff.perKwh, 0.73);
  assert.equal(networkTariff('Tesla Motors (Worldwide)', 'DC', 250, { tesla: true }).tariff.perKwh, 0.44);
  assert.equal(networkTariff('Some Council', 'AC', 22), null);
  assert.equal(speedBand('DC', 350), 'ultra');
  assert.equal(speedBand('DC', 75), 'fast');
});

test('brand-only chargers', async () => {
  const { brandInfo } = await import('../js/engine.js');
  const ccs = [{ type: 'ccs2', current: 'DC', kw: 250 }];
  const t2 = [{ type: 'type2', current: 'AC', kw: 11 }];
  const site = (o) => ({ operator: '', name: '', usageType: 'Public', comments: '', connectors: t2, ...o });
  const open = brandInfo(site({ operator: 'Tesla Motors (Worldwide)', name: 'Tesla Supercharger Brisbane', connectors: ccs }), ['Toyota']);
  assert.equal(open.locked, false);
  const dest = brandInfo(site({ operator: 'Tesla (Destination)', name: 'Hotel X' }), ['Toyota']);
  assert.equal(dest.locked, true);
  assert.equal(brandInfo(site({ operator: 'Tesla (Destination)' }), ['Tesla']).locked, false);
  assert.equal(brandInfo(site({ name: 'Brisbane Porsche Centre' }), ['Toyota']).locked, true);
  assert.equal(brandInfo(site({ name: 'Brisbane Toyota' }), ['Toyota']).locked, false);
  assert.equal(brandInfo(site({ name: 'Stafford Shopping Centre', operator: 'Evie Networks' }), ['Toyota']), null);
  assert.equal(brandInfo(site({ name: 'Ford St car park' }), ['Toyota']), null);
  assert.equal(brandInfo(site({ name: 'Mini Mart Toowong' }), ['Toyota']), null);
});

test('haversine', async () => {
  const { haversineKm } = await import('../js/engine.js');
  const d = haversineKm(-27.4698, 153.0251, -33.8688, 151.2093); // Brisbane to Sydney
  assert.ok(d > 720 && d < 740, `got ${d}`);
});

test('route helpers', async () => {
  const { encodePolyline, thin, projectOnRoute } = await import('../js/route.js');
  // Google's documented example
  assert.equal(encodePolyline([{ lat: 38.5, lng: -120.2 }, { lat: 40.7, lng: -120.95 }, { lat: 43.252, lng: -126.453 }]), '_p~iF~ps|U_ulLnnqC_mqNvxq`@');
  const line = thin([{ lat: -27.0, lng: 153.0 }, { lat: -27.0, lng: 153.0005 }, { lat: -27.0, lng: 153.1 }, { lat: -27.0, lng: 153.2 }], 0.5);
  assert.equal(line.length, 3); // the 50 m step is dropped
  assert.ok(Math.abs(line[2].km - 19.8) < 0.3, `got ${line[2].km}`);
  const p = projectOnRoute(line, -27.02, 153.1); // ~2.2 km south of the 10 km mark
  assert.ok(Math.abs(p.alongKm - 9.9) < 0.3 && Math.abs(p.offKm - 2.2) < 0.2, JSON.stringify(p));
});

test('QLD fuel dataset builder', async () => {
  const { buildDataset, gradeOf } = await import('../scripts/build-qld-fuel.mjs');
  const { readFileSync } = await import('node:fs');
  const raw = Object.fromEntries(['brands', 'fuels', 'sites', 'prices'].map((k) => [k, JSON.parse(readFileSync(new URL(`./qld/${k}.json`, import.meta.url)))]));
  const d = buildDataset(raw, new Date('2026-12-21T01:30:00Z'));
  assert.equal(gradeOf('Unleaded'), '91');
  assert.equal(gradeOf('PULP 95/96 RON'), '95');
  assert.equal(gradeOf('PULP 98 RON'), '98');
  assert.equal(gradeOf('e10'), 'E10');
  assert.equal(gradeOf('Premium Diesel'), null);
  const ids = d.stations.map((s) => s.id);
  assert.deepEqual(ids.sort(), ['q9001', 'q9002', 'q9003', 'q9006']); // bad coords and diesel-only dropped
  const a = d.stations.find((s) => s.id === 'q9001');
  assert.equal(a.b, 'Ampol');
  assert.deepEqual(a.p['95'], [1.979, '2026-12-21T01:10:00']); // newest price wins
  assert.equal(a.p['91'][0], 1.859);
  const bp = d.stations.find((s) => s.id === 'q9002');
  assert.equal(bp.p['98'], undefined); // 9999 = not sold
  assert.equal(d.count, 4);
});

test('trip plan: battery tracking, stop choice, totals', async () => {
  const { speedFactor, buildSegments, drive, planTrip, googleMapsUrl, minutesAt } = await import('../js/trip.js');
  const v = { ...VEHICLES.rav4phev2026, evSpeedPct: 6, petrolSpeedPct: 5 };
  assert.equal(speedFactor(50, 6), 1);
  assert.ok(Math.abs(speedFactor(110, 6) - 1.3) < 1e-9);
  // 600 km straight route at 100 km/h, points every 10 km
  const pts = Array.from({ length: 61 }, (_, i) => ({ km: i * 10, t: i * 6 }));
  const segs = buildSegments(pts, v);
  assert.ok(Math.abs(segs[0].speed - 100) < 1e-9);
  const ev = 0.18 * speedFactor(100, 6); // kWh/km
  const d = drive(segs, 0, 600, 10);
  assert.ok(Math.abs(d.flatAt - 10 / ev) < 0.01, `flat at ${d.flatAt}`);
  assert.equal(Math.round(minutesAt(segs, 300)), 180);

  const tariffs = { cheap: 0.3, dear: 0.8 };
  const chargeAt = (c, from, to) => {
    const kWhBattery = (v.usableKwh * (to - from)) / 100;
    return { kWhBattery, cost: (kWhBattery / 0.88) * tariffs[c.kind], minutes: 30 };
  };
  const base = { segs, totalKm: 600, v, startPct: 20, targetPct: 80, fuelPrice: 2.0, chargeAt };
  const p = planTrip({ ...base, cands: [
    { id: 'dear', kind: 'dear', alongKm: 100, offKm: 0.5 },
    { id: 'cheap1', kind: 'cheap', alongKm: 140, offKm: 0.5 },
    { id: 'cheap2', kind: 'cheap', alongKm: 160, offKm: 0.2 }, // too close to cheap1 for a second stop
    { id: 'cheap3', kind: 'cheap', alongKm: 400, offKm: 1 },
    { id: 'end', kind: 'cheap', alongKm: 598, offKm: 0 }, // too near the end to be worth it
  ] });
  const ids = p.stops.map((s) => s.cand.id);
  assert.ok(!ids.includes('dear'), ids.join());
  assert.ok(ids.includes('cheap3'), ids.join());
  assert.ok(!ids.includes('end'), ids.join());
  assert.equal(ids.filter((x) => x.startsWith('cheap1') || x.startsWith('cheap2')).length, 1);
  assert.ok(p.saving > 0 && Math.abs(p.base.cost - p.plan.total - p.saving) < 1e-9);
  assert.ok(p.plan.litres < p.base.litres);
  // dear-only route: no stops, plan equals baseline
  const none = planTrip({ ...base, cands: [{ id: 'dear', kind: 'dear', alongKm: 200, offKm: 0 }] });
  assert.equal(none.stops.length, 0);
  assert.ok(Math.abs(none.plan.total - none.base.cost) < 1e-9);
  const url = googleMapsUrl({ lat: -33.87, lng: 151.21 }, { lat: -27.48, lng: 153.02 }, [{ lat: -31.43, lng: 152.9 }]);
  assert.ok(url.includes('waypoints=-31.43%2C152.9') && url.includes('origin=-33.87%2C151.21'), url);
});

test('NSW FuelCheck dataset builder', async () => {
  const { buildNswDataset, fuelCheckToIso } = await import('../scripts/build-nsw-fuel.mjs');
  const { readFileSync } = await import('node:fs');
  const raw = JSON.parse(readFileSync(new URL('./nsw/prices.json', import.meta.url)));
  const d = buildNswDataset(raw, new Date('2026-12-21T00:00:00Z'));
  assert.equal(fuelCheckToIso('21/12/2026 09:15:00'), '2026-12-21T09:15:00.000Z'); // stamps are UTC
  assert.equal(fuelCheckToIso('21/06/2026 09:15:00'), '2026-06-21T09:15:00.000Z'); // no daylight-saving shift
  assert.equal(fuelCheckToIso('2026-12-21T01:00:00Z'), '2026-12-21T01:00:00.000Z');
  assert.deepEqual(d.stations.map((s) => s.id).sort(), ['n7001', 'n7002', 'n7003', 'n7004', 'n7005']); // bad coords, diesel-only and unknown code dropped
  const a = d.stations.find((s) => s.id === 'n7001');
  assert.deepEqual(a.p['95'], [2.059, '2026-12-21T09:15:00.000Z']); // newest price wins, cents -> $
  assert.equal(a.p['91'][0], 1.899);
  assert.equal(a.p.E10[0], 1.859);
  assert.equal(d.stations.find((s) => s.id === 'n7005').st, 'TAS');
  assert.equal(d.source, 'NSW FuelCheck');
});

test('real Open Charge Map price texts', () => {
  const k = (t, cur = 'DC') => (parseUsageCost(t, cur) || {}).perKwh;
  assert.equal(k('0.60c per kWh'), 0.6); // was read as 0.6 cents
  assert.equal(k('$0.30'), 0.3);
  assert.equal(k('0.69 AUD/kWh'), 0.69);
  assert.equal(k('66c / 60c for members'), 0.66);
  assert.equal(k('$20'), undefined);
  assert.deepEqual(parseUsageCost('$0.35-$0.60c/kWh'), { perKwh: 0.6, low: 0.35 });
  const mixed = '$0.60 per kWh for fast DC charging, $0.35 per kWh for slow AC charging.';
  assert.equal(k(mixed, 'DC'), 0.6);
  assert.equal(k(mixed, 'AC'), 0.35);
  assert.deepEqual(parseUsageCost('0.62/kWh + 0.09/kWh (9:00 AM-9:00 PM)'), { perKwh: 0.71, low: 0.62 });
  const jolt = parseUsageCost('0.00/kWh for 0.0-7.0 kWhs + 0.42/kWh after 7.0 kWhs + While parked, not charging: 5.00/hr after 15 mins');
  assert.equal(jolt.perKwh, 0.42); assert.equal(jolt.freeKwh, 7); assert.equal(jolt.idleGraceMin, 15);
  assert.equal(parseUsageCost('$0.43/kWh 6-8am, $0.61/kWh 8am-10pm; congestion fee up to $0.50/min').perMin, undefined);
  assert.ok(parseUsageCost('Currently free but will be fee at some point').conditional);
});

test('a $0 price needs evidence', () => {
  const now = Date.parse('2027-01-01');
  const at = (o, cur = 'AC', extra = {}) => resolvePrice({ operator: 'Some Council', usageCost: 'Free', verified: '2026-10-01T00:00:00Z', ...o }, { current: cur, kw: 22 }, { now, ...extra });
  assert.equal(at({}).tariff.perKwh, 0); // recent, public, no network: believed
  const old = at({ verified: '2021-05-01T00:00:00Z' });
  assert.equal(old.tariff, null); assert.equal(old.freeClaim, '2021');
  assert.equal(at({ verified: null }).tariff, null);
  assert.equal(at({ needsAccount: true }).tariff, null);
  assert.equal(at({ payAtLocation: true }).tariff, null);
  assert.equal(at({ usageCost: 'Free for guests' }).tariff, null);
  assert.equal(at({ operator: 'EVX (AU)' }).tariff.perKwh, 0.5); // paid network: its usual rate
  assert.equal(at({ operator: 'Chargefox' }).confidence, 'indicative');
  assert.equal(at({ needsAccount: true }, 'AC', { override: { perKwh: 0, date: '2027-01-01' } }).tariff.perKwh, 0); // your word wins
  const paid = { usageCost: '$0.40/kWh', operator: 'NRMA' };
  assert.equal(at(paid, 'DC').tariff.perKwh, 0.4);
  assert.equal(at({ ...paid, verified: '2020-01-01T00:00:00Z' }, 'DC').tariff.perKwh, 0.69); // stale listing loses to network rate
});

test('shared charger prices', async () => {
  const { readShared, sharedFileText, unshared } = await import('../js/shared.js');
  const { readFileSync } = await import('node:fs');
  assert.deepEqual(readShared(JSON.parse(readFileSync(new URL('../data/charger-prices.json', import.meta.url)))).problems, []);
  const ok = { id: 5, type: 'DC', name: 'A', centsPerKwh: 58, sessionFee: 1, checked: '2026-12-01' };
  const r = readShared({ prices: [ok, { ...ok, id: 6, centsPerKwh: 0.58 }, { ...ok, id: 7, type: 'dc' }, { ...ok, id: 8, checked: 'today' }, { ...ok, checked: '2026-11-01', centsPerKwh: 40 }] });
  assert.equal(r.problems.length, 3); // dollars typed as cents, wrong type, bad date
  assert.equal(r.map['5:DC'].perKwh, 0.58); // newest check wins
  assert.equal(readShared({}).problems.length, 1);

  const now = Date.parse('2027-01-01'), site = { id: 5, operator: 'Evie', usageCost: 'Free', verified: '2026-12-01' }, conn = { current: 'DC', kw: 50 };
  const price = (override, shared = r.map['5:DC'], t = now) => resolvePrice(site, conn, { override, shared, now: t });
  assert.equal(price().confidence, 'shared');
  assert.equal(price({ perKwh: 0.7, date: '2026-12-20' }).tariff.perKwh, 0.7); // my newer check
  assert.equal(price({ perKwh: 0.7, date: '2026-10-20' }).tariff.perKwh, 0.58); // the shared newer check
  assert.equal(price(undefined, r.map['5:DC'], Date.parse('2027-08-01')).confidence, 'sharedOld');

  const mine = { '5:DC': { perKwh: 0.62, perMin: null, sessionFee: null, idlePerMin: null, idleGraceMin: null, date: '2026-12-20', name: 'A' }, '9:AC': { perKwh: 0, perMin: null, date: '2026-12-21', name: 'B' } };
  const text = sharedFileText(r.entries, mine, r.map);
  const back = readShared(JSON.parse(text));
  assert.deepEqual(back.problems, []);
  assert.equal(back.entries.length, 2);
  assert.equal(back.map['5:DC'].perKwh, 0.62);
  assert.equal(back.map['9:AC'].perKwh, 0);
  assert.deepEqual(unshared(mine, back.map), []); // nothing left to add once shared
});
