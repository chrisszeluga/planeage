// Builds data/history/<airline>.json from the US Bureau of Transportation
// Statistics on-time records: which planes flew each route, and when they were built.
const fsp = require('fs/promises');
const path = require('path');
const readline = require('readline');
const zlib = require('zlib');
const { Readable } = require('stream');
const AdmZip = require('adm-zip');
const config = require('../lib/config');
const { splitCsvLine } = require('../lib/csv');
const { localSource, gcsBucket } = require('../lib/storage');
const { findAircraft, toNNumber } = require('../lib/registry');
const { downloadToFile, DownloadError } = require('./download');

const MONTHS_TO_LOAD = 3;
const MONTHS_TO_SEARCH = 8;
const RECENT_PLANES_PER_FLIGHT = 5;
const MIN_FLIGHTS_PER_MONTH = 300000;
const MIN_KNOWN_SHARE = 0.85;
const FILE_URL =
  'https://transtats.bts.gov/PREZIP/On_Time_Marketing_Carrier_On_Time_Performance_Beginning_January_2018_';

const COLUMNS = {
  date: 'FlightDate',
  airline: 'IATA_Code_Marketing_Airline',
  number: 'Flight_Number_Marketing_Airline',
  tail: 'Tail_Number',
  from: 'Origin',
  to: 'Dest',
  cancelled: 'Cancelled',
};

function previousMonths(count, today = new Date()) {
  return Array.from({ length: count }, (_, i) => {
    const month = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() - 1 - i, 1));
    return { year: month.getUTCFullYear(), month: month.getUTCMonth() + 1 };
  });
}

// Records are published about two months late, so walk back until enough exist.
async function downloadLatestMonths(dir) {
  const files = [];
  for (const { year, month } of previousMonths(MONTHS_TO_SEARCH)) {
    if (files.length === MONTHS_TO_LOAD) break;
    const zipPath = path.join(dir, `flights-${year}-${month}.zip`);
    try {
      await downloadToFile(`${FILE_URL}${year}_${month}.zip`, zipPath);
      files.push({ zipPath, label: `${year}-${String(month).padStart(2, '0')}` });
      console.log(`Downloaded flight records for ${year}-${month}.`);
    } catch (err) {
      const notPublished = err instanceof DownloadError && err.status === 404;
      if (!notPublished || files.length > 0) throw err;
    }
  }
  if (files.length < MONTHS_TO_LOAD) throw new Error('Too few months of flight records found');
  return files.reverse();
}

// The CSV is over 300 MB unzipped, so it is inflated as a stream.
function csvLines(zipPath) {
  const entry = new AdmZip(zipPath).getEntries().find((e) => e.entryName.endsWith('.csv'));
  if (!entry) throw new Error(`No CSV in ${zipPath}`);
  const inflated = Readable.from([entry.getCompressedData()]).pipe(zlib.createInflateRaw());
  return readline.createInterface({ input: inflated, crlfDelay: Infinity });
}

// Allegiant reports tail numbers without the leading N.
function fullTail(tail) {
  return /^\d/.test(tail) ? `N${tail}` : tail;
}

async function readFlights(zipPath, onFlight) {
  let index = null;
  let count = 0;
  for await (const line of csvLines(zipPath)) {
    const fields = splitCsvLine(line);
    if (!index) {
      index = Object.fromEntries(
        Object.entries(COLUMNS).map(([key, name]) => [key, fields.indexOf(name)]),
      );
      const missing = Object.keys(index).filter((key) => index[key] === -1);
      if (missing.length) throw new Error(`Flight records are missing columns: ${missing}`);
      continue;
    }
    if (Number(fields[index.cancelled]) || !fields[index.tail]) continue;
    count++;
    const flight = Object.fromEntries(Object.entries(index).map(([key, i]) => [key, fields[i]]));
    onFlight({ ...flight, tail: fullTail(flight.tail) });
  }
  if (count < MIN_FLIGHTS_PER_MONTH) {
    throw new Error(`Only ${count} flights in ${path.basename(zipPath)}, expected more`);
  }
  return count;
}

function getOrCreate(map, key, create) {
  if (!map.has(key)) map.set(key, create());
  return map.get(key);
}

function createCollector() {
  const airlines = new Map();
  return {
    airlines,
    add({ airline, number, tail, from, to, date }) {
      const entry = getOrCreate(airlines, airline, () => ({
        routes: new Map(),
        flights: new Map(),
      }));
      const route = `${from}-${to}`;
      const routeTails = getOrCreate(entry.routes, route, () => new Map());
      routeTails.set(tail, (routeTails.get(tail) || 0) + 1);

      const lastFlown = getOrCreate(entry.flights, `${Number(number)} ${route}`, () => new Map());
      if (!(lastFlown.get(tail) >= date)) lastFlown.set(tail, date);
    },
  };
}

function addCount(target, type, year, count) {
  target[type] ||= {};
  target[type][year] = (target[type][year] || 0) + count;
}

// `planes` maps a tail number to { year, type }. Tails with no build year are skipped.
function buildHistory({ routes, flights }, planes, months) {
  const history = { months, tails: [], types: {}, routes: {}, flights: {} };
  const tailIndex = new Map();

  for (const [route, tails] of routes) {
    const byType = {};
    for (const [tail, count] of tails) {
      const plane = planes.get(tail);
      if (!plane?.year) continue;
      addCount(byType, plane.type, plane.year, count);
      addCount(history.types, plane.type, plane.year, count);
    }
    if (Object.keys(byType).length) history.routes[route] = byType;
  }

  for (const [key, lastFlown] of flights) {
    const recent = [...lastFlown]
      .filter(([tail]) => planes.get(tail)?.year)
      .sort(([, a], [, b]) => b.localeCompare(a))
      .slice(0, RECENT_PLANES_PER_FLIGHT)
      .map(([tail, date]) => {
        if (!tailIndex.has(tail)) {
          tailIndex.set(tail, history.tails.length);
          const { year, type } = planes.get(tail);
          history.tails.push([tail, year, type]);
        }
        return [tailIndex.get(tail), date];
      });
    if (recent.length) history.flights[key] = recent;
  }
  return history;
}

async function lookUpPlanes(airlines, sources) {
  const tails = new Set();
  for (const { routes } of airlines.values()) {
    for (const flown of routes.values()) for (const tail of flown.keys()) tails.add(tail);
  }
  const records = await findAircraft([...tails].map(toNNumber).filter(Boolean), sources);
  const planes = new Map();
  for (const tail of tails) {
    const record = records.get(toNNumber(tail));
    if (record) planes.set(tail, record);
  }

  const known = [...planes.values()].filter((plane) => plane.year).length;
  console.log(`Matched ${known} of ${tails.size} planes to an FAA build year.`);
  if (known / tails.size < MIN_KNOWN_SHARE) throw new Error('Too few planes matched the FAA file');
  return planes;
}

async function publish(airline, history) {
  const body = JSON.stringify(history);
  const dir = path.join(config.dataDir, 'history');
  await fsp.mkdir(dir, { recursive: true });
  const target = path.join(dir, `${airline}.json`);
  await fsp.writeFile(`${target}.tmp`, body);
  await fsp.rename(`${target}.tmp`, target);

  if (config.bucket) {
    await gcsBucket()
      .file(`${config.historyPrefix}/${airline}.json`)
      .save(body, { resumable: false, contentType: 'application/json; charset=utf-8' });
  }
  console.log(`Saved ${airline} history (${Math.round(body.length / 1024)} KB).`);
}

async function refreshHistory() {
  const tempDir = await fsp.mkdtemp(path.join(config.dataDir, 'flights-'));
  try {
    const files = await downloadLatestMonths(tempDir);
    const collector = createCollector();
    for (const { zipPath, label } of files) {
      const count = await readFlights(zipPath, collector.add);
      console.log(`Read ${count} flights from ${label}.`);
      await fsp.rm(zipPath);
    }

    const planes = await lookUpPlanes(collector.airlines, {
      master: localSource(path.join(config.dataDir, 'master.csv')),
      acftref: localSource(path.join(config.dataDir, 'acftref.csv')),
    });
    const months = files.map((file) => file.label);
    for (const [airline, flown] of collector.airlines) {
      await publish(airline, buildHistory(flown, planes, months));
    }
  } finally {
    await fsp.rm(tempDir, { recursive: true, force: true });
  }
}

module.exports = { refreshHistory, buildHistory, createCollector, fullTail, previousMonths };
