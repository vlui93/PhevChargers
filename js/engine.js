// Pure cost maths. No DOM, no network. Unit-tested in test/engine.test.mjs.

export const GRADES = ['E10', '91', '95', '98'];

export const PLUG_NAMES = {
  type2: 'Type 2', ccs2: 'CCS2', chademo: 'CHAdeMO', ccs1: 'CCS1',
  tesla: 'Tesla', type1: 'Type 1', other: 'Other',
};

// Open Charge Map ConnectionTypeID -> plug key
export const OCM_CONNECTION = {
  1: 'type1', 2: 'chademo', 25: 'type2', 1036: 'type2',
  32: 'ccs1', 33: 'ccs2', 27: 'tesla', 30: 'tesla',
};

// Speed bands use the charger's rated power, since that is what operators price on.
export function speedBand(current, kw) {
  if (current === 'AC') return 'ac';
  if (!kw || kw <= 50) return 'dc50';
  if (kw < 150) return 'fast';
  return 'ultra';
}

export const BAND_NAMES = {
  ac: 'AC', dc50: 'DC up to 50 kW', fast: 'DC fast 50–149 kW', ultra: 'DC ultra 150 kW+',
};

// What the car actually pulls from this connector, averaged over the session.
export function deliveredKw(conn, v) {
  if (conn.current === 'AC') {
    let cap = v.acMaxKw;
    if (conn.phases === 1) cap = Math.min(cap, v.acSinglePhaseKw);
    return Math.min(conn.kw || 7, cap);
  }
  // DC: chargers rarely hold their nameplate, and the car tapers. 0.9 covers the charger side,
  // dcAvgKw (about 30 kW for the RAV4 PHEV, 10 to 80%) covers the car side.
  return Math.min((conn.kw || 50) * 0.9, v.dcAvgKw);
}

export function chargeEff(current, v) {
  return current === 'AC' ? v.effAc : v.effDc;
}

// Break-even price per kWh paid at the charger, in $/kWh.
export function breakEven(fuelPricePerL, v, current) {
  if (!fuelPricePerL || !v.evKwhPer100) return null;
  return (fuelPricePerL * v.petrolLPer100 * chargeEff(current, v)) / v.evKwhPer100;
}

// Tariff: { perKwh, perMin, sessionFee, idlePerMin, idleGraceMin, freeKwh } in dollars.
export function tariffKnown(t, kWh) {
  if (!t) return false;
  if (t.perKwh != null || t.perMin != null) return true;
  return t.freeKwh != null && t.freeKwh >= kWh;
}

export function sessionCost(t, kWh, minutes, stayMin) {
  if (!tariffKnown(t, kWh)) return null;
  const billable = Math.max(0, kWh - (t.freeKwh || 0));
  let cost = billable * (t.perKwh || 0) + minutes * (t.perMin || 0) + (t.sessionFee || 0);
  let idle = 0;
  if (stayMin > 0 && t.idlePerMin) {
    idle = Math.max(0, stayMin - minutes - (t.idleGraceMin || 0)) * t.idlePerMin;
  }
  return { cost: cost + idle, idle };
}

// One connector option at one site for the planned session.
// plan: { from, to, stayMin }   fuel: { grade, prices: {E10,91,95,98} }
export function evaluate(conn, tariff, v, plan, fuel) {
  const kw = deliveredKw(conn, v);
  const eff = chargeEff(conn.current, v);
  const wantBattery = (v.usableKwh * Math.max(0, plan.to - plan.from)) / 100;
  let minutes = (wantBattery / eff / kw) * 60;
  let kWhBattery = wantBattery;
  let limitedByStay = false;
  if (plan.stayMin > 0 && minutes > plan.stayMin) {
    minutes = plan.stayMin;
    kWhBattery = (kw * eff * minutes) / 60;
    limitedByStay = true;
  }
  const kWhCharger = kWhBattery / eff;
  const sc = sessionCost(tariff, kWhCharger, minutes, plan.stayMin);
  const km = (kWhBattery / v.evKwhPer100) * 100;
  const fuelPrice = fuel.prices[fuel.grade];
  const petrolCost = fuelPrice ? (km / 100) * v.petrolLPer100 * fuelPrice : null;
  const be = breakEven(fuelPrice, v, conn.current);
  const out = {
    kw, minutes, kWhBattery, kWhCharger, km, limitedByStay,
    cost: null, idle: 0, cPerKwh: null, per100km: null,
    petrolCost, breakEven: be, saving: null, cheaperThanPetrol: null,
  };
  if (sc && kWhCharger > 0) {
    out.cost = sc.cost;
    out.idle = sc.idle;
    out.cPerKwh = (sc.cost / kWhCharger) * 100;
    out.per100km = km > 0 ? (sc.cost / km) * 100 : null;
    if (petrolCost != null) {
      out.saving = petrolCost - sc.cost;
      out.cheaperThanPetrol = out.saving > 0;
    }
  }
  return out;
}

// Pulls numbers out of free-text prices like "$0.55/kWh + $1 connection fee" or "Free".
export function parseUsageCost(text) {
  if (!text || typeof text !== 'string') return null;
  const s = text.replace(/,/g, ' ');
  const num = (m) => {
    const raw = parseFloat(m[2]);
    const dollar = /\$/.test(m[1]);
    const cents = /c/i.test(m[3] || '');
    if (cents) return raw / 100;
    if (dollar) return raw;
    return raw >= 5 ? raw / 100 : raw; // "55 per kWh" is cents, "0.55 per kWh" is dollars
  };
  const out = {};
  const kwh = /(\$?\s*(?:AUD\s*)?)(\d+(?:\.\d+)?)\s*(c|cents?)?\s*(?:\/|per|a)\s*kw\s*h/i.exec(s);
  if (kwh) out.perKwh = num(kwh);
  const min = /(\$?\s*(?:AUD\s*)?)(\d+(?:\.\d+)?)\s*(c|cents?)?\s*(?:\/|per|a)\s*min(?:ute)?s?\b/i.exec(s);
  if (min) out.perMin = num(min);
  const fee =
    /\$\s*(\d+(?:\.\d+)?)\s*(?:connection|session|plug[- ]?in|start(?:ing)?|flag ?fall)/i.exec(s) ||
    /(?:connection|session|plug[- ]?in|start)\s*fee\D{0,6}\$?\s*(\d+(?:\.\d+)?)/i.exec(s);
  if (fee) out.sessionFee = parseFloat(fee[1]);
  if (out.perKwh == null && out.perMin == null && /\bfree\b/i.test(s) && !/\$\s*\d/.test(s)) {
    out.perKwh = 0;
  }
  return out.perKwh != null || out.perMin != null ? out : null;
}

// Sort keys. Lower is better. Unknown prices always sort last.
export const SORTS = {
  saving: { label: 'Biggest saving vs petrol', key: (r) => (r.saving == null ? null : -r.saving) },
  cpkwh: { label: 'Cheapest per kWh', key: (r) => r.cPerKwh },
  cost: { label: 'Cheapest session', key: (r) => r.cost },
  time: { label: 'Fastest to target', key: (r) => r.minutes },
  distance: { label: 'Nearest', key: (r) => r.distanceKm },
  value: { label: 'Best value (cost + your time)', key: (r) => r.valueScore },
  along: { label: 'Order along the route', key: (r) => r.alongKm },
};

export function sortRows(rows, sortKey) {
  const f = (SORTS[sortKey] || SORTS.cpkwh).key;
  return rows.slice().sort((a, b) => {
    const x = f(a), y = f(b);
    if (x == null && y == null) return (a.distanceKm || 0) - (b.distanceKm || 0);
    if (x == null) return 1;
    if (y == null) return -1;
    return x - y || (a.distanceKm || 0) - (b.distanceKm || 0);
  });
}

export function haversineKm(lat1, lng1, lat2, lng2) {
  const r = Math.PI / 180, dLat = (lat2 - lat1) * r, dLng = (lng2 - lng1) * r;
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * r) * Math.cos(lat2 * r) * Math.sin(dLng / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(a));
}

// Car brands whose dealers or destination programs run brand-only chargers.
// Each entry: [brand name, pattern tested against operator, site title, usage type and comments].
export const CAR_BRANDS = [
  ['Tesla', /\btesla\b/i], ['Porsche', /\bporsche\b/i], ['Mercedes-Benz', /\bmercedes\b/i],
  ['BMW', /\bbmw\b/i], ['Audi', /\baudi\b/i], ['Hyundai', /\bhyundai\b/i], ['Kia', /\bkia\b/i],
  ['Polestar', /\bpolestar\b/i], ['Volvo', /\bvolvo\b/i], ['BYD', /\bbyd\b/i], ['Jaguar', /\bjaguar\b/i],
  ['Land Rover', /\bland ?rover\b/i], ['Lexus', /\blexus\b/i], ['Toyota', /\btoyota\b/i], ['Nissan', /\bnissan\b/i],
  ['Ford', /\bford (dealer|motor|service|showroom)|\b\w+ ford\b(?! st| rd| ave)/i], ['Genesis', /\bgenesis (motor|studio|dealer)/i],
  ['Cupra', /\bcupra\b/i], ['Volkswagen', /\bvolkswagen\b|\bvw\b/i], ['MINI', /\bMINI\b/], ['Renault', /\brenault\b/i],
  ['MG', /\bMG (motor|dealer|cars)\b/i], ['Zeekr', /\bzeekr\b/i], ['Xpeng', /\bxpeng\b/i], ['GWM', /\bgwm\b/i],
  ['Mitsubishi', /\bmitsubishi\b/i], ['Mazda', /\bmazda\b/i], ['Subaru', /\bsubaru\b/i], ['Lotus', /\blotus (cars|dealer)/i],
];
export const BRAND_NAMES = CAR_BRANDS.map(([b]) => b);

// Works out whether a site is tied to a car brand, and whether that locks out this driver.
// Returns { brand, locked, note } or null when the site has no brand tie.
export function brandInfo(site, ownedBrands = []) {
  const text = [site.operator, site.name, site.usageType, site.comments].filter(Boolean).join(' · ');
  const hit = CAR_BRANDS.find(([, re]) => re.test(text));
  if (!hit) return null;
  const brand = hit[0];
  const owned = ownedBrands.includes(brand);
  if (brand === 'Tesla') {
    const hasCcs = site.connectors.some((c) => c.type === 'ccs2');
    const onlyText = /tesla (only|owners|vehicles only|drivers only)|for tesla|destination/i.test(text);
    const supercharger = /supercharger/i.test(text) || (hasCcs && site.connectors.some((c) => c.current === 'DC'));
    if (supercharger && hasCcs && !onlyText) {
      return { brand, locked: false, note: 'Tesla Supercharger open to all EVs. Pay through the Tesla app.' };
    }
    return { brand, locked: !owned, note: 'Tesla-only charger' };
  }
  return { brand, locked: !owned, note: `${brand} dealer or brand charger` };
}
