const { displayFamily, isSameType } = require('./aircraft-types');

const MIN_FLIGHTS = 20;
const MIN_RECENT_PLANES = 4;
// A wider range than this says little, so the likely models are listed instead.
const MAX_USEFUL_RANGE = 8;

// `byType` looks like { "Airbus A321": { "2016": 40 } }: flights per build year.
function countFlightsByYear(byType, type) {
  const counts = new Map();
  for (const [label, countsByYear] of Object.entries(byType || {})) {
    if (type && !isSameType(type, label)) continue;
    for (const [year, count] of Object.entries(countsByYear)) {
      counts.set(Number(year), (counts.get(Number(year)) || 0) + count);
    }
  }
  return counts;
}

function total(counts) {
  let sum = 0;
  for (const count of counts.values()) sum += count;
  return sum;
}

// The share of flights at each age, as [age, percent] pairs from youngest to oldest.
function shareByAge(ages, flights) {
  const shares = new Map();
  for (const { age, count } of ages) shares.set(age, (shares.get(age) || 0) + count);
  return [...shares].map(([age, count]) => [age, Math.round((count / flights) * 1000) / 10]);
}

// Summarizes the ages that cover the middle 80% of flights.
function summarize(counts, flightYear) {
  const ages = [...counts]
    .map(([year, count]) => ({ age: Math.max(0, flightYear - year), count }))
    .sort((a, b) => a.age - b.age);
  const flights = total(counts);

  const ageAt = (share) => {
    let seen = 0;
    for (const { age, count } of ages) {
      seen += count;
      // The small allowance absorbs rounding when counts are weighted.
      if (seen >= share * flights - 1e-9) return age;
    }
    return ages[ages.length - 1].age;
  };
  const underTen = ages.filter(({ age }) => age < 10).reduce((sum, { count }) => sum + count, 0);

  return {
    low: ageAt(0.1),
    high: ageAt(0.9),
    typical: ageAt(0.5),
    underTenPercent: Math.round((underTen / flights) * 100),
    ages: shareByAge(ages, flights),
  };
}

// The latest planes on a flight number from the government records.
function recentPlanes(history, flightKey) {
  return (history?.flights[flightKey] || []).map(([index, date]) => {
    const [registration, year, type] = history.tails[index];
    return { registration, year, type, date };
  });
}

// Airlines often swap models, and some schedules list a placeholder. The
// scheduled model gets half the weight, and the models flown recently share the
// other half. When they all agree, this is the same as trusting the schedule.
function weighModels(scheduledType, recent) {
  const flown = recent.filter((plane) => plane.type);
  const models = flown.map((plane) => ({ type: { label: plane.type }, weight: 1 }));
  if (scheduledType) models.push({ type: scheduledType, weight: flown.length || 1 });
  return models;
}

// Past flights with one model, preferring this route over the airline's others.
function flightsWithModel(history, route, type) {
  const onRoute = countFlightsByYear(history.routes[route], type);
  if (total(onRoute) >= MIN_FLIGHTS) return { counts: onRoute, scope: 'route' };
  const onAirline = countFlightsByYear(history.types, type);
  return total(onAirline) >= MIN_FLIGHTS ? { counts: onAirline, scope: 'airline' } : null;
}

// Returns null when no model has enough past flights.
function combineModels(history, route, models) {
  const combined = new Map();
  const flightsByModel = new Map();
  let scope = 'route';

  for (const { type, weight } of models) {
    const past = flightsWithModel(history, route, type);
    if (!past) continue;
    if (past.scope === 'airline') scope = 'airline';
    const flights = total(past.counts);
    flightsByModel.set(type.label, flights);
    for (const [year, count] of past.counts) {
      combined.set(year, (combined.get(year) || 0) + (weight * count) / flights);
    }
  }
  if (combined.size === 0) return null;
  return { counts: combined, scope, flightsByModel };
}

// The different planes this flight could use, most often flown first.
function listLikelyModels({ history, route, scheduledType, recent, flightYear }) {
  const families = new Map();
  const familyOf = (label) => {
    const name = displayFamily(label);
    if (!families.has(name)) {
      families.set(name, { label: name, flown: 0, scheduled: false, models: [] });
    }
    return families.get(name);
  };

  for (const { type } of recent) {
    if (!type) continue;
    const family = familyOf(type);
    family.flown += 1;
    family.models.push({ type: { label: type }, weight: 1 });
  }
  // A broad name such as "Boeing 737" adds nothing once a 737 has flown.
  const isCovered =
    scheduledType?.broad && recent.some(({ type }) => type && isSameType(scheduledType, type));
  if (scheduledType && !isCovered) {
    const family = familyOf(scheduledType.label);
    family.scheduled = true;
    if (family.models.length === 0) family.models.push({ type: scheduledType, weight: 1 });
  }

  return [...families.values()]
    .map(({ label, flown, scheduled, models }) => {
      const past = combineModels(history, route, models);
      if (!past) return null;
      const { low, high } = summarize(past.counts, flightYear);
      return { label, flown, scheduled, low, high };
    })
    .filter(Boolean)
    .sort((a, b) => b.flown - a.flown || b.scheduled - a.scheduled);
}

function choosePastFlights({ history, route, scheduledType, recent }) {
  if (history) {
    const models = weighModels(scheduledType, recent);
    const match = combineModels(history, route, models);
    if (match) {
      return {
        counts: match.counts,
        scope: match.scope,
        flights: total(match.flightsByModel),
        models: match.flightsByModel.size === 1 ? 'one' : 'several',
        model: [...match.flightsByModel.keys()][0],
      };
    }
    const anyModel = countFlightsByYear(history.routes[route]);
    if (!scheduledType && total(anyModel) >= MIN_FLIGHTS) {
      return { counts: anyModel, scope: 'route', flights: total(anyModel), models: 'any' };
    }
  }
  if (recent.length < MIN_RECENT_PLANES) return null;
  const counts = new Map();
  for (const { year } of recent) counts.set(year, (counts.get(year) || 0) + 1);
  return { counts, scope: 'recent', flights: recent.length, models: 'any' };
}

// How many recent flights used the scheduled model. Null when it can't be judged.
function checkSchedule(scheduledType, recent) {
  const flown = recent.filter((plane) => plane.type);
  if (!scheduledType || flown.length === 0) return null;
  const matched = flown.filter((plane) => isSameType(scheduledType, plane.type)).length;
  return { matched, flights: flown.length };
}

// `recent` lists planes seen on this flight number, newest first.
function estimateAge({ history, route, scheduledType, recent, flightYear }) {
  const known = recent.filter((plane) => plane.year);
  const past = choosePastFlights({ history, route, scheduledType, recent: known });
  if (!past) return null;

  const { counts, scope, flights, models, model } = past;
  const summary = summarize(counts, flightYear);
  let likelyModels = [];
  if (models === 'several' && summary.high - summary.low > MAX_USEFUL_RANGE) {
    likelyModels = listLikelyModels({ history, route, scheduledType, recent: known, flightYear });
  }
  return {
    ...summary,
    likelyModels: likelyModels.length > 1 ? likelyModels : null,
    basis: {
      scope,
      flights,
      models,
      model: models === 'one' ? model : null,
      months: scope === 'recent' ? null : history.months,
    },
    schedule: checkSchedule(scheduledType, known),
    recent: known,
  };
}

module.exports = { estimateAge, recentPlanes, summarize };
