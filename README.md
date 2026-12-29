# PlaneAge

Enter a flight number and a date, and PlaneAge tells you how old the plane is. Try it at [planeage.com](https://planeage.com/).

![Two PlaneAge results for flight DL1209. The first shows a likely age of 8 to 14 years with a chart of past flights. The second shows an assigned plane that is 13 years old.](docs/screenshot.png)

Airlines often don't publish which plane you'll be on until the last hour before departure, and most people want to know while they're still booking. PlaneAge handles both cases. When a flight has a tail number, you get that plane's age, model and build year. Before then, you get a likely age range based on the planes that flew the route before.

The screenshot uses a sample flight.

## Where the estimates come from

PlaneAge starts with the planes that flew the same flight number in the past week, and the model on the schedule. It then looks up how old that airline's planes of each model were on past flights, on the same route when there are at least 20 to go by. The range covers the middle 80% of those flights. If a flight switches between models of very different ages, each one is listed with its own range.

On December 28, 2026, we compared 23 of these lists of likely planes with the planes that flew. The right model was listed for 22, and the plane's age was inside its range for 20.

Past flights come from US government records, which run about two months behind. They cover domestic flights on Alaska, Allegiant, American, Delta, Frontier, JetBlue, Southwest and United. When one of these airlines flies abroad, the estimate uses its domestic flights with the same model. For every other airline, PlaneAge needs to know at least four planes from the past week.

## Data sources

| Source | Used for | Updated |
|---|---|---|
| [FAA aircraft registry](https://www.faa.gov/licenses_certificates/aircraft_certification/aircraft_registry/releasable_aircraft_download) | Build year and model of about 320,000 US planes | Weekly |
| [Bureau of Transportation Statistics on-time records](https://www.transtats.bts.gov/) | Which plane flew each US domestic flight | Monthly |
| [AeroDataBox](https://aerodatabox.com/) | Schedules, tail numbers and the past week's planes | On each lookup |

The FAA and BTS data is free and needs no account. AeroDataBox needs an API key from [RapidAPI](https://rapidapi.com/aedbx-aedbx/api/aerodatabox), and its free plan limits how many requests you can make each month.

## Run it locally

You need Node.js (tested on version 24) and an AeroDataBox key.

```bash
git clone https://github.com/chrisszeluga/planeage.git
cd planeage
npm install
cp .env.example .env
```

Add your key to `.env` as `RAPIDAPI_KEY`, then download the government data. This takes a few minutes and saves everything to `data/`.

```bash
npm run refresh
```

Start the app and open http://localhost:3000.

```bash
npm start
```

To see a result without a key or any data, look up flight `TT111` on January 1, 2025. It's an X-wing.

## Settings

Set these in `.env`. Only the first is required.

| Name | Default | What it does |
|---|---|---|
| `RAPIDAPI_KEY` | | Your AeroDataBox key |
| `PORT` | `3000` | Port the server listens on |
| `RAPIDAPI_TIMEOUT_MS` | `10000` | How long to wait for AeroDataBox, in milliseconds |
| `TRUST_PROXY` | | Set to `1` behind a proxy, so rate limits apply to each visitor |
| `FAA_DATA_BACKEND` | `local` | `local` reads files from disk, `gcs` reads them from Cloud Storage |
| `FAA_DATA_DIR` | `./data` | Folder for local data |
| `GCS_BUCKET` | | Cloud Storage bucket. Setting it switches the default above to `gcs` |
| `PLANEAGE_DEBUG` | | Set to `true` for extra logging |

## Development

The app is a small Express server with plain HTML, CSS and JavaScript, so there's no build step. Run the tests with `npm test`; they use made-up responses and never call AeroDataBox.

[`AGENTS.md`](AGENTS.md) explains the code layout, the estimate rules and the writing style, for people and coding agents alike. To host your own copy on Google Cloud, with a weekly job that updates the government data, follow [`cloud/README.md`](cloud/README.md).

## Credits

The first version was built and deployed in one night with OpenAI Codex (5.2 High), using Claude for UI ideas and Gemini to work out the requirements. Claude Code added the estimates and the current design in December 2026.

PlaneAge is for reference only. Don't use it for flight operations.

[MIT license](LICENSE)
