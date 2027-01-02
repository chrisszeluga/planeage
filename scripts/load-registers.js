// Builds data/planes-registers.csv from the Irish, Indian, Norwegian and Swedish
// registers. This was a one-time load, so the weekly refresh doesn't run it.
// Owner names and addresses in these files are never saved.
const AdmZip = require('adm-zip');
const { splitCsvLine } = require('../lib/csv');
const { typeFromRegisterModel } = require('../lib/aircraft-types');
const { LISTS } = require('../lib/registry');
const { save } = require('../lib/storage');
const { download } = require('./download');
const { readTable, toPlaneList } = require('./plane-list');

const XML_ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

// `min` is well under each register's size, so a cut-off or changed file is refused.
const REGISTERS = [
  {
    country: 'Ireland',
    // The last file Ireland published before it moved the register behind a web app.
    url: 'https://www.iaa.ie/docs/default-source/publications/aircraft-registration/all-registered---september---2025---adjusted.xlsx?sfvrsn=cf3fe6_3',
    min: 1000,
    read: readIreland,
  },
  {
    country: 'India',
    url: 'https://raw.githubusercontent.com/Nik-code/vtaircrafts/main/data/latest/aircraft.csv',
    min: 700,
    read: readIndia,
  },
  {
    country: 'Norway',
    url: 'https://data.caa.no/nlr/norgesluftfartoyregister.json',
    min: 800,
    read: readNorway,
  },
  {
    country: 'Sweden',
    url: 'https://raw.githubusercontent.com/civictechsweden/oppna-luftfartygsregistret/master/register_light.json',
    min: 2000,
    read: readSweden,
  },
];

function xmlText(xml) {
  return [...xml.matchAll(/<t\b[^>]*>([^<]*)<\/t>/g)]
    .map(([, text]) => text.replace(/&(amp|lt|gt|quot|apos);/g, (_, name) => XML_ENTITIES[name]))
    .join('');
}

// Reads the first sheet of an .xlsx file as one { A, B, C... } object per row.
function readSheet(file) {
  const zip = new AdmZip(file);
  const shared = [...zip.readAsText('xl/sharedStrings.xml').matchAll(/<si>.*?<\/si>/gs)].map(
    ([item]) => xmlText(item),
  );
  const sheet = zip.readAsText('xl/worksheets/sheet1.xml');
  return [...sheet.matchAll(/<row\b.*?<\/row>/gs)].map(([row]) => {
    // Empty cells close themselves ("<c r="H5"/>") and have to be skipped.
    const cells = row.matchAll(/<c r="([A-Z]+)\d+"([^>]*)(?<!\/)><v>([^<]*)<\/v>/g);
    return Object.fromEntries(
      [...cells].map(([, column, attributes, value]) => [
        column,
        attributes.includes('t="s"') ? shared[value] : value,
      ]),
    );
  });
}

function readIreland(file) {
  const rows = readSheet(file);
  const header = rows.find((row) => row.A === 'Registration Mark');
  if (header?.B !== 'Aircraft producer' || header.G !== 'Year of Manufacture') {
    throw new Error('The Irish register has changed its columns');
  }
  return rows
    .filter((row) => /^EI-/.test(row.A))
    .map((row) => ({
      registration: row.A,
      year: row.G,
      type: typeFromRegisterModel(row.B, row.C),
    }));
}

function readIndia(file) {
  const columns = ['reg', 'type_manufacturer', 'model', 'year_of_manufacture'];
  return readTable(file.toString('utf8'), splitCsvLine, columns).map((row) => ({
    registration: row.reg,
    year: row.year_of_manufacture,
    type: typeFromRegisterModel(row.type_manufacturer, row.model),
  }));
}

function readNorway(file) {
  return JSON.parse(file).data.map((plane) => ({
    registration: plane.Registreringsmerke,
    year: plane['Byggeår'],
    type: typeFromRegisterModel(plane.Produsent, plane.Type),
  }));
}

// The Swedish file keeps planes that have left the register, marked "Avregistrerad".
function readSweden(file) {
  return JSON.parse(file)
    .filter((plane) => !plane.Avregistrerad)
    .map((plane) => ({
      registration: plane.code,
      year: plane['Tillverkningsår'],
      type: typeFromRegisterModel('', plane.Luftfartygstyp),
    }));
}

async function loadRegisters() {
  const lines = [];
  for (const { country, url, min, read } of REGISTERS) {
    const planes = toPlaneList(read(await download(url)));
    if (planes.length < min) throw new Error(`${country} has only ${planes.length} planes`);
    console.log(`Read ${planes.length} planes from ${country}.`);
    lines.push(...planes);
  }
  await save(LISTS.registers, lines.join('\n'), 'text/csv; charset=utf-8');
  console.log(`Saved ${lines.length} planes from four registers.`);
}

if (require.main === module) {
  loadRegisters().catch((err) => {
    console.error(err);
    process.exitCode = 1;
  });
}

module.exports = { readIreland, readIndia, readNorway, readSweden };
