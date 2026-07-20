"""
app.py
======
Flask backend for the "Nearest Fuel / Charging Station" dashboard.

Reuses the data this project already collected via the Google Places API
(src/google_places.py -> data/petrol_pumps.json, data/ev_stations.json) and
adds a routing layer on top:

    GET  /                -> the dashboard page
    GET  /api/stations     -> raw station list, for debugging/inspection
    POST /api/nearest      -> given the driver's location + vehicle info,
                               finds the nearest matching station and asks
                               the Google Directions API for a real driving
                               route (falls back to a straight-line estimate
                               if Directions is unavailable/unreachable).

Run with:  python app.py   (make sure .env has a valid GOOGLE_MAPS_API_KEY
                             with "Directions API" enabled, in addition to
                             "Places API" which main.py already needed)
"""

import json
import logging
import re
from math import atan2, cos, radians, sin, sqrt

import requests
from flask import Flask, jsonify, render_template, request

from src import config

logging.basicConfig(level=logging.INFO, format="%(asctime)s [%(levelname)s] %(message)s")
logger = logging.getLogger(__name__)

app = Flask(__name__)

DIRECTIONS_URL = "https://maps.googleapis.com/maps/api/directions/json"

STATION_FILES = {
    "ev": config.DATA_DIR / "ev_stations.json",
    "fuel": config.DATA_DIR / "petrol_pumps.json",
}


def load_stations(kind: str):
    path = STATION_FILES[kind]
    if not path.exists():
        return []
    with open(path, "r", encoding="utf-8") as f:
        records = json.load(f)
    return [r for r in records if r.get("latitude") is not None and r.get("longitude") is not None]


def haversine_km(lat1, lng1, lat2, lng2):
    R = 6371.0
    dlat, dlng = radians(lat2 - lat1), radians(lng2 - lng1)
    a = sin(dlat / 2) ** 2 + cos(radians(lat1)) * cos(radians(lat2)) * sin(dlng / 2) ** 2
    return R * 2 * atan2(sqrt(a), sqrt(1 - a))


def kind_for_vehicle(vehicle_type: str) -> str:
    return "ev" if vehicle_type.strip().lower() == "ev" else "fuel"


def strip_html(text: str) -> str:
    return re.sub("<[^<]+?>", " ", text).replace("  ", " ").strip()


def decode_polyline(encoded: str):
    """Standard Google encoded-polyline decoder (no extra dependency needed)."""
    points, index, lat, lng = [], 0, 0, 0
    while index < len(encoded):
        for is_lat in (True, False):
            shift = result = 0
            while True:
                b = ord(encoded[index]) - 63
                index += 1
                result |= (b & 0x1F) << shift
                shift += 5
                if b < 0x20:
                    break
            delta = ~(result >> 1) if result & 1 else (result >> 1)
            if is_lat:
                lat += delta
            else:
                lng += delta
        points.append([lat / 1e5, lng / 1e5])
    return points


def fetch_directions(origin, destination):
    """Calls Google Directions API server-side (keeps the key off the client).
    Returns a dict, or None on any failure so the caller can fall back."""
    try:
        resp = requests.get(
            DIRECTIONS_URL,
            params={
                "origin": f"{origin[0]},{origin[1]}",
                "destination": f"{destination[0]},{destination[1]}",
                "mode": "driving",
                "key": config.GOOGLE_MAPS_API_KEY,
            },
            timeout=10,
        )
        payload = resp.json()
    except requests.RequestException as exc:
        logger.warning("Directions API request failed: %s", exc)
        return None

    if payload.get("status") != "OK" or not payload.get("routes"):
        logger.warning("Directions API returned status=%s", payload.get("status"))
        return None

    route = payload["routes"][0]
    leg = route["legs"][0]

    return {
        "distance_text": leg["distance"]["text"],
        "distance_meters": leg["distance"]["value"],
        "duration_text": leg["duration"]["text"],
        "duration_seconds": leg["duration"]["value"],
        "polyline": decode_polyline(route["overview_polyline"]["points"]),
        "steps": [
            {"instruction": strip_html(s["html_instructions"]), "distance_text": s["distance"]["text"]}
            for s in leg.get("steps", [])
        ],
    }


@app.route("/")
def index():
    return render_template("index.html")


@app.route("/api/stations")
def api_stations():
    kind = request.args.get("type", "fuel")
    if kind not in STATION_FILES:
        return jsonify({"error": "type must be 'ev' or 'fuel'"}), 400
    return jsonify(load_stations(kind))


@app.route("/api/nearest", methods=["POST"])
def api_nearest():
    body = request.get_json(force=True, silent=True) or {}

    try:
        origin_lat = float(body["latitude"])
        origin_lng = float(body["longitude"])
        vehicle_type = str(body["vehicle_type"])
        mileage = float(body["mileage"])    # km per litre (Petrol/Diesel) or km per kWh (EV)
        capacity = float(body["capacity"])  # litres remaining, or kWh remaining
    except (KeyError, TypeError, ValueError):
        return jsonify({
            "error": "Missing/invalid fields. Required: latitude, longitude, vehicle_type, mileage, capacity"
        }), 400

    if mileage <= 0 or capacity < 0:
        return jsonify({"error": "mileage must be > 0 and capacity must be >= 0"}), 400

    kind = kind_for_vehicle(vehicle_type)
    stations = load_stations(kind)
    if not stations:
        return jsonify({
            "error": f"No station data available for '{kind}'. Run main.py first to collect it."
        }), 404

    range_km = round(mileage * capacity, 1)

    ranked = sorted(stations, key=lambda s: haversine_km(origin_lat, origin_lng, s["latitude"], s["longitude"]))
    for s in ranked[:6]:
        s["straight_line_km"] = round(haversine_km(origin_lat, origin_lng, s["latitude"], s["longitude"]), 2)

    nearest, alternates = ranked[0], ranked[1:6]

    directions = fetch_directions((origin_lat, origin_lng), (nearest["latitude"], nearest["longitude"]))

    if directions:
        reachable = (directions["distance_meters"] / 1000.0) <= range_km
    else:
        reachable = nearest["straight_line_km"] <= range_km

    gmaps_link = (
        "https://www.google.com/maps/dir/?api=1"
        f"&origin={origin_lat},{origin_lng}"
        f"&destination={nearest['latitude']},{nearest['longitude']}"
        "&travelmode=driving"
    )

    return jsonify({
        "vehicle_type": vehicle_type,
        "station_kind": kind,
        "range_km": range_km,
        "origin": {"latitude": origin_lat, "longitude": origin_lng},
        "nearest_station": nearest,
        "alternates": alternates,
        "directions": directions,
        "reachable": reachable,
        "google_maps_link": gmaps_link,
    })


if __name__ == "__main__":
    app.run(debug=True, port=5000)
