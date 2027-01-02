# Google Cloud (Buildpacks) deployment

PlaneAge can run locally with files in `./data`, or in Google Cloud using:

- **Cloud Storage**: stores the plane lists and flight history
- **Cloud Run (web service)**: runs `server.js`
- **Cloud Run (job)**: runs `scripts/refresh.js` to refresh the data in Cloud Storage
- **Cloud Scheduler**: triggers the Cloud Run job on a schedule

## Data layout in Cloud Storage

The refresh job replaces these files on each run:

- `gs://$GCS_BUCKET/planes.csv`: the number, build year and model of every US plane
- `gs://$GCS_BUCKET/planes-world.csv`: the registration, build year and model of planes worldwide
- `gs://$GCS_BUCKET/history/<airline>.json`: past flights by route, one file per airline

`planes-registers.csv` holds the Irish, Indian, Norwegian and Swedish registers. The job leaves it alone. To load it once from your computer:

```bash
GCS_BUCKET=your-bucket npm run load:registers
```

The web service loads the plane lists when it starts and reads each airline's history when it's first needed. It keeps both in memory for six hours.

## Environment variables

### Web service (`node server.js`)

- `RAPIDAPI_KEY` (recommended via Secret Manager)
- `FAA_DATA_BACKEND=gcs`
- `GCS_BUCKET=your-bucket`
- `TRUST_PROXY=1` (recommended on Cloud Run for correct IP/rate limiting)

### Refresh job (`node scripts/refresh.js`)

- `FAA_DATA_DIR=/tmp/planeage-data` (Cloud Run containers should write under `/tmp`)
- `GCS_BUCKET=your-bucket`

The FAA registry and the worldwide plane list change weekly. Flight records come out monthly, about two months late. The weekly run picks up each new month. If a source fails, the run exits with an error and the last good data stays in place.

Run the job once before the first deploy of the web service, so its data exists:

```bash
gcloud run jobs execute planeage-refresh --project planeage --region us-central1 --wait
```

## Cloud Scheduler trigger (outline)

Use Cloud Scheduler to trigger the Cloud Run Job weekly.

One simple pattern is an authenticated Scheduler HTTP target that calls the Cloud Run Jobs API `:run` endpoint for your job; the Scheduler service account needs permission to run the job.

## Deploy (Buildpacks)

Run `npm run deploy:gcp` (or `cloud/deploy.sh`) after you have `gcloud` authenticated.

- Provide `RAPIDAPI_KEY` as an environment variable once to create/update the Secret Manager secret (or create it manually).
- Provide `PROJECT_ID` and `GCS_BUCKET` (and optionally `REGION`, service/job names and service accounts).

The deploy script builds a single image using Buildpacks (`gcloud builds submit --pack ...`) and deploys:

- Cloud Run service: default CNB process `web`
- Cloud Run job: CNB process `refresh` (provided via the repo root `Procfile`)

## Updating the RapidAPI secret from `.env`

This sends the key straight to Secret Manager without printing it:

```bash
node --env-file=.env -e 'process.stdout.write(process.env.RAPIDAPI_KEY)' | gcloud secrets versions add rapidapi-key --project planeage --data-file=-
```

## Reading what people type

Each lookup writes one log line with the typed text, the date and the result. Google Cloud deletes these after 30 days. This lists the ones PlaneAge couldn't read:

```bash
gcloud logging read 'jsonPayload.message="Lookup" AND jsonPayload.result:"invalid"' --project planeage --freshness=30d --format="table(timestamp.date(),jsonPayload.typed,jsonPayload.result)"
```
