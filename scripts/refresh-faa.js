// Replaces data/master.csv and data/acftref.csv with the current FAA registry.
const fsp = require('fs/promises');
const path = require('path');
const AdmZip = require('adm-zip');
const config = require('../lib/config');
const { gcsBucket } = require('../lib/storage');
const { downloadToFile } = require('./download');

const FAA_ZIP_URL = 'https://registry.faa.gov/database/ReleasableAircraft.zip';
// A truncated or empty download must never replace a good file.
const FILES = [
  { entry: 'MASTER.txt', name: 'master', minBytes: 100 * 1024 * 1024 },
  { entry: 'ACFTREF.txt', name: 'acftref', minBytes: 5 * 1024 * 1024 },
];

async function extract(zip, { entry, minBytes }, dir) {
  const match = zip.getEntries().find((e) => e.entryName.toLowerCase() === entry.toLowerCase());
  if (!match) throw new Error(`${entry} is missing from the FAA zip`);
  zip.extractEntryTo(match, dir, false, true);
  const extracted = path.join(dir, match.name);
  const { size } = await fsp.stat(extracted);
  if (size < minBytes) throw new Error(`${entry} is only ${size} bytes`);
  return extracted;
}

async function upload(stamp) {
  const manifest = { updatedAt: new Date().toISOString() };
  for (const { name } of FILES) {
    const destination = `${config.faaPrefix}/${name}-${stamp}.csv`;
    await gcsBucket().upload(path.join(config.dataDir, `${name}.csv`), {
      destination,
      metadata: { contentType: 'text/plain; charset=utf-8' },
    });
    manifest[name] = destination;
  }
  // The web service reads the manifest, so it is written last.
  await gcsBucket()
    .file(config.faaManifest)
    .save(`${JSON.stringify(manifest, null, 2)}\n`, {
      resumable: false,
      contentType: 'application/json; charset=utf-8',
    });
  console.log(`Published gs://${config.bucket}/${config.faaManifest}.`);
}

async function refreshFaa() {
  await fsp.mkdir(config.dataDir, { recursive: true });
  const tempDir = await fsp.mkdtemp(path.join(config.dataDir, 'faa-'));
  try {
    const zipPath = path.join(tempDir, 'faa.zip');
    console.log('Downloading the FAA registry.');
    await downloadToFile(FAA_ZIP_URL, zipPath);

    // Both files are checked before either one is replaced.
    const zip = new AdmZip(zipPath);
    const extracted = [];
    for (const file of FILES) extracted.push([await extract(zip, file, tempDir), file.name]);
    for (const [from, name] of extracted) {
      await fsp.rename(from, path.join(config.dataDir, `${name}.csv`));
    }
    console.log('FAA registry updated.');

    if (config.bucket) {
      await upload(new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+/, ''));
    }
  } finally {
    await fsp.rm(tempDir, { recursive: true, force: true });
  }
}

module.exports = { refreshFaa };
