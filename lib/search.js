// Works out whether people typed a flight number or a tail number.
const { parseFlightNumber } = require('./flight-number');

// Country prefixes from ICAO Annex 7 that come before a hyphen. The US has none.
const TWO_CHARACTER_PREFIXES = new Set(
  (
    '3A 3B 3C 3D 3X 4K 4L 4O 4R 4X 5A 5B 5H 5N 5R 5T 5U 5V 5W 5X 5Y 6O 6V 6Y 7O 7P 7Q 7T ' +
    '8P 8Q 8R 9A 9G 9H 9J 9K 9L 9M 9N 9Q 9S 9U 9V 9Y A2 A3 A4 A5 A6 A7 A8 A9 AP C2 C3 C5 C6 ' +
    'C9 CC CN CP CS CU D2 D4 D6 DQ E3 E5 E7 EC EI EK EP ER ES ET EW EX EY EZ H4 HA HB HC HH ' +
    'HI HK HL HP HR HS HZ J2 J3 J5 J6 J7 J8 JU JY LN LV LX LY LZ OB OD OE OH OK OM OO OY P2 ' +
    'P4 PH PJ PK PP PR PS PT PU PZ RA RP S2 S5 S7 S9 SE SP ST SU SX T7 T8 T9 TC TF TG TI TJ ' +
    'TL TN TR TS TT TU TY TZ UK UP UR V2 V3 V4 V5 V7 V8 VH VN VP VQ VT XA XB XC XT XU XY YA ' +
    'YI YJ YK YL YN YR YS YU YV Z3 Z8 ZA ZK ZP ZS'
  ).split(' '),
);

const US_TAIL = /^N[1-9](\d{0,4}|\d{0,3}[A-Z]|\d{0,2}[A-Z]{2})$/;
// Japan and South Korea leave out the hyphen too.
const OTHER_UNHYPHENATED_TAIL = /^(JA\d{2}[0-9A-Z][A-Z]|HL[78]\d{3})$/;

function compact(typed) {
  return typed
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .replace(/^TAIL(NUMBER|NO)?/, '');
}

// Some of these can also be read as a flight, such as N8772M (airline N8, flight
// 772M). A tail number is far more likely unless there's a gap after the airline.
function parseUnhyphenatedTail(typed) {
  if (/^\s*N\d[^A-Z0-9]+\d/i.test(typed)) return null;
  const text = compact(typed);
  // US tail numbers never use the letter O, so it was meant as a zero.
  const us = text.replaceAll('O', '0');
  if (US_TAIL.test(us)) return us;
  return OTHER_UNHYPHENATED_TAIL.test(text) ? text : null;
}

// "VN-101" is a flight, so digits alone after a two-character prefix don't count.
function parseHyphenatedTail(typed) {
  const [, prefix, rest] =
    typed.toUpperCase().match(/^\s*([A-Z0-9]{1,2})\s*[-‐‑–—]\s*([A-Z0-9]{3,5})\s*$/) || [];
  if (!prefix) return null;
  const isTail =
    prefix.length === 1
      ? /[BCDFGIM2]/.test(prefix)
      : TWO_CHARACTER_PREFIXES.has(prefix) && /^[A-Z]/.test(rest);
  return isTail ? `${prefix}-${rest}` : null;
}

// "A7BAJ" -> "A7-BAJ". Checked last, because airline names can look the same.
function parseTailWithoutItsHyphen(typed) {
  const text = compact(typed);
  const prefix = text.slice(0, 2);
  if (TWO_CHARACTER_PREFIXES.has(prefix) && /^..([A-Z]{3}|\d{5})$/.test(text)) {
    return `${prefix}-${text.slice(2)}`;
  }
  return /^(C[FGI][A-Z]{3}|[DFGI][A-Z]{4})$/.test(text) ? `${text[0]}-${text.slice(1)}` : null;
}

// Returns { flightNumber }, { tailNumber } or { problem }.
function parseSearch(typed) {
  const clearTail = parseUnhyphenatedTail(typed) || parseHyphenatedTail(typed);
  if (clearTail) return { tailNumber: clearTail };

  const flight = parseFlightNumber(typed);
  if (flight.flightNumber || flight.problem === 'noNumber') return flight;

  const tailNumber = parseTailWithoutItsHyphen(typed);
  return tailNumber ? { tailNumber } : flight;
}

module.exports = { parseSearch };
