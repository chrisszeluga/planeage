const fs = require('fs');
const path = require('path');
const config = require('./config');

const HISTORY_CACHE_MS = 6 * 60 * 60 * 1000;
const READ_CHUNK_BYTES = 256 * 1024;

let storageClient = null;
function gcsBucket() {
  if (!config.bucket) throw new Error('GCS_BUCKET is required when FAA_DATA_BACKEND=gcs');
  if (!storageClient) {
    const { Storage } = require('@google-cloud/storage');
    storageClient = new Storage();
  }
  return storageClient.bucket(config.bucket);
}

function isMissing(err) {
  return Boolean(err) && (err.code === 'ENOENT' || err.code === 404);
}

function localSource(filePath) {
  return {
    createReadStream: () =>
      fs.createReadStream(filePath, { encoding: 'utf8', highWaterMark: READ_CHUNK_BYTES }),
  };
}

function gcsSource(objectName) {
  return {
    createReadStream: () => gcsBucket().file(objectName).createReadStream().setEncoding('utf8'),
  };
}

async function readGcsJson(objectName) {
  const [body] = await gcsBucket().file(objectName).download();
  return JSON.parse(body.toString('utf8'));
}

let manifest = null;
let manifestReadAt = 0;

async function faaSources() {
  if (config.backend !== 'gcs') {
    return {
      master: localSource(path.join(config.dataDir, 'master.csv')),
      acftref: localSource(path.join(config.dataDir, 'acftref.csv')),
    };
  }

  if (!manifest || Date.now() - manifestReadAt > config.manifestCacheMs) {
    manifest = await readGcsJson(config.faaManifest);
    manifestReadAt = Date.now();
  }
  return { master: gcsSource(manifest.master), acftref: gcsSource(manifest.acftref) };
}

const historyCache = new Map();

// Returns the flight history for one airline, or null if the government data
// doesn't cover that airline.
async function readHistory(airline) {
  if (!/^[A-Z0-9]{2}$/.test(airline || '')) return null;

  const cached = historyCache.get(airline);
  if (cached && Date.now() - cached.readAt < HISTORY_CACHE_MS) return cached.history;

  let history = null;
  try {
    history =
      config.backend === 'gcs'
        ? await readGcsJson(`${config.historyPrefix}/${airline}.json`)
        : JSON.parse(
            await fs.promises.readFile(
              path.join(config.dataDir, 'history', `${airline}.json`),
              'utf8',
            ),
          );
  } catch (err) {
    if (!isMissing(err)) throw err;
  }
  historyCache.set(airline, { history, readAt: Date.now() });
  return history;
}

module.exports = { faaSources, gcsBucket, isMissing, localSource, readHistory };
