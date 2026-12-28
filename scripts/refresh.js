// Refreshes all government data. The weekly Cloud Run job runs this file.
const { refreshFaa } = require('./refresh-faa');
const { refreshHistory } = require('./refresh-history');

async function main() {
  // Flight history needs FAA build years, so the registry goes first.
  await refreshFaa();
  await refreshHistory();
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
