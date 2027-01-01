// Charger prices someone has checked in the operator's app, shared through data/charger-prices.json.
// Each entry: { id, type: "AC"|"DC", name, centsPerKwh, centsPerMin, sessionFee, idleCentsPerMin, idleGraceMin, checked }
// id is the Open Charge Map site number. Fees are in dollars, rates in cents, checked is YYYY-MM-DD.
export const SHARED_FILE = 'data/charger-prices.json';
export const SHARED_EDIT = 'https://github.com/vlui93/PhevChargers/edit/main/data/charger-prices.json';

const LIMITS = { centsPerKwh: 300, centsPerMin: 300, sessionFee: 50, idleCentsPerMin: 500, idleGraceMin: 1440 };

function problem(e) {
  if (!e || typeof e !== 'object') return 'not an object';
  if (!Number.isInteger(e.id) || e.id <= 0) return 'id must be the Open Charge Map number';
  if (e.type !== 'AC' && e.type !== 'DC') return 'type must be "AC" or "DC"';
  for (const [k, max] of Object.entries(LIMITS)) {
    if (e[k] != null && !(typeof e[k] === 'number' && e[k] >= 0 && e[k] <= max)) return `${k} must be a number from 0 to ${max}`;
  }
  if (e.centsPerKwh == null && e.centsPerMin == null) return 'needs centsPerKwh or centsPerMin';
  if (e.centsPerKwh > 0 && e.centsPerKwh < 5) return 'centsPerKwh is in cents: write 58, not 0.58';
  if (!/^\d{4}-\d\d-\d\d$/.test(e.checked || '') || isNaN(Date.parse(e.checked))) return 'checked must be a date like 2027-01-31';
  return null;
}

// Returns { map: {"id:AC": tariff}, entries, problems }. Bad entries are skipped and reported.
export function readShared(data) {
  const map = {}, entries = [], problems = [];
  if (!data || !Array.isArray(data.prices)) return { map, entries, problems: ['the file needs a "prices" list'] };
  const at = (v) => (v == null ? null : v / 100);
  data.prices.forEach((e, i) => {
    const why = problem(e);
    if (why) { problems.push(`entry ${i + 1}${e && e.name ? ` (${e.name})` : ''}: ${why}`); return; }
    const k = `${e.id}:${e.type}`;
    if (map[k] && map[k].date >= e.checked) return;
    entries.push(e);
    map[k] = {
      perKwh: at(e.centsPerKwh), perMin: at(e.centsPerMin), sessionFee: e.sessionFee ?? null,
      idlePerMin: at(e.idleCentsPerMin), idleGraceMin: e.idleGraceMin ?? null, date: e.checked,
    };
  });
  return { map, entries, problems };
}

export async function loadShared() {
  try {
    const res = await fetch(SHARED_FILE, { cache: 'no-cache' });
    return res.ok ? readShared(await res.json()) : null;
  } catch { return null; }
}

// Your own price against the shared one: the most recently checked wins, yours on a tie.
export function pickChecked(own, shared) {
  if (!shared) return own ? { tariff: own, mine: true } : null;
  return own && own.date >= shared.date ? { tariff: own, mine: true } : { tariff: shared, mine: false };
}

// Prices on this device that the shared file lacks or has an older check for.
export function unshared(overrides, map) {
  return Object.keys(overrides).filter((k) => overrides[k].date && (!map[k] || overrides[k].date > map[k].date ||
    (overrides[k].date === map[k].date && ['perKwh', 'perMin', 'sessionFee', 'idlePerMin', 'idleGraceMin'].some((f) => (overrides[k][f] ?? null) !== (map[k][f] ?? null)))));
}

// The whole updated file as text, one price per line so it is easy to read and edit.
export function sharedFileText(entries, overrides, map, nameOf = () => '') {
  const cents = (v) => (v == null ? undefined : +(v * 100).toFixed(2));
  const keys = unshared(overrides, map);
  const add = keys.map((k) => {
    const o = overrides[k], [id, type] = k.split(':');
    return {
      id: +id, type, name: o.name || nameOf(+id) || undefined, centsPerKwh: cents(o.perKwh), centsPerMin: cents(o.perMin),
      sessionFee: o.sessionFee ?? undefined, idleCentsPerMin: cents(o.idlePerMin), idleGraceMin: o.idleGraceMin ?? undefined, checked: o.date,
    };
  });
  const all = [...entries.filter((e) => !keys.includes(`${e.id}:${e.type}`)), ...add].sort((a, b) => a.id - b.id || (a.type < b.type ? -1 : 1));
  return `{\n  "prices": [\n${all.map((e) => '    ' + JSON.stringify(e)).join(',\n')}\n  ]\n}\n`;
}
