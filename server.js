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
const { body, validationResult } = require('express-validator');
const helmet = require('helmet');
const config = require('./lib/config');
const { lookupFlight } = require('./lib/lookup');
const { readPlanes } = require('./lib/storage');

const app = express();

const MESSAGES = {
  invalidInput: 'Enter a flight number like AA1234 and a valid date.',
  serverError: 'Something went wrong on our end. Please try again.',
  notFound: 'Not found.',
  unavailable: 'Flight details are unavailable right now. Please try again in a few minutes.',
  noFlight: 'We couldn’t find that flight on that date. Check the number, or try a nearby date.',
};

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
        age: { years: 10, months: null },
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
  return res.status(415).json({ ok: false, message: MESSAGES.invalidInput });
}

function isRealDate(value) {
  const parsed = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().startsWith(value);
}

const validateCheckFlight = [
  body('flightNumber')
    .isString()
    .customSanitizer((value) => String(value).replace(/\s+/g, '').toUpperCase())
    .matches(/^([A-Z][A-Z0-9]|[0-9][A-Z]|[A-Z]{3})\d{1,4}[A-Z]?$/),
  body('date')
    .isString()
    .trim()
    .matches(/^\d{4}-\d{2}-\d{2}$/)
    .bail()
    .custom(isRealDate),
];

app.post(
  '/check-flight',
  checkFlightLimiter,
  requireJson,
  validateCheckFlight,
  async (req, res) => {
    if (!validationResult(req).isEmpty()) {
      return res.status(400).json({ ok: false, message: MESSAGES.invalidInput });
    }
    const { flightNumber, date } = req.body;

    if (flightNumber === DEMO_FLIGHT.flightNumber && date === DEMO_FLIGHT.date) {
      return res.json({ ok: true, ...DEMO_FLIGHT });
    }
    if (!config.rapidApiKey) {
      console.error('RAPIDAPI_KEY is not set.');
      return res.status(500).json({ ok: false, message: MESSAGES.serverError });
    }

    try {
      const legs = await lookupFlight(flightNumber, date);
      if (legs.length === 0) return res.json({ ok: false, message: MESSAGES.noFlight });
      return res.json({ ok: true, flightNumber, date, legs });
    } catch (err) {
      console.error('Lookup failed:', err);
      return res.json({ ok: false, message: MESSAGES.unavailable });
    }
  },
);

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
    return res.status(400).json({ ok: false, message: MESSAGES.invalidInput });
  }
  console.error(err && err.stack ? err.stack : String(err));
  res.status(500).json({ ok: false, message: MESSAGES.serverError });
});

if (require.main === module) {
  app.listen(config.port, () => {
    console.log(`PlaneAge listening on http://localhost:${config.port}`);
  });
  // Loading the plane list now keeps the first lookup fast.
  readPlanes().catch((err) => console.error('Could not load the FAA plane list:', err));
}

module.exports = { app, isRealDate };
