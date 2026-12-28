const path = require('path');

function text(name, fallback = '') {
  return String(process.env[name] || '').trim() || fallback;
}

function number(name, fallback) {
  const n = Number(text(name) || NaN);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

function flag(name) {
  return ['1', 'true', 'yes', 'on'].includes(text(name).toLowerCase());
}

const bucket = text('GCS_BUCKET');

module.exports = {
  isProd: process.env.NODE_ENV === 'production',
  port: number('PORT', 3000),
  trustProxy: text('TRUST_PROXY'),
  debug: flag('PLANEAGE_DEBUG'),
  rapidApiKey: text('RAPIDAPI_KEY'),
  rapidApiTimeoutMs: number('RAPIDAPI_TIMEOUT_MS', 10000),
  dataDir: path.resolve(text('FAA_DATA_DIR', path.join(__dirname, '..', 'data'))),
  backend: text('FAA_DATA_BACKEND', bucket ? 'gcs' : 'local').toLowerCase(),
  bucket,
  faaPrefix: text('GCS_PREFIX', 'faa').replace(/^\/+|\/+$/g, ''),
  faaManifest: text('GCS_MANIFEST_OBJECT', 'faa/current.json').replace(/^\/+/, ''),
  historyPrefix: 'history',
  manifestCacheMs: number('GCS_MANIFEST_CACHE_MS', 60 * 1000),
};
