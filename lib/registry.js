const storage = require('./storage');

// Each list has one "number,year,type" line per plane.
const LISTS = {
  faa: 'planes.csv',
  registers: 'planes-registers.csv',
  world: 'planes-world.csv',
};

// "N123AB" -> "123AB", the form the FAA file uses. Null for non-US registrations.
function toNNumber(registration) {
  const match = toKey(registration).match(/^N([1-9][0-9]{0,4}[A-Z]{0,2})$/);
  return match ? match[1] : null;
}

// "EI-DCL" -> "EIDCL". Sources don't agree on hyphens, so the other lists leave them out.
function toKey(registration) {
  return String(registration || '')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '');
}

// Searching the text takes a few milliseconds and needs far less memory than an
// object with 300,000 entries.
function findInList(list, number) {
  if (!list) return null;
  const start = list.startsWith(`${number},`) ? 0 : list.indexOf(`\n${number},`) + 1;
  if (start === 0 && !list.startsWith(`${number},`)) return null;
  const end = list.indexOf('\n', start);
  const [, year, ...type] = list.slice(start, end === -1 ? undefined : end).split(',');
  return { year: Number(year) || null, type: type.join(',') || null };
}

// In the order of LISTS. A list that's missing is null.
function readLists() {
  return Promise.all(Object.values(LISTS).map((name) => storage.readPlanes(name)));
}

// Returns a Map of registration -> { year, type }. Unknown aircraft are left out.
// Government registers come first. Volunteers keep the world list, so it fills gaps.
async function findAircraft(registrations) {
  const aircraft = new Map();
  if (registrations.length === 0) return aircraft;
  const [faa, registers, world] = await readLists();
  if (!faa) console.warn('The FAA plane list is missing. Run "npm run refresh".');

  for (const registration of registrations) {
    const key = toKey(registration);
    const nNumber = toNNumber(registration);
    if (!key) continue;
    const official = nNumber ? findInList(faa, nNumber) : findInList(registers, key);
    const plane = official?.year ? official : findInList(world, key);
    if (official || plane) {
      aircraft.set(registration, {
        year: plane?.year || null,
        type: official?.type || plane?.type || null,
      });
    }
  }
  return aircraft;
}

module.exports = { LISTS, readLists, toNNumber, toKey, findAircraft, findInList };
