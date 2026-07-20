# Range Finder — nearest fuel / EV charging stop

A small dashboard on top of the Google Places data this project already
collects (`main.py` → `data/petrol_pumps.json` / `data/ev_stations.json`).

Enter your **vehicle type**, **mileage**, and **remaining fuel/charge**, and
it works out your remaining range, finds the nearest matching station, and
draws a real driving route to it (via the Google Directions API, called
server-side so your key never reaches the browser). If Directions is ever
unavailable, it falls back to a straight-line estimate and a "open in Google
Maps" link so you're never stuck.

## Setup

```bash
python -m venv venv
source venv/bin/activate        # venv\Scripts\activate on Windows
pip install -r requirements.txt
cp .env.example .env            # then paste in your GOOGLE_MAPS_API_KEY
```

Your Google Cloud project needs both **Places API** (already used by
`main.py`) and **Directions API** enabled for the same key.

If `data/petrol_pumps.json` / `data/ev_stations.json` are empty or stale for
your area, run `python main.py` first to (re)collect them — see the original
project's config in `src/config.py` for the search center/radius.

## Run

```bash
python app.py
```

Open **http://127.0.0.1:5000**.

## How it works

- `GET /api/stations?type=ev|fuel` — raw station list, useful for debugging.
- `POST /api/nearest` — body `{vehicle_type, mileage, capacity, latitude, longitude}`.
  - `mileage` is km/litre for Petrol/Diesel, km/kWh for EV.
  - `capacity` is litres remaining, or kWh remaining.
  - Range = `mileage * capacity`. Stations are ranked by straight-line
    distance first (fast, no API calls), then the single nearest one gets a
    real driving route from Google Directions.
  - Response includes the nearest station, four runner-up alternates, the
    decoded route polyline, an ETA, a reachability flag, and a
    ready-to-click Google Maps directions link.
- The frontend (`templates/index.html`, `static/`) renders this on a Leaflet
  map (OpenStreetMap tiles — no extra API key needed just to *display* the
  map) and shows a fuel/charge range gauge that updates live as you type.

## Notes / assumptions

- "Realistic" mileage defaults: Petrol 16 km/l, Diesel 20 km/l, EV 6 km/kWh —
  adjust freely, they're just starting points in the form.
- Station data currently on disk is scoped to Ranchi's main city area (per
  the original project's default search center). Re-run `main.py` with a
  different `SEARCH_LAT`/`SEARCH_LNG` in `.env` to target another city.
