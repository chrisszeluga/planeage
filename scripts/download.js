const fs = require('fs');
const fsp = require('fs/promises');
const https = require('https');
const { pipeline } = require('stream/promises');

const TIMEOUT_MS = 2 * 60 * 1000;
const MAX_REDIRECTS = 5;

class DownloadError extends Error {
  constructor(url, status) {
    super(`Download failed with HTTP ${status}: ${url}`);
    this.status = status;
  }
}

function request(url) {
  return new Promise((resolve, reject) => {
    const req = https.get(url, resolve);
    req.setTimeout(TIMEOUT_MS, () => req.destroy(new Error(`Download timed out: ${url}`)));
    req.on('error', reject);
  });
}

async function downloadToFile(url, filePath, redirectsLeft = MAX_REDIRECTS) {
  const response = await request(url);
  const { statusCode, headers } = response;

  if (statusCode >= 300 && statusCode < 400 && headers.location && redirectsLeft > 0) {
    response.resume();
    return downloadToFile(new URL(headers.location, url).toString(), filePath, redirectsLeft - 1);
  }
  if (statusCode !== 200) {
    response.resume();
    throw new DownloadError(url, statusCode);
  }

  try {
    await pipeline(response, fs.createWriteStream(filePath));
  } catch (err) {
    await fsp.rm(filePath, { force: true });
    throw err;
  }
}

// For files small enough to hold in memory.
async function download(url) {
  const response = await fetch(url, { signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (!response.ok) throw new DownloadError(url, response.status);
  return Buffer.from(await response.arrayBuffer());
}

module.exports = { download, downloadToFile, DownloadError };
