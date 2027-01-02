const aerodatabox = require('./aerodatabox');
const registry = require('./registry');
const storage = require('./storage');
const { typeFromApiModel } = require('./aircraft-types');
const { estimateAge, recentPlanes } = require('./estimate');

const MAX_HISTORY_LEGS = 4;
const AIRLINE_NAMES = {
  AA: 'American Airlines',
  AS: 'Alaska Airlines',
  B6: 'JetBlue Airways',
  DL: 'Delta Air Lines',
  F9: 'Frontier Airlines',
  G4: 'Allegiant Air',
  UA: 'United Airlines',
  WN: 'Southwest Airlines',
};

function airport(side) {
  const { iata, icao, municipalityName, name } = side?.airport || {};
  return { code: iata || icao || null, city: municipalityName || name || null };
}

// AeroDataBox can list one departure twice. Keep the entry that has a tail number.
function uniqueLegs(flights) {
  const legs = new Map();
  for (const flight of flights) {
    const departs = flight.departure?.scheduledTime?.local || '';
    const key = `${airport(flight.departure).code} ${airport(flight.arrival).code} ${departs}`;
    if (!legs.has(key) || (!legs.get(key).aircraft?.reg && flight.aircraft?.reg)) {
      legs.set(key, flight);
    }
  }
  return [...legs.entries()]
    .sort(([, a], [, b]) =>
      String(a.departure?.scheduledTime?.utc).localeCompare(
        String(b.departure?.scheduledTime?.utc),
      ),
    )
    .map(([, flight]) => flight);
}

function isoDate(value) {
  const match = String(value || '').match(/^\d{4}-\d{2}-\d{2}/);
  return match ? match[0] : null;
}

// `listed` comes from the plane lists and `details` from AeroDataBox.
function describePlane({ registration, scheduledType, date, listed, details }) {
  const firstFlight = isoDate(details?.firstFlightDate);
  const delivered = isoDate(details?.deliveryDate);
  const builtOn = firstFlight || isoDate(details?.rolloutDate) || delivered;
  const year = listed?.year || Number(builtOn?.slice(0, 4)) || null;

  return {
    registration,
    type:
      listed?.type || typeFromApiModel(details?.typeName)?.label || scheduledType?.label || null,
    year,
    age: year && Math.max(0, Number(date.slice(0, 4)) - year),
    firstFlight,
    delivered,
    seats: details?.numSeats || null,
  };
}

// The planes behind a week of flights on one route, newest first.
async function planesOnRoute(lastWeek, from, to) {
  const flights = lastWeek.filter(
    (flight) =>
      flight.aircraft?.reg &&
      airport(flight.departure).code === from.code &&
      airport(flight.arrival).code === to.code,
  );
  const planes = await registry.findAircraft(flights.map((flight) => flight.aircraft.reg));
  return flights
    .map((flight) => ({
      registration: flight.aircraft.reg,
      year: planes.get(flight.aircraft.reg)?.year || null,
      type: planes.get(flight.aircraft.reg)?.type || null,
      date: isoDate(flight.departure?.scheduledTime?.local),
    }))
    .filter((plane) => plane.year)
    .sort((a, b) => b.date.localeCompare(a.date));
}

async function estimateLeg({ flight, from, to, scheduledType, date, lastWeek, today }) {
  const history = await storage.readHistory(flight.airline?.iata);
  const route = `${from.code}-${to.code}`;
  const inUs = [flight.departure, flight.arrival].every(
    (side) => side?.airport?.countryCode === 'US',
  );

  // The past week is the best guide. Government records are about two months old,
  // so they fill in only when the past week is missing. Outside the US the past week
  // is used when it came with the flight, which is for flights leaving by tomorrow.
  let recent = [];
  if (lastWeek || history || inUs) {
    const week = lastWeek || (await aerodatabox.getLastWeek(flight.number, today));
    recent = await planesOnRoute(week, from, to);
  }
  if (recent.length === 0) {
    const digits = Number(String(flight.number || '').match(/(\d+)[A-Z]?$/)?.[1]);
    recent = recentPlanes(history, `${digits} ${route}`);
  }

  const flightYear = Number(date.slice(0, 4));
  return estimateAge({ history, route, scheduledType, recent, flightYear });
}

async function describeLeg(flight, { date, planes, lastWeek, today }) {
  const from = airport(flight.departure);
  const to = airport(flight.arrival);
  const scheduledType = typeFromApiModel(flight.aircraft?.model);
  const registration = flight.aircraft?.reg || null;

  const leg = {
    from,
    to,
    airline: flight.airline?.name || null,
    departs: flight.departure?.scheduledTime?.local || null,
    scheduledType: scheduledType?.label || null,
    plane: null,
    estimate: null,
  };
  if (registration) {
    // The plane lists have most build years. AeroDataBox is asked only when they
    // don't, because each request counts toward the monthly limit.
    const listed = planes.get(registration);
    const details = listed?.year ? null : await aerodatabox.getAircraft(registration);
    leg.plane = describePlane({ registration, scheduledType, date, listed, details });
  } else {
    leg.estimate = await estimateLeg({
      flight,
      from,
      to,
      scheduledType,
      date,
      lastWeek,
      today,
    });
  }
  return leg;
}

// AeroDataBox doesn't have every future flight. When one is missing, the routes
// this flight number flew in the latest month of government records stand in.
async function legsFromHistory(flightNumber, date) {
  const [, airline, digits] = flightNumber.match(/^([A-Z0-9]{2})(\d{1,4})$/) || [];
  const history = await storage.readHistory(airline);
  if (!history) return [];

  const latestMonth = history.months[history.months.length - 1];
  return Object.keys(history.flights)
    .filter((key) => key.startsWith(`${Number(digits)} `))
    .map((key) => ({ route: key.split(' ')[1], recent: recentPlanes(history, key) }))
    .filter(({ recent }) => recent[0].date.startsWith(latestMonth))
    .sort((a, b) => b.recent[0].date.localeCompare(a.recent[0].date))
    .slice(0, MAX_HISTORY_LEGS)
    .map(({ route, recent }) => {
      const [from, to] = route.split('-');
      const flightYear = Number(date.slice(0, 4));
      return {
        from: { code: from, city: null },
        to: { code: to, city: null },
        airline: AIRLINE_NAMES[airline] || airline,
        departs: null,
        scheduledType: null,
        fromHistory: latestMonth,
        plane: null,
        estimate: estimateAge({ history, route, scheduledType: null, recent, flightYear }),
      };
    })
    .filter((leg) => leg.estimate);
}

async function lookupFlight(flightNumber, date, today = new Date().toISOString().slice(0, 10)) {
  let apiError = null;
  const found = await aerodatabox.getFlights(flightNumber, date, today).catch((err) => {
    apiError = err;
    return { flights: [], lastWeek: null };
  });
  const flights = uniqueLegs(found.flights);
  if (flights.length === 0) {
    const legs = date >= today ? await legsFromHistory(flightNumber, date) : [];
    if (apiError && legs.length === 0) throw apiError;
    if (apiError && !(apiError instanceof aerodatabox.DateOutOfRangeError)) {
      console.error('Used flight history because the lookup failed:', apiError);
    }
    return legs;
  }

  const registrations = flights.map((flight) => flight.aircraft?.reg).filter(Boolean);
  const planes = await registry.findAircraft(registrations);
  const context = { date, planes, lastWeek: found.lastWeek, today };
  return Promise.all(flights.map((flight) => describeLeg(flight, context)));
}

// Resolves to null when nobody lists the plane.
async function lookupPlane(registration, date) {
  const listed = (await registry.findAircraft([registration])).get(registration);
  const details = listed?.year ? null : await aerodatabox.findAircraft(registration);
  return listed || details ? describePlane({ registration, date, listed, details }) : null;
}

module.exports = { lookupFlight, lookupPlane, uniqueLegs };
