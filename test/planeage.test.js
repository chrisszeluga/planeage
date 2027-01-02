const { test, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const AdmZip = require('adm-zip');

const { splitCsvLine } = require('../lib/csv');
const aerodatabox = require('../lib/aerodatabox');
const registry = require('../lib/registry');
const { findInList, toNNumber } = registry;
const storage = require('../lib/storage');
const {
  typeFromFaaModel,
  typeFromApiModel,
  typeFromRegisterModel,
  isSameType,
} = require('../lib/aircraft-types');
const { estimateAge, summarize } = require('../lib/estimate');
const config = require('../lib/config');
const { parseFlightNumber } = require('../lib/flight-number');
const { lookupFlight, lookupPlane, uniqueLegs } = require('../lib/lookup');
const { parseSearch } = require('../lib/search');
const { DateOutOfRangeError } = require('../lib/aerodatabox');
const {
  buildHistory,
  createCollector,
  fullTail,
  previousMonths,
} = require('../scripts/refresh-history');
const { buildPlaneList } = require('../scripts/refresh-faa');
const { readPlaneFiles } = require('../scripts/refresh-world');
const { readIreland, readIndia, readNorway, readSweden } = require('../scripts/load-registers');
const { toPlaneList } = require('../scripts/plane-list');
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

test('government registers win and the worldwide list fills the gaps', async (t) => {
  const lists = {
    'planes.csv': '100,2001,Boeing 737-800\n200,,Airbus A320',
    'planes-registers.csv': 'EIDCL,2004,Boeing 737-800',
    'planes-world.csv': 'EIDCL,2005,\nN200,2015,Airbus A320neo\nA7BAJ,2010,Boeing 777-300',
  };
  t.mock.method(storage, 'readPlanes', async (name) => lists[name]);
  const found = await registry.findAircraft(['N100', 'N200', 'EI-DCL', 'A7-BAJ', 'G-NONE']);
  assert.deepEqual(Object.fromEntries(found), {
    N100: { year: 2001, type: 'Boeing 737-800' },
    N200: { year: 2015, type: 'Airbus A320' },
    'EI-DCL': { year: 2004, type: 'Boeing 737-800' },
    'A7-BAJ': { year: 2010, type: 'Boeing 777-300' },
  });
});

test('a registration with two build years is left out of a plane list', () => {
  const lines = toPlaneList([
    { registration: 'G-ABCD', year: '1998', type: null },
    { registration: 'G-ABCD', year: '2019', type: 'Airbus A320neo' },
    { registration: 'EI-DCL', year: '2004', type: 'Boeing 737-800' },
    { registration: 'EI-NIL', year: '', type: null },
    { registration: 'SE-DAK', year: '0', type: null },
  ]);
  assert.deepEqual(lines, ['EIDCL,2004,Boeing 737-800']);
});

test('the worldwide list is read from every plane file in the zip', () => {
  const zip = new AdmZip();
  const header = '\uFEFFICAO,Registration,Manufacturer,Model,YearBuilt\n';
  const add = (name, rows) => zip.addFile(`standing-data-main/${name}`, Buffer.from(header + rows));
  add('aircraft/schema-01/0/06/06A.csv', '06A077,A7-BAJ,Boeing,777-3DZ(ER),2010\n');
  add('aircraft/schema-01/4/4C/4CA.csv', '4CA123,EI-HGM,Boeing,737 MAX 8-200,2020\n');
  add('airlines/schema-01/A.csv', 'x,G-SKIP,Boeing,747-400,1999\n');
  assert.deepEqual(readPlaneFiles(zip), [
    { registration: 'A7-BAJ', year: '2010', type: 'Boeing 777-300' },
    { registration: 'EI-HGM', year: '2020', type: 'Boeing 737 MAX 8' },
  ]);
});

test('each country register is read into the same shape', () => {
  const json = (value) => Buffer.from(JSON.stringify(value));
  assert.deepEqual(
    readIndia(
      Buffer.from(
        'reg,type_manufacturer,model,year_of_manufacture\nVT-AXJ,Boeing,B737-800,2006\n',
      ),
    ),
    [{ registration: 'VT-AXJ', year: '2006', type: 'Boeing 737-800' }],
  );
  assert.deepEqual(
    readNorway(
      json({
        data: [
          {
            Registreringsmerke: 'LN-DYM',
            Produsent: 'The Boeing Company',
            Type: '737-8JP',
            Byggeår: '2011',
          },
        ],
      }),
    ),
    [{ registration: 'LN-DYM', year: '2011', type: 'Boeing 737-800' }],
  );
  const swedish = { code: 'SE-DOX', Luftfartygstyp: 'AIRBUS-A320-251N', Tillverkningsår: '2017' };
  assert.deepEqual(readSweden(json([swedish, { ...swedish, Avregistrerad: '2020-01-01' }])), [
    { registration: 'SE-DOX', year: '2017', type: 'Airbus A320neo' },
  ]);
});

test('the Irish spreadsheet keeps its columns when a cell is empty', () => {
  const strings = ['Registration Mark', 'Aircraft producer', 'Year of Manufacture', 'EI-DCL'];
  const zip = new AdmZip();
  zip.addFile(
    'xl/sharedStrings.xml',
    Buffer.from(`<sst>${strings.map((text) => `<si><t>${text}</t></si>`).join('')}</sst>`),
  );
  zip.addFile(
    'xl/worksheets/sheet1.xml',
    Buffer.from(
      '<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c><c r="G1" t="s"><v>2</v></c></row>' +
        '<row r="2"><c r="A2" t="s"><v>3</v></c><c r="C2" s="4"/><c r="G2"><v>2004</v></c></row>',
    ),
  );
  assert.deepEqual(readIreland(zip.toBuffer()), [
    { registration: 'EI-DCL', year: '2004', type: null },
  ]);
});

test('model names in other registers map to our types', () => {
  const cases = [
    ['THE BOEING COMPANY', 'BOEING 737-8AS', 'Boeing 737-800'],
    ['THE BOEING COMPANY', 'BOEING 737-8200', 'Boeing 737 MAX 8'],
    ['Boeing', '737 MAX 9', 'Boeing 737 MAX 9'],
    ['Airbus', 'A320 251NSL', 'Airbus A320neo'],
    ['Airbus', 'A220-300', 'Airbus A220-300'],
    ['Pilatus', 'PC-24', null],
  ];
  for (const [maker, model, type] of cases) {
    assert.equal(typeFromRegisterModel(maker, model), type, model);
  }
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

test('assigned aircraft missing from the plane lists get their age from AeroDataBox', async (t) => {
  t.mock.method(registry, 'findAircraft', async () => new Map());
  const calls = mockAeroDataBox([
    ['/flights/number/', [apiFlight({ aircraft: { reg: 'G-XWBA', model: 'Airbus A350-1000' } })]],
    [
      '/aircrafts/reg/',
      { firstFlightDate: '2019-07-02', deliveryDate: '2019-07-27', numSeats: 331 },
    ],
  ]);
  const [leg] = await lookupFlight('ZZ47', '2026-12-29', '2026-12-28');
  assert.equal(leg.plane.age, 7);
  assert.equal(leg.plane.type, 'Airbus A350-1000');
  assert.equal(leg.plane.seats, 331);
  assert.equal(leg.estimate, null);
  assert.ok(calls[0].includes('dateLocalRole=Departure'));
});

test('assigned US planes get their age from the FAA list without another request', async (t) => {
  t.mock.method(registry, 'findAircraft', async () => {
    return new Map([['N550DN', { year: 2023, type: 'Airbus A321neo' }]]);
  });
  const calls = mockAeroDataBox([
    ['/flights/number/', [apiFlight({ aircraft: { reg: 'N550DN', model: 'Airbus A321' } })]],
  ]);
  const [leg] = await lookupFlight('ZZ49', '2026-12-29', '2026-12-28');
  assert.equal(leg.plane.age, 3);
  assert.equal(leg.plane.type, 'Airbus A321neo');
  assert.equal(calls.length, 1);
});

test('a low quota stops past-week requests but not plane requests', async (t) => {
  t.mock.method(registry, 'findAircraft', async () => new Map());
  const headers = {
    'x-ratelimit-requests-limit': '1000',
    'x-ratelimit-requests-remaining': '10',
    'x-ratelimit-requests-reset': String(20 * 24 * 60 * 60),
  };
  const calls = [];
  globalThis.fetch = async (url) => {
    calls.push(String(url));
    const body = String(url).includes('/aircrafts/reg/')
      ? { firstFlightDate: '2016-03-01' }
      : [apiFlight({ aircraft: { reg: 'G-ZZZZ' } })];
    return Response.json(body, { headers });
  };
  const [leg] = await lookupFlight('ZZ50', '2026-12-29', '2026-12-28');
  assert.equal(leg.plane.age, 10);

  const before = calls.length;
  assert.deepEqual(await aerodatabox.getLastWeek('ZZ51', '2026-12-28'), []);
  assert.equal(calls.length, before);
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

test('a flight outside the US gets an estimate from planes that came with it', async (t) => {
  t.mock.method(registry, 'findAircraft', async (registrations) => {
    return new Map(registrations.map((reg, i) => [reg, { year: 2010 + i, type: 'Boeing 777-300' }]));
  });
  const flight = (day, reg) =>
    apiFlight({ departs: `2026-12-${day} 08:55+01:00`, aircraft: { model: 'Boeing 777', reg } });
  const week = [24, 25, 26, 27].map((day) => flight(day, `G-ST${day}`));
  const calls = mockAeroDataBox([['/flights/number/ZZ52', [...week, flight(29)]]]);
  const [leg] = await lookupFlight('ZZ52', '2026-12-29', '2026-12-28');
  assert.equal(leg.estimate.basis.scope, 'recent');
  assert.equal(leg.estimate.basis.flights, 4);
  assert.equal(calls.length, 1);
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

test('tail numbers are told apart from flight numbers', () => {
  const tails = {
    N215WN: ['N215wn', 'n-215wn', 'tail number N215WN', 'N215 WN'],
    N8772M: ['N8772M', 'n8772m'],
    N500DN: ['N5OODN'],
    N12345: ['N12345'],
    'A7-BAJ': ['A7-BAJ', 'A7BAJ', 'a7 baj'],
    'VT-TSA': ['Vt-tsa', 'vttsa'],
    '5N-ENR': ['5N-enr', '5NENR'],
    '9V-SKA': ['9VSKA'],
    'G-ZBLE': ['G-ZBLE', 'gzble'],
    'C-FTJP': ['CFTJP'],
    'D-AIMA': ['D–AIMA', 'DAIMA'],
    'B-1234': ['B-1234'],
    'RA-89001': ['RA-89001'],
    JA831A: ['JA831A'],
    HL7644: ['hl7644'],
  };
  for (const [tailNumber, examples] of Object.entries(tails)) {
    for (const example of examples) {
      assert.deepEqual(parseSearch(example), { tailNumber }, example);
    }
  }

  const flights = {
    DL1209: ['DL1209', 'Delta 1209', '1209 DL', 'DL-1209'],
    VN101: ['Vn-101'],
    N8772: ['N8 772'],
    N0123: ['N0123'],
    NK123: ['NK123'],
    B61209: ['B61209'],
    '6E5232': ['6E5232'],
    G4161: ['G4161'],
    EK541: ['EK-541'],
    TT111: ['TT111', 'TT-111'],
  };
  for (const [flightNumber, examples] of Object.entries(flights)) {
    for (const example of examples) {
      assert.deepEqual(parseSearch(example), { flightNumber }, example);
    }
  }
  for (const airline of ['Delta', 'Swiss', 'DL']) {
    assert.deepEqual(parseSearch(airline), { problem: 'noNumber' }, airline);
  }
  for (const unclear of ['', 'GH7K2P', 'hello there']) {
    assert.deepEqual(parseSearch(unclear), { problem: 'format' }, unclear);
  }
});

test('tail number lookups ask AeroDataBox only when the plane lists have no year', async (t) => {
  t.mock.method(registry, 'findAircraft', async ([registration]) => {
    const listed = { N215WN: { year: 2005, type: 'Boeing 737-700' } }[registration];
    return new Map(listed ? [[registration, listed]] : []);
  });
  const calls = mockAeroDataBox([
    ['/aircrafts/reg/VT-TST', { typeName: 'Boeing 737-800', firstFlightDate: '2012-05-01' }],
  ]);
  const listed = await lookupPlane('N215WN', '2026-12-30');
  assert.equal(listed.age, 21);
  assert.equal(calls.length, 0);

  const asked = await lookupPlane('VT-TST', '2026-12-30');
  assert.deepEqual([asked.age, asked.type], [14, 'Boeing 737-800']);
  assert.equal(await lookupPlane('VT-NUL', '2026-12-30'), null);
  assert.equal(calls.length, 2);

  globalThis.fetch = async () => new Response('', { status: 429 });
  await assert.rejects(lookupPlane('VT-OUT', '2026-12-30'), /429/);
});

test('dates AeroDataBox cannot reach are reported without a wasted request', async () => {
  const calls = mockAeroDataBox([]);
  const today = '2027-01-02';
  await assert.rejects(lookupFlight('ZZ60', '2017-05-11', today), DateOutOfRangeError);
  await assert.rejects(lookupFlight('ZZ60', '2029-05-11', today), DateOutOfRangeError);
  assert.equal(calls.length, 0);

  globalThis.fetch = async () => new Response('', { status: 400 });
  await assert.rejects(lookupFlight('ZZ61', '2026-03-01', today), DateOutOfRangeError);
  await assert.rejects(lookupFlight('ZZ61', '2026-12-01', today), /HTTP 400/);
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
  assert.equal(demo.data.legs[0].plane.age, 10);

  const noAirline = await post({ flightNumber: '1234', date: '2025-01-01' });
  assert.equal(noAirline.status, 400);
  assert.match(noAirline.data.message, /Add the airline/);
  const badDate = await post({ flightNumber: 'DL47', date: '2026-02-31' });
  assert.equal(badDate.data.message, 'Choose the date of your flight.');
  assert.equal((await post({ flightNumber: { a: 1 }, date: 5 })).status, 400);
  assert.equal((await post({ flightNumber: 'x'.repeat(500), date: '2025-01-01' })).status, 400);

  t.mock.property(config, 'rapidApiKey', 'test');
  mockAeroDataBox([]);
  const daysFromNow = (days) =>
    new Date(Date.now() + days * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
  await post({ flightNumber: 'Delta 323', date: daysFromNow(-100) });
  const tooOld = await post({ flightNumber: 'CX888', date: '2017-05-11' });
  assert.match(tooOld.data.message, /too long ago/);
  const tooFarAhead = await post({ flightNumber: 'CX888', date: daysFromNow(500) });
  assert.match(tooFarAhead.data.message, /too far ahead/);
  t.mock.method(registry, 'findAircraft', async () => new Map([['N215WN', { year: 2005 }]]));
  const tail = await post({ flightNumber: 'n215wn', date: '' });
  assert.equal(tail.data.tailNumber, 'N215WN');
  assert.equal(tail.data.plane.year, 2005);
  const noPlane = await post({ flightNumber: 'G-NONE', date: '' });
  assert.match(noPlane.data.message, /tail number/);

  assert.deepEqual(
    logged.map((line) => [line.typed, line.flightNumber || line.tailNumber, line.result]),
    [
      ['1234', null, 'invalid: noAirline'],
      ['DL47', 'DL47', 'invalid: date'],
      [null, null, 'invalid: format'],
      ['x'.repeat(40), null, 'invalid: format'],
      ['Delta 323', 'DL323', 'no flight'],
      ['CX888', 'CX888', 'date out of range'],
      ['CX888', 'CX888', 'date out of range'],
      ['n215wn', 'N215WN', 'plane'],
      ['G-NONE', 'G-NONE', 'no plane'],
    ],
  );
});
