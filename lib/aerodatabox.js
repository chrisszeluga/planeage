const config = require('./config');

const HOST = 'aerodatabox.p.rapidapi.com';
const MONTH_SECONDS = 30 * 24 * 60 * 60;
// Share of the monthly quota that basic flight lookups are expected to need.
const BASIC_LOOKUP_SHARE = 0.75;
const CACHE_MS = 12 * 60 * 60 * 1000;
const CACHE_ENTRIES = 1000;

let quotaIsLow = false;

// Extra calls stop when the remaining quota is only enough for basic lookups
// until it resets. They resume as the reset gets closer.
function trackQuota(headers) {
  const limit = Number(headers.get('x-ratelimit-requests-limit'));
  const remaining = Number(headers.get('x-ratelimit-requests-remaining'));
  const secondsLeft = Number(headers.get('x-ratelimit-requests-reset'));
  if (!limit) return;
  const monthLeft = Math.min(1, secondsLeft / MONTH_SECONDS);
  quotaIsLow = remaining / limit < BASIC_LOOKUP_SHARE * monthLeft;
}

// Resolves to parsed JSON, or null when AeroDataBox has no match. Throws on failure.
async function get(path) {
  const response = await fetch(`https://${HOST}${path}`, {
    signal: AbortSignal.timeout(config.rapidApiTimeoutMs),
    headers: {
      'X-RapidAPI-Key': config.rapidApiKey,
      'X-RapidAPI-Host': HOST,
      Accept: 'application/json',
    },
  });
  trackQuota(response.headers);
  if (response.status === 204 || response.status === 404) return null;
  if (!response.ok) throw new Error(`AeroDataBox returned HTTP ${response.status}`);
  return response.json();
}

const cache = new Map();

async function getOptional(path) {
  const cached = cache.get(path);
  if (cached && Date.now() - cached.savedAt < CACHE_MS) return cached.data;
  if (quotaIsLow) return null;
  try {
    const data = await get(path);
    if (cache.size >= CACHE_ENTRIES) cache.delete(cache.keys().next().value);
    cache.set(path, { data, savedAt: Date.now() });
    return data;
  } catch (err) {
    if (config.debug) console.warn('Optional AeroDataBox call failed:', err.message);
    return null;
  }
}

function shiftDate(date, days) {
  const shifted = new Date(`${date}T00:00:00Z`);
  shifted.setUTCDate(shifted.getUTCDate() + days);
  return shifted.toISOString().slice(0, 10);
}

// dateLocalRole=Departure matters: by default the API also returns flights that
// arrive on the date, which for overnight flights is the previous day's aircraft.
async function getFlights(flightNumber, date) {
  const number = encodeURIComponent(flightNumber);
  return (await get(`/flights/number/${number}/${date}?dateLocalRole=Departure`)) || [];
}

async function getRecentFlights(flightNumber, today = new Date().toISOString().slice(0, 10)) {
  const number = encodeURIComponent(flightNumber);
  const range = `${shiftDate(today, -8)}/${shiftDate(today, -1)}`;
  return (await getOptional(`/flights/number/${number}/${range}?dateLocalRole=Departure`)) || [];
}

function getAircraft(registration) {
  return getOptional(`/aircrafts/reg/${encodeURIComponent(registration)}`);
}

module.exports = { getFlights, getRecentFlights, getAircraft };
