# AGENTS.md: PlaneAge project guide

## 1. Purpose
PlaneAge tells people how old their plane is from a flight number and date. It also takes a tail number, which needs no date.

Most people look while they're booking, weeks before an airline assigns a plane. Tail numbers mostly appear in the last hour before departure. So the app has two answers:

- **Assigned plane:** the age in years, when the flight has a tail number.
- **Booking estimate:** a likely age range, when it doesn't. It uses the scheduled model and past flights.

An estimate must always look like an estimate. Show the range, the flights it's based on and the period they cover.

## 2. Stack
- Node.js with CommonJS (`require`) and Express.
- Plain HTML, CSS and JavaScript in `public/`. There is no build step and no framework.
- No database. Data is files, stored locally in `data/` or in Cloud Storage in production.
- Add a dependency only when the standard library can't reasonably do the job.

## 3. Code layout
| Path | Contents |
|---|---|
| `server.js` | HTTP only: routes, validation, headers, rate limits, messages |
| `lib/flight-number.js` | Reads what people type, such as "Delta 1209". Names the problem when it can't |
| `lib/search.js` | Decides whether people typed a flight number or a tail number |
| `lib/lookup.js` | Turns a flight number and date into a list of legs. Looks up a single plane by tail number |
| `lib/estimate.js` | Age ranges from past flights. Pure functions, no I/O |
| `lib/aircraft-types.js` | Maps FAA and AeroDataBox model names to one label |
| `lib/registry.js` | Finds a plane's build year and model in the plane lists |
| `lib/aerodatabox.js` | AeroDataBox client and quota protection |
| `lib/storage.js` | Reads and saves data on disk or in Cloud Storage |
| `lib/csv.js`, `lib/config.js` | CSV parsing and environment settings |
| `scripts/refresh.js` | Runs the weekly refreshes |
| `scripts/load-registers.js` | One-time load of the Irish, Indian, Norwegian and Swedish registers |
| `docs/` | README screenshot. Retake it with sample flights, so no AeroDataBox data is saved |

Read environment variables in `lib/config.js` and nowhere else.

## 4. Data sources
### AeroDataBox (live, metered)
- Always pass `dateLocalRole=Departure`. Without it the API also returns flights *arriving* that day, which gives the wrong plane for overnight flights.
- One flight number can cover several legs. Return them all and let the user choose.
- Scheduled models are often available months ahead. Names can be broad ("Boeing 737"). `lib/aircraft-types.js` handles that.
- Requests are limited each month. A lookup makes one flight call. It asks about an assigned plane only when none of the plane lists has its build year. Past-week calls stop when the quota runs low.
- One call covers up to 7 days. For flights leaving by tomorrow, that includes the past week's planes, so don't ask for them separately.
- Flights more than a year away are refused without a request. Some plans stop at 180 days, so a rejected date past that gets the same message.
- Test with fake or saved responses. Live calls use up visitors' lookups.
- Check the plan's storage terms before saving any AeroDataBox data. Answers are kept in memory for up to 12 hours (5 minutes for flights leaving soon) and never written to disk.

### FAA registry (weekly)
- Source: `https://registry.faa.gov/database/ReleasableAircraft.zip`. `scripts/refresh-faa.js` turns it into `data/planes.csv`, one `number,year,model` line per plane.
- N-numbers have no leading `N` in the file. Use `toNNumber`.
- Some airline planes have no build year. The worldwide list fills some of those gaps. For the rest, AeroDataBox is asked about assigned planes and the history builder skips them.
- The FAA file is about 200 MB. Reading it during a lookup took 8 seconds on Cloud Run, so only the refresh reads it. The web service keeps the 9 MB plane list in memory.

### Plane lists for other countries
- `scripts/refresh-world.js` turns VRS standing-data into `data/planes-world.csv` every week. Volunteers keep it, so many planes are missing. In a check against the Irish register, 157 of 190 build years matched and 29 were one year off.
- `scripts/load-registers.js` builds `data/planes-registers.csv`. It was run once in December 2026. The refresh doesn't include it. Registrations get reused, so this list gets less reliable with age.
- `lib/registry.js` trusts the FAA and the country registers first. The worldwide list fills the gaps.
- Save only the registration, year and model. The registers also list owners' names and home addresses.
- Norway and India require credit, which is in the page footer. AeroDataBox's free plan does too.
- Ireland publishes no reuse terms that we could find.

### BTS on-time records (monthly)
- Source: the Marketing Carrier files at `https://transtats.bts.gov/PREZIP/`. They list the tail number of every US domestic flight by the airlines that report, about two months late.
- `scripts/refresh-history.js` turns the latest three months into one small file per airline, such as `data/history/DL.json`. The web service loads one airline at a time and may keep it in memory.
- International flights and foreign airlines aren't included.

## 5. Estimate rules
Airlines swap planes often, so the schedule alone isn't enough. In December 2026, AS326 used a different model from the schedule on 5 of 7 flights in a week.

1. Find the planes that flew this flight number and route in the past week. Outside the US, do this only when the week came with the flight, so it costs no extra request. Use the government records, about two months old, only when that's empty.
2. Give the scheduled model half the weight. The models those planes used share the other half.
3. For each model, use past flights on this route when there are at least 20. Otherwise use all of the airline's flights with that model.
4. With no scheduled model and no recent planes, use the route with any model.
5. If none of that works, use the past week's planes when there are at least four. Otherwise show the scheduled model and say there isn't enough data.

If AeroDataBox can't find a future flight, use the routes that flight number flew in the latest month of records. Tell the user when this happens.

A range covers the middle 80% of past flights. When the flight uses several models and the range is wider than 8 years, list each likely model with its own range and how often it flew. The MAX 7, 8 and 9 count as one model in that list.

When this logic changes, test it against flights whose planes are now known. On December 28, 2026, a sample of 23 flights that got a list had the right plane in it 22 times. The plane's age was inside its range 20 times.

## 6. Refreshes
- `npm run refresh` updates the FAA data, the worldwide plane list, then the flight history. In production, a Cloud Run job runs it every Monday at 02:00 UTC.
- New data is checked before it replaces good data. Keep that order.
- The refresh must fail with a non-zero exit code when a source is missing, too small or changes format. Never publish partial data.

## 7. Interface
- The age is the biggest thing on the screen and readable at a glance.
- Start every flight result with the flight: route, flight number, date and time. People check several flights in a row.
- A single age range comes with a chart of the ages behind it. Skip the chart for planes from the past week, which are too few to plot.
- Don't use red, yellow or green for age. An older plane isn't an unsafe one.
- Show details only when the data has them. Hide empty rows.
- Everything works by keyboard, with a visible focus state.
- Accept a flight or tail number when the intent is clear. Otherwise the error says what's missing and shows the format.
- When text could be either, a US-style tail number wins (N8772M). Text that looks like a flight in any other format stays a flight, so Chinese tail numbers need their hyphen (B-1234).
- A tail number result shows the plane's age today, with no route or date.
- Every input has a label. Results and errors are announced to screen readers.
- Text meets WCAG AA contrast.
- Check changes at phone width.

## 8. Writing
This applies to interface text, errors, docs, comments and commit messages. Run new text through the `humanizer` and `unslop` skills when they're available.

- Say what happened and what to do next, in everyday words.
- Use a number, name or date where a vague claim would go.
- Avoid em dashes, "not X but Y" contrasts, groups of three added for rhythm and closing lines that repeat the point.
- Don't write ", and". Start a new sentence, or drop the comma. This includes the last item in a list.
- Keep the README to what a visitor needs. Leave out test results, build history and credits.
- Skip sales words and filler such as "seamless", "robust", "simply" and "powerful".
- Comments explain why something is done. Leave out comments that restate the code.

## 9. Working on the code
- Run `npm test` before finishing. Tests must not call outside services.
- Keep functions small. Delete code that's no longer used.
- Never commit `.env` or downloaded data.
- Each lookup logs what was typed, the date and the result. Never add an IP address or anything else that identifies a visitor.
- Don't deploy or change cloud resources unless asked.
