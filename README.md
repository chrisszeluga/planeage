# Plane Age

See how old your plane is from a flight number and date. If the airline hasn't assigned a plane yet, PlaneAge shows a likely age range from past flights.

This application was built and deployed in one night using OpenAI Codex (5.2 High) / Claude (for UI Inspiration) / Gemini (for requirement building).

View it live at [planeage.com](https://planeage.com/).

## Setup

1. Install deps:
   - `npm install`
2. Create `.env` from `.env.example`:
   - `cp .env.example .env`
   - set `RAPIDAPI_KEY=...`
3. Download the government data (takes about 5 minutes):
   - `npm run refresh`
   - saves the FAA registry in `data/` and flight history in `data/history/`

## Run

- `npm start`
- Open `http://localhost:3000`

## Demo Bypass

For demos without calling RapidAPI: submit flight `TT111` on `2025-01-01` to return a fictional aircraft with age `10`.

## Scripts

- `npm run refresh`: download the FAA registry and rebuild flight history
- `npm test`: run the tests (no outside calls)
- `npm run deploy:gcp`: deploy the web service and refresh job to Cloud Run

## Data sources

- [FAA aircraft registry](https://www.faa.gov/licenses_certificates/aircraft_certification/aircraft_registry/releasable_aircraft_download): build years and models for US planes
- [Bureau of Transportation Statistics on-time records](https://www.transtats.bts.gov/): which planes flew each US domestic route
- [AeroDataBox](https://aerodatabox.com/): live flights, tail numbers and scheduled models

## Google Cloud

See `cloud/README.md` for the Cloud Storage + Cloud Run + Cloud Scheduler setup.

## Env Vars

- `RAPIDAPI_KEY` — required for lookups
- `PORT` — server port (default `3000`)
- `RAPIDAPI_TIMEOUT_MS` — RapidAPI fetch timeout (default `10000`)
- `TRUST_PROXY` — set when behind a reverse proxy (e.g. `1`)
- `FAA_DATA_BACKEND` — `local` (default) or `gcs`
- `FAA_DATA_DIR` — override the local data directory (default `./data`)
- `GCS_BUCKET` — Cloud Storage bucket for all data (used when `FAA_DATA_BACKEND=gcs`)
- `GCS_MANIFEST_OBJECT` — manifest JSON object (default `faa/current.json`)
- `GCS_MANIFEST_CACHE_MS` — manifest cache TTL (default `60000`)
