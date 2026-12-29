// Turns what people type into a flight number: "Delta 1209", "dal 1209" and
// "1209 DL" all become DL1209.

// Airlines people may type by name: two-character code, three-letter code, names.
// Longer names also match with one typo.
const AIRLINES = [
  ['AA', 'AAL', 'AMERICAN'],
  ['AC', 'ACA', 'AIRCANADA'],
  ['AF', 'AFR', 'AIRFRANCE'],
  ['AI', 'AIC', 'AIRINDIA'],
  ['AM', 'AMX', 'AEROMEXICO'],
  ['AS', 'ASA', 'ALASKA'],
  ['AV', 'AVA', 'AVIANCA'],
  ['AY', 'FIN', 'FINNAIR'],
  ['B6', 'JBU', 'JETBLUE'],
  ['BA', 'BAW', 'BRITISH'],
  ['CM', 'CMP', 'COPA'],
  ['CX', 'CPA', 'CATHAYPACIFIC', 'CATHAY'],
  ['DL', 'DAL', 'DELTA'],
  ['EI', 'EIN', 'AERLINGUS'],
  ['EK', 'UAE', 'EMIRATES'],
  ['EY', 'ETD', 'ETIHAD'],
  ['F9', 'FFT', 'FRONTIER'],
  ['FI', 'ICE', 'ICELANDAIR'],
  ['FR', 'RYR', 'RYANAIR'],
  ['G4', 'AAY', 'ALLEGIANT'],
  ['HA', 'HAL', 'HAWAIIAN'],
  ['IB', 'IBE', 'IBERIA'],
  ['JL', 'JAL', 'JAPAN'],
  ['KE', 'KAL', 'KOREAN'],
  ['KL', 'KLM', 'KLM'],
  ['LH', 'DLH', 'LUFTHANSA'],
  ['LX', 'SWR', 'SWISS'],
  ['MX', 'MXY', 'BREEZE'],
  ['NH', 'ANA', 'ALLNIPPON'],
  ['NK', 'NKS', 'SPIRIT'],
  ['NZ', 'ANZ', 'AIRNEWZEALAND'],
  ['OS', 'AUA', 'AUSTRIAN'],
  ['PD', 'POE', 'PORTER'],
  ['QF', 'QFA', 'QANTAS'],
  ['QR', 'QTR', 'QATAR'],
  ['SK', 'SAS', 'SCANDINAVIAN'],
  ['SQ', 'SIA', 'SINGAPORE'],
  ['SY', 'SCX', 'SUNCOUNTRY'],
  ['TK', 'THY', 'TURKISH'],
  ['TP', 'TAP', 'TAP'],
  ['U2', 'EZY', 'EASYJET'],
  ['UA', 'UAL', 'UNITED'],
  ['VS', 'VIR', 'VIRGINATLANTIC'],
  ['WN', 'SWA', 'SOUTHWEST'],
  ['WS', 'WJA', 'WESTJET'],
  ['XP', 'VXP', 'AVELO'],
  ['Y4', 'VOI', 'VOLARIS'],
];
const MIN_LETTERS_FOR_TYPOS = 5;

const codes = new Set(AIRLINES.map(([code]) => code));
const byLongCode = new Map(AIRLINES.map(([code, longCode]) => [longCode, code]));
const byName = new Map(
  AIRLINES.flatMap(([code, , ...names]) => names.map((name) => [name, code])),
);

// True when one added, missing, wrong or swapped letter separates the words.
function isOneTypoAway(a, b) {
  let start = 0;
  while (start < a.length && a[start] === b[start]) start++;
  const restA = a.slice(start);
  const restB = b.slice(start);
  return (
    restA.slice(1) === restB ||
    restA === restB.slice(1) ||
    restA.slice(1) === restB.slice(1) ||
    (restA.length > 1 &&
      restA[0] === restB[1] &&
      restA[1] === restB[0] &&
      restA.slice(2) === restB.slice(2))
  );
}

function codeFromName(text) {
  const name = text.replace(/(AIRLINES?|AIRWAYS|AIR|CONNECTION|EXPRESS|EAGLE)+$/, '');
  if (byName.has(text)) return byName.get(text);
  if (byName.has(name)) return byName.get(name);
  if (name.length < MIN_LETTERS_FOR_TYPOS) return null;
  const close = [...byName].filter(
    ([known]) => known.length >= MIN_LETTERS_FOR_TYPOS && isOneTypoAway(name, known),
  );
  return close.length === 1 ? close[0][1] : null;
}

// People type the letter O for zero. Three letters can also be an airline code, so
// an O straight after the airline only counts as zero when we know the airline.
function fixZeros(text) {
  const [, code, digits] = text.match(/^([A-Z][A-Z0-9]|\d[A-Z])([\dO]+)$/) || [];
  if (!code || !/\d/.test(digits)) return text;
  if (byLongCode.has(text.slice(0, 3))) return text;
  if (digits.startsWith('O') && !codes.has(code)) return text;
  return code + digits.replaceAll('O', '0');
}

function problemWith(text) {
  if (/^\d+$/.test(text)) return 'noAirline';
  if (codes.has(text) || byLongCode.has(text) || codeFromName(text)) return 'noNumber';
  if (/^([A-Z][A-Z0-9]|\d[A-Z]|[A-Z]{3,})\d{5,}$/.test(text)) return 'tooLong';
  if (/^[A-Z]{4,}\d{1,4}$/.test(text)) return 'unknownAirline';
  return 'format';
}

// Returns { flightNumber } or { problem }, where the problem says what is missing.
function parseFlightNumber(typed) {
  const cleaned = typed
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .replace(/^(FLIGHT|FLT)(NUMBER|NO)?/, '');
  const numberFirst = cleaned.match(/^(\d{1,4})([A-Z]{2,})$/);
  const text = fixZeros(numberFirst ? numberFirst[2] + numberFirst[1] : cleaned);

  const short = text.match(/^([A-Z][A-Z0-9]|\d[A-Z])0*(\d{1,4}[A-Z]?)$/);
  if (short) return { flightNumber: short[1] + short[2] };

  const [, airline, number] = text.match(/^([A-Z]{3,}?)0*(\d{1,4}[A-Z]?)$/) || [];
  const code = airline && (byLongCode.get(airline) || codeFromName(airline));
  if (code) return { flightNumber: code + number };
  if (airline?.length === 3) return { flightNumber: airline + number };

  return { problem: problemWith(text) };
}

module.exports = { parseFlightNumber };
