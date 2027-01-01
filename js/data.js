// Vehicle presets and the network tariff table.

export const VEHICLES = {
  rav4phev2026: {
    name: 'Toyota RAV4 PHEV (2026)',
    phev: true,
    plugs: ['type2', 'ccs2'],
    acMaxKw: 11,
    acSinglePhaseKw: 7.4,
    dcMaxKw: 50,
    dcAvgKw: 30, // Toyota: 10 to 80% in about 30 min
    usableKwh: 20, // 22.7 kWh gross. Usable is an assumption
    evKwhPer100: 18, // assumption, check the trip computer
    petrolLPer100: 4.8, // NRMA launch test, battery depleted
    effAc: 0.88,
    effDc: 0.93,
    evSpeedPct: 6, // extra EV use per 10 km/h above 60 (assumption)
    petrolSpeedPct: 5, // extra petrol use per 10 km/h above 60 (assumption)
  },
  custom: {
    name: 'Custom vehicle',
    phev: false,
    plugs: ['type2', 'ccs2'],
    acMaxKw: 11, acSinglePhaseKw: 7.4, dcMaxKw: 150, dcAvgKw: 90,
    usableKwh: 60, evKwhPer100: 17, petrolLPer100: 7, effAc: 0.88, effDc: 0.93, evSpeedPct: 6, petrolSpeedPct: 5,
  },
};

// Network tariffs. Prices in dollars. Matched against the Open Charge Map operator name.
// confidence: 'official' = operator or government page, 'indicative' = secondary sources.
// Indicative rates are a starting point: tap "Update price" in the app to override with
// what the operator's own app shows.
export const CHECKED = 'Dec 2026';

// Typical rates taken from Open Charge Map listings verified Jul 2025 to Dec 2026 (median of n).
const OCM_SRC = { confidence: 'indicative', checked: 'listings from Jul 2025 to Dec 2026', source: 'https://github.com/openchargemap/ocm-export' };

export const TARIFFS = [
  {
    id: 'evx', name: 'EVX', match: /\bevx\b/i, ...OCM_SRC,
    note: 'App rate by day, from 7 listings. Often 39c off-peak, 60c if you tap a card',
    ac: { perKwh: 0.50 },
  },
  {
    id: 'exploren', name: 'Exploren', match: /exploren/i, ...OCM_SRC,
    note: 'Site owners set the price, and few list one, so this is a rough guide',
    ac: { perKwh: 0.28 }, dc: [{ maxKw: 9999, perKwh: 0.58 }],
  },
  {
    id: 'bp', name: 'bp pulse', match: /bp ?pulse/i, ...OCM_SRC,
    ac: { perKwh: 0.55 }, dc: [{ maxKw: 9999, perKwh: 0.55 }],
  },
  {
    id: 'waev', name: 'WA EV Network', match: /wa ev network|horizon power/i, ...OCM_SRC,
    ac: { perKwh: 0.35 }, dc: [{ maxKw: 9999, perKwh: 0.60 }],
  },
  {
    id: 'tas', name: 'Electric Highway Tasmania', match: /electric highway tas/i, ...OCM_SRC,
    ac: { perKwh: 0.25, perMin: 0.25 }, dc: [{ maxKw: 9999, perKwh: 0.25, perMin: 0.25 }],
  },
  {
    id: 'wevolt', name: 'WeVolt', match: /wevolt/i, ...OCM_SRC,
    ac: { perKwh: 0.35, sessionFee: 1.21 }, dc: [{ maxKw: 75, perKwh: 0.50 }, { maxKw: 9999, perKwh: 0.60 }],
  },
  {
    id: 'qesh', name: 'QLD Electric Super Highway (Yurika)',
    match: /yurika|super ?highway|qesh|energy queensland|queensland (government|department)/i,
    confidence: 'official', checked: 'Jun 2024 rate',
    source: 'https://www.qld.gov.au/transport/projects/electricvehicles/electric-vehicle-snapshot/electric-vehicle-snapshot-june-2025',
    ac: { perKwh: 0.30 },
    dc: [{ maxKw: 9999, perKwh: 0.55 }],
  },
  {
    id: 'evie', name: 'Evie Networks',
    match: /evie/i,
    confidence: 'indicative',
    source: 'https://evselect.com.au/articles/public-ev-charging-cost-australia-2026',
    ac: { perKwh: 0.60 },
    dc: [{ maxKw: 75, perKwh: 0.58 }, { maxKw: 9999, perKwh: 0.73 }],
  },
  {
    id: 'tesla', name: 'Tesla Supercharger',
    match: /tesla/i,
    confidence: 'indicative', membership: 'tesla',
    source: 'https://evibe.au/guide-ev-charging-cost-australia',
    dc: [{ maxKw: 9999, perKwh: 0.61, memberPerKwh: 0.44 }],
  },
  {
    id: 'nrma', name: 'NRMA',
    match: /nrma/i,
    confidence: 'indicative',
    source: 'https://evselect.com.au/articles/public-ev-charging-cost-australia-2026',
    ac: { perKwh: 0.60 },
    dc: [{ maxKw: 9999, perKwh: 0.69 }],
  },
  {
    id: 'ampol', name: 'Ampol AmpCharge',
    match: /ampol|ampcharge/i,
    confidence: 'indicative',
    source: 'https://solarcalculatorhq.com/en-au/calculators/ev-charging-cost-calculator/',
    ac: { perKwh: 0.72 },
    dc: [{ maxKw: 9999, perKwh: 0.72 }],
  },
  {
    id: 'jolt', name: 'JOLT',
    match: /jolt/i,
    confidence: 'indicative',
    source: 'https://evibe.au/guide-ev-charging-cost-australia',
    note: 'First 7 kWh free each day. The rate after that varies by site, 40c to 49c on listings',
    dc: [{ maxKw: 9999, perKwh: 0.46, freeKwh: 7 }],
  },
  {
    id: 'chargefox', name: 'Chargefox',
    match: /chargefox/i,
    confidence: 'indicative', membership: 'chargefox',
    source: 'https://www.gridly.com.au/blog/ev-charging-networks-australia/',
    note: 'Site owners set the price, so check the app',
    ac: { perKwh: 0.50, memberDiscount: 0.15 },
    dc: [{ maxKw: 75, perKwh: 0.50, memberDiscount: 0.15 }, { maxKw: 9999, perKwh: 0.60, memberDiscount: 0.15 }],
  },
];

const pickBand = (bands, kw) => bands.find((b) => (kw || 50) <= b.maxKw) || bands[bands.length - 1];

// Returns { tariff, confidence, label, source, checked, note } or null.
export function networkTariff(operator, current, ratedKw, memberships) {
  const t = TARIFFS.find((x) => x.match.test(operator || ''));
  if (!t) return null;
  let rate = current === 'AC' ? t.ac : t.dc && pickBand(t.dc, ratedKw);
  if (!rate) return null;
  rate = { ...rate };
  let member = false;
  if (t.membership && memberships && memberships[t.membership]) {
    if (rate.memberPerKwh != null) { rate.perKwh = rate.memberPerKwh; member = true; }
    if (rate.memberDiscount && rate.perKwh != null) { rate.perKwh *= 1 - rate.memberDiscount; member = true; }
  }
  return {
    tariff: rate,
    confidence: t.confidence,
    label: t.name + (member ? ' (member rate)' : ''),
    source: t.source,
    checked: t.checked || CHECKED,
    note: t.note,
  };
}
