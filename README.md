# ChargeWise

Finds public EV chargers near you and ranks them by what a session costs your car, not by what the charger is rated for. For plug-in hybrids it also shows whether charging beats burning petrol, for E10, 91, 95 or 98 at the prices you type in.

## Use it

1. Get a free Open Charge Map API key at openchargemap.org (My Profile → My Apps → Register an application).
2. Open the app, tap Settings, paste the key.
3. Type today's pump prices and tap your grade (95 by default).
4. Search a suburb or tap Near me.

Fuel tab and map: nearby fuel stations from OpenStreetMap, nearest first. Live fuel prices aren't connected yet, so tap a station to save its board price. "Save and use as my fuel prices" copies it to the fuel strip and the break-even updates.

Brand filter: Settings lists the car brands you own (Toyota by default). Dealer chargers and Tesla-only destination chargers for other brands are hidden while "Hide chargers for brands I don't own" is on. Tesla Superchargers that list a CCS2 plug stay, tagged "Tesla app".

Route mode: tap "Along a route", keep Sydney NSW → Brisbane QLD or type your own, pick a corridor (1–20 km) and tap Plan route. Chargers and fuel stations within the corridor are listed in driving order, grouped every 100 km, with km from the start and km off the route. The trip card is a battery-aware plan. It tracks the battery along the route (EV and petrol use rise with road speed from OSRM), shows where it runs flat, and picks stops by what each one saves on the rest of the trip after charge cost and detour. It compares hybrid-only cost with the plan, lets you cap minutes per stop and set a minimum saving, and opens the whole route with stops in Google Maps. Routes come from the public OSRM server. Charger search uses Open Charge Map's polyline search, so the whole corridor is one request.

Live fuel prices (QLD and NSW): a GitHub Action (`.github/workflows/pages.yml`) is scheduled every 30 minutes (GitHub often runs it only every few hours) and publishes `data/fuel-qld.json` and `data/fuel-nsw.json` alongside the site. The QLD file comes from the Queensland Fuel Price Reporting API using the `QLD_FUEL_TOKEN` secret. The NSW file comes from the NSW FuelCheck API (v2) using the `NSW_FUEL_KEY` and `NSW_FUEL_SECRET` secrets. Keys never reach the browser. The app merges live stations with OpenStreetMap ones, shows each live price with its age, and fills the fuel strip from the median, cheapest or nearest live price (within 5 km, or along the route in route mode). Typing a price yourself turns auto-fill off. Either feed can be missing; the site deploys without it.

The free NSW plan allows 2,500 calls a month and each refresh costs two (token and prices). The script reuses the published NSW file while it is under 55 minutes old, so NSW refreshes at most about hourly (up to about 1,500 calls a month). If the NSW API fails, the previous file is republished.

QLD setup: register as a data consumer at fuelpricesqld.com.au and add the token under Settings → Secrets and variables → Actions as `QLD_FUEL_TOKEN`.

NSW setup: sign up at api.nsw.gov.au, subscribe the app to the Fuel API product, and add its API key and secret as `NSW_FUEL_KEY` and `NSW_FUEL_SECRET`.

For both, set Settings → Pages → Source to "GitHub Actions".

Prices come from four places, in this order: your own entry for that site or the shared price file (whichever was checked last), official network rates, the price listed on Open Charge Map, then an estimate from the network's usual rate. A "Free" listing is only shown as $0 if it was verified in the last 12 months, is public with no account or payment needed, and isn't on a paid network. Otherwise the app uses the network estimate, or shows the price as unknown, and says the free claim isn't confirmed. Paid listings over 18 months old give way to the network estimate. The rules are in `js/pricing.js`.

Shared charger prices live in `data/charger-prices.json`, one line per charger and plug type, in cents. To add some, save prices with "Update price", then go to Settings → Shared prices, copy the updated file, paste it over the one on GitHub and commit. The deploy checks the file first (`scripts/check-prices.mjs`) and stops if an entry is wrong, so the last good site stays up. Shared prices over 6 months old are marked. Each row says which one it used. Check the operator's app before plugging in, and tap "Update price" to save what it shows.

## How costs are worked out

- Power your car actually gets = min(charger rating, car limit). The RAV4 PHEV takes 11 kW on AC and averages about 30 kW on DC.
- Session cost = kWh × c/kWh + minutes × c/min + session fee + idle fee if you stay past the grace period.
- Break-even c/kWh = fuel $/L × hybrid L/100km × charging efficiency ÷ EV kWh/100km.

## Run locally

```
python3 -m http.server 8000
```

Then open http://localhost:8000.

## Tests

```
npm test            # cost engine unit tests
node test/e2e.mjs   # browser test with mocked charger data (needs Playwright)
```

## Data and credits

Charger data © Open Charge Map contributors. Map tiles and geocoding © OpenStreetMap contributors. The network tariff table in `js/data.js` lists its sources and check dates.
