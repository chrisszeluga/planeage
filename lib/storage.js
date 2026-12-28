const fs = require('fs/promises');
const path = require('path');
const config = require('./config');

const CACHE_MS = 6 * 60 * 60 * 1000;

let storageClient = null;
function bucketFile(name) {
  if (!config.bucket) throw new Error('GCS_BUCKET is required when FAA_DATA_BACKEND=gcs');
  if (!storageClient) {
    const { Storage } = require('@google-cloud/storage');
    storageClient = new Storage();
  }
  return storageClient.bucket(config.bucket).file(name);
}

// Resolves to null when the file doesn't exist.
async function readText(name) {
  try {
    if (config.backend !== 'gcs') {
      return await fs.readFile(path.join(config.dataDir, name), 'utf8');
    }
    const [body] = await bucketFile(name).download();
    return body.toString('utf8');
  } catch (err) {
    if (err.code === 'ENOENT' || err.code === 404) return null;
    throw err;
  }
}

const cache = new Map();

// Caches the promise, so lookups that arrive together share one read.
function readCached(name, parse) {
  const cached = cache.get(name);
  if (cached && Date.now() - cached.readAt < CACHE_MS) return cached.value;

  const value = readText(name).then((text) => {
    if (text !== null) return parse(text);
    cache.delete(name);
    return null;
  });
  value.catch(() => cache.delete(name));
  cache.set(name, { value, readAt: Date.now() });
  return value;
}

// The FAA plane list made by scripts/refresh-faa.js, or null if it's missing.
function readPlanes() {
  return readCached('planes.csv', (text) => text);
}

// Returns the flight history for one airline, or null if the government data
// doesn't cover that airline.
async function readHistory(airline) {
  if (!/^[A-Z0-9]{2}$/.test(airline || '')) return null;
  return readCached(`history/${airline}.json`, JSON.parse);
}

// Replaces the file in one step, on disk and in Cloud Storage when it's set up.
async function save(name, body, contentType) {
  const target = path.join(config.dataDir, name);
  await fs.mkdir(path.dirname(target), { recursive: true });
  await fs.writeFile(`${target}.tmp`, body);
  await fs.rename(`${target}.tmp`, target);
  if (config.bucket) await bucketFile(name).save(body, { resumable: false, contentType });
  cache.delete(name);
}

module.exports = { readHistory, readPlanes, save };
