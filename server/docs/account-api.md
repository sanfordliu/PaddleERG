# Account API

Stores a signed-in user's workouts and account-backed preferences. Every route except `/api/config` needs authentication:

- **Native apps** send `Authorization: Bearer <Cognito access token>` and `x-paddleerg-native: 1` on auth routes when tokens are required in the response.
- **Web** sends the httpOnly `paddleerg_sid` cookie (`credentials: 'include'`). The client checks `GET /auth/me` before account requests so data never goes out under the wrong user.

The user is always the one in the verified token or cookie session, never a field in the request body.

| Route | Does |
|---|---|
| `GET /api/config` | `{storage}`: whether account storage is set up |
| `GET /api/account` | Usage and limits |
| `GET /api/account/export` | Downloads everything stored for the user as JSON. Each workout, its detail and its sample chunks are separate records with the same `uploadId` |
| `DELETE /api/account/data` | Deletes everything. Body: `{"confirm": "delete-all-my-data"}` |
| `PUT /api/workouts/:id` | Starts or continues an upload |
| `PUT /api/workouts/:id/samples/:index` | Stores one chunk of samples |
| `POST /api/workouts/:id/complete` | Finishes the upload |
| `GET /api/workouts?limit&cursor` | Complete workouts, newest first |
| `GET /api/workouts/:id` | One workout with its plan, step results, pauses and bands |
| `GET /api/workouts/:id/samples/:index` | One chunk of samples |
| `PATCH /api/workouts/:id` | Changes effort, notes, sport, `excludedFromBands` or `calculated` |
| `DELETE /api/workouts/:id` | Deletes a workout. Safe to repeat |
| `GET/PUT /api/settings` | Share-on-save, Strava sport type, and whether Coaching AI disclaimer was accepted (`version` for conflicts). A later save that omits a field keeps the stored value |
| `GET/PUT /api/profile` | Athlete profile (birth year, resting heart rate), tile targets, HR zones, and the maximum heart rate with its source (`user`, `measured` or `age`) |
| `GET/PUT /api/layout` | Metric tile order |
| `GET/PUT /api/training` | Training band state (`bands`, `since`, `applied`, `asking`) |
| `POST/GET /api/training/band-changes` | Individual band change history |
| `GET/PUT/DELETE /api/library/:id` | Full copies of the structured workouts the athlete built. AI workouts also keep the draft beside the workout so a later band change can offer a pace update unless the athlete edited it |
| `GET/DELETE /api/strava` | Whether Strava is linked on the account |
| `POST /api/strava/upload` | Upload TCX using stored Strava tokens |
| `GET /api/ai` | Whether AI is available, the user's consent, and usage |
| `PUT /api/ai/consent` | Turns coaching AI on or off for this user |
| `DELETE /api/ai` | Deletes this user's AI consent, usage, saved goal and every saved workout plan |
| `GET /api/goals` | Free-form goal text and whether AI is available |
| `PUT /api/goals` | Saves free-form goal text (`{ text, version }`). Coaching chat, MCP and today's workout read the text |
| `POST /api/ai/chat` | One shared coaching chat turn. Intents `goal`, `workout`, and `plan` use a shared coaching prompt and tool loop; Bedrock stays on the server. The model decides when to answer, ask a `question`, or propose changes, using the conversation and the current proposal. Intent `workout` returns a `proposedWorkout` and does not write the library until Save. Intents `plan` and `goal` return a `proposedPlan` with a one-line `goal`, a longer `trainingPlan`, workouts and milestones for the athlete to accept. The coach asks how much time the athlete has for each workout. Every workout, including warm-up and cool-down, lasts that long; sessions store it as `availableSeconds`. Plans follow the timeframe the athlete requests, up to 104 weeks at one to seven workouts per week. An existing accepted plan stays active until the athlete accepts a replacement. `planMode: "new"` proposes an additional plan and leaves saved plans unchanged until accept. `planMode: "edit"` with `planId` revises that saved plan. Plan chat does not save a goal or a library workout |
| `POST /api/ai/workouts/save` | Saves the proposed workout from Create workout with AI to the account library |
| `GET /api/plans` | Saved plans and which one is active. A legacy single plan is copied into this list on first read |
| `GET /api/plans/:id` | One saved plan |
| `POST /api/plans/:id/activate` | Makes that saved plan the one Home and targets follow. The previous plan keeps its progress |
| `DELETE /api/plans/:id` | Deletes that saved plan only. If it was active, Home has no plan until another is chosen |
| `GET /api/plan` | The active accepted workout plan, or `plan: null`. If the sport threshold changed, paces are recalculated with the current mid-band math |
| `POST /api/plan/accept` | Accepts the proposed plan. A new plan is saved beside the others and becomes active. An edit updates that plan only |
| `POST /api/plan/advance` | Marks the next planned session done after the athlete finishes that workout (`{ sessionId }`) |
| `POST /api/plan/baseline` | Changes the accepted plan, or the proposed plan when `proposed` is true. `{ action, proposed? }`: `skip` trains by perceived effort, `gentle` or `standard` selects the test version, and `retest` schedules a retest |
| `GET /api/baseline` | Baseline targets for each sport, test results and adjustments waiting for review, change history, and whether the last change can be undone |
| `POST /api/baseline` | Reviews baseline data. `confirm` (`{ workoutId, feedback? }`) applies a test result, `dismiss` (`{ workoutId }`) discards it, `undo`, `accept-adjustment` and `decline-adjustment` (`{ sport }`) change targets, and `feedback` (`{ workoutId, feedback }`) records how a training workout felt |
| `POST /api/ai/workouts/today` | Rechecks up to five ranked workout IDs against history and load limits. The model returns one label A to E and a short reason. Names are not sent. Slow, failed or invalid replies fall back to the code’s choice or a built-in workout |
| `GET/PUT /api/safety` | Whether the athlete acknowledged the safety notice |
| `GET/PUT /api/mcp` | Whether MCP access is on, whether a token exists, and whether it can be shown. Does not return the token |
| `POST /api/mcp/token` | Creates a token. The server stores a hash for authentication and an AES-256-GCM encrypted copy for the owner |
| `POST /api/mcp/token/reveal` | Returns the signed-in user's MCP token. Older hash-only tokens return 409 until the token is used by an MCP client or replaced |
| `DELETE /api/mcp/token` | Revokes the token so Claude and other MCP clients stop working |
| `POST /mcp` | MCP JSON-RPC. Send the token in `Authorization: Bearer`. A missing or invalid token gets 401 |

Request fields are defined in [`schema.ts`](../src/account/schema.ts). Unknown fields are rejected, so add a field there before the app sends it.

## Saving a workout

1. `PUT /api/workouts/:id` with everything except the samples. Use the ID the device gave the workout. The reply is `{"status": "complete"}`, or:

```json
{ "status": "pending", "uploadId": "...", "samplesPerChunk": 600, "missingChunks": [0, 1, 2] }
```

2. Send the missing chunks one at a time, each as `{uploadId, samples}`. `samples` has one array per reading, all the same length, with `null` for a gap. Chunk `n` starts at sample `n * samplesPerChunk`, and only the last one may be shorter.
3. `POST /api/workouts/:id/complete` with `{uploadId}`. The workout appears in history only after this succeeds. If chunks are missing it returns 409 with `missingChunks`.
4. Only then delete the copy on the device.

If anything fails, start again from step 1. A repeat never makes a second workout, and `missingChunks` lists only what is still needed. Uploads left unfinished for 30 days are removed.

The API keeps the clock time, active time, distance, stroke rate, strokes, pace, power, energy, heart rate and resistance of each sample. The machine's running averages and raw flags are not kept.

### From the app's saved workout

| App | API |
|---|---|
| `version` | `summary.formatVersion` |
| `metrics` totals | `summary`, with `totalsFrom` |
| `structured: {workout, steps}` | `detail.structured`, unchanged, or `null` when absent |
| `pauses` | `detail.pauses` |
| Band values in use during the workout | `detail.bands`, with a `version` |
| Best efforts, time in each band and session load | `calculated`, with a `version`. Lists return it, so bands can be rebuilt without samples |
| `samples[].metrics` | One array per reading |

`totalsFrom` says whether totals can be trusted. Workouts saved before structured workouts were added can include metres from before Start, and their `version` is still 1, so the version does not tell them apart. When importing a version 1 workout from the device, work out distance, strokes, energy and average pace again from the changes between samples and send `samples`. Send `unverified` if that is not possible, and never use those totals for bests, trends or bands.

## Baseline tests

New workout plans are tied to the athlete's sport. The first session is a baseline test, unless the athlete has a baseline for that sport from the last four weeks. The test needs at least 16 minutes and fills any additional available time with easy paddling, keeping the measured stages unchanged. Beginners get a gentler test. The last session of each four-week block is a retest.

When a coached workout finishes uploading, the server analyzes its stored samples. First test results wait for the athlete to confirm them. The remaining planned workouts use the confirmed baseline, and comparable training adjusts the targets over time. Baselines are stored in the account and are included in account exports and full account deletion.

## Errors

Errors are `{error, code}`. `error` can be shown to the user.

| Status | Code | What the app should do |
|---|---|---|
| 400, 413 | `invalid_request` | Keep the workout on the device. Sending it again will not help |
| 401 | `unauthorized` | Refresh the sign-in, then retry |
| 404 | `not_found` | It does not exist, or is not this user's |
| 409 | `missing_samples` | Send `missingChunks`, then finish again |
| 409 | `stale_upload` | Start again from step 1 |
| 409 | `document_conflict` | Reload the document, merge, and retry with the new `version` |
| 409 | `workout_conflict` | A different workout has this ID. Keep the device copy |
| 409 | `quota_exceeded` | The account is full |
| 409 | `account_deleting` | Repeat the full delete until it is done |
| 403 | `ai_consent` | Turn on AI explanations first |
| 429 | `ai_limit`, `ai_busy` | Wait until the reset date, or until the current call finishes |
| 429, 503 | `busy`, `auth_unavailable`, `ai_off`, `ai_unavailable` | Retry later. Bands still work with AI off |
| 503 | `storage_unconfigured` | Storage is off. Keep workouts on the device |

`DELETE /api/account/data` returns 200 with `{"done": true}`, or 202 with `{"done": false}` when there is more to delete. Repeat it until it is done.

## Limits

The server paces DynamoDB reads and writes to stay within the table cap (50 read units and 50 write units per second by default, overridable with `DATA_TABLE_READ_UNITS_PER_SEC` and `DATA_TABLE_WRITE_UNITS_PER_SEC`). Full deletes and large imports may take several API calls or finish over multiple seconds; repeat `DELETE /api/account/data` while it returns `{"done": false}`.

Per user and minute: 300 requests, of which 60 can be lists, new uploads, edits or deletes and 120 can be sample chunks. Exports and full deletes: 20 an hour, one at a time and 30 minutes at most. A workout can be 24 hours long, and an account can hold 10,000 workouts.

## Adding more kinds of data

Give each kind its own `sk` prefix under the same user in [`store.ts`](../src/account/store.ts). Export and full delete already cover every item a user has. A new write must also fail while `USAGE.deletingAt` is set, as `startUpload` does.

Training bands need one item for the current state (`bands`, `since`, `applied` and `asking`) and one for each band change, keyed by band and time, because the app itself keeps only the latest change. Leave `efforts` out of the state: it is in each workout's `calculated`.
