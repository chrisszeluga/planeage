// Refreshes the data that changes over time. The weekly Cloud Run job runs this file.
const { refreshFaa } = require('./refresh-faa');
const { refreshHistory } = require('./refresh-history');
const { refreshWorld } = require('./refresh-world');

async function main() {
  // Flight history needs build years, so the plane lists go first. If the worldwide
  // list fails, the rest still runs with last week's copy and the job reports the failure.
  await refreshFaa();
  await refreshWorld().catch((err) => {
    console.error(err);
    process.exitCode = 1;
  });
  await refreshHistory();
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
