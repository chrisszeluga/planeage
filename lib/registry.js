const { findRowsByKey } = require('./csv');
const { faaSources, isMissing } = require('./storage');
const { typeFromFaaModel } = require('./aircraft-types');

const MASTER = { MODEL_CODE: 2, YEAR: 4, AIRWORTHY: 23, KIT_MAKER: 31, KIT_MODEL: 32 };
const ACFTREF = { MAKER: 1, MODEL: 2 };

// "N123AB" -> "123AB", the form the FAA file uses. Null for non-US registrations.
function toNNumber(registration) {
  const match = String(registration || '')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .match(/^N([1-9][0-9]{0,4}[A-Z]{0,2})$/);
  return match ? match[1] : null;
}

// Some FAA rows have no build year. The airworthiness date is the next best source.
function buildYear(row) {
  const year = Number(row[MASTER.YEAR]) || Number((row[MASTER.AIRWORTHY] || '').slice(0, 4));
  return year >= 1900 ? year : null;
}

async function findRows(source, keys) {
  try {
    return await findRowsByKey(source, keys);
  } catch (err) {
    if (!isMissing(err)) throw err;
    console.warn('FAA data file is missing. Run "npm run refresh".');
    return new Map();
  }
}

// Returns a Map of N-number -> { year, type }. Unknown aircraft are left out.
async function findAircraft(nNumbers, sources) {
  const { master, acftref } = sources || (await faaSources());
  const rows = await findRows(master, nNumbers);
  const codes = [...rows.values()].map((row) => row[MASTER.MODEL_CODE]).filter(Boolean);
  const models = await findRows(acftref, codes);

  const aircraft = new Map();
  for (const [nNumber, row] of rows) {
    const ref = models.get(row[MASTER.MODEL_CODE]);
    const maker = ref ? ref[ACFTREF.MAKER] : row[MASTER.KIT_MAKER];
    const model = ref ? ref[ACFTREF.MODEL] : row[MASTER.KIT_MODEL];
    aircraft.set(nNumber, {
      year: buildYear(row),
      type: typeFromFaaModel(model) || [maker, model].filter(Boolean).join(' ') || null,
    });
  }
  return aircraft;
}

module.exports = { toNNumber, findAircraft };
