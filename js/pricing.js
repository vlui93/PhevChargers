// Decides which price to trust for a charger. Pure functions, tested against real
// Open Charge Map listings. The rule that matters most: $0 needs evidence. A wrong $0
// puts a paid charger at the top of every list.
import { networkTariff } from './data.js';
import { pickChecked } from './shared.js';

const FREE_MAX_MONTHS = 12; // a "Free" note older than this is not believed
const CHECKED_MAX_MONTHS = 6; // older shared prices are still used, but marked
const PAID_MAX_MONTHS = 18; // past this, a known network rate beats the old listing

const AMT = String.raw`(?:AUD\s*)?\$?\s*(\d+(?:\.\d+)?|\.\d+)\s*(c(?:ents?)?\b)?`;
// "0.60c" and "$0.60c" are how people write 60 cents; "55" with no unit is cents.
const dollars = (n, c) => { const x = parseFloat(n); return c ? (x <= 1.5 ? x : x / 100) : x >= 5 ? x / 100 : x; };
const plausible = (r) => r > 0 && r <= 2.5;

function rates(s, unit) {
  const out = [];
  const range = new RegExp(`${AMT}\\s*(?:-|–|to)\\s*${AMT}\\s*(?:AUD\\s*)?(?:/|per|a)?\\s*${unit}`, 'gi');
  for (const m of s.matchAll(range)) {
    if (!m[2] && !m[4] && !/\$|AUD|\/|per/i.test(m[0])) continue; // "0.0-7.0 kWh" is an amount, not a price
    const c = m[4] || (m[3] >= 5 ? m[2] : '');
    out.push(dollars(m[1], m[2] || c), dollars(m[3], c));
  }
  const one = new RegExp(`${AMT}\\s*(?:AUD\\s*)?(/|per|a\\s)?\\s*${unit}`, 'gi');
  for (const m of s.matchAll(one)) {
    if (!m[2] && !m[3] && !/\$|AUD/i.test(m[0])) continue;
    out.push(dollars(m[1], m[2]));
  }
  return out;
}

// Reads free text such as "$0.60 per kWh DC, $0.35 per kWh AC" or "Free".
// Returns { perKwh, perMin, sessionFee, idlePerMin, idleGraceMin, freeKwh } plus
//   low:  the lowest rate, when the text gives several (time of day, member rates). The highest is charged.
//   free: the text claims the charger is free, and conditional: with strings attached.
export function parseUsageCost(text, current) {
  if (text == null) return null;
  const s = String(text).replace(/,/g, ' , ').replace(/\s+/g, ' ').trim();
  if (!s) return null;
  const out = {};

  // Idle and overstay charges come out first so they are not billed while charging.
  let body = s.replace(/congestion fee[^,;]*?\/\s*min(?:ute)?s?/gi, ' ');
  const idleRe = [
    new RegExp(`(?:idle|not charging|overstay)[^\\d$]{0,20}${AMT}\\s*(?:/|per|a)\\s*(min(?:ute)?|hr|hour)s?\\b(?:\\s*after\\s*(\\d+)\\s*min)?`, 'i'),
    new RegExp(`${AMT}\\s*(?:/|per|a)\\s*(min(?:ute)?|hr|hour)s?\\s*(?:idle|overstay)`, 'i'),
  ];
  for (const re of idleRe) {
    const m = re.exec(body);
    if (!m) continue;
    const perHour = /^h/i.test(m[3]);
    out.idlePerMin = perHour ? parseFloat(m[1]) / 60 : dollars(m[1], m[2]);
    if (m[4]) out.idleGraceMin = +m[4];
    body = body.replace(m[0], ' ');
    break;
  }

  let k = rates(body, 'kw(?:\\s*h(?:rs?)?)?s?\\b').filter(plausible);
  if (!k.length) {
    // Just a number: "$0.30", "0.69 AUD", "66c / 60c for members"
    const bare = new RegExp(`^${AMT}\\s*(?:AUD)?\\s*(?:/\\s*${AMT}.*)?$`, 'i').exec(body);
    const v = bare && (bare[2] ? dollars(bare[1], bare[2]) : parseFloat(bare[1]));
    if (v >= 0.1 && v <= 1.5) k = [v];
  }
  const cap = /(?:first|up to|0(?:\.0)?\s*-)\s*(\d+(?:\.\d+)?)\s*kwh/i.exec(body);
  if (cap && /free|0\.00/i.test(body)) out.freeKwh = parseFloat(cap[1]);
  if (k.length) {
    let hi = Math.max(...k);
    const lo = Math.min(...k);
    // "0.62/kWh + 0.09/kWh (9am-9pm)": a surcharge on top, not a second price
    if (k.length === 2 && /kwh?\s*\+\s*\$?\s*[\d.]+\s*c?\s*(?:\/|per)\s*kwh/i.test(body)) { hi = k[0] + k[1]; k = [k[0], hi]; }
    const mixed = /\bAC\b/i.test(s) && /\bDC\b/i.test(s); // one text priced for both: AC is the cheaper one
    if (mixed && current === 'AC') out.perKwh = lo;
    else { out.perKwh = Math.round(hi * 1e4) / 1e4; if (!mixed && lo < hi) out.low = k.length === 2 ? k.reduce((a, b) => Math.min(a, b)) : lo; }
  }

  const mins = rates(body, 'min(?:ute)?s?\\b').filter((r) => r > 0 && r <= 5);
  if (mins.length) out.perMin = Math.max(...mins);
  const hr = /\$\s*(\d+(?:\.\d+)?)\s*(?:\/|per|an?)\s*(half )?(?:hr|hour)\b/i.exec(body);
  if (!mins.length && !k.length && hr && !/park/i.test(body)) out.perMin = parseFloat(hr[1]) / (hr[2] ? 30 : 60);

  const fee = /\$\s*(\d+(?:\.\d+)?)\s*(?:connection|session|service|plug[- ]?in|start(?:ing)?|flag ?fall|plus)/i.exec(body) ||
    /(?:connection|session|service|plug[- ]?in|start)\s*fee\D{0,6}\$?\s*(\d+(?:\.\d+)?)/i.exec(body);
  if (fee) out.sessionFee = parseFloat(fee[1]);

  if (out.perKwh != null || out.perMin != null || out.freeKwh != null) return out;
  const zero = /^\$?\s*0(?:\.0+)?\s*(?:(?:\/|per)\s*kwh)?$/i.test(s);
  if (zero || (/\bfree\b/i.test(s) && !/\$\s*\d/.test(s))) {
    out.perKwh = 0;
    out.free = true;
    if (zero || /will be|at some point|hour|customer|guest|currently|patron|staff|resident/i.test(s)) out.conditional = true;
    return out;
  }
  return null;
}

const monthsOld = (iso, now) => (iso ? (now - new Date(iso)) / (30.44 * 864e5) : Infinity);

// Best available price for one connector. override: the user's own price. shared: one from the
// shared file. The most recently checked of the two beats every other source.
export function resolvePrice(site, conn, { override, shared, memberships, now = Date.now() } = {}) {
  const own = pickChecked(override, shared);
  if (own) {
    return {
      tariff: own.tariff, confidence: own.mine ? 'user' : monthsOld(own.tariff.date, now) > CHECKED_MAX_MONTHS ? 'sharedOld' : 'shared',
      label: own.mine ? 'Your price' : 'Shared price file', checked: own.tariff.date,
    };
  }
  const net = networkTariff(site.operator, conn.current, conn.kw, memberships);
  if (net && net.confidence === 'official') return net;

  const p = parseUsageCost(site.usageCost, conn.current);
  const verified = site.verified || site.updated;
  const age = monthsOld(verified, now);
  const year = verified ? String(verified).slice(0, 4) : null;
  const when = year ? `in ${year}` : 'with no date';

  if (p && p.free) {
    const why = net ? `${net.label} normally charges`
      : site.needsAccount ? 'it needs an account or membership'
      : site.payAtLocation ? 'it is listed as pay at location'
      : p.conditional ? 'conditions apply'
      : age > FREE_MAX_MONTHS ? 'the listing is over a year old' : null;
    if (!why) return { tariff: p, confidence: 'parsed', label: 'Listed free on Open Charge Map', checked: String(verified).slice(0, 10) };
    const note = `Listed as free ${when}, but ${why}. Check the operator’s app`;
    if (net) return { ...net, freeClaim: year || 'undated', note: [note, net.note].filter(Boolean).join('. ') };
    return { tariff: null, confidence: 'unknown', label: 'Price not confirmed', freeClaim: year || 'undated', note };
  }
  if (p && !(net && age > PAID_MAX_MONTHS)) {
    return {
      tariff: p, confidence: age > PAID_MAX_MONTHS ? 'old' : 'parsed', label: 'Listed on Open Charge Map',
      checked: verified ? String(verified).slice(0, 10) : 'unknown date',
      note: p.low != null ? `Price varies from ${Math.round(p.low * 100)}c to ${Math.round(p.perKwh * 100)}c/kWh by time, speed or membership. The higher rate is used` : undefined,
    };
  }
  if (net) return p ? { ...net, note: [`The Open Charge Map price is from ${year || 'an unknown date'}, so the network rate is used`, net.note].filter(Boolean).join('. ') } : net;
  return { tariff: null, confidence: 'unknown', label: 'Price unknown' };
}
