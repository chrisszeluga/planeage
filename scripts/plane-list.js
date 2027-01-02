const { toKey } = require('../lib/registry');

function isBuildYear(year) {
  return year >= 1900 && year <= new Date().getUTCFullYear() + 1;
}

// Turns { registration, year, type } planes into the lines lib/registry.js searches.
// Registrations get reused. When a source has two build years for one, neither is
// kept and the lookup asks AeroDataBox.
function toPlaneList(planes) {
  const years = new Map();
  const lines = new Map();
  for (const { registration, year, type } of planes) {
    const key = toKey(registration);
    if (!key || !isBuildYear(Number(year))) continue;
    if (!years.has(key)) years.set(key, new Set());
    years.get(key).add(Number(year));
    lines.set(key, `${key},${Number(year)},${type || ''}`);
  }
  return [...lines].filter(([key]) => years.get(key).size === 1).map(([, line]) => line);
}

// Reads CSV text into one object per row, keyed by the header.
function readTable(text, splitLine, required) {
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/);
  const [header, ...rows] = lines.filter(Boolean).map(splitLine);
  const missing = required.filter((name) => !header?.includes(name));
  if (missing.length) throw new Error(`The file is missing columns: ${missing.join(', ')}`);
  return rows.map((row) => Object.fromEntries(header.map((name, i) => [name, row[i] || ''])));
}

module.exports = { toPlaneList, readTable };
