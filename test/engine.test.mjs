import test from 'node:test';
import assert from 'node:assert/strict';
import { deliveredKw, evaluate, breakEven, parseUsageCost, sortRows, speedBand } from '../js/engine.js';
import { VEHICLES, networkTariff } from '../js/data.js';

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
  assert.deepEqual(parseUsageCost('Free'), { perKwh: 0 });
  assert.deepEqual(parseUsageCost('$0.30 per kWh + $1 connection fee'), { perKwh: 0.3, sessionFee: 1 });
  assert.deepEqual(parseUsageCost('AUD 0.60/kWh, idle $0.40/min'), { perKwh: 0.6, perMin: 0.4 });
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
