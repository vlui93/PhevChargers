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

Live QLD fuel prices: a GitHub Action (`.github/workflows/pages.yml`) runs every 30 minutes, calls the Queensland Fuel Price Reporting API with the `QLD_FUEL_TOKEN` repo secret, and publishes `data/fuel-qld.json` alongside the site. The token never reaches the browser. The app merges those stations with OpenStreetMap ones, shows each live price with its age, and fills the fuel strip from the median, cheapest or nearest live price (within 5 km, or along the route in route mode). Typing a price yourself turns auto-fill off. Without the secret, the site deploys as before with no live prices.

Setup: register as a data consumer at fuelpricesqld.com.au, add the token under Settings → Secrets and variables → Actions as `QLD_FUEL_TOKEN`, and set Settings → Pages → Source to "GitHub Actions".

Prices come from four places, in this order: your own entry for that site, official network rates, the price listed on Open Charge Map, then indicative network rates. Each row says which one it used. Check the operator's app before plugging in, and tap "Update price" to save what it shows.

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
