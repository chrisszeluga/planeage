// Builds data/planes.csv from the FAA registry: each US plane's number, build year
// and model. The FAA file is about 200 MB, too slow to read during a lookup.
const fs = require('fs');
const fsp = require('fs/promises');
const path = require('path');
const readline = require('readline');
const AdmZip = require('adm-zip');
const config = require('../lib/config');
const { splitCsvLine } = require('../lib/csv');
const { typeFromFaaModel } = require('../lib/aircraft-types');
const { save } = require('../lib/storage');
const { downloadToFile } = require('./download');

const FAA_ZIP_URL = 'https://registry.faa.gov/database/ReleasableAircraft.zip';
const MASTER = { N_NUMBER: 0, MODEL_CODE: 2, YEAR: 4, AIRWORTHY: 23, KIT_MAKER: 31, KIT_MODEL: 32 };
const ACFTREF = { MODEL_CODE: 0, MAKER: 1, MODEL: 2 };
// A cut-off download must never replace a good list. The registry has about 300,000 planes.
const MIN_PLANES = 200000;

function extract(zip, name, dir) {
  const entry = zip.getEntries().find((e) => e.entryName.toLowerCase() === name.toLowerCase());
  if (!entry) throw new Error(`${name} is missing from the FAA zip`);
  zip.extractEntryTo(entry, dir, false, true);
  return path.join(dir, entry.name);
}

async function* readRows(filePath) {
  const input = fs.createReadStream(filePath, 'utf8');
  let isHeader = true;
  for await (const line of readline.createInterface({ input, crlfDelay: Infinity })) {
    if (!isHeader) yield splitCsvLine(line).map((value) => value.trim());
    isHeader = false;
  }
}

// Some FAA rows have no build year. The airworthiness date is the next best source.
function buildYear(row) {
  const year = Number(row[MASTER.YEAR]) || Number((row[MASTER.AIRWORTHY] || '').slice(0, 4));
  return year >= 1900 ? year : '';
}

async function buildPlaneList(masterPath, acftrefPath) {
  const models = new Map();
  for await (const row of readRows(acftrefPath)) models.set(row[ACFTREF.MODEL_CODE], row);

  const lines = [];
  for await (const row of readRows(masterPath)) {
    const ref = models.get(row[MASTER.MODEL_CODE]);
    const maker = ref ? ref[ACFTREF.MAKER] : row[MASTER.KIT_MAKER];
    const model = ref ? ref[ACFTREF.MODEL] : row[MASTER.KIT_MODEL];
    const type = typeFromFaaModel(model) || [maker, model].filter(Boolean).join(' ');
    if (row[MASTER.N_NUMBER]) lines.push(`${row[MASTER.N_NUMBER]},${buildYear(row)},${type}`);
  }
  return lines;
}

async function refreshFaa() {
  await fsp.mkdir(config.dataDir, { recursive: true });
  const tempDir = await fsp.mkdtemp(path.join(config.dataDir, 'faa-'));
  try {
    const zipPath = path.join(tempDir, 'faa.zip');
    console.log('Downloading the FAA registry.');
    await downloadToFile(FAA_ZIP_URL, zipPath);

    const zip = new AdmZip(zipPath);
    const lines = await buildPlaneList(
      extract(zip, 'MASTER.txt', tempDir),
      extract(zip, 'ACFTREF.txt', tempDir),
    );
    if (lines.length < MIN_PLANES) throw new Error(`The FAA file has only ${lines.length} planes`);
    await save('planes.csv', lines.join('\n'), 'text/csv; charset=utf-8');
    console.log(`Saved ${lines.length} planes from the FAA registry.`);
  } finally {
    await fsp.rm(tempDir, { recursive: true, force: true });
  }
}

module.exports = { refreshFaa, buildPlaneList };
