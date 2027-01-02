// Builds data/planes-world.csv from VRS standing-data, a public list of planes
// worldwide kept by Virtual Radar Server users.
const AdmZip = require('adm-zip');
const { splitCsvLine } = require('../lib/csv');
const { typeFromRegisterModel } = require('../lib/aircraft-types');
const { LISTS } = require('../lib/registry');
const { save } = require('../lib/storage');
const { download } = require('./download');
const { readTable, toPlaneList } = require('./plane-list');

const ZIP_URL = 'https://codeload.github.com/vradarserver/standing-data/zip/refs/heads/main';
const PLANE_FILE = /^[^/]+\/aircraft\/schema-01\/.+\.csv$/;
const COLUMNS = ['Registration', 'Manufacturer', 'Model', 'YearBuilt'];
// In December 2026, 14,806 planes had a build year. Far fewer means something broke.
const MIN_PLANES = 12000;

function readPlaneFiles(zip) {
  return zip
    .getEntries()
    .filter((entry) => PLANE_FILE.test(entry.entryName))
    .flatMap((entry) => readTable(entry.getData().toString('utf8'), splitCsvLine, COLUMNS))
    .map((row) => ({
      registration: row.Registration,
      year: row.YearBuilt,
      type: typeFromRegisterModel(row.Manufacturer, row.Model),
    }));
}

async function refreshWorld() {
  console.log('Downloading the worldwide plane list.');
  const lines = toPlaneList(readPlaneFiles(new AdmZip(await download(ZIP_URL))));
  if (lines.length < MIN_PLANES) {
    throw new Error(`The worldwide list has only ${lines.length} planes`);
  }
  await save(LISTS.world, lines.join('\n'), 'text/csv; charset=utf-8');
  console.log(`Saved ${lines.length} planes from the worldwide list.`);
}

module.exports = { refreshWorld, readPlaneFiles };
