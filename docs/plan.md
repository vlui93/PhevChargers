# ChargeWise AU: build plan

Working name. A web app that ranks public chargers by what a session will cost your car, rather than by what the charger is rated for.

Status: phase 1 is live. Phase 2 so far adds fuel stations on the map and in a Fuel tab (OpenStreetMap locations, board prices you enter), plus a filter for chargers tied to car brands you don't own, route corridor mode (Sydney → Brisbane by default) with a battery-aware PHEV trip plan and Google Maps hand-off, and live QLD fuel prices through a scheduled GitHub Action. NSW FuelCheck is not connected yet. Live fuel prices still need the QLD and NSW API registrations.

## 1. What the research found

### Your car sets the limits

These are the 2026 RAV4 PHEV figures from Toyota Australia and launch reviews ([WhichCar](https://www.whichcar.com.au/reviews/toyota-rav4-phev-review-fashionably-late-plug-in-hybrid-party), [CarExpert](https://www.carexpert.com.au/car-news/2026-toyota-rav4-phev-confirmed-for-australia), [Toyota AU](https://www.toyota.com.au/discover/news/all-new-toyota-rav4-range-arriving-in-australian-showrooms-in-2026)):

| Item | Value | What it means for the app |
|---|---|---|
| Battery | 22.7 kWh gross (I assume about 20 kWh usable) | A full charge is small, so per-session and idle fees weigh heavily |
| DC peak | 50 kW, CCS2 | A 350 kW charger is no faster for you than a 50 kW one |
| DC 10 to 80% | about 30 min | That works out to roughly 28 to 32 kW **average**, not 50 |
| AC | 11 kW onboard (3-phase) | A 22 kW AC post delivers 11 kW. A single-phase 7 kW post delivers 7 kW |
| EV range | about 112 to 121 km WLTP | |
| Toyota guidance | Keep DC fast charging to a minimum | Battery-friendly mode should be an option |

You have a Type 2 inlet for AC and CCS2 for DC. The plug filter defaults to those two and hides everything else (CHAdeMO, Tesla-only sites, GB/T).

### Why the existing apps fall short

| App | Good at | Gap you hit |
|---|---|---|
| PlugShare | Most complete AU map, check-ins, photos | Prices are free text. No sorting by c/kWh. No sense of your car's limits |
| Chargefox, Evie, Tesla, BP Pulse, Ampol, NRMA apps | Accurate price and live status for their own network | One network each, so you can't compare across them |
| ABRP | Route planning with a real charging curve model | Cost estimates are mostly Europe-focused. Weak at "cheapest near me" |
| Chargeprice (EU) | Closest to what you want: price per session, by car and card | Not available in Australia |
| Zapmap (UK) | Price filter | Paywalled, UK only |
| Google Maps | Live availability for some networks | No pricing, weak filters |

Nobody in Australia does a cross-network price comparison that takes the car into account. Chargeprice proves the idea works in Europe.

### Prices are all over the place

These are rough 2026 ranges from blogs and guides, so treat them as indicative only ([evibe](https://evibe.au/guide-ev-charging-cost-australia), [Gridly](https://www.gridly.com.au/blog/ev-charging-networks-australia/), [pumpswap](https://pumpswap.com.au/guides/ev-charging-costs-explained), [QLD Gov](https://www.qld.gov.au/transport/projects/electricvehicles/electric-vehicle-snapshot/electric-vehicle-snapshot-june-2025)):

| Network | Indicative price |
|---|---|
| Typical DC | 50 to 80c/kWh |
| Tesla (non-Tesla car) | 37 to 74c, or 27 to 46c with a $9.99/month membership |
| Evie | 40 to 88c, mostly 60 to 77c |
| Chargefox | about 59c at peak. A $12.99/month subscription takes about 15% off |
| QESH (Yurika, through Chargefox) | 55c on 50 and 75 kW chargers, 30c on 22 kW AC (2024 figure) |
| JOLT | 7 kWh free per day |

Some operators charge by the minute or add a session fee or idle fee. A car that only pulls 30 kW pays more per kWh on a per-minute tariff than a car pulling 150 kW. This is the core thing the other apps miss.

### Where the data comes from

| Need | Source | Cost | Quality |
|---|---|---|---|
| Locations, plugs, kW, operator | Open Charge Map API | Free key, attribution required | Good coverage, community-maintained, some stale entries |
| Price | No open AU source exists. OCM has a free-text `UsageCost` field | Free | Patchy. Needs a curated tariff table (see 3.2) |
| Live availability | Nothing free and national. Candidates: Google Places API (New) `evChargeOptions`, HERE EV Charge Points v3, operator OCPI deals | Paid or partnership | Phase 2 |

There's no national charger dataset or data standard in Australia ([ev-charge-map-au](https://github.com/halans/ev-charge-map-au)), so OCM plus a curated price layer is the realistic phase 1 approach.

## 2. Break-even against petrol, by fuel grade (PHEV only)

A PHEV always has the option of not charging. So the real question at every charger is whether charging here costs less than burning the petrol you'd otherwise use. No charging app shows this.

### 2.1 Formula

```
petrol cost per 100 km   = fuel $/L × hybrid L/100km
break-even c/kWh         = petrol cost per 100 km × charging efficiency ÷ EV kWh/100km
```

Charging efficiency matters because you pay for energy at the charger, while the car's EV consumption figure counts energy taken out of the battery. Some energy is lost on the way in. I assume 0.88 for AC and 0.93 for DC, both editable. Without this correction, the break-even comes out 7 to 12% too generous.

### 2.2 Grades

The app holds a price for each of four grades: **E10, 91 (ULP), 95 (PULP) and 98 (PULP)**. It shows the break-even for all four and highlights the grade you actually use. Your preferred grade is a setting, and it defaults to 95 because that's what your RAV4 uses. You type in the pump price for each grade in the fuel strip at the top. Every break-even figure, badge and ranking recalculates as you type.

### 2.3 Worked example

Illustrative fuel prices, 4.8 L/100km in hybrid mode (NRMA's real-world test with a flat battery) and 18 kWh/100km on EV (my assumption):

| Grade | $/L | Petrol $/100 km | Break-even, AC | Break-even, DC |
|---|---|---|---|---|
| 91 | 1.85 | 8.88 | 43c | 46c |
| 95 | 2.00 | 9.60 | 47c | 50c |
| 98 | 2.10 | 10.08 | 49c | 52c |

On 95, any charger above about 47c (AC) or 50c (DC) costs you more than driving on petrol. Most DC fast charging in Australia is above that line. Cheap AC, free chargers and the Tesla membership rates are below it.

### 2.4 How it appears in the app

- **Header strip:** "Break-even today: 95 · 47c AC / 50c DC" next to the session plan. Tap to switch grade or see all four.
- **On each charger:** the gap to petrol in c/kWh and in dollars for the session, for example "Saves $2.10 vs 91" or "Costs $1.40 more than 91". It sits in green or red beside the price.
- **Filter:** "Only cheaper than [grade]".
- **Sort:** "Biggest saving vs petrol". This is the default for PHEV profiles, because it combines price with how much energy you actually take on.
- **Explainer:** one line in the detail sheet showing the maths with your numbers, so you can trust it.

### 2.5 Where fuel prices come from

| Phase | Source | Notes |
|---|---|---|
| 1 | You type in the prices for the four grades. The app remembers them, with the date | Works on day one and needs no keys. A "stale" nudge appears after 7 days |
| 1b | QLD Fuel Price Reporting real-time API (register at fuelpricesqld.com.au) and NSW FuelCheck API (api.nsw.gov.au) | Mandatory reporting, so coverage is near-complete. Needs a developer registration and token for each state. The token has to stay secret, so a small serverless proxy (such as a free Cloudflare Worker) sits between the app and these APIs |
| 1b | Auto-fill uses the cheapest, median or nearest price within X km, your choice | The default is the median within 5 km, because you won't drive across town to save 4c/L |

Sources: [QLD Treasury fuel price data](https://www.treasury.qld.gov.au/research-and-publications/fuel-price-data/), [NSW FuelCheck API](https://api.nsw.gov.au/Product/Index/22), [QLD monthly open data](https://www.data.qld.gov.au/dataset/fuel-price-reporting-2025).

Registration turnaround for both state APIs is unknown, which is why manual entry is the phase 1 path. Auto-fill gets added once the keys arrive, and the app works without it.

## 3. How it works

### 3.1 Vehicle profile (set once, editable)

```
inlets: [Type2, CCS2]
ac_max_kw: 11        ac_phases: 3
dc_max_kw: 50        dc_avg_kw_10_80: 30     (curve approximation)
usable_kwh: 20
ev_kwh_per_100km: 18     petrol_l_per_100km: 4.8
charge_eff_ac: 0.88      charge_eff_dc: 0.93
fuel_grade: 95           fuel_prices: {E10, 91, 95, 98} with date set
```

The profile ships with a preset for your car and a generic "custom" option, so the same engine works for any EV.

### 3.2 Price layer

This is the part that makes or breaks the app, so it gets three tiers, each with a confidence label:

1. **Verified tariff table** (`tariffs.json`). Holds per-operator, and where needed per-site, rates: c/kWh, c/min, session fee, idle fee and grace period, time-of-day bands, and membership variants. Each entry records its source URL and the date it was checked. I seed it for every operator in Greater Brisbane plus the Pacific Motorway corridor, and verify against each operator's public price page.
2. **Parsed OCM `UsageCost`.** A parser pulls numbers out of free text such as "$0.55/kWh" or "60c per kWh + $1 connection". It gets a lower-confidence label.
3. **Your own input.** When you see the price in the operator's app, you tap "Update price" and the app stores it on your device. That entry wins over the other two and shows as "you verified".

Prices older than 90 days show a "stale" tag. Unknown prices still appear, sorted last, so nothing gets hidden.

### 3.3 Cost engine (pure functions, unit-tested)

For each connector that fits your car:

```
delivered_kw  = min(charger_kw, car limit for AC or DC) × taper factor
minutes       = kWh needed ÷ delivered_kw × 60
session_cost  = kWh × c/kWh + minutes × c/min + session fee
                + expected idle fee (if your planned stay exceeds the grace period)
effective_c_per_kwh = session_cost ÷ kWh
```

A 350 kW Evie charger and a 50 kW QESH charger both come out at about 30 kW delivered for your car. They then compete on price alone. A faster charger still wins if it's cheaper, and that covers your requirement.

"kWh needed" comes from the session plan at the top of the screen: current battery % and target % (default 20 to 80), or "staying for N hours" for destination charging such as a hotel or shopping centre.

### 3.4 Screens

**Search bar:** "Near me" (GPS), or type a suburb or address. Radius slider from 2 to 50 km.

**Results list (main view):** one row per site, sorted by effective c/kWh. Each row shows:
- effective c/kWh for your session, total $ for the session, time to target
- AC/DC tag and delivered kW for your car (for example "DC 350 kW → 50 kW for you")
- distance, operator, number of compatible plugs
- badges: cheaper than petrol, free, idle fee, stale price, single plug (queue risk)

A toggle switches to a side-by-side view, with an AC column and a DC column, each sorted by cost. That's your requirement 3.

**Map:** the same results as pins, coloured from cheap (green) to dear (red). A pin opens the row's detail.

**Detail sheet:** full tariff breakdown, the cost maths written out, buttons to navigate (Google or Apple Maps), to open the operator's app, and to update the price.

**Filters:**
- Plug: auto-set from the car (Type 2 and CCS2), changeable
- Current: AC, DC, or both
- Speed band: AC ≤22 kW, DC up to 50 kW, fast 50 to 149 kW, ultra 150 kW+
- Max effective c/kWh, and "only cheaper than [fuel grade]"
- Operator, and memberships you hold (Tesla, Chargefox). These change the prices used
- Hide: unknown price, stale price, chargers reported broken
- Battery-friendly mode: prefer AC, and only show DC when no AC option is within X km

**Sort options:** biggest saving vs petrol (default for PHEVs), effective c/kWh (default for full EVs), total session $, time to target, distance, and a "value" score that combines cost with your time at a $/hour you set.

### 3.5 Extra metrics other apps don't show

- Cost to add 100 km of range at this charger
- Saving or loss against petrol for the session
- How per-minute pricing works out for your car specifically
- Idle fee warning based on your planned stay
- Price confidence and freshness on every number
- Single-plug sites flagged as a queue risk
- Time-of-day pricing: the price now and the next cheaper window

## 4. Technical design

- **Stack:** a static single-page app in TypeScript with Vite and Leaflet, using OpenStreetMap tiles. No backend in phase 1, which keeps hosting free and cuts down what can break.
- **Data flow:** the browser calls the OCM API by bounding box, caches the results in IndexedDB for 24 hours, joins them with `tariffs.json` and your price overrides, then runs the cost engine.
- **Modules:**
  - `vehicle/`: profiles and presets
  - `data/ocm.ts`: fetch, map connector type IDs to plug names, cache
  - `data/tariffs.json`: verified prices
  - `data/usageCostParser.ts`: free-text price parser
  - `engine/cost.ts`: session maths
  - `engine/rank.ts`: filters and sorts
  - `ui/`: list, side-by-side, map, detail, filters, settings
- **Hosting:** a static site on GitHub Pages. The Claude artifact sandbox blocks outside data calls, device location and map tiles, so it was ruled out.
- **Works on mobile:** phone-first layout and an installable PWA, so it opens like an app in the car.

## 5. Build order and test gates

| Step | Work | Done when |
|---|---|---|
| 0 | Check that the hosting sandbox can reach OCM and the map tiles. You get a free OCM API key | A test page loads 10 Brisbane chargers |
| 1 | Cost engine, fuel break-even and vehicle profile, with unit tests | Tests pass for per-kWh, per-minute, session fee, idle fee, car-limit and break-even-by-grade cases |
| 2 | OCM fetch, plug mapping, cache | A Brisbane CBD search returns only Type 2 and CCS2 sites |
| 3 | Tariff table for Brisbane and the Pacific Motorway, plus the UsageCost parser | Every operator in a 30 km radius of the CBD has a verified or parsed price |
| 4 | List, side-by-side view, filters, sort | The test scenarios below pass |
| 5 | Map, detail sheet, price override, PWA | Works on a phone over 4G |
| 6 | Real-world check | I compare 5 sites against each operator's own app price and fix any gaps |

Test scenarios for step 4:
1. A 350 kW charger at 45c should rank above a 50 kW charger at 55c. The time shown should be the same for both.
2. A per-minute DC tariff should show a higher effective c/kWh for the RAV4 than its headline rate suggests.
3. A 22 kW AC charger should show 11 kW delivered.
4. With 91 at $1.85, a 50c DC charger shows as dearer than petrol, and a 40c AC charger shows as cheaper.
5. Switching the grade from 95 to 98, or editing a fuel price, moves the break-even line and re-sorts the list straight away.

Steps 0 to 5 fit in one build session. That leaves time to use it before you drive.

## 6. Phase 2

- **Live availability.** First test the Google Places API (New) EV charge fields for Brisbane coverage. They come with a monthly free credit and need your own Google Cloud key. If coverage is poor, look at HERE, or at OCPI feeds through operator partnerships.
- **Fuel stations on the same map.** Pins for nearby petrol stations, located from OpenStreetMap and priced from the QLD and NSW fuel APIs. Tap a pin to navigate. This lets you compare the nearest charger with the nearest bowser in one view.
- **Route corridor mode.** Cheapest stops along Sydney to Brisbane, within X km of the highway.
- **Shared price reports.** A small backend so price updates from different users feed each other.
- **More vehicle presets.**

## 7. Open choices

- **Hosting:** GitHub Pages. A Claude artifact can't host this app, because its sandbox blocks outside data calls, device location and map tiles.
- **OCM API key:** free sign-up at openchargemap.org. You'll need to do this, since I don't create accounts for you.
- **Assumptions to check in Settings:** usable battery 20 kWh, 18 kWh/100km on EV, 4.8 L/100km in hybrid mode, 95 as your grade. Change these if your car's trip computer or manual says otherwise.
- **Live fuel prices (optional):** register as a data consumer at fuelpricesqld.com.au, and on api.nsw.gov.au for FuelCheck, if you want auto-fill. You can skip this. Manual entry covers the trip.
