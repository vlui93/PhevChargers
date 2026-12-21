// Battery-aware PHEV trip plan. Pure functions: no DOM, no network.
//
// The battery is tracked along the route. EV and petrol use both rise with road speed.
// A charger is worth a stop only if the petrol it saves later in the trip, minus the
// charge cost and the detour, beats the minimum saving the driver set.

// Consumption multiplier for a speed: 1 up to 60 km/h, then +pctPer10 % per 10 km/h (capped at 130).
export function speedFactor(kmh, pctPer10) {
  return 1 + (Math.max(0, Math.min(kmh, 130) - 60) / 10) * (pctPer10 / 100);
}

// points: [{km, t}] with cumulative km and minutes.
export function buildSegments(points, v) {
  const segs = [];
  for (let i = 0; i < points.length - 1; i++) {
    const a = points[i], b = points[i + 1];
    const dkm = b.km - a.km;
    if (dkm <= 0) continue;
    const dt = Math.max(0, (b.t ?? 0) - (a.t ?? 0));
    const speed = dt > 0 ? dkm / (dt / 60) : 60;
    segs.push({
      from: a.km, to: b.km, t0: a.t ?? 0, dt, speed,
      ev: (v.evKwhPer100 * speedFactor(speed, v.evSpeedPct ?? 6)) / 100, // kWh per km
      pet: (v.petrolLPer100 * speedFactor(speed, v.petrolSpeedPct ?? 5)) / 100, // L per km
    });
  }
  return segs;
}

// Drives from km a to km b starting with soc kWh. EV first, petrol once the battery is flat.
export function drive(segs, a, b, soc) {
  let litres = 0, evKm = 0, flatAt = null;
  for (const s of segs) {
    const lo = Math.max(a, s.from), hi = Math.min(b, s.to);
    if (hi <= lo) continue;
    const km = hi - lo, need = km * s.ev;
    if (soc >= need) { soc -= need; evKm += km; continue; }
    const kmEv = soc / s.ev;
    evKm += kmEv;
    if (flatAt == null) flatAt = lo + kmEv;
    soc = 0;
    litres += (km - kmEv) * s.pet;
  }
  return { soc, litres, evKm, flatAt };
}

export function minutesAt(segs, km) {
  for (const s of segs) if (km <= s.to) return s.t0 + ((km - s.from) / (s.to - s.from)) * s.dt;
  const last = segs[segs.length - 1];
  return last ? last.t0 + last.dt : 0;
}

// cands: [{ id, alongKm, offKm, ... }]
// chargeAt(cand, fromPct, toPct) -> { kWhBattery, cost, minutes } or null when the price is unknown.
export function planTrip({ segs, totalKm, v, startPct, targetPct, fuelPrice, cands, chargeAt,
  minSaving = 1, lookaheadKm = 150, minGapKm = 40, maxStops = 6 }) {
  const cap = v.usableKwh;
  const start = (cap * startPct) / 100;
  const base = drive(segs, 0, totalKm, start);
  const out = {
    base: { litres: base.litres, cost: base.litres * fuelPrice, flatAt: base.flatAt, flatAtMin: base.flatAt == null ? null : minutesAt(segs, base.flatAt) },
    stops: [],
  };
  const cs = cands.filter((c) => c.alongKm > 1 && c.alongKm < totalKm - 5).sort((a, b) => a.alongKm - b.alongKm);
  let pos = 0, soc = start, last = -Infinity;

  while (pos < totalKm && out.stops.length < maxStops) {
    const winEnd = pos + lookaheadKm;
    let best = null;
    for (const c of cs) {
      if (c.alongKm <= pos || c.alongKm < last + minGapKm) continue;
      if (c.alongKm > winEnd) break;
      const arr = drive(segs, pos, c.alongKm, soc).soc;
      const arrPct = (arr / cap) * 100;
      if (arrPct > targetPct - 15) continue; // not enough room to take a useful charge
      const ch = chargeAt(c, arrPct, targetPct);
      if (!ch || ch.cost == null || ch.kWhBattery < 1.5) continue;
      const leave = Math.min(cap, arr + ch.kWhBattery);
      const without = drive(segs, c.alongKm, totalKm, arr).litres;
      const withC = drive(segs, c.alongKm, totalKm, leave).litres;
      const detour = (2 * (c.offKm || 0) * v.petrolLPer100 * fuelPrice) / 100;
      const saved = (without - withC) * fuelPrice;
      const net = saved - ch.cost - detour;
      if (!best || net > best.net) best = { cand: c, arrPct, leavePct: (leave / cap) * 100, leave, charge: ch, saved, detour, net };
    }
    if (best && best.net >= minSaving) {
      best.atMin = minutesAt(segs, best.cand.alongKm);
      out.stops.push(best);
      soc = best.leave; pos = best.cand.alongKm; last = pos;
    } else {
      if (winEnd >= totalKm) break;
      soc = drive(segs, pos, winEnd, soc).soc;
      pos = winEnd;
    }
  }

  // Totals for the plan
  let litres = 0, chargeCost = 0, chargeMin = 0, detour = 0;
  pos = 0; soc = start;
  for (const s of out.stops) {
    litres += drive(segs, pos, s.cand.alongKm, soc).litres;
    chargeCost += s.charge.cost; chargeMin += s.charge.minutes; detour += s.detour;
    pos = s.cand.alongKm; soc = s.leave;
  }
  const tail = drive(segs, pos, totalKm, soc);
  litres += tail.litres;
  out.plan = {
    litres, petrolCost: litres * fuelPrice, chargeCost, detourCost: detour, chargeMin,
    total: litres * fuelPrice + chargeCost + detour, arrivePct: (tail.soc / cap) * 100,
  };
  out.saving = out.base.cost - out.plan.total;
  return out;
}

// Google Maps directions link with the stops as waypoints (Google allows up to 9).
export function googleMapsUrl(from, to, stops) {
  const q = new URLSearchParams({ api: '1', origin: `${from.lat},${from.lng}`, destination: `${to.lat},${to.lng}`, travelmode: 'driving' });
  const w = stops.slice(0, 9).map((s) => `${s.lat},${s.lng}`).join('|');
  if (w) q.set('waypoints', w);
  return 'https://www.google.com/maps/dir/?' + q.toString();
}
