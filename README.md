[![make.fun · token-radar-01](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![rank](https://make.fun/badge/token-radar-01/Mjz66666/token-radar/rank.svg)](https://make.fun/bounty/token-radar-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![reward](https://make.fun/badge/token-radar-01/Mjz66666/token-radar/reward.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)

# Launch Radar

Launch Radar ranks eligible pre-token DeFi protocols by modeled market cap weighted by observed token prevalence. After generating the output, open its `dashboard/index.html` directly in a browser. The watchlist, model evidence, and seven-step farm plans work offline. Sort by clicking a column heading, or narrow the board by protocol name, category, chain, and minimum TVL. Clicking a protocol opens its valuation breakdown and plan.

## Run

Use Node 22 with built-in TypeScript stripping. The grader command is `node /bot/main.ts`. On Node 22 releases before 22.18, enable stripping explicitly with `--experimental-strip-types`.

```sh
node main.ts --input input/snapshot.json --output out
```

`--input` and `--output` override `MAKEFUN_INPUT_DIR` and `MAKEFUN_OUTPUT_DIR`. Without overrides, the generator uses the grader mounts `/input` and `/output` when present, or the local `input/` and `out/` beside `main.ts`. The input can be a snapshot file or a directory containing `snapshot.json`. The generator needs no packages or network.

| Output | Contents |
| --- | --- |
| `board.json` | Ranked `rows` with gate-compatible values and seven farm steps. All required watchlist rows use the same model. |
| `dossier.json` | Canonical dossier built by the vendored kit library from dashboard source and screenshots. |
| `dashboard/` | Offline page, CSS and JavaScript. Supports `?filter=Lending` and `?detail=<slug>`. |
| `data.js` | Board data, input counts, coefficients, validation and cohort settings. Keep it beside the dashboard directory. |
| `screenshots/` | Board, detail, and filtered views at 1280 × 800 once captured with Chromium. |

The packaged board and data reflect the sealed snapshot, with 198 ranked rows and 40 of 40 watchlist slugs. The generator rebuilds the board and data from the supplied input. The development snapshot is ignored by Git.

## How the ranking works

1. Select protocols with positive TVL and no token recorded. Apply the house category and name exclusions for exchanges and wrapped, staked, bridged or versioned products. DEXs can rank if they pass those checks. The original exchange, bridge and product filters still define the regression and cohort reference samples.
2. Fit ordinary least squares on the natural logs of market cap and TVL for eligible live-token protocols with positive market caps. Apply the fitted line to each candidate's log TVL and exponentiate for its implied circulating market cap.
3. Estimate launch odds from token prevalence among eligible dated protocols in the same category and age band. Blend in eight observations at a prior rate derived from category and age marginals, themselves shrunk toward the overall rate with 12 observations. Use the category rate when listing age is missing. Ages are measured from supplied snapshot metadata or the newest valid listing in the file.
4. Multiply implied cap by launch odds to rank protocols. The plans use each row's category, reported chains, TVL, listing history and description hints. Check incentives against official terms before acting.

The snapshot measures token prevalence as of observation. It gives no prediction window or way to validate future launches. Expected value estimates protocol market cap on this scoring scale and does not estimate a user's farming proceeds.

## Development snapshot validation

The model reference samples for the 9,196-row development input included 1,802 live-token protocols and excluded 5,705 inputs. Of those live-token protocols, 446 had market caps usable for fitting. The fitted intercept was 9.814, the slope was 0.2554 and in-sample log-space R² was 0.1972. Analytic leave-one-out validation on all 446 market caps measured a mean absolute natural-log error of 2.0372, equivalent to a 7.67× geometric mean absolute error factor. The uncertainty is large for individual valuations. These figures describe the development snapshot and are recalculated for each input.

On the sealed snapshot the fit used 90 market caps: intercept 8.489, slope 0.425, in-sample log-space R² 0.134, leave-one-out log MAE 1.514 (4.54× geometric mean absolute error factor).

## Capture screenshots

The current PNGs are sealed-snapshot captures (1280 × 800): board, USDD detail, and CDP filter. To retake them with `playwright-core` and matching Chromium available, set `SNAPSHOT` to the sealed `snapshot.json` path and run:

```sh
node main.ts --input "$SNAPSHOT" --output out-sealed
node scripts/screenshot.mjs out-sealed/dashboard/index.html screenshots
node main.ts --input "$SNAPSHOT" --output out-sealed
node scripts/check-gate.mjs "$SNAPSHOT" out-sealed
```

Set `RADAR_CHROMIUM_EXECUTABLE` to use a specific compatible Chromium binary.
