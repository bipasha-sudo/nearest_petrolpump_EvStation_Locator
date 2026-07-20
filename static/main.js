const body = document.body;
const mileageUnit = document.getElementById('mileage-unit');
const capacityUnit = document.getElementById('capacity-unit');
const mileageInput = document.getElementById('mileage');
const capacityInput = document.getElementById('capacity');
const railFill = document.getElementById('rail-fill');
const gaugeFill = document.getElementById('gauge-fill');
const gaugeValue = document.getElementById('gauge-value');

const RAIL_REFERENCE_KM = 300; // rail/gauge fill is expressed against this scale

const UNIT_PRESETS = {
  Petrol: { mileageUnit: 'km / litre', capacityUnit: 'fuel, litres', mileage: 16, capacity: 5 },
  Diesel: { mileageUnit: 'km / litre', capacityUnit: 'fuel, litres', mileage: 20, capacity: 5 },
  EV:     { mileageUnit: 'km / kWh',   capacityUnit: 'charge, kWh',  mileage: 6,  capacity: 8 },
};

function currentVehicle() {
  return document.querySelector('input[name="vehicle_type"]:checked').value;
}

function applyPreset(keepValues) {
  const v = currentVehicle();
  body.dataset.vehicle = v;
  const preset = UNIT_PRESETS[v];
  mileageUnit.textContent = preset.mileageUnit;
  capacityUnit.textContent = preset.capacityUnit;
  if (!keepValues) {
    mileageInput.value = preset.mileage;
    capacityInput.value = preset.capacity;
  }
  updateGauge();
}

function updateGauge() {
  const range = Math.max(0, (parseFloat(mileageInput.value) || 0) * (parseFloat(capacityInput.value) || 0));
  const pct = Math.min(100, (range / RAIL_REFERENCE_KM) * 100);
  gaugeFill.style.width = pct + '%';
  railFill.style.width = pct + '%';
  gaugeValue.textContent = `${range.toFixed(0)} km`;
  return range;
}

document.getElementById('vehicle-toggle').addEventListener('change', () => applyPreset(false));
mileageInput.addEventListener('input', updateGauge);
capacityInput.addEventListener('input', updateGauge);
applyPreset(false);

document.getElementById('locate-btn').addEventListener('click', () => {
  if (!navigator.geolocation) {
    alert('Geolocation is not supported by this browser.');
    return;
  }
  navigator.geolocation.getCurrentPosition(
    pos => {
      document.getElementById('latitude').value = pos.coords.latitude.toFixed(6);
      document.getElementById('longitude').value = pos.coords.longitude.toFixed(6);
    },
    err => alert('Could not get your location: ' + err.message)
  );
});

// --- Map ---
const map = L.map('map', { zoomControl: true }).setView([23.3441, 85.3096], 12);
L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
  attribution: '&copy; OpenStreetMap contributors',
  maxZoom: 19,
}).addTo(map);

function accentColor() {
  return getComputedStyle(body).getPropertyValue('--accent').trim();
}

function makePin(emoji, extraClass) {
  return L.divIcon({ className: `pin ${extraClass || ''}`, html: emoji, iconSize: [26, 26] });
}
const originIcon = makePin('📍');
const altIcon = L.divIcon({ className: 'pin pin-alt', iconSize: [12, 12] });

let layers = [];
function clearMap() {
  layers.forEach(l => map.removeLayer(l));
  layers = [];
}

document.getElementById('finder-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const errorEl = document.getElementById('form-error');
  errorEl.textContent = '';

  const payload = {
    vehicle_type: currentVehicle(),
    mileage: parseFloat(mileageInput.value),
    capacity: parseFloat(capacityInput.value),
    latitude: parseFloat(document.getElementById('latitude').value),
    longitude: parseFloat(document.getElementById('longitude').value),
  };

  const findBtn = document.getElementById('find-btn');
  findBtn.disabled = true;
  findBtn.textContent = 'Searching…';

  try {
    const res = await fetch('/api/nearest', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Request failed');
    renderResult(data);
  } catch (err) {
    errorEl.textContent = err.message;
  } finally {
    findBtn.disabled = false;
    findBtn.textContent = 'Find nearest stop';
  }
});

function renderResult(data) {
  clearMap();
  const { nearest_station, alternates, directions, reachable, origin, station_kind, google_maps_link } = data;
  const stationIcon = makePin(station_kind === 'ev' ? '⚡' : '⛽');

  document.getElementById('result-panel').hidden = false;
  document.getElementById('result-kicker').textContent =
    station_kind === 'ev' ? 'Nearest EV charging station' : 'Nearest petrol/diesel pump';
  document.getElementById('result-title').textContent = nearest_station.name || 'Unnamed station';
  document.getElementById('result-address').textContent = nearest_station.address || '';

  const reachEl = document.getElementById('result-reachability');
  reachEl.innerHTML = reachable
    ? '<span class="ok">✅ Within your current range</span>'
    : '<span class="warn">⚠️ Beyond your estimated range — plan a top-up along the way</span>';

  document.getElementById('stat-distance').textContent = directions
    ? directions.distance_text
    : `${nearest_station.straight_line_km} km (straight-line)`;
  document.getElementById('stat-duration').textContent = directions ? directions.duration_text : '—';
  document.getElementById('stat-rating').textContent = nearest_station.rating
    ? `${nearest_station.rating} ★ (${nearest_station.user_ratings_total || 0})`
    : 'N/A';

  document.getElementById('gmaps-link').href = google_maps_link;

  const altList = document.getElementById('alternates-list');
  altList.innerHTML = '';
  alternates.forEach(alt => {
    const li = document.createElement('li');
    li.innerHTML = `<span>${alt.name}</span><span>${alt.straight_line_km} km</span>`;
    altList.appendChild(li);
    const m = L.marker([alt.latitude, alt.longitude], { icon: altIcon }).addTo(map).bindTooltip(alt.name);
    layers.push(m);
  });

  const originMarker = L.marker([origin.latitude, origin.longitude], { icon: originIcon })
    .addTo(map).bindPopup('You are here');
  const stationMarker = L.marker([nearest_station.latitude, nearest_station.longitude], { icon: stationIcon })
    .addTo(map).bindPopup(nearest_station.name);
  layers.push(originMarker, stationMarker);

  const bounds = [[origin.latitude, origin.longitude], [nearest_station.latitude, nearest_station.longitude]];
  const routeColor = accentColor() || '#f5a623';

  let route;
  if (directions && directions.polyline.length) {
    route = L.polyline(directions.polyline, { color: routeColor, weight: 5 }).addTo(map);
  } else {
    route = L.polyline(bounds, { color: routeColor, weight: 4, dashArray: '8 8' }).addTo(map);
  }
  layers.push(route);
  map.fitBounds(route.getBounds(), { padding: [40, 40] });
}
