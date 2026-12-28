const { readPlanes } = require('./storage');

// "N123AB" -> "123AB", the form the FAA file uses. Null for non-US registrations.
function toNNumber(registration) {
  const match = String(registration || '')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .match(/^N([1-9][0-9]{0,4}[A-Z]{0,2})$/);
  return match ? match[1] : null;
}

// `list` has one "number,year,type" line per plane. Searching the text takes a few
// milliseconds and needs far less memory than an object with 300,000 entries.
function findInList(list, nNumber) {
  const start = list.startsWith(`${nNumber},`) ? 0 : list.indexOf(`\n${nNumber},`) + 1;
  if (start === 0 && !list.startsWith(`${nNumber},`)) return null;
  const end = list.indexOf('\n', start);
  const [, year, ...type] = list.slice(start, end === -1 ? undefined : end).split(',');
  return { year: Number(year) || null, type: type.join(',') || null };
}

// Returns a Map of N-number -> { year, type }. Unknown aircraft are left out.
async function findAircraft(nNumbers) {
  const aircraft = new Map();
  if (nNumbers.length === 0) return aircraft;
  const list = await readPlanes();
  if (!list) {
    console.warn('The FAA plane list is missing. Run "npm run refresh".');
    return aircraft;
  }
  for (const nNumber of nNumbers) {
    const plane = findInList(list, nNumber);
    if (plane) aircraft.set(nNumber, plane);
  }
  return aircraft;
}

module.exports = { toNNumber, findAircraft, findInList };
