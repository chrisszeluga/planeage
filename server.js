if (require.main === module) {
  process.env.DOTENV_CONFIG_QUIET = 'true';
  require('dotenv').config();
}

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const express = require('express');
const { rateLimit } = require('express-rate-limit');
const helmet = require('helmet');
const config = require('./lib/config');
const { DateOutOfRangeError } = require('./lib/aerodatabox');
const { lookupFlight, lookupPlane } = require('./lib/lookup');
const { readLists } = require('./lib/registry');
const { parseSearch } = require('./lib/search');

const app = express();

const MESSAGES = {
  badRequest: 'Something was wrong with that request. Reload the page and try again.',
  serverError: 'Something went wrong on our end. Please try again.',
  notFound: 'Not found.',
  unavailable: 'Flight details are unavailable right now. Please try again in a few minutes.',
  noFlight: 'We couldn’t find that flight on that date. Check the number, or try a nearby date.',
  tooOld:
    'That flight was too long ago for us to look up. We go back up to a year. If you know the tail number, enter that instead.',
  tooFarAhead: 'That date is too far ahead for us to look up. Try one within the next year.',
  noPlane: 'We couldn’t find a plane with that tail number. Check it, or try your flight number.',
};

// One for each problem parseSearch can return, plus the date.
const INVALID_MESSAGES = {
  noAirline: 'Add the airline before the number, like AA1234 for American.',
  noNumber: 'Add the flight number after the airline, like AA1234.',
  tooLong: 'That number is too long. Use the airline code and up to 4 digits, like AA1234.',
  unknownAirline:
    'We don’t recognize that airline name. Use its 2-character code, like AA1234 for American.',
  format:
    'Enter a flight number like AA1234 or a tail number like N8772M. Your flight number is in your booking email.',
  date: 'Choose the date of your flight.',
};
const MAX_LOGGED_LENGTH = 40;

// Lets people try the app without using an API call.
const DEMO_FLIGHT = {
  flightNumber: 'TT111',
  date: '2025-01-01',
  legs: [
    {
      from: { code: 'TAT', city: 'Tatooine' },
      to: { code: 'YAV', city: 'Yavin 4' },
      airline: 'Rebel Alliance',
      departs: '2025-01-01 09:00',
      scheduledType: null,
      plane: {
        registration: 'TT-111',
        type: 'Incom Corporation T-65B X-wing Starfighter',
        year: 2015,
        age: 10,
        firstFlight: null,
        delivered: null,
        seats: 1,
      },
      estimate: null,
    },
  ],
};

if (config.trustProxy) {
  const { trustProxy } = config;
  app.set('trust proxy', /^\d+$/.test(trustProxy) ? Number(trustProxy) : trustProxy);
}

app.use(express.json({ limit: '10kb' }));
app.disable('x-powered-by');

app.use((req, res, next) => {
  res.locals.cspNonce = crypto.randomBytes(16).toString('base64');
  next();
});

const helmetOptions = {
  contentSecurityPolicy: {
    useDefaults: false,
    directives: {
      defaultSrc: ["'self'"],
      baseUri: ["'self'"],
      formAction: ["'self'"],
      frameAncestors: ["'none'"],
      objectSrc: ["'none'"],
      scriptSrc: ["'self'", (req, res) => `'nonce-${res.locals.cspNonce}'`],
      styleSrc: ["'self'"],
      imgSrc: ["'self'", 'data:'],
      connectSrc: ["'self'"],
      manifestSrc: ["'self'"],
      upgradeInsecureRequests: [],
    },
  },
  crossOriginEmbedderPolicy: false,
};
if (!config.isProd) helmetOptions.hsts = false;

app.use(helmet(helmetOptions));

const publicDir = path.join(__dirname, 'public');
const indexHtmlPath = path.join(publicDir, 'index.html');
const notFoundHtmlPath = path.join(publicDir, '404.html');

const indexHtml = fs.readFileSync(indexHtmlPath, 'utf8');
const notFoundHtml = fs.readFileSync(notFoundHtmlPath, 'utf8');

// Added to script and style URLs so browsers fetch new versions after a deploy.
const assetVersion = ['app.js', 'styles.css']
  .reduce(
    (hash, name) => hash.update(fs.readFileSync(path.join(publicDir, name))),
    crypto.createHash('sha256'),
  )
  .digest('hex')
  .slice(0, 10);

function originFromRequest(req) {
  const host = req.get('host');
  const protocol = req.protocol || 'http';
  return `${protocol}://${host}`;
}

function applySeoPlaceholders(html, { origin, canonicalUrl, nonce }) {
  return String(html)
    .replaceAll('__ORIGIN__', origin)
    .replaceAll('__CANONICAL__', canonicalUrl)
    .replaceAll('__ASSET_VERSION__', assetVersion)
    .replaceAll('__CSP_NONCE__', nonce || '');
}

function preferredCompression(req) {
  const header = String(req.headers['accept-encoding'] || '');
  if (header.includes('br')) return 'br';
  if (header.includes('gzip')) return 'gzip';
  return null;
}

function sendCompressibleUtf8(req, res, { status = 200, body, contentType, cacheControl }) {
  const text = String(body || '');
  const encoding = preferredCompression(req);
  const buf = Buffer.from(text, 'utf8');

  res.setHeader('Content-Type', contentType);
  if (cacheControl) res.setHeader('Cache-Control', cacheControl);

  if (!encoding || buf.length < 1024) {
    return res.status(status).send(text);
  }

  const compressed =
    encoding === 'br' ? zlib.brotliCompressSync(buf) : zlib.gzipSync(buf, { level: 9 });

  res.setHeader('Content-Encoding', encoding);
  res.setHeader('Vary', 'Accept-Encoding');
  return res.status(status).send(compressed);
}

app.get(['/', '/index.html'], (req, res) => {
  const origin = originFromRequest(req);
  const canonicalUrl = `${origin}/`;
  const nonce = res.locals.cspNonce;

  const html = applySeoPlaceholders(indexHtml, { origin, canonicalUrl, nonce });

  return sendCompressibleUtf8(req, res, {
    status: 200,
    body: html,
    contentType: 'text/html; charset=utf-8',
    cacheControl: 'no-store',
  });
});

app.get('/robots.txt', (req, res) => {
  const origin = originFromRequest(req);
  const sitemapUrl = `${origin}/sitemap.xml`;
  const body = `User-agent: *\nAllow: /\nSitemap: ${sitemapUrl}\n`;

  return sendCompressibleUtf8(req, res, {
    status: 200,
    body,
    contentType: 'text/plain; charset=utf-8',
    cacheControl: 'public, max-age=3600',
  });
});

app.get('/sitemap.xml', (req, res) => {
  const origin = originFromRequest(req);
  const canonicalUrl = `${origin}/`;
  const lastmod = new Date().toISOString().slice(0, 10);

  const body =
    `<?xml version="1.0" encoding="UTF-8"?>\n` +
    `<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n` +
    `  <url>\n` +
    `    <loc>${canonicalUrl}</loc>\n` +
    `    <lastmod>${lastmod}</lastmod>\n` +
    `  </url>\n` +
    `</urlset>\n`;

  return sendCompressibleUtf8(req, res, {
    status: 200,
    body,
    contentType: 'application/xml; charset=utf-8',
    cacheControl: 'public, max-age=3600',
  });
});

app.use(
  express.static(publicDir, {
    index: false,
    maxAge: config.isProd ? '1h' : 0,
    setHeaders(res, filePath) {
      if (filePath.endsWith('.html')) res.setHeader('Cache-Control', 'no-store');
    },
  }),
);

const checkFlightLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 10,
  standardHeaders: true,
  legacyHeaders: false,
  message: { ok: false, message: 'Too many lookups. Please wait a minute and try again.' },
});

function requireJson(req, res, next) {
  if (req.is('application/json')) return next();
  return res.status(415).json({ ok: false, message: MESSAGES.badRequest });
}

function isRealDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().startsWith(value);
}

// One line per lookup, to show what people type and how it turned out. Google
// Cloud deletes these after 30 days. The length limit keeps each line small.
function logLookup({ typed, date, flightNumber = null, tailNumber = null, result }) {
  const cut = (value) => (typeof value === 'string' ? value.slice(0, MAX_LOGGED_LENGTH) : null);
  console.log(
    JSON.stringify({
      message: 'Lookup',
      typed: cut(typed),
      flightNumber,
      tailNumber,
      date: cut(date),
      result,
    }),
  );
}

function resultType(legs) {
  if (legs.length === 0) return 'no flight';
  if (legs.some((leg) => leg.plane)) return 'plane';
  return legs.some((leg) => leg.estimate) ? 'estimate' : 'no estimate';
}

// A tail number names the plane, so the date isn't needed. The age is as of today.
async function answerTailNumber(tailNumber) {
  const plane = await lookupPlane(tailNumber, new Date().toISOString().slice(0, 10));
  if (!plane) return { result: 'no plane', body: { ok: false, message: MESSAGES.noPlane } };
  return { result: 'plane', body: { ok: true, tailNumber, plane } };
}

async function answerFlight(flightNumber, date) {
  const legs = await lookupFlight(flightNumber, date);
  const result = resultType(legs);
  if (legs.length === 0) return { result, body: { ok: false, message: MESSAGES.noFlight } };
  return { result, body: { ok: true, flightNumber, date, legs } };
}

app.post('/check-flight', checkFlightLimiter, requireJson, async (req, res) => {
  const { flightNumber: typed, date } = req.body || {};
  const search = parseSearch(typeof typed === 'string' ? typed : '');
  const { flightNumber, tailNumber } = search;
  const invalid = search.problem || (tailNumber || isRealDate(date) ? null : 'date');
  const lookup = { typed, date, flightNumber, tailNumber };
  if (invalid) {
    logLookup({ ...lookup, result: `invalid: ${invalid}` });
    return res.status(400).json({ ok: false, message: INVALID_MESSAGES[invalid] });
  }

  if (flightNumber === DEMO_FLIGHT.flightNumber && date === DEMO_FLIGHT.date) {
    return res.json({ ok: true, ...DEMO_FLIGHT });
  }
  if (!config.rapidApiKey) {
    console.error('RAPIDAPI_KEY is not set.');
    return res.status(500).json({ ok: false, message: MESSAGES.serverError });
  }

  try {
    const { result, body } = tailNumber
      ? await answerTailNumber(tailNumber)
      : await answerFlight(flightNumber, date);
    logLookup({ ...lookup, result });
    return res.json(body);
  } catch (err) {
    if (err instanceof DateOutOfRangeError) {
      logLookup({ ...lookup, result: 'date out of range' });
      const isPast = date < new Date().toISOString().slice(0, 10);
      return res.json({ ok: false, message: isPast ? MESSAGES.tooOld : MESSAGES.tooFarAhead });
    }
    logLookup({ ...lookup, result: 'failed' });
    console.error('Lookup failed:', err);
    return res.json({ ok: false, message: MESSAGES.unavailable });
  }
});

function shouldServeHtml404(req) {
  if (req.method !== 'GET' && req.method !== 'HEAD') return false;
  if (path.extname(req.path)) return false;
  return req.accepts(['html', 'json']) === 'html';
}

app.use((req, res) => {
  if (shouldServeHtml404(req)) {
    const origin = originFromRequest(req);
    const canonicalUrl = `${origin}/`;
    const nonce = res.locals.cspNonce;

    const html = applySeoPlaceholders(notFoundHtml, { origin, canonicalUrl, nonce });

    res.setHeader('X-Robots-Tag', 'noindex');
    return sendCompressibleUtf8(req, res, {
      status: 404,
      body: html,
      contentType: 'text/html; charset=utf-8',
      cacheControl: 'no-store',
    });
  }
  res.status(404).json({ ok: false, message: MESSAGES.notFound });
});

app.use((err, req, res, _next) => {
  if (err && err.type === 'entity.parse.failed') {
    return res.status(400).json({ ok: false, message: MESSAGES.badRequest });
  }
  console.error(err && err.stack ? err.stack : String(err));
  res.status(500).json({ ok: false, message: MESSAGES.serverError });
});

if (require.main === module) {
  app.listen(config.port, () => {
    console.log(`PlaneAge listening on http://localhost:${config.port}`);
  });
  // Loading the plane list now keeps the first lookup fast.
  readLists().catch((err) => console.error('Could not load the plane lists:', err));
}

module.exports = { app, isRealDate };
