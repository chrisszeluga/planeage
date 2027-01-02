// The FAA and AeroDataBox name the same aircraft differently ("737-8H4" and
// "Boeing 737-800"). Both are mapped to one label so they can be compared.
// Columns: label, group, FAA model pattern, AeroDataBox model pattern.
const TYPES = [
  ['Boeing 737 MAX 7', '737', /^737-7$/, /737 ?MAX ?7|737-7$/],
  // Ryanair and others fly a denser MAX 8 registered as the 737-8200.
  ['Boeing 737 MAX 8', '737', /^737-8(200)?$/, /737 ?MAX ?8|737-8(200)?$/],
  ['Boeing 737 MAX 9', '737', /^737-9$/, /737 ?MAX ?9|737-9$/],
  ['Boeing 737-700', '737', /^737-7/, /737-7/],
  ['Boeing 737-800', '737', /^737-8/, /737-8/],
  ['Boeing 737-900', '737', /^737-9/, /737-9/],
  ['Boeing 717', '717', /^717/, /\b717/],
  ['Boeing 747-8', '747', /^747-8/, /747-8/],
  ['Boeing 747-400', '747', /^747-4/, /747-4/],
  ['Boeing 757-200', '757', /^757-2/, /757-2/],
  ['Boeing 757-300', '757', /^757-3/, /757-3/],
  ['Boeing 767-300', '767', /^767-3/, /767-3/],
  ['Boeing 767-400', '767', /^767-4/, /767-4/],
  ['Boeing 777-200', '777', /^777-2/, /777-2/],
  ['Boeing 777-300', '777', /^777-3/, /777-3/],
  ['Boeing 787-10', '787', /^787-10/, /787-10/],
  ['Boeing 787-8', '787', /^787-8/, /787-8/],
  ['Boeing 787-9', '787', /^787-9/, /787-9/],
  ['Airbus A220-100', 'A220', /^BD-500-1A10/, /A220-1/],
  ['Airbus A220-300', 'A220', /^BD-500-1A11/, /A220-3/],
  ['Airbus A319neo', 'A319', /^A319-\d+N/, /A319 ?NEO/],
  ['Airbus A320neo', 'A320', /^A320-\d+N/, /A320 ?NEO/],
  ['Airbus A321neo', 'A321', /^A321-\d+N/, /A321 ?(NEO|XLR|LR)/],
  ['Airbus A319', 'A319', /^A319/, /A319/],
  ['Airbus A320', 'A320', /^A320/, /A320/],
  ['Airbus A321', 'A321', /^A321/, /A321/],
  ['Airbus A330-200', 'A330', /^A330-2/, /A330-2/],
  ['Airbus A330-300', 'A330', /^A330-3/, /A330-3/],
  ['Airbus A330-800', 'A330', /^A330-8/, /A330-8/],
  ['Airbus A330-900', 'A330', /^A330-9/, /A330-9/],
  ['Airbus A350-1000', 'A350', /^A350-10/, /A350-10/],
  ['Airbus A350-900', 'A350', /^A350-9/, /A350-9/],
  ['Airbus A380', 'A380', /^A380/, /A380/],
  ['Bombardier CRJ200', 'CRJ', /^CL-600-2B19/, /(CRJ|REG(IONAL)? JET)[ -]?[12]0/],
  // The CRJ550 is a CRJ700 with fewer seats. AeroDataBox doesn't separate them.
  ['Bombardier CRJ700', 'CRJ', /^CL-600-2C1[01]/, /(CRJ|REG(IONAL)? JET)[ -]?(70|55)/],
  ['Bombardier CRJ900', 'CRJ', /^CL-600-2D24/, /(CRJ|REG(IONAL)? JET)[ -]?90/],
  ['Embraer E170', 'E170', /^ERJ 170-1/, /EMBRAER (E|ERJ ?)?170/],
  ['Embraer E175', 'E175', /^ERJ 170-2/, /EMBRAER (E|ERJ ?)?175/],
  ['Embraer E190', 'E190', /^ERJ 190-1/, /EMBRAER (E|ERJ ?)?190(?!.*E2)/],
  ['Embraer E195', 'E195', /^ERJ 190-2/, /EMBRAER (E|ERJ ?)?195(?!.*E2)/],
  ['Embraer ERJ-145', 'ERJ', /^EMB-1[34]5/, /EMBRAER (E|RJ|ERJ)?[ -]?1(35|40|45)/],
];

// AeroDataBox sometimes gives only the broad model, such as "Boeing 737".
const GROUPS = [
  [/BOEING (7[1-8]7)$/, (m) => ({ label: `Boeing ${m[1]}`, group: m[1] })],
  [/AIRBUS (A\d{3})$/, (m) => ({ label: `Airbus ${m[1]}`, group: m[1] })],
  [/(CRJ|REG(IONAL)? JET)$/, () => ({ label: 'Bombardier CRJ', group: 'CRJ' })],
];

const GROUP_BY_LABEL = new Map(TYPES.map(([label, group]) => [label, group]));

function typeFromFaaModel(model) {
  const name = String(model || '')
    .trim()
    .toUpperCase();
  const match = TYPES.find(([, , faa]) => faa.test(name));
  return match ? match[0] : null;
}

function typeFromApiModel(model) {
  const raw = String(model || '').trim();
  if (!raw) return null;
  const name = raw.toUpperCase();

  // "Airbus A330" and friends must stay broad unless a full type matches exactly.
  for (const [pattern, build] of GROUPS) {
    const match = name.match(pattern);
    if (!match) continue;
    const broad = build(match);
    const members = TYPES.filter(([, group]) => group === broad.group);
    if (members.length > 1) return { ...broad, broad: true };
  }

  const match = TYPES.find(([, , , api]) => api.test(name));
  if (match) return { label: match[0], group: match[1], broad: false };
  return { label: raw, group: null, broad: false };
}

// Other registers write models their own way, such as "BOEING 737-8AS", "B737-800"
// or "A320 251NSL". Null when the model isn't one of ours.
function typeFromRegisterModel(maker, model) {
  const name = String(model || '')
    .trim()
    .toUpperCase()
    .replace(/^(AIRBUS|BOEING|EMBRAER)[ -]+/, '')
    .replace(/^B(?=7\d7)/, '')
    .replace(/^(A3\d\d) (?=\d)/, '$1-')
    .replace(/^ERJ-/, 'ERJ ');
  const label = typeFromFaaModel(name) || typeFromApiModel(`${maker} ${model}`)?.label;
  return GROUP_BY_LABEL.has(label) ? label : null;
}

function isSameType(scheduled, label) {
  if (scheduled.broad) return GROUP_BY_LABEL.get(label) === scheduled.group;
  return scheduled.label === label;
}

// MAX jets are close in age, so the MAX 7, 8 and 9 are shown to people as one plane.
function displayFamily(label) {
  return label.replace(/^(Boeing 737 MAX) \d$/, '$1');
}

module.exports = {
  typeFromFaaModel,
  typeFromApiModel,
  typeFromRegisterModel,
  isSameType,
  displayFamily,
};
