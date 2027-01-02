const config = require('./config');

const HOST = 'aerodatabox.p.rapidapi.com';
const MONTH_SECONDS = 30 * 24 * 60 * 60;
// Share of the monthly quota that basic flight lookups are expected to need.
const BASIC_LOOKUP_SHARE = 0.75;
const CACHE_MS = 12 * 60 * 60 * 1000;
// Tail numbers appear in the last hours, so flights leaving soon go stale quickly.
const SOON_CACHE_MS = 5 * 60 * 1000;
const CACHE_ENTRIES = 1000;
const MAX_DAYS_PER_REQUEST = 7;
// No listed plan reaches further than this in either direction. Some stop at 180 days.
const MAX_DAYS_AWAY = 365;
const SHORTEST_PLAN_LIMIT = 180;

// Trying again won't help with these, unlike other failures.
class DateOutOfRangeError extends Error {}

let quotaIsLow = false;

// Past-week calls stop when the remaining quota is only enough for basic lookups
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
  if (!response.ok) {
    const error = new Error(`AeroDataBox returned HTTP ${response.status}`);
    throw Object.assign(error, { status: response.status });
  }
  return response.json();
}

const cache = new Map();

// Caches the promise, so two legs of one lookup share a request. Kept in memory only.
function getCached(path, maxAge) {
  const cached = cache.get(path);
  if (cached && Date.now() - cached.savedAt < maxAge) return cached.data;
  const data = get(path);
  data.catch(() => cache.delete(path));
  if (cache.size >= CACHE_ENTRIES) cache.delete(cache.keys().next().value);
  cache.set(path, { data, savedAt: Date.now() });
  return data;
}

// Resolves to null on failure, so one missing detail doesn't lose the whole result.
async function getExtra(path) {
  try {
    return await getCached(path, CACHE_MS);
  } catch (err) {
    if (config.debug) console.warn('Extra AeroDataBox call failed:', err.message);
    return null;
  }
}

function shiftDate(date, days) {
  const shifted = new Date(`${date}T00:00:00Z`);
  shifted.setUTCDate(shifted.getUTCDate() + days);
  return shifted.toISOString().slice(0, 10);
}

function daysBetween(a, b) {
  return Math.abs(Date.parse(a) - Date.parse(b)) / (24 * 60 * 60 * 1000);
}

// dateLocalRole=Departure matters: by default the API also returns flights that
// arrive on the date, which for overnight flights is the previous day's aircraft.
function flightsPath(flightNumber, dates) {
  return `/flights/number/${encodeURIComponent(flightNumber)}/${dates}?dateLocalRole=Departure`;
}

// Returns the flights on `date`. When the date is close, the same request also covers
// the week before it, which is returned as `lastWeek`. Otherwise `lastWeek` is null.
async function getFlights(flightNumber, date, today) {
  const isSoon = date >= shiftDate(today, -1) && date <= shiftDate(today, 1);
  if (!isSoon) {
    const daysAway = daysBetween(date, today);
    if (daysAway > MAX_DAYS_AWAY) throw new DateOutOfRangeError(date);
    const flights = await getCached(flightsPath(flightNumber, date), CACHE_MS).catch((err) => {
      const isTooFar = err.status === 400 && daysAway >= SHORTEST_PLAN_LIMIT;
      throw isTooFar ? new DateOutOfRangeError(date) : err;
    });
    return { flights: flights || [], lastWeek: null };
  }

  const range = `${shiftDate(date, -MAX_DAYS_PER_REQUEST)}/${date}`;
  const all = (await getCached(flightsPath(flightNumber, range), SOON_CACHE_MS)) || [];
  const departs = (flight) => String(flight.departure?.scheduledTime?.local).slice(0, 10);
  return {
    flights: all.filter((flight) => departs(flight) === date),
    lastWeek: all.filter((flight) => departs(flight) < date),
  };
}

async function getLastWeek(flightNumber, today) {
  const range = `${shiftDate(today, -1 - MAX_DAYS_PER_REQUEST)}/${shiftDate(today, -1)}`;
  const path = flightsPath(flightNumber, range);
  if (quotaIsLow && !cache.has(path)) return [];
  return (await getExtra(path)) || [];
}

function aircraftPath(registration) {
  return `/aircrafts/reg/${encodeURIComponent(registration)}`;
}

// Runs even when the quota is low. Without it the age would be unknown.
function getAircraft(registration) {
  return getExtra(aircraftPath(registration));
}

// Throws on failure, so an outage isn't reported as a plane that doesn't exist.
function findAircraft(registration) {
  return getCached(aircraftPath(registration), CACHE_MS);
}

module.exports = { getFlights, getLastWeek, getAircraft, findAircraft, DateOutOfRangeError };
