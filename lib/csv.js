const readline = require('readline');

function splitCsvLine(line) {
  if (!line.includes('"')) return line.split(',');

  const fields = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (quoted && line[i + 1] === '"') {
        field += '"';
        i++;
      } else {
        quoted = !quoted;
      }
    } else if (ch === ',' && !quoted) {
      fields.push(field);
      field = '';
    } else {
      field += ch;
    }
  }
  fields.push(field);
  return fields;
}

// Streams a file whose first column is a key and returns the rows for `keys`.
// Reading stops once every key is found, so the whole file is never in memory.
async function findRowsByKey(source, keys) {
  const wanted = new Set(keys);
  const rows = new Map();
  if (wanted.size === 0) return rows;

  const stream = source.createReadStream();
  const lines = readline.createInterface({ input: stream, crlfDelay: Infinity });
  let streamError = null;
  stream.on('error', (err) => {
    streamError = err;
    lines.close();
  });

  for await (const line of lines) {
    const comma = line.indexOf(',');
    const key = (comma === -1 ? line : line.slice(0, comma)).trim();
    if (!wanted.has(key)) continue;
    rows.set(
      key,
      splitCsvLine(line).map((value) => value.trim()),
    );
    if (rows.size === wanted.size) break;
  }

  stream.destroy();
  if (streamError && rows.size < wanted.size) throw streamError;
  return rows;
}

module.exports = { splitCsvLine, findRowsByKey };
