const { test, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const { splitCsvLine } = require('../lib/csv');
const { findInList, toNNumber } = require('../lib/registry');
const { typeFromFaaModel, typeFromApiModel, isSameType } = require('../lib/aircraft-types');
const { estimateAge, summarize } = require('../lib/estimate');
const config = require('../lib/config');
const { parseFlightNumber } = require('../lib/flight-number');
const { ageOnDate, lookupFlight, uniqueLegs } = require('../lib/lookup');
const {
  buildHistory,
  createCollector,
  fullTail,
  previousMonths,
} = require('../scripts/refresh-history');
const { buildPlaneList } = require('../scripts/refresh-faa');
const { app, isRealDate } = require('../server');

const fixture = (name) => path.join(__dirname, 'fixtures', name);

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

// Answers AeroDataBox calls from `routes`: [url fragment, body or null for no match].
function mockAeroDataBox(routes) {
  const calls = [];
  globalThis.fetch = async (url) => {
    calls.push(String(url));
    const route = routes.find(([fragment]) => String(url).includes(fragment));
    const body = route ? route[1] : null;
    return new Response(body && JSON.stringify(body), { status: body ? 200 : 204 });
  };
  return calls;
}

function apiFlight({ from = 'AMS', to = 'JFK', departs = '2026-12-29 08:55+01:00', ...rest }) {
  const side = (iata) => ({ airport: { iata, countryCode: 'NL' } });
  const utc = departs.slice(0, 16) + 'Z';
  return {
    number: 'ZZ 47',
    airline: { iata: 'ZZ', name: 'Test Air' },
    departure: { ...side(from), scheduledTime: { local: departs, utc } },
    arrival: side(to),
    ...rest,
  };
}

test('CSV lines keep quoted commas and quotes', () => {
  assert.deepEqual(splitCsvLine('a,"b, c","d ""e""",'), ['a', 'b, c', 'd "e"', '']);
});

test('N-numbers lose the prefix and foreign registrations are rejected', () => {
  assert.equal(toNNumber('N123AB'), '123AB');
  assert.equal(toNNumber('n-8996q'), '8996Q');
  assert.equal(toNNumber('G-XWBA'), null);
  assert.equal(toNNumber('9V-SMF'), null);
});

test('plane list joins FAA planes to their models and can be searched', async () => {
  const lines = await buildPlaneList(
    fixture('master.real.header.csv'),
    fixture('acftref.sample.csv'),
  );
  const list = lines.join('\n');
  assert.deepEqual(findInList(list, '123AB'), { year: 2015, type: 'Boeing 737-800' });
  assert.deepEqual(findInList(list, '100'), { year: 1998, type: 'KITCO MODEL-X' });
  assert.equal(findInList(list, '23AB'), null);
  assert.equal(findInList(list, '10'), null);
});

test('FAA and AeroDataBox model names map to the same type', () => {
  const pairs = [
    ['737-8H4', 'Boeing 737-800'],
    ['737-8', 'Boeing 737 MAX 8'],
    ['737-9GPER', 'Boeing 737-900'],
    ['A321-271NX', 'Airbus A321 NEO'],
    ['A330-941', 'Airbus A330-900 NEO'],
    ['CL-600-2D24', 'Canadair CRJ 900'],
    ['CL-600-2C10', 'Canadair reg jet 700'],
    ['CL-600-2B19', 'Bombardier CRJ200'],
    ['ERJ 170-200 LR', 'Embraer 175'],
    ['EMB-145LR', 'Embraer RJ145'],
    ['BD-500-1A11', 'Airbus A220-300'],
    ['717-200', 'Boeing 717-200'],
  ];
  for (const [faa, api] of pairs) {
    assert.equal(typeFromFaaModel(faa), typeFromApiModel(api).label, `${faa} / ${api}`);
  }
});

test('broad model names match every variant in the family', () => {
  const broad = typeFromApiModel('Boeing 737');
  assert.ok(isSameType(broad, 'Boeing 737 MAX 8'));
  assert.ok(isSameType(broad, 'Boeing 737-700'));
  assert.ok(!isSameType(broad, 'Boeing 757-200'));
  assert.ok(!isSameType(typeFromApiModel('Boeing 737-800'), 'Boeing 737 MAX 8'));
});

test('age uses the flight date and ignores build dates that disagree with the FAA', () => {
  const date = '2026-12-29';
  assert.deepEqual(ageOnDate({ year: 2019, builtOn: '2019-07-02', date }), { years: 7, months: 5 });
  assert.deepEqual(ageOnDate({ year: 2001, builtOn: '2019-07-02', date }), {
    years: 25,
    months: null,
  });
  assert.equal(ageOnDate({ year: null, builtOn: null, date }), null);
});

test('summary covers the middle 80% of flights', () => {
  const counts = new Map([
    [2026, 5],
    [2020, 45],
    [2010, 45],
    [1996, 5],
  ]);
  assert.deepEqual(summarize(counts, 2026), {
    low: 6,
    high: 16,
    typical: 6,
    underTenPercent: 50,
    ages: [
      [0, 5],
      [6, 45],
      [16, 45],
      [30, 5],
    ],
  });
});

const history = {
  months: ['2026-08', '2026-10'],
  tails: [['N1', 2016, 'Boeing 737-800']],
  types: { 'Boeing 737-800': { 2010: 500 }, 'Boeing 737 MAX 8': { 2022: 900 } },
  routes: { 'ATL-LGA': { 'Boeing 737-800': { 2016: 30 }, 'Boeing 737 MAX 8': { 2023: 3 } } },
  flights: {},
};
const estimate = (model, extra) =>
  estimateAge({
    history,
    route: 'ATL-LGA',
    scheduledType: typeFromApiModel(model),
    recent: [],
    flightYear: 2026,
    ...extra,
  });

test('estimate prefers the route, then the airline and gives up without data', () => {
  assert.equal(estimate('Boeing 737-800').basis.scope, 'route');
  assert.equal(estimate('Boeing 737-800').typical, 10);
  assert.equal(estimate('Boeing 737 MAX 8').basis.scope, 'airline');
  assert.equal(estimate('Boeing 737 MAX 8').typical, 4);
  assert.equal(estimate('Boeing 747-8'), null);
  assert.equal(estimate('Boeing 747-8', { history: null }), null);
});

test('recent flights with other models widen the estimate', () => {
  const flew = (type) => ({ registration: 'N1', year: 2020, type });
  const agree = estimate('Boeing 737-800', { recent: [flew('Boeing 737-800')] });
  assert.deepEqual([agree.low, agree.high, agree.basis.models], [10, 10, 'one']);
  assert.deepEqual(agree.schedule, { matched: 1, flights: 1 });

  const mixed = estimate('Boeing 737-800', {
    recent: [flew('Boeing 737 MAX 8'), flew('Boeing 737-800')],
  });
  assert.deepEqual([mixed.low, mixed.high, mixed.basis.models], [4, 10, 'several']);
  assert.deepEqual(mixed.schedule, { matched: 1, flights: 2 });
});

test('flights that switch models list each likely plane', () => {
  const old = {
    ...history,
    routes: {},
    types: {
      'Boeing 737-800': { 2006: 50 },
      'Boeing 737-900': { 2016: 50 },
      'Boeing 737 MAX 8': { 2025: 50 },
      'Boeing 737 MAX 9': { 2023: 50 },
    },
  };
  const recent = ['737 MAX 8', '737 MAX 9', '737-800'].map((type) => ({
    year: 2020,
    type: `Boeing ${type}`,
  }));
  assert.deepEqual(estimate('Boeing 737-900', { history: old, recent }).likelyModels, [
    { label: 'Boeing 737 MAX', flown: 2, scheduled: false, low: 1, high: 3 },
    { label: 'Boeing 737-800', flown: 1, scheduled: false, low: 20, high: 20 },
    { label: 'Boeing 737-900', flown: 0, scheduled: true, low: 10, high: 10 },
  ]);
  assert.equal(estimate('Boeing 737-800', { recent: recent.slice(2) }).likelyModels, null);
});

test('a common airline model does not drown out one flown on this route', () => {
  const mixed = {
    ...history,
    routes: { 'ATL-LGA': { 'Boeing 737 MAX 9': { 2021: 20 } } },
    types: { 'Boeing 737 MAX 8': { 2025: 5000 }, 'Boeing 737-800': { 2006: 50 } },
  };
  const recent = ['737 MAX 8', '737 MAX 9'].map((type) => ({ year: 2021, type: `Boeing ${type}` }));
  const [max] = estimate('Boeing 737-800', { history: mixed, recent }).likelyModels;
  assert.deepEqual([max.label, max.low, max.high], ['Boeing 737 MAX', 1, 5]);
});

test('estimate falls back to recent planes when there are enough of them', () => {
  const recent = [2018, 2019, 2020, 2021].map((year, i) => ({ registration: `N${i}`, year }));
  assert.equal(estimate('Airbus A330', { recent }).basis.scope, 'recent');
  assert.equal(estimate('Airbus A330', { recent: recent.slice(1) }), null);
});

test('history builder counts flights by build year and lists the latest planes', () => {
  const { airlines, add } = createCollector();
  const base = { airline: 'DL', number: '0047', from: 'ATL', to: 'LGA' };
  add({ ...base, tail: 'N1', date: '2026-10-01' });
  add({ ...base, tail: 'N1', date: '2026-10-03' });
  add({ ...base, tail: 'N2', date: '2026-10-02' });
  add({ ...base, tail: 'N3', date: '2026-10-04' });
  const planes = new Map([
    ['N1', { year: 2016, type: 'Airbus A321' }],
    ['N2', { year: 2020, type: 'Airbus A321' }],
    ['N3', { year: null, type: 'Airbus A321' }],
  ]);
  const built = buildHistory(airlines.get('DL'), planes, ['2026-10']);
  assert.deepEqual(built.routes['ATL-LGA'], { 'Airbus A321': { 2016: 2, 2020: 1 } });
  assert.deepEqual(built.flights['47 ATL-LGA'], [
    [0, '2026-10-03'],
    [1, '2026-10-02'],
  ]);
  assert.deepEqual(built.tails, [
    ['N1', 2016, 'Airbus A321'],
    ['N2', 2020, 'Airbus A321'],
  ]);
});

test('history months walk back across the new year', () => {
  assert.deepEqual(previousMonths(2, new Date('2027-01-15')), [
    { year: 2026, month: 12 },
    { year: 2026, month: 11 },
  ]);
});

test('tails reported without the N get it back', () => {
  assert.equal(fullTail('815NV'), 'N815NV');
  assert.equal(fullTail('N815NV'), 'N815NV');
});

test('duplicate departures collapse to the entry with a tail number', () => {
  const legs = uniqueLegs([
    apiFlight({ from: 'JFK', to: 'BOS', departs: '2026-12-29 15:00+00:00' }),
    apiFlight({}),
    apiFlight({ aircraft: { reg: 'G-XWBA' } }),
  ]);
  assert.equal(legs.length, 2);
  assert.equal(legs[0].aircraft.reg, 'G-XWBA');
});

test('assigned foreign aircraft get their age from AeroDataBox', async () => {
  const calls = mockAeroDataBox([
    ['/flights/number/', [apiFlight({ aircraft: { reg: 'G-XWBA', model: 'Airbus A350-1000' } })]],
    [
      '/aircrafts/reg/',
      { firstFlightDate: '2019-07-02', deliveryDate: '2019-07-27', numSeats: 331 },
    ],
  ]);
  const [leg] = await lookupFlight('ZZ47', '2026-12-29', '2026-12-28');
  assert.deepEqual(leg.plane.age, { years: 7, months: 5 });
  assert.equal(leg.plane.type, 'Airbus A350-1000');
  assert.equal(leg.plane.seats, 331);
  assert.equal(leg.estimate, null);
  assert.ok(calls[0].includes('dateLocalRole=Departure'));
});

test('a flight leaving soon and its past week come from one request', async () => {
  const flight = (day, reg) =>
    apiFlight({ departs: `2026-12-${day} 08:55+01:00`, aircraft: { model: 'Airbus A330', reg } });
  const calls = mockAeroDataBox([
    ['/flights/number/ZZ48/', [flight(27, 'N1'), flight(28, 'N2'), flight(29)]],
  ]);
  const legs = await lookupFlight('ZZ48', '2026-12-29', '2026-12-28');
  assert.equal(legs.length, 1);
  assert.ok(legs[0].departs.startsWith('2026-12-29'));
  assert.equal(calls.length, 1);
  assert.ok(calls[0].includes('/2026-12-22/2026-12-29?'));

  await lookupFlight('ZZ48', '2026-12-29', '2026-12-28');
  assert.equal(calls.length, 1, 'a repeat lookup uses the cached answer');
});

test('unassigned flights without history keep the scheduled model', async () => {
  mockAeroDataBox([['/flights/number/', [apiFlight({ aircraft: { model: 'Airbus A350-900' } })]]]);
  const [leg] = await lookupFlight('ZZ47', '2027-06-15');
  assert.equal(leg.plane, null);
  assert.equal(leg.estimate, null);
  assert.equal(leg.scheduledType, 'Airbus A350-900');
});

test('an AeroDataBox failure is reported when there is no history to use', async () => {
  globalThis.fetch = async () => new Response('', { status: 500 });
  await assert.rejects(lookupFlight('ZZ49', '2027-06-15', '2026-12-28'), /HTTP 500/);
});

test('past flights that cannot be found return no legs', async () => {
  mockAeroDataBox([]);
  assert.deepEqual(await lookupFlight('DL323', '2026-01-10', '2026-12-28'), []);
});

test('flight numbers are understood the way people type them', () => {
  const typed = {
    DL1209: ['dl 1209', 'DL-1209', 'dal1209', 'DL01209', 'DL12O9', '1209 DL', 'Flight DL 1209'],
    DL1230: ['DL123O', 'Delta 1230', 'delta air lines 1230', '1230 Delta', 'Detla 1230'],
    UA88: ['United 88', 'untied airlines 88', 'UAL88', 'United Express 88'],
    B6615: ['B6 615', 'JetBlue 615'],
    AA123: ['AAL123', 'American Eagle 123'],
    '3K123': ['3k123'],
    ABC123: ['abc 123'],
  };
  for (const [flightNumber, examples] of Object.entries(typed)) {
    for (const example of examples) {
      assert.deepEqual(parseFlightNumber(example), { flightNumber }, example);
    }
  }
});

test('flight numbers that cannot be understood say what is wrong', () => {
  const typed = {
    noAirline: ['1234', 'flight 1234'],
    noNumber: ['Delta', 'DL', 'southwest airlines'],
    tooLong: ['AA12345', 'Delta 12345'],
    unknownAirline: ['Flydubai 123'],
    format: ['', '???', 'GH7K2P', 'N550DN', 'DL1209 AA5'],
  };
  for (const [problem, examples] of Object.entries(typed)) {
    for (const example of examples) {
      assert.deepEqual(parseFlightNumber(example), { problem }, example);
    }
  }
});

test('calendar dates are validated', () => {
  assert.ok(isRealDate('2028-02-29'));
  assert.ok(!isRealDate('2026-02-31'));
  assert.ok(!isRealDate('2026-13-01'));
  assert.ok(!isRealDate(undefined));
});

test('HTTP endpoint serves the demo flight and explains bad input', async (t) => {
  const logged = [];
  t.mock.method(console, 'log', (line) => logged.push(JSON.parse(line)));
  const server = app.listen(0);
  t.after(() => server.close());
  const post = async (body) => {
    const response = await realFetch(`http://localhost:${server.address().port}/check-flight`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    return { status: response.status, data: await response.json() };
  };

  const demo = await post({ flightNumber: 'tt 111', date: '2025-01-01' });
  assert.equal(demo.data.legs[0].plane.age.years, 10);

  const noAirline = await post({ flightNumber: '1234', date: '2025-01-01' });
  assert.equal(noAirline.status, 400);
  assert.match(noAirline.data.message, /Add the airline/);
  const badDate = await post({ flightNumber: 'DL47', date: '2026-02-31' });
  assert.equal(badDate.data.message, 'Choose a valid date.');
  assert.equal((await post({ flightNumber: { a: 1 }, date: 5 })).status, 400);
  assert.equal((await post({ flightNumber: 'x'.repeat(500), date: '2025-01-01' })).status, 400);

  t.mock.property(config, 'rapidApiKey', 'test');
  mockAeroDataBox([]);
  await post({ flightNumber: 'Delta 323', date: '2026-01-10' });

  assert.deepEqual(
    logged.map(({ typed, flightNumber, result }) => [typed, flightNumber, result]),
    [
      ['1234', null, 'invalid: noAirline'],
      ['DL47', 'DL47', 'invalid: date'],
      [null, null, 'invalid: format'],
      ['x'.repeat(40), null, 'invalid: format'],
      ['Delta 323', 'DL323', 'no flight'],
    ],
  );
});
