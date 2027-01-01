// Browser test with mocked Open Charge Map and geocoder. Run: node test/e2e.mjs
// Needs: python3 (static server) and Playwright (pre-installed in the dev container).
import { createRequire } from 'node:module';
import { spawn, execFileSync } from 'node:child_process';
import { readFileSync, mkdirSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
const { chromium } = createRequire(import.meta.url)('playwright');

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// Genuinely free test sites are verified today; two false "Free" claims are added (paid network, and a stale note).
const fresh = (list) => list.map((p) => (p.UsageCost === 'Free' ? { ...p, DateLastVerified: new Date().toISOString() } : p));
const base = JSON.parse(readFileSync(path.join(root, 'test/fixture-ocm.json'), 'utf8'));
const claim = (ID, Title, op, date, type) => ({ ...base[2], ID, UsageCost: 'Free', DateLastVerified: date, OperatorInfo: { Title: op }, UsageType: { Title: type }, AddressInfo: { ...base[2].AddressInfo, Title, Distance: 4 } });
const fixture = JSON.stringify([...fresh(base),
  claim(11, 'TEST EVX kerbside', 'EVX (AU)', new Date().toISOString(), 'Public - Membership Required'),
  claim(12, 'TEST Stale free', 'Some Council', '2021-03-01T00:00:00Z', 'Public')]);
const overpass = readFileSync(path.join(root, 'test/fixture-overpass.json'), 'utf8');
const ocmRoute = JSON.stringify(fresh(JSON.parse(readFileSync(path.join(root, 'test/fixture-ocm-route.json'), 'utf8'))));
const osrm = readFileSync(path.join(root, 'test/fixture-osrm.json'), 'utf8');
const shots = process.env.SHOTS || path.join(root, 'test/shots');
const leafletDir = process.env.LEAFLET_DIR; // optional local copy of leaflet/dist when unpkg is unreachable
mkdirSync(shots, { recursive: true });
const qldOut = path.join(shots, 'fuel-qld.json');
execFileSync('node', [path.join(root, 'scripts/build-qld-fuel.mjs'), qldOut], { env: { ...process.env, QLD_FUEL_FIXTURE_DIR: path.join(root, 'test/qld') } });
const nswOut = path.join(shots, 'fuel-nsw.json');
execFileSync('node', [path.join(root, 'scripts/build-nsw-fuel.mjs'), nswOut], { env: { ...process.env, NSW_FUEL_FIXTURE: path.join(root, 'test/nsw/prices.json') } });

const server = spawn('python3', ['-m', 'http.server', '8765', '--bind', '127.0.0.1'], { cwd: root, stdio: 'ignore' });
await new Promise((r) => setTimeout(r, 800));

let failed = 0;
const check = (cond, msg) => { console.log((cond ? 'PASS ' : 'FAIL ') + msg); if (!cond) failed++; };

const browser = await chromium.launch();
async function run(viewport, name) {
  const ctx = await browser.newContext({ viewport, deviceScaleFactor: 2 });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  let routeQuery = null;
  await page.route('https://api.openchargemap.io/**', (r) => {
    const u = new URL(r.request().url());
    if (u.searchParams.get('polyline')) { routeQuery = u; return r.fulfill({ contentType: 'application/json', body: ocmRoute }); }
    return r.fulfill({ contentType: 'application/json', body: fixture });
  });
  await page.route('https://router.project-osrm.org/**', (r) => r.fulfill({ contentType: 'application/json', body: osrm }));
  await page.route('https://nominatim.openstreetmap.org/**', (r) => {
    const q = new URL(r.request().url()).searchParams.get('q') || '';
    const hit = /sydney/i.test(q) ? { lat: '-33.87', lon: '151.21', display_name: 'Sydney, New South Wales' }
      : /^brisbane/i.test(q) ? { lat: '-27.48', lon: '153.02', display_name: 'Brisbane, Queensland' }
      : { lat: '-27.48', lon: '153.02', display_name: 'South Brisbane, Brisbane City, QLD' };
    return r.fulfill({ contentType: 'application/json', body: JSON.stringify([hit]) });
  });
  await page.route('https://overpass-api.de/**', (r) => r.fulfill({ contentType: 'application/json', body: overpass }));
  await page.route('https://tile.openstreetmap.org/**', (r) => r.fulfill({ status: 204, body: '' }));
  await page.route('https://fonts.googleapis.com/**', (r) => r.fulfill({ contentType: 'text/css', body: '' }));
  if (leafletDir && existsSync(leafletDir)) {
    await page.route('https://unpkg.com/leaflet@1.9.4/dist/**', (r) => r.fulfill({ path: path.join(leafletDir, path.basename(new URL(r.request().url()).pathname)) }));
  }
  await page.goto('http://127.0.0.1:8765/');
  await page.fill('#place', 'South Brisbane');
  await page.click('#searchForm button[type=submit]');
  await page.waitForSelector('.row');

  const names = await page.$$eval('#list .row h3', (h) => h.map((x) => x.textContent));
  check(!names.includes('TEST Private garage'), `${name}: restricted site hidden`);
  check(!names.includes('TEST CHAdeMO only'), `${name}: CHAdeMO-only site hidden (car can't use it)`);
  check(names[0] === 'TEST Free shopping centre', `${name}: free charger ranks first on saving (got ${names[0]})`);
  check(names.slice(-2).sort().join('|') === 'TEST No price|TEST Stale free', `${name}: unknown and unconfirmed-free rank last (${names.slice(-2).join(', ')})`);
  const rowText = (t) => page.$$eval('#list .row', (r, t) => (r.find((x) => x.textContent.includes(t)) || {}).textContent || '', t);
  const evx = await rowText('TEST EVX kerbside');
  check(/Estimated from network/.test(evx) && /not confirmed/.test(evx) && /App or membership needed/.test(evx), `${name}: EVX "Free" shows an estimate, not $0`);
  check(/Listed free in 2021, not confirmed/.test(await rowText('TEST Stale free')), `${name}: stale free claim flagged`);
  if (!(await page.isVisible('#fAccount'))) await page.click('details:has(#fAccount) > summary');
  await page.click('label.chip:has(#fAccount)');
  check((await rowText('TEST EVX kerbside')) === '', `${name}: account filter hides EVX`);
  await page.click('label.chip:has(#fAccount)');
  await page.screenshot({ path: `${shots}/${name}-pricing.png`, fullPage: true });
  await page.click('details:has(#fAccount) > summary');

  check(!names.includes('TEST Hotel Tesla destination'), `${name}: Tesla-only destination charger hidden`);
  check(!names.includes('TEST Porsche Centre Brisbane'), `${name}: Porsche dealer charger hidden`);
  check(names.includes('TEST Tesla Supercharger'), `${name}: open-to-all Supercharger kept`);
  check(/Tesla app/.test(await page.textContent('.row[data-id="9"] .tags')), `${name}: Supercharger tagged Tesla app`);
  check(/2 brand-only hidden/.test(await page.textContent('#status')), `${name}: status reports brand-only sites hidden`);
  await page.click('.filters summary');
  await page.click('label.chip:has(#fBrand)');
  const all = await page.$$eval('#list .row h3', (h) => h.map((x) => x.textContent));
  check(all.includes('TEST Hotel Tesla destination') && all.includes('TEST Porsche Centre Brisbane'), `${name}: turning the brand filter off shows them`);
  await page.click('label.chip:has(#fBrand)');
  await page.click('.filters summary');

  const be = await page.textContent('#be');
  check(/95/.test(be) && /47c/.test(be) && /50c/.test(be), `${name}: break-even for 95 shows 47c AC / 50c DC (${be.trim()})`);
  await page.fill('#p95', '2.40');
  const be2 = await page.textContent('#be');
  check(/56c/.test(be2) && /60c/.test(be2), `${name}: editing the 95 price recalculates (${be2.trim()})`);
  await page.click('label:has(#g98)');
  const be3 = await page.textContent('#be');
  check(/98/.test(be3), `${name}: switching grade to 98 updates the strip`);
  await page.click('label:has(#g95)');
  await page.fill('#p95', '2.00');

  const ultra = await page.textContent('.row[data-id="1"] .pw');
  check(/350 kW → 30 kW for you/.test(ultra), `${name}: 350 kW shown as 30 kW for the RAV4`);
  const perMin = await page.textContent('.row[data-id="4"] .price b');
  check(+perMin > 60, `${name}: per-minute site shows effective ${perMin}c/kWh, above its 30c headline`);

  // filter AC only
  await page.click('.filters summary');
  await page.click('label.chip:has(input[name=current][value=AC])');
  const acNames = await page.$$eval('#list .row h3', (h) => h.map((x) => x.textContent));
  check(!acNames.includes('TEST Ultra hub') && acNames.includes('TEST Highway site'), `${name}: AC-only filter works`);
  await page.click('label.chip:has(input[name=current][value=both])');
  await page.click('label.chip:has(#fCheaper)');
  const cheap = await page.$$eval('#list .row .price', (p) => p.every((x) => x.classList.contains('good')));
  check(cheap, `${name}: cheaper-than-petrol filter leaves only green rows`);
  await page.click('label.chip:has(#fCheaper)');
  await page.click('.filters summary');
  await page.screenshot({ path: `${shots}/${name}-list.png`, fullPage: true });

  // split
  await page.click('.tabs button[data-view=split]');
  const acCol = await page.$$eval('#colAC .row', (r) => r.length);
  const dcCol = await page.$$eval('#colDC .row', (r) => r.length);
  check(acCol >= 2 && dcCol >= 2, `${name}: AC vs DC columns filled (${acCol} AC, ${dcCol} DC)`);
  await page.screenshot({ path: `${shots}/${name}-split.png`, fullPage: true });

  // map
  await page.click('.tabs button[data-view=map]');
  await page.waitForTimeout(400);
  const markers = await page.$$eval('#map path.leaflet-interactive', (p) => p.length).catch(() => 0);
  const fuelPins = await page.$$eval('#map path.fuelpin', (p) => p.length).catch(() => 0);
  check(markers >= 9, `${name}: map draws charger and fuel markers (${markers})`);
  check(fuelPins === 3, `${name}: 3 fuel pins, private depot excluded (${fuelPins})`);
  await page.click('label.chip:has(#layFuel)');
  const fuelOff = await page.$$eval('#map path.fuelpin', (p) => p.length).catch(() => 0);
  check(fuelOff === 0, `${name}: fuel layer toggles off`);
  await page.click('label.chip:has(#layFuel)');
  await page.screenshot({ path: `${shots}/${name}-map.png` });

  // fuel view
  await page.click('.tabs button[data-view=fuel]');
  const fnames = await page.$$eval('#fuelList .row h3', (h) => h.map((x) => x.textContent));
  check(fnames.length === 3 && fnames[0] === 'TEST Servo One', `${name}: fuel list nearest first (${fnames.join(', ')})`);
  await page.click('label.chip:has(#fuelMyGrade)');
  const mine = await page.$$eval('#fuelList .row h3', (h) => h.map((x) => x.textContent));
  check(!mine.includes('TEST Servo Two'), `${name}: "sells my grade" drops a station tagged as not selling 95`);
  await page.click('label.chip:has(#fuelMyGrade)');
  await page.click('#fuelList .row[data-fuel="n101"]');
  await page.waitForSelector('#detail[open]');
  await page.fill('#fp95', '1.95');
  const fbe = await page.textContent('#fpBe');
  check(/46c/.test(fbe) && /48c/.test(fbe), `${name}: station break-even shown (${fbe.trim()})`);
  await page.screenshot({ path: `${shots}/${name}-fuel-detail.png` });
  await page.click('#fpUse');
  check((await page.inputValue('#p95')) === '1.95', `${name}: station price copied to fuel strip`);
  check(/46c/.test(await page.textContent('#be')), `${name}: strip break-even updated from station price`);
  check(/1\.95/.test(await page.textContent('#fuelList .row[data-fuel="n101"] .price b')), `${name}: station row shows saved price`);
  await page.screenshot({ path: `${shots}/${name}-fuel.png`, fullPage: true });
  await page.click('.tabs button[data-view=list]');

  // detail + override
  await page.click('.row[data-id="5"]');
  await page.waitForSelector('#detail[open]');
  await page.selectOption('#ovCur', 'AC');
  await page.fill('#ovKwh', '35');
  await page.click('#ovForm button[type=submit]');
  await page.screenshot({ path: `${shots}/${name}-detail.png` });
  await page.click('#detail .close');
  const p5 = await page.textContent('.row[data-id="5"] .price b');
  check(p5 === '35', `${name}: user price override applied (${p5}c)`);
  const tag = await page.textContent('.row[data-id="5"] .tags');
  check(!/unknown/i.test(tag), `${name}: unknown tag cleared after override`);

  // route corridor mode
  await page.click('.mode button[data-mode=route]');
  check(await page.isVisible('#routeForm') && !(await page.isVisible('#searchForm')), `${name}: route form replaces place search`);
  check((await page.inputValue('#rFrom')) === 'Sydney NSW' && (await page.inputValue('#rTo')) === 'Brisbane QLD', `${name}: route defaults to Sydney → Brisbane`);
  await page.click('#routeForm button[type=submit]');
  await page.waitForSelector('#trip:not([hidden])');
  await page.waitForSelector('#list .row');
  check(routeQuery && routeQuery.searchParams.get('distance') === '6' && routeQuery.searchParams.get('polyline').length > 10, `${name}: OCM queried along the route polyline`);
  const rnames = await page.$$eval('#list .row h3', (h) => h.map((x) => x.textContent));
  check(!rnames.includes('TEST Inland far away'), `${name}: site 100+ km off route dropped`);
  check(rnames.join('|') === 'TEST Newcastle ultra|TEST Port Macquarie free AC|TEST Coffs DC|TEST Ballina AC|TEST Gold Coast Supercharger', `${name}: rows in driving order (${rnames.join(', ')})`);
  const sects = await page.$$eval('#list h3.sect', (h) => h.length);
  check(sects >= 4, `${name}: 100 km section headers (${sects})`);
  const sub = await page.textContent('.row[data-id="102"] .sub');
  check(/km from Sydney · \d+\.\d km off route/.test(sub), `${name}: row shows km along and off route (${sub})`);
  const trip = await page.textContent('#trip');
  check(/Sydney → Brisbane/.test(trip) && /917 km/.test(trip) && /10 h 00 min/.test(trip), `${name}: trip summary shows distance and time`);
  const stopNames = await page.$$eval('#trip .stops [data-stop]', (a) => a.map((x) => x.textContent));
  check(stopNames.includes('TEST Port Macquarie free AC') && !stopNames.some((n) => /Newcastle|Coffs|Supercharger/.test(n)), `${name}: planned stops are the ones that save money (${stopNames.join(', ')})`);
  check(/Hybrid only/.test(trip) && /With this plan/.test(trip) && /You save/.test(trip), `${name}: hybrid-only vs plan comparison shown`);
  check(/battery runs out at about \d+ km/.test(trip), `${name}: shows where the battery runs flat`);
  check(/Arrive \d+% → leave \d+%/.test(trip), `${name}: stop shows arrive and leave battery`);
  check(/Planned stop 1/.test(await page.textContent('.row[data-id="102"] .tags')), `${name}: planned stop tagged in list`);
  const gm = await page.getAttribute('#gmapsTrip', 'href');
  check(gm.includes('origin=-33.87%2C151.21') && gm.includes('destination=-27.48%2C153.02') && gm.includes('waypoints=-31.43%2C152.915'), `${name}: Google Maps link carries stops (${gm})`);
  await page.selectOption('#tSave', '5');
  const strict = await page.$$eval('#trip .stops [data-stop]', (a) => a.length);
  check(strict < stopNames.length, `${name}: raising the minimum saving drops marginal stops (${strict})`);
  await page.selectOption('#tSave', '1');
  await page.screenshot({ path: `${shots}/${name}-route.png`, fullPage: true });
  await page.click('.tabs button[data-view=map]');
  await page.waitForTimeout(400);
  check((await page.$$eval('#map path.routeline', (p) => p.length)) === 1, `${name}: route line drawn on map`);
  await page.click('.tabs button[data-view=fuel]');
  await page.waitForSelector('#fuelList .row');
  check(/in driving order/.test(await page.textContent('#fuelStatus')), `${name}: fuel tab lists stations along the route`);
  await page.click('.tabs button[data-view=list]');
  await page.click('.mode button[data-mode=place]');
  check(!(await page.isVisible('#trip')), `${name}: switching back to place mode hides trip`);

  check(errors.length === 0, `${name}: no page errors ${errors.join(' | ')}`);
  await ctx.close();
}

async function runLive() {
  const name = 'live';
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.route('**/data/fuel-qld.json', (r) => r.fulfill({ path: qldOut, contentType: 'application/json' }));
  await page.route('**/data/charger-prices.json', (r) => r.fulfill({ contentType: 'application/json', body: JSON.stringify({ prices: [{ id: 12, type: 'AC', name: 'TEST Stale free', centsPerKwh: 33, checked: new Date().toISOString().slice(0, 10) }] }) }));
  await page.route('**/data/fuel-nsw.json', (r) => r.fulfill({ path: nswOut, contentType: 'application/json' }));
  await page.route('https://api.openchargemap.io/**', (r) => r.fulfill({ contentType: 'application/json', body: new URL(r.request().url()).searchParams.get('polyline') ? ocmRoute : fixture }));
  await page.route('https://router.project-osrm.org/**', (r) => r.fulfill({ contentType: 'application/json', body: osrm }));
  await page.route('https://overpass-api.de/**', (r) => r.fulfill({ contentType: 'application/json', body: overpass }));
  await page.route('https://nominatim.openstreetmap.org/**', (r) => {
    const q = new URL(r.request().url()).searchParams.get('q') || '';
    const hit = /sydney/i.test(q) ? { lat: '-33.87', lon: '151.21', display_name: 'Sydney, NSW' } : { lat: '-27.48', lon: '153.02', display_name: 'South Brisbane, QLD' };
    return r.fulfill({ contentType: 'application/json', body: JSON.stringify([hit]) });
  });
  await page.route('https://tile.openstreetmap.org/**', (r) => r.fulfill({ status: 204, body: '' }));
  await page.route('https://fonts.googleapis.com/**', (r) => r.fulfill({ contentType: 'text/css', body: '' }));
  if (leafletDir && existsSync(leafletDir)) await page.route('https://unpkg.com/leaflet@1.9.4/dist/**', (r) => r.fulfill({ path: path.join(leafletDir, path.basename(new URL(r.request().url()).pathname)) }));
  await page.goto('http://127.0.0.1:8765/');
  await page.waitForSelector('#liveRow:not([hidden])');
  check(/QLD updated just now · NSW updated just now/.test(await page.textContent('#liveAge')), `${name}: live strip shows age of both feeds (${await page.textContent('#liveAge')})`);
  check(await page.isVisible('#nswCredit') && await page.isVisible('#qldCredit'), `${name}: QLD and NSW credits shown`);
  check(/live prices/.test(await page.textContent('#liveRow')), `${name}: auto-fill label is state-neutral`);
  await page.fill('#place', 'South Brisbane');
  await page.click('#searchForm button[type=submit]');
  await page.waitForSelector('#list .row');
  await page.waitForFunction(() => /live/.test(document.getElementById('fuelDate').textContent));
  const shRow = page.locator('#list .row', { hasText: 'TEST Stale free' });
  check(/33/.test(await shRow.textContent()) && /Checked price/.test(await shRow.textContent()), `${name}: shared price used for a charger with a false free claim`);
  await page.locator('#list .row', { hasText: 'TEST No price' }).click();
  await page.waitForSelector('#detail[open]');
  await page.selectOption('#ovCur', 'AC');
  await page.fill('#ovKwh', '45');
  await page.click('#ovForm button[type=submit]');
  await page.click('#detail .close');
  await page.click('header button');
  await page.waitForSelector('#settings[open]');
  check(/1 price in the shared file\. 1 on this device to add/.test(await page.textContent('#shInfo')), `${name}: settings counts prices to share (${await page.textContent('#shInfo')})`);
  await page.click('#shCopy');
  const shFile = JSON.parse(await page.inputValue('#shText'));
  check(shFile.prices.length === 2 && shFile.prices.some((p) => p.name === 'TEST No price' && p.centsPerKwh === 45 && p.type === 'AC'), `${name}: copied file keeps the shared price and adds mine`);
  check(/github\.com\/vlui93\/PhevChargers\/edit\/main\/data\/charger-prices\.json/.test(await page.getAttribute('#shOpen', 'href')), `${name}: link opens the file on GitHub`);
  await page.locator('#shBox').screenshot({ path: `${shots}/shared.png` });
  await page.click('#settings .close');
  check((await page.inputValue('#p95')) === '1.979', `${name}: 95 auto-filled with live median (${await page.inputValue('#p95')})`);
  check(/live median of 3 stations within 5 km/.test(await page.textContent('#fuelDate')), `${name}: strip says where the price came from (${await page.textContent('#fuelDate')})`);
  await page.click('.tabs button[data-view=fuel]');
  const fnames = await page.$$eval('#fuelList .row h3', (h) => h.map((x) => x.textContent));
  check(fnames.includes('TEST Live Ampol South Brisbane') && !fnames.includes('TEST Servo One'), `${name}: OSM duplicate of a QLD station merged (${fnames.join(', ')})`);
  check(/Live ·/.test(await page.textContent('#fuelList .row[data-fuel="q9001"] .side')), `${name}: live tag with age on QLD station`);
  check(/3 with live prices/.test(await page.textContent('#fuelStatus')), `${name}: fuel status counts live stations`);
  await page.selectOption('#fuelSort', 'cheap');
  check((await page.textContent('#fuelList .row h3')) === 'TEST Live BP Woolloongabba', `${name}: cheapest-first sort`);
  await page.selectOption('#autoStat', 'cheapest');
  check((await page.inputValue('#p95')) === '1.919', `${name}: cheapest option fills 1.919`);
  await page.click('#fuelList .row[data-fuel="q9001"]');
  await page.waitForSelector('#detail[open]');
  check(/Live prices/.test(await page.textContent('#dBody')) && /\$1\.979/.test(await page.textContent('#dBody')), `${name}: station sheet shows live price table`);
  await page.screenshot({ path: `${shots}/live-detail.png` });
  await page.click('#detail .close');
  await page.screenshot({ path: `${shots}/live-fuel.png`, fullPage: true });
  await page.fill('#p95', '2.10');
  check(!(await page.isChecked('#autoFuel')), `${name}: typing a price turns auto-fill off`);
  await page.click('label.chip:has(#autoFuel)');
  await page.click('.tabs button[data-view=list]');
  await page.click('.mode button[data-mode=route]');
  await page.click('#routeForm button[type=submit]');
  await page.waitForSelector('#trip:not([hidden])');
  await page.waitForFunction(() => /along the route/.test(document.getElementById('fuelDate').textContent));
  await page.click('.tabs button[data-view=fuel]');
  check(/TEST Live Gold Coast/.test(await page.textContent('#fuelList')), `${name}: live QLD station found along the route`);
  check(/TEST NSW BP Coffs Harbour/.test(await page.textContent('#fuelList')), `${name}: live NSW station found along the route`);
  check(/Live ·/.test(await page.textContent('#fuelList .row[data-fuel="n7004"] .side')), `${name}: live tag on NSW station`);
  check(!/TEST TAS Hobart/.test(await page.textContent('#fuelList')), `${name}: TAS station not on the route`);
  await page.click('#fuelList .row[data-fuel="n7004"]');
  await page.waitForSelector('#detail[open]');
  check(/NSW FuelCheck/.test(await page.textContent('#dBody')) && /\$1\.959/.test(await page.textContent('#dBody')), `${name}: NSW station sheet names FuelCheck and shows $1.959`);
  await page.click('#detail .close');
  await page.click('.tabs button[data-view=list]');
  await page.click('.mode button[data-mode=place]');
  await page.fill('#place', 'Sydney');
  await page.click('#searchForm button[type=submit]');
  await page.waitForFunction(() => /within 5 km/.test(document.getElementById('fuelDate').textContent));
  check((await page.inputValue('#p95')) === '1.999', `${name}: Sydney 95 filled from cheapest NSW live price (${await page.inputValue('#p95')})`);
  await page.screenshot({ path: `${shots}/live-nsw.png` });
  check(errors.length === 0, `${name}: no page errors ${errors.join(' | ')}`);
  await ctx.close();
}

try {
  await runLive();
  await run({ width: 390, height: 844 }, 'phone');
  await run({ width: 1200, height: 900 }, 'desktop');
} finally {
  await browser.close();
  server.kill();
}
console.log(failed ? `${failed} check(s) failed` : 'All browser checks passed');
process.exit(failed ? 1 : 0);
