# ChargeWise

Finds public EV chargers near you and ranks them by what a session costs your car, not by what the charger is rated for. For plug-in hybrids it also shows whether charging beats burning petrol, for E10, 91, 95 or 98 at the prices you type in.

## Use it

1. Get a free Open Charge Map API key at openchargemap.org (My Profile → My Apps → Register an application).
2. Open the app, tap Settings, paste the key.
3. Type today's pump prices and tap your grade (95 by default).
4. Search a suburb or tap Near me.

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
