# Classic Traffic

![Traffic Cam](example.gif)

Bluesky bots that post traffic camera videos for every U.S. state. Each bot runs on a 30-minute cron and posts a timelapse or live video clip from a randomly chosen camera.

**Follow them all:** [ClassicTraffic starter pack](https://bsky.app/starter-pack/did:plc:tywcq5ggl4bggjgisgrvhlkr/3mjggqgewhm25) · [@classictraffic.fyi](https://bsky.app/profile/classictraffic.fyi) reposts the best of them · [road trips](https://bsky.app/profile/roadtrips.classictraffic.fyi) follow one highway across states

## How It Works

There are two core bot types, plus hybrids that support both:

**Image timelapse bots** download a series of snapshots from a DOT camera API at a fixed interval, deduplicate them by hash (to detect frozen cameras), stitch them into an MP4 with ffmpeg, and post to Bluesky. The resulting video is sped up to target a ~30-second output.

**Live video clip bots** capture a segment of a live HLS stream directly with ffmpeg, then re-encode it at a dynamic speed (2–32×) to target a ~30-second output. Some states require authentication: Florida, Georgia, and Pennsylvania use DIVAS token exchange; Massachusetts uses token-redirect auth.

**Video speed** is calculated dynamically: `speed = clamp(captureDuration / 30s, 2×, 32×)`. A 60-second clip encodes at 2× (30s output); a 960-second clip encodes at 32× (30s output). The speed is shown in every post (e.g., `4x speed`).

Each bot tracks the last 48 chosen cameras and prefers cameras it hasn't used recently. Posts include the camera name or a reverse-geocoded location, timestamp, speed, and weather (temperature and conditions at start and end of the capture window, via Open-Meteo).

## Bots

### Image Timelapses

| State | Account | Cameras | Interval | fps | Source |
|-------|---------|---------|----------|-----|--------|
| Ohio | [@ohio.classictraffic.fyi](https://bsky.app/profile/ohio.classictraffic.fyi) | 2000+ | 6s | 10 | [OHGO](https://ohgo.com/) |
| Montana | [@montana.classictraffic.fyi](https://bsky.app/profile/montana.classictraffic.fyi) | 400+ | 15 min | 5 | [Montana MDT](https://www.mdt.mt.gov/) |
| Utah | [@utah.classictraffic.fyi](https://bsky.app/profile/utah.classictraffic.fyi) | 2000+ | 2 min | 10 | [Utah 511](https://prod-ut.ibi511.com/) |
| Alabama | [@alabama.classictraffic.fyi](https://bsky.app/profile/alabama.classictraffic.fyi) | 640+ | 15 min | 5 | [AlgoTraffic](https://algotraffic.com/) |
| Connecticut | [@connecticut.classictraffic.fyi](https://bsky.app/profile/connecticut.classictraffic.fyi) | 400+ | 8s | 10 | [CTRoads](https://ctroads.org/) |
| Idaho | [@idaho.classictraffic.fyi](https://bsky.app/profile/idaho.classictraffic.fyi) | 730+ | 60s | 5 | [511 Idaho](https://511.idaho.gov/) |
| Arizona | [@arizona.classictraffic.fyi](https://bsky.app/profile/arizona.classictraffic.fyi) | 670+ | 60s | 10 | [AZ511](https://www.az511.gov/) |
| Alaska | [@alaska.classictraffic.fyi](https://bsky.app/profile/alaska.classictraffic.fyi) | 670+ | 60s | 10 | [511 Alaska](https://511.alaska.gov/) |
| Washington | [@washington.classictraffic.fyi](https://bsky.app/profile/washington.classictraffic.fyi) | 1600+ | 2 min | 10 | [WSDOT](https://wsdot.com/travel/real-time/cameras) |
| Kansas | [@kansas.classictraffic.fyi](https://bsky.app/profile/kansas.classictraffic.fyi) | 360+ | 6s | 10 | [KanDrive](https://www.kandrive.gov/) |
| New Hampshire | [@newhampshire.classictraffic.fyi](https://bsky.app/profile/newhampshire.classictraffic.fyi) | 100+ | 2 min | 5 | [New England 511](https://newengland511.org/) |
| Maine | [@maine.classictraffic.fyi](https://bsky.app/profile/maine.classictraffic.fyi) | 100+ | 2 min | 5 | [New England 511](https://newengland511.org/) |
| Vermont | [@vermont.classictraffic.fyi](https://bsky.app/profile/vermont.classictraffic.fyi) | 100+ | 2 min | 5 | [New England 511](https://newengland511.org/) |
| South Dakota | [@southdakota.classictraffic.fyi](https://bsky.app/profile/southdakota.classictraffic.fyi) | 700+ | 10 min | 5 | [SD511](https://www.sd511.org/) |
| North Dakota | [@northdakota.classictraffic.fyi](https://bsky.app/profile/northdakota.classictraffic.fyi) | 570+ | 15 min | 5 | [ND Travel](https://travel.dot.nd.gov/) |
| Nebraska | [@nebraska.classictraffic.fyi](https://bsky.app/profile/nebraska.classictraffic.fyi) | 1080+ | 5 min | 5 | [Nebraska 511](https://www.511.nebraska.gov/) |
| Michigan | [@michigan.classictraffic.fyi](https://bsky.app/profile/michigan.classictraffic.fyi) | 750+ | 6s | 10 | [MiDrive](https://mdotjboss.state.mi.us/MiDrive/cameras) |
| Oregon | [@oregon.classictraffic.fyi](https://bsky.app/profile/oregon.classictraffic.fyi) | 1100+ | 5 min | 5 | [TripCheck](https://www.tripcheck.com/) |
| Indiana | [@indiana.classictraffic.fyi](https://bsky.app/profile/indiana.classictraffic.fyi) | 730+ | 60s | 5 | [511IN](https://511in.org/) |
| Wyoming | [@wyoming.classictraffic.fyi](https://bsky.app/profile/wyoming.classictraffic.fyi) | 220+ | 2 min | 5 | [WYOROAD](https://www.wyoroad.info/) |

Montana posts 24-hour timelapses (images captured every 15 minutes over a full day). Ohio has a 25% chance of posting a multi-camera thread instead of a single post.

### Live Video Clips

Clip durations are sampled randomly from 1–8 minutes per run and encoded at 2–32× speed.

| State | Account | Cameras | Auth | Source |
|-------|---------|---------|------|--------|
| Florida | [@florida.classictraffic.fyi](https://bsky.app/profile/florida.classictraffic.fyi) | 4500+ | DIVAS | [FL511](https://fl511.com/) |
| Wisconsin | [@wisconsin.classictraffic.fyi](https://bsky.app/profile/wisconsin.classictraffic.fyi) | 480+ | — | [511WI](https://511wi.gov/) |
| New York | [@newyork.classictraffic.fyi](https://bsky.app/profile/newyork.classictraffic.fyi) | 3000+ | — | [511NY](https://511ny.org/) |
| Delaware | [@delaware.classictraffic.fyi](https://bsky.app/profile/delaware.classictraffic.fyi) | 330+ | — | [DelDOT](https://deldot.gov/) |
| Georgia | [@georgia.classictraffic.fyi](https://bsky.app/profile/georgia.classictraffic.fyi) | 3800+ | DIVAS | [511GA](https://511ga.org/) |
| South Carolina | [@southcarolina.classictraffic.fyi](https://bsky.app/profile/southcarolina.classictraffic.fyi) | 730+ | — | [511SC](https://www.511sc.org/) |
| North Carolina | [@northcarolina.classictraffic.fyi](https://bsky.app/profile/northcarolina.classictraffic.fyi) | 1100+ | — | [NCDOT](https://nc.prod.traveliq.co/) |
| Tennessee | [@tennessee.classictraffic.fyi](https://bsky.app/profile/tennessee.classictraffic.fyi) | 660+ | — | [SmartWay](https://smartway.tn.gov/) |
| Oklahoma | [@oklahoma.classictraffic.fyi](https://bsky.app/profile/oklahoma.classictraffic.fyi) | 390+ | — | [OKTraffic](https://oktraffic.org/) |
| Virginia | [@virginia.classictraffic.fyi](https://bsky.app/profile/virginia.classictraffic.fyi) | 500+ | — | [VDOT 511](https://511.vdot.virginia.gov/) |
| Mississippi | [@mississippi.classictraffic.fyi](https://bsky.app/profile/mississippi.classictraffic.fyi) | 390+ | — | [MDOTtraffic](https://www.mdottraffic.com/) |
| Pennsylvania | [@pennsylvania.classictraffic.fyi](https://bsky.app/profile/pennsylvania.classictraffic.fyi) | 1430+ | DIVAS | [511PA](https://www.511pa.com/) |
| Massachusetts | [@massachusetts.classictraffic.fyi](https://bsky.app/profile/massachusetts.classictraffic.fyi) | 290+ | Token | [Mass511](https://mass511.com/) |
| New Jersey | [@newjersey.classictraffic.fyi](https://bsky.app/profile/newjersey.classictraffic.fyi) | 110+ | — | [511NJ](https://511nj.org/) |
| Maryland | [@maryland.classictraffic.fyi](https://bsky.app/profile/maryland.classictraffic.fyi) | 550+ | — | [CHART](https://chart.maryland.gov/) |
| Missouri | [@missouri.classictraffic.fyi](https://bsky.app/profile/missouri.classictraffic.fyi) | 870+ | — | [MoDOT Traveler](https://traveler.modot.org/) |
| Texas | [@texas.classictraffic.fyi](https://bsky.app/profile/texas.classictraffic.fyi) | 3400+ | — | [DriveTexas](https://drivetexas.org/) |
| West Virginia | [@westvirginia.classictraffic.fyi](https://bsky.app/profile/westvirginia.classictraffic.fyi) | 120+ | — | [WV511](https://wv511.org/) |
| New Mexico | [@newmexico.classictraffic.fyi](https://bsky.app/profile/newmexico.classictraffic.fyi) | 180+ | — | [NMRoads](https://nmroads.com/) |
| Rhode Island | [@rhodeisland.classictraffic.fyi](https://bsky.app/profile/rhodeisland.classictraffic.fyi) | 130+ | — | [RIDOT](https://www.dot.ri.gov/travel/cameras_metro.php) |
| Louisiana | [@louisiana.classictraffic.fyi](https://bsky.app/profile/louisiana.classictraffic.fyi) | 490+ | Token | [511LA](https://www.511la.org/) |

**DIVAS auth**: The 511 platform (FL511, 511GA, 511PA) requires a two-step token exchange — a session token from the 511 portal is exchanged with the arcadis-ivds.com API to get an authenticated HLS URL. Georgia and Pennsylvania use the image ID (not the camera ID) for this exchange.

### Hybrid (Video + Image Fallback)

These bots post a live video clip if the chosen camera has an HLS stream, or fall back to an image timelapse otherwise.

| State | Account | Cameras | Source |
|-------|---------|---------|--------|
| Nevada | [@nevada.classictraffic.fyi](https://bsky.app/profile/nevada.classictraffic.fyi) | 645+ | [NVRoads](https://www.nvroads.com/) |
| California | [@california.classictraffic.fyi](https://bsky.app/profile/california.classictraffic.fyi) | 2000+ across 12 Caltrans districts | [Caltrans](https://cwwp2.dot.ca.gov/) |
| Colorado | [@colorado.classictraffic.fyi](https://bsky.app/profile/colorado.classictraffic.fyi) | 1000+ (800+ video, 200+ image-only) | [COtrip](https://www.cotrip.org/) |
| Iowa | [@iowa.classictraffic.fyi](https://bsky.app/profile/iowa.classictraffic.fyi) | 1170+ (620+ video, 540+ image-only) | [511 Iowa](https://511ia.org/) |
| Hawaii | [@hawaii.classictraffic.fyi](https://bsky.app/profile/hawaii.classictraffic.fyi) | 310+ (280+ video, 30+ image-only) | [GoAkamai](http://www.goakamai.org/) |
| Minnesota | [@minnesota.classictraffic.fyi](https://bsky.app/profile/minnesota.classictraffic.fyi) | 1510+ (1230+ video, 270+ image-only) | [511MN](https://511mn.org/) |
| Illinois | [@illinois.classictraffic.fyi](https://bsky.app/profile/illinois.classictraffic.fyi) | 870+ image cameras + Chicago live video (Skydeck, Millennium Park and more) + a daily Jane Byrne Interchange timelapse | [Travel Midwest](https://travelmidwest.com/) |
| Kentucky | [@kentucky.classictraffic.fyi](https://bsky.app/profile/kentucky.classictraffic.fyi) | 350+ (110+ Lexington video, 240+ image-only) | [KYTC](https://maps.kytc.ky.gov/trafficcameras/), [Lexington](https://trafficvid.lexingtonky.gov/) |
| Arkansas | [@arkansas.classictraffic.fyi](https://bsky.app/profile/arkansas.classictraffic.fyi) | 559+ (35 video, 524 image-only) | [IDriveArkansas](https://www.idrivearkansas.com/) |

## Interesting reposts

Besides reposting what people like (`meta/engagement-repost.js`), `@classictraffic.fyi` reposts clips that look interesting before anyone has liked them. `meta/interesting-repost.js` runs every 6 hours: it takes a random sample of the last 12 hours of posts from `cron/posts`, pulls four frames from each video, and has a local vision model (`gemma4:e2b` through Ollama on the server) rate it 1 to 10. Clips scoring 9 or more are reposted, at most 2 per run, 6 a day and one per state a day, and a camera isn't reposted again for a week. Most clips score 1 to 3; the model is told to look for the odd and the striking (a bug on the lens, raindrops glowing with headlights, a strange camera view, a packed road), not for weather. A run takes about 10 minutes, so `run-meta.sh` needs `META_TIMEOUT=2400`.

```
node meta/interesting-repost.js --dry-run          # rate a sample, repost nothing
node meta/interesting-repost.js --post <url>       # rate one post
node meta/calibrate.js labels.json                 # score posts labelled "yes"/"no" and find the best cutoff
```

The prompt (`buildPrompt` in `meta/interesting.js`) and the bar were tuned against posts labelled by hand in `meta/labels.json`. A bar of 7 looked fine on the first 22 (half interesting, half dull) but on a random sample it reposted two clips that were then judged dull (murky night lights, a frosty roadside), both scoring 8, so the bar is 9. That passes few clips: expect a handful a week. Reposts it makes are logged in `cron/interesting-reposts.json`.

## FAA WeatherCams

Some runs show a camera from the [FAA's WeatherCams](https://weathercams.faa.gov/) instead of the state's own: aviation weather cameras at airports and mountain passes, 750+ sites in 39 states (Alaska, California, Montana and Colorado have the most). The share of runs grows with the state's FAA cameras, from about 18% for a state with four (Arkansas) to half for a state with 20 or more. The FAA's Weather Camera Program gave permission to use the same feed as its website, including the website's Referer header, and asked for credit. Posts say `📷 FAA WeatherCams` plus whoever hosts the camera, and the website's footer credits the program.

The FAA keeps about a month of pictures for each camera, one every 10 minutes, so a timelapse is made on the spot, day or night, with no waiting. Half are the last 24 hours (about 144 pictures, `24-Hour Timelapse:` in the post) and half are the last whole day from sunrise to sunset (`Sunrise to Sunset:`; 24 hours where the sun doesn't rise and set). The weather shown is from the first and last picture. A camera is used only if it has reported in the last 90 minutes. Where a state has none ready, the run is a normal one. Sunrise, sunset and storm posts are unaffected.

```
node states/newyork.js --faa --dry-run          # force one
node states/newyork.js --id faa-975-13613       # a particular camera
```

The code is in `faaCameras.js`; `faaShare` there sets how often.

## Sunset Posts

Every state posts once a day around its own sunset, using only cameras picked for their view (`data/sun-cameras.json`). Each pick is used before any repeats.

`schedule-sunsets.sh` runs at midnight and queues one `at` job per state. Still cameras are captured from 35 minutes before sunset to 15 after; video cameras record 10 minutes starting 5 before.

```
./schedule-sunsets.sh --dry-run                    # print today's schedule
node states/wyoming.js --event sunset --dry-run    # capture now, don't post
```

Picks are matched to live cameras by name, so a camera that's renamed or offline is skipped. To add one, give its name, coordinates and the names its source lists it under (`rawNames`).

## Storm Posts

When a big storm is under way, the state it's in posts a clip from a camera inside the warning, with a note like `❄️ Winter Storm Warning in effect until 6 PM CT` and a hashtag for the event (`#WinterStorm`).

`run-storm-watch.sh` runs `scripts/storm-watch.js` every 30 minutes. It reads active alerts from [api.weather.gov](https://www.weather.gov/documentation/services-web-api), finds cameras inside the warning's polygon (or its forecast zones, cached in `cron/nws-zones/`), and queues `run-bot.sh <state> --lock-key <state>-storm --id <camera> --note ... --tag ...` with `at now`. Cameras picked for sunsets come first, then video cameras.

| Event | Tag |
|-------|-----|
| Blizzard Warning | #Blizzard |
| Hurricane Warning | #Hurricane |
| Ice Storm Warning | #IceStorm |
| Snow Squall Warning (video cameras only) | #SnowSquall |
| Dust Storm Warning (video cameras only) | #DustStorm |
| Lake Effect Snow Warning | #LakeEffectSnow |
| Winter Storm Warning | #WinterStorm |
| Tropical Storm Warning | #TropicalStorm |
| Flash Flood Warning | #FlashFlood |
| Dense Fog Advisory | #Fog |

Tornado and severe thunderstorm warnings are left out: they usually end within the hour, come by the dozen on outbreak days, rarely cover a camera, and are a matter of life and death while they last. River flood warnings and winter weather advisories are left out as too slow-moving or too common to be news.

Limits, tracked in `cron/storm-watch-state.json`:

- One post per state per warning. A warning keeps its VTEC code through updates and across the separate messages for each area, so those count as one.
- The same kind of warning at most once per state in 20 hours, two storm posts per state a day, ten a day overall and three per run.
- Only once a warning has begun, with at least an hour left (20 minutes for snow squalls and dust storms, 45 for flash floods).
- Only in daylight: the sun must be 5° up at the camera, and still up an hour later. A storm that's still going in the morning gets its post then.
- States whose images refresh every 10 minutes or more (Montana, Alabama, North and South Dakota) sit storms out, because their timelapses take hours.

```
node scripts/storm-watch.js --dry-run                              # what would start now
node scripts/storm-watch.js --dry-run --only minnesota,iowa
node scripts/storm-watch.js --dry-run --fixture test/fixtures/nws-alerts.json --now 2026-12-14T18:00:00Z
```

## Road Trips

Road trip mode posts a Bluesky thread showing live traffic across multiple states along a single interstate — one post per state, each reply linking to the next.

```
./run-road-trip.sh                       # picks the stalest highway automatically
./run-road-trip.sh --highway I-75
./run-road-trip.sh --highway I-95 --dry-run
```

The thread is started by a dedicated `roadtrip` Bluesky account, which posts an intro with a generated map image showing the highway's route. The intro names the highway's endpoints, e.g. `"I-75 from Hialeah, FL to Sault Ste. Marie, MI 🛣️ — 1,786 miles."`, then adds the conditions along the way, the temperature range when it spans 15°F or more, and the busiest-looking camera when one clearly stands out (`roadtrip/intro.js`). Extras that would push it past 300 characters are dropped. The map marks each camera in the thread. Each state bot then replies using its own account, with a post title like `"I-75 through Tennessee 🛣️"` including the clip time range, speed, and weather.

The thread requires at least 2 states to succeed. All states use the same randomly sampled clip duration (1–8 minutes). Image-only cameras contribute at least 4 frames; states whose images refresh every 10 minutes or more sit road trips out.

**Camera selection** (`findCameraOnHighway`) happens in two passes. Pass 1 matches camera names against the highway (`I-75`, `I 75`, `Interstate 75`). Pass 2 — the fallback — reverse-geocodes a random sample of cameras via the Google Maps Geocoding API (`result_type=route`) and keeps any whose nearby routes include the target highway.

**Fair highway rotation**: when invoked without `--highway`, the stalest highway (oldest `lastRunAt`, or never-run) is chosen. Per-highway last-run timestamps and the last 5 camera IDs picked per state are persisted to `cron/roadtrip-state.json`, so subsequent road trips on the same highway avoid repeating recent cameras.

**Concurrency**: state captures run with a bounded concurrency of 6 (see `CAPTURE_CONCURRENCY` in `road-trip.js`) rather than sequentially, which meaningfully shortens longer road trips (e.g. I-95's 14 states).

**Modes** (`--mode`, default `thread`, which is the behaviour described above):

```
./run-road-trip.sh --highway I-95 --mode stitched   # thread + one end-to-end video
./run-road-trip.sh --mode coast                     # coast-to-coast highway, stitched
./run-road-trip.sh --auto                           # holiday-aware (see below)
```

- `stitched` (`roadtrip/stitch.js`): captures one clip per state as usual, then ffmpeg normalises each to 1280x720/30fps with no audio, speeds it up to a ~8s segment (shortened for long highways so the total stays under about 170s, well inside Bluesky's 3 minute / 100MB limits), and concatenates them into one video. It is posted by the `roadtrip` account as the first reply to the intro, with the states listed in order; the per-state replies then continue the thread. State-name captions are burned in only when ffmpeg has `drawtext` and a known font file exists, otherwise they are skipped. If stitching or the upload fails, the thread carries on without it. `--stitched-only` skips the per-state posts when the video posted.
- `coast`: picks the stalest interstate whose end states are on opposite coasts (derived from `highways.json`: I-10, I-40, I-80, I-90, then US routes as a fallback), runs `stitched`, and uses a "Coast to coast on I-10" intro. `--highway` still overrides the choice.
- `--auto` (`roadtrip/holidays.js`, `roadtrip/modes.js`): inside a US travel window (Thanksgiving Wed-Sun, July 4 plus the adjoining weekend, Memorial Day and Labor Day Fri-Mon, Dec 22-27, Dec 29-Jan 2) picks the longest highway with 5+ states not attempted in the last 7 days, uses `stitched`, and adds a holiday line to the intro. Outside those windows it behaves like a normal run. `--holiday-only` exits silently outside a window (`run-road-trip.sh` checks this before taking the lock or logging), and `--date YYYY-MM-DD` pretends it is another day for testing. `cron/crontab.txt` has an extra `--auto --holiday-only` run at 8:30 and 16:30 that is separate from the every-2-hours job.

**Supported interstates and US highways**: see `roadtrip/highways.json` (I-10, I-20, I-26, I-35, I-40, I-49, I-55, I-59, I-64, I-70, I-75, I-77, I-80, I-81, I-85, I-90, I-94, I-95, US-1, US-2, US-11, US-20, US-30, US-41, US-50, US-101). Each entry defines ordered states, total miles, and start/end endpoints.

## Meta Account

[@classictraffic.fyi](https://bsky.app/profile/classictraffic.fyi) is the project's umbrella account. It doesn't post original content — it exists to host the fleet-wide [starter pack](https://bsky.app/starter-pack/did:plc:tywcq5ggl4bggjgisgrvhlkr/3mjggqgewhm25) and surface notable posts from the state bots. Credentials live in `keys.js` under the `meta` key.

### Engagement-Based Reposts

`meta/engagement-repost.js` scans each state bot's recent posts, scores by engagement, and reposts the top N from the meta account. It's idempotent — re-reading the meta account's existing repost records on each run to skip anything already reposted. Each run:

1. Fetches the meta account's existing repost records so posts aren't reposted twice.
2. For each state bot, pulls posts from the last `LOOKBACK_DAYS` (default 3) that are older than `POST_AGE_MIN_HOURS` (default 6, so posts have time to accumulate engagement).
3. Scores each candidate: `likes + 2·reposts + 3·replies`, filtered by `MIN_LIKES` (default 2).
4. Reposts the top `MAX_REPOSTS_PER_RUN` (default 3) from the meta account.

Tune the constants at the top of the file. Cron runs it every 6 hours. Supports `--dry-run`.

### Camera History Replies

`meta/camera-history.js` replies, from the meta account, to a state bot's new post when that camera was last posted in clearly different conditions at least 60 days earlier: "Back on Jul 14 this camera looked like this ☀️ 91°F", quoting the old post and linking to `https://classictraffic.fyi/#<state>/camera/<id>`. It reads `cron/posts/*.jsonl`, looks at posts 30-120 minutes old, and picks the older post with the biggest contrast from `weatherStart`: 25°F or more apart, a different sky (clear, cloudy, fog, rain, snow, storm), or sunrise/sunset versus not. Limits, kept in `cron/camera-history.json`: one reply a run and never two within 90 minutes (a burst of six got the account labeled spam), 6 a day, a camera once per 30 days, an old post used once. FAA and storm-tagged posts are skipped, and it checks the thread so it never replies twice. The selection logic is in `meta/cameraHistory.js`.

```
node meta/camera-history.js --dry-run                      # print, send nothing (needs no keys.js)
node meta/camera-history.js --post <uri|url>               # throwback for one post, ignoring age and limits
node meta/camera-history.js --dry-run --posts-dir <dir>    # use records from another directory
```

Cron runs it every 3 hours at :50.

### Weekly Digest

`meta/weekly-digest.js` posts "This week on the road" from the meta account once a week: the last 7 finished UTC days of `cron/posts` boiled down by `highlights.js` into 4-5 lines (clip total, coldest clip, snowiest state, busiest local hour, most-liked clip), the https://classictraffic.fyi/stats.html link, and a quote-post of the week's most-liked clip when Bluesky like counts are available (fetched with `getPosts`). Text is built in `meta/digestText.js` and kept under 300 graphemes. It's idempotent per ISO week via `cron/weekly-digest.json` and skips weeks with fewer than 1000 clips. Highlights use camera name, state and coordinates, never camera ids.

```
node meta/weekly-digest.js --dry-run                       # print the text; needs no keys.js
node meta/weekly-digest.js --dry-run --posts-dir <dir> --date 2026-12-13
```

Cron runs it Sunday at 10:00. The same `highlights.js` feeds the year-in-review at `web/public/wrapped.html`, whose `wrapped-2026.json` is built by `scripts/export-wrapped.js` (finished days cached in `wrapped-base-2026.json`, rebuilt at most every 6 hours, published by `run-push-web-data.sh`).

### Sunset Relay

`meta/sunset-relay.js` posts one video a day from the meta account: every state's sunset clip from the evening before, about 3 seconds each, in the order the sun went down (computed from each camera's coordinates, so Maine comes first and Hawaii last). It uses the clips already posted, downloading their HLS playlists, and stitches them with `roadtrip/stitch.js`, captioning each with the state and its local sunset time. The text gives the day, the first and last sunsets and a count of skies. It needs at least 20 states, and `cron/sunset-relay.json` keeps it to one post per evening. It runs at 2:10 Central, after Hawaii's sunset, away from the standalone posts at :20.

```
node meta/sunset-relay.js --dry-run [--posts-dir <dir>] [--now <iso>] [--keep relay.mp4]
```

### Storm Tracks

`meta/storm-track.js` posts one video from the meta account once a storm has passed: the storm posts the state bots made about it (see Storm Posts), in the order they were recorded, each captioned with its state and local time, and the text listing each clip. Storm posts are grouped into one storm by kind (winter: blizzard, ice storm, snow squall, lake effect and winter storm; tropical; flash flood; dust storm; fog is left out) when each is within 30 hours and 800 miles of another. A storm is posted once it has had no storm post for 18 hours, if it has at least 3 clips from 2 or more states (at most 12, spread over the storm). Image timelapses only a couple of seconds long are looped to about 5 seconds. Posted storms are kept in `cron/storm-track.json`; one storm per run.

### One Camera, One Year

`meta/camera-year.js` posts a single camera through 12 months in a row from the meta account, once a week: the midday clip (10 AM-3 PM local, nearest the 15th) from each month, captioned with the month and its weather, with a link to the camera's page. Of the cameras with all 12 months, the one whose year looked most different (kinds of sky, snow, the temperature range) wins, and each camera is used once (`cron/camera-year.json`). Records start on 2026-01-28, so the first cameras qualify in January 2027; `--months 11` lets a dry run try it sooner.

```
node meta/storm-track.js --dry-run [--posts-dir <dir>] [--now <iso>] [--keep storm.mp4]
node meta/camera-year.js --dry-run [--posts-dir <dir>] [--months <n>] [--keep year.mp4]
```

The sunset relay, storm tracks and camera year share `meta/clipVideo.js`, which downloads posted clips from their HLS playlists, stitches them with `roadtrip/stitch.js` and posts the video.

### Standalone Posts: Notable Weather and Year Ago

Two meta-account posts, both **standalone** (no replies, no mentions, since reply bursts got the account labeled spam). Both share `meta/standalone.js` and one state file, `cron/meta-standalone.json`, so the limits hold across both: one post per run, at least 90 minutes between any two standalone posts, 3 a day in total, plus each feature's own daily cap. Each clip is posted about once, and `--dry-run` posts nothing and writes no state (no `keys.js` needed). Each post quotes the clip's own Bluesky post (falling back to a link card if the record has no `cid`); weather-notable also puts the site's `?clip=<rkey>&day=` link in its text.

`meta/weather-notable.js` (max 2 a day) posts a first or a record for a camera, judged against that camera's own records (`meta/weatherNotable.js`), for clips 30 minutes to 24 hours old. FAA and storm-tagged clips are skipped, a camera is used once per 14 days, and the highest score wins:
- first snow of the season: a snow clip, no snow clip since Aug 1, and at least 5 clips earlier this season (so a newly added camera doesn't count);
- record cold or hot: 2F or more past every earlier clip, with at least 30 earlier clips spanning 90 days;
- first rain or snow after 21+ days with none, when the camera posted at least 8 clips in the gap and had earlier precipitation.

`meta/year-ago.js` (max 1 a day) pairs a clip from the last 7 days with the same camera's clip from the same date a year earlier (+-3 days, closest wins) when they differ by `cameraHistory.js`'s contrast rules (25F, a different sky, or sunrise/sunset), and writes both dates with sky and temperature, a link to the older clip, and the camera page, quoting the new clip. A camera is used once per 60 days; `--any` allows pairs that don't contrast. It needs records starting at least 362 days ago; until then it prints `Not enough history: records start <date>; a year-ago match is possible from <date>` and exits.

```
node meta/weather-notable.js --dry-run [--posts-dir <dir>] [--state-file <file>] [--now <iso>]
node meta/year-ago.js --dry-run [--posts-dir <dir>] [--any]
```

Cron runs weather-notable every 4 hours at :20 and year-ago daily at 15:40.

### Adding Interstates

```
node roadtrip/fetch-highway-routes.js I-22 I-68 I-82
```

This fetches route geometry from OpenStreetMap, computes total mileage, determines the ordered list of states via Nominatim reverse geocoding, and writes the entry to `roadtrip/highways.json`. Re-run with a highway name to force a refresh.

## Website

[classictraffic.fyi](https://classictraffic.fyi) maps the recent posts from every bot. It's a static site in `web/public/`, published to GitHub Pages by `.github/workflows/pages.yml` on every push that changes it. It reads the post records from `data.classictraffic.fyi` (see Post Records) and falls back to Bluesky's public API. The date picker reads the per-day files, back to 2026-01-28; an address like `#ohio/2026-09-15` links to a state on a day. The date picker has shortcuts (yesterday, a week ago, a month ago) and previous/next day buttons. `#ohio/camera/<cameraId>` is a camera's page: every clip it has posted, plus a strip comparing its sky conditions when it has been seen in two or more. `?clip=<rkey>` (the card's Copy link button adds `&day=` too) opens a clip's card. `og.png` is the link preview image; `node scripts/build-og.js` redraws it. `guess.html` is the daily guess: five clips from yesterday's posts (the same five for everyone, picked by a seed from the UTC date, each from a different state, in daylight, no FAA or road trip clips; `guess-logic.js`), guessed by clicking the map or picking a state. Up to 1,000 points a clip, falling off with distance, and at least 800 for the right state; the result is shared as an emoji line, and progress and streaks are kept in the browser. TV mode has optional sound (the Sound button or `M`): radio (music generated in the browser by `tv-radio.js`, plus weather sounds) or weather sounds alone, which follow each clip: highway hum and passing cars, rain, wind for snow, thunder for storms, quieter at night. To play your own CC0 tracks instead of the generated music, see `web/public/audio/README.md`. Every page has a skip link, labelled landmarks and keyboard controls (the maps pan with the arrow keys, `+`, `-` and `0`; TV mode uses Space, the arrows, `F` and `I`), and `test/contrast.test.js` checks the palette's colour contrast in light and dark.

```
python3 -m http.server 8765 --directory web/public
```

Highways come from Natural Earth and, for Alaska and Hawaii, the Census Bureau; `web/build-highways.py` rebuilds `web/public/highways.json`. `web/public/camera-locations.json` places posts made before the bots recorded coordinates; `web/build-camera-names.js` rebuilds it.

## Camera Locations

`cameraLocations.js` fills in coordinates for sources whose camera lists don't have them. Montana, Wyoming and Rhode Island use `data/camera-locations.json`; rebuild it with `node scripts/build-camera-locations.js`. Montana uses only weather-station positions, while Wyoming and Rhode Island include estimates from place names, mile markers and cross streets, which can be a few miles off.

## Post Records

Each post is also appended to `cron/posts/YYYY-MM-DD.jsonl`. Every five minutes `run-push-web-data.sh` publishes `latest.json` and `days/YYYY-MM-DD.json` to the `classictraffic-data` R2 bucket, served at `data.classictraffic.fyi`, using the `r2classictraffic` rclone remote on the bot server. The same script also writes `cameras/<state>.json` (a small index, `{generatedAt, cameras: {cameraId: {name, lat, lng, n, last}}}`), `cameras/<state>/<cameraId>.json` (that camera's newest 120 clips, `{name, lat, lng, n, clips: [{uri, url, postedAt, thumb, playlist, weatherStart, weatherEnd, sunEvent, name}]}`, newest first) and `cameras/search-index.json` (`{s: [states], c: [[stateIndex, cameraId, name]]}` for the search box) for the camera pages, rebuilt at most every half hour and only when the day files changed. Video and thumbnails still come from Bluesky.

Posts made before 2026-12-14 have `cameraId: null`. `scripts/backfill-camera-ids.js` fills them in by matching each record's name (and coordinates, when several cameras share a name) against what each state lists today (`cameraMatch.js`). Ambiguous records, road trips and cameras that no longer exist stay null. On the bot server:

```
node scripts/backfill-camera-ids.js catalog /tmp/catalog.json                     # fetches every state's camera list
node scripts/backfill-camera-ids.js apply /tmp/catalog.json                      # dry run: match rate per state
node scripts/backfill-camera-ids.js apply /tmp/catalog.json --write --backup-dir ~/posts-backup
node scripts/export-web-data.js <output-dir> --all-days                           # republish every days/<day>.json
```

`--write` rewrites only days before today (UTC) and copies each changed file to the backup dir first. Then sync the output dir to R2 as `run-push-web-data.sh` does.

## Installation

Create a `keys.js` file (gitignored):

```js
module.exports = {
    googleKey: '...',           // Google Maps API key (reverse geocoding)
    service: 'https://bsky.social',
    videoService: 'https://video.bsky.app',
    launchDarklyKey: '...',     // Optional: LaunchDarkly SDK key for per-bot feature flags
    grafana: {                  // Optional: Grafana Loki run telemetry
        lokiUrl: '...',
        user: '...',
        apiKey: '...',
    },
    accounts: {
        ohio: { identifier: '...', password: '...' },
        // one entry per state, plus:
        roadtrip: { identifier: '...', password: '...' },
    },
};
```

Then install dependencies:

```
npm ci
```

## Running

```
node states/<state>.js
# or
npm run <state>
```

| Flag | Description |
|------|-------------|
| `--list` | List available cameras and exit (no login required) |
| `--dry-run` | Capture and encode but skip posting to Bluesky |
| `--persist` | Keep the assets folder after the run |
| `--id <id>` | Force a specific camera instead of random selection |
| `--note <text>` | Add a line under the camera name |
| `--tag <Tag>` | Add a hashtag |

Bots are normally invoked by `run-bot.sh`, which adds file locking (prevents overlapping runs), Grafana Loki telemetry, LaunchDarkly feature flag checks, and process timeout enforcement.

## Architecture

```
TrafficBot.js             # Base class: image loop, deduplication, video encoding, Bluesky posting
postText.js               # Post text: camera name cleanup, nearest town, weather, hashtags
sunMode.js                # Sunrise/sunset mode: picked cameras, rotation, timing
data/sun-cameras.json     # Cameras picked for sunrise/sunset posts, per state
data/us-places.json       # US Census 2024 place names and coordinates (public domain)
states/                   # One file per state, extends TrafficBot
meta/                     # Scripts for the @classictraffic umbrella account
roadtrip/                 # Road trip thread logic
  road-trip.js                # Entry point invoked by run-road-trip.sh
  generate-road-trip-map.js   # Generates the highway map image for intro posts
  fetch-highway-routes.js     # Fetches route GeoJSON from Overpass API, populates highways.json
  highways.json               # Interstate/US-highway definitions (ordered states, miles, endpoints)
  highway-routes/             # Cached route GeoJSON per highway (gitignored)
scripts/                  # Standalone utility scripts
  status.js                   # Reports last successful post time per bot
  check-flag.js               # LaunchDarkly per-bot enabled check (called by run-bot.sh)
  sun-times.js                # NOAA sunrise/sunset calculator
  sunset-times.js             # Today's sunset capture time for each state
  storm-watch.js              # Starts storm posts from NWS alerts
run-bot.sh                # Cron wrapper: locking, timeouts, feature flags, telemetry
run-meta.sh               # Cron wrapper for meta/ scripts: locking, timeouts, logging
run-road-trip.sh          # Cron wrapper for road trip mode
run-storm-watch.sh        # Cron wrapper for storm-watch.js
schedule-skydeck.sh       # Schedules the Chicago skydeck sunrise capture via `at`
schedule-sunsets.sh       # Schedules each state's sunset post via `at`
keys.js                   # Credentials (gitignored)
assets/                   # Temporary download directory (gitignored)
cron/                     # Per-bot logs, lock files, recent camera lists, roadtrip-state.json (gitignored)
```

### TrafficBot Base Class

Handles the shared workflow for image timelapse bots:

1. Login to Bluesky
2. Fetch and select a camera (prefers cameras not used in the last 48 runs)
3. Download images at a fixed interval, deduplicating by MD5 hash
4. If duplicates are detected, increase the interval by 1.5× (up to 4× the base) and reset on the next unique image; abort if the camera appears frozen
5. Create a timelapse video with ffmpeg
6. Upload and post to Bluesky with location, timestamp, speed factor, and weather
7. Clean up temp files

**Constructor config:**

| Property | Type | Description |
|----------|------|-------------|
| `accountName` | string | Key in `keys.js` accounts (e.g. `'ohio'`) |
| `timezone` | string | IANA timezone for timestamps (e.g. `'America/New_York'`) |
| `tzAbbrev` | string | Timezone abbreviation shown in posts (e.g. `'ET'`) |
| `framerate` | number | Video playback fps |
| `delayBetweenImageFetches` | number | Base milliseconds between image downloads |
| `maxImageCollectionMs` | number | Optional cap on total collection time |
| `targetOutputSeconds` | number | Target output video length in seconds (default: 30) |
| `is24HourTimelapse` | boolean | If true, labels the post as a "24-Hour Timelapse:" |
| `threadProbability` | number | Probability (0–1) of posting a multi-camera thread instead of a single post |
| `videoOnly` | boolean | Cameras without `hasVideo` are live streams rather than stills |
| `maxStreamAttempts` | number | Cameras to try in turn when streams fail (default: 3) |
| `repeatsExpected` | boolean | Stills refresh slower than they're polled: poll every image, and don't take repeats as a frozen camera |

**Methods subclasses implement:**

| Method | Returns | Description |
|--------|---------|-------------|
| `fetchCameras()` | `Promise<Camera[]>` | Fetch available cameras from the state's data source |
| `downloadImage(index)` | `Promise<boolean>` | Download one image; return `true` if unique |
| `getNumImages()` | `number` | How many images to capture per run |
| `shouldAbort()` | `boolean` | Return `true` to skip video and post (e.g. frozen camera). Default: abort after 3 consecutive duplicates |
| `getTimeout()` | `number` | Max runtime in seconds before the process is killed (default: 7200) |
| `getVideoUrl()` | `Promise<string>` | Stream URL to record, e.g. after token auth (default: `camera.url`) |
| `getDurationOptions()` | `number[]` | Recording lengths in seconds to pick from; `--duration` overrides |
| `isCameraAvailable(camera)` | `Promise<boolean>` | Checked before a camera is chosen, e.g. that its stream answers |
| `resolveCamera(camera)` | `Promise<Camera\|null>` | Turn a chosen camera into the one to record (Mississippi: a site into one of its streams) |

Every bot uses the base `run()`. Whether a camera is recorded as video or stills is decided by `isVideoCamera(camera)`: its `hasVideo`, else the bot's `videoOnly`.

**Helper methods available to subclasses:**

| Method | Description |
|--------|-------------|
| `this.checkAndStoreImage(path, index)` | Validates JPEG, deduplicates by hash, deletes duplicates; returns `true` if unique |
| `this.getImagePath(index)` | Returns the file path for a given image index |
| `this.getSetpts(captureDurationS)` | Computes the ffmpeg `setpts` factor for dynamic speed (2–32×) |
| `this.downloadVideoSegment(duration)` | *(video bots)* Capture and encode an HLS stream segment |
| `this.reverseGeocode(lat, lon)` | Returns a location string via Google Maps Geocoding API |
| `this.fetchWeather(lat, lon)` | Returns `{tempF, description}` via Open-Meteo (no API key needed) |
| `this.sleep(ms)` | Async delay |

**Camera object:**

```js
{
  id: string,        // Unique identifier (source-specific)
  name: string,      // Display name
  url: string,       // Snapshot URL or HLS stream URL
  latitude: number,  // GPS latitude (0 if unknown)
  longitude: number, // GPS longitude (0 if unknown)
  hasVideo?: boolean, // true if camera has an HLS stream; defaults to the bot's videoOnly
  imageId?: string,  // 511 platform bots: image ID used for DIVAS auth (may differ from camera ID)
}
```

## Adding a New Bot

1. Add credentials to `keys.js`
2. Create `states/<state>.js` extending `TrafficBot`:
   - **Image timelapse**: use `states/ohio.js` as a template — implement `fetchCameras()`, `downloadImage()`, and `getNumImages()`
   - **Live video clip**: use `states/delaware.js` as a template — set `videoOnly: true` and implement `fetchCameras()`
   - **Live video with DIVAS auth**: use `states/florida.js` as a template
   - **Hybrid**: use `states/california.js` as a template
3. Add an npm script to `package.json`:
   ```json
   "newstate": "node states/newstate.js"
   ```

## Monitoring

`status.js` reads all `cron/*.log` files and reports when each bot last successfully posted. A bot is flagged stale when it has gone longer than max(1 hour, 2.5 x its own typical gap between posts) without one; slow image bots legitimately take hours per run (see `botHealth.js`). The same rule drives the public status page (`web/public/status.html`, fed by `scripts/export-status.js`).

```
node scripts/status.js
```

Example output:

```
Bot post status — 2/20/2026, 3:45:00 PM
Stale threshold: >1 hour without a successful post (bots run every 30 min)

   State           Last posted                            Since
   ─────────────────────────────────────────────────────────────────
[!] connecticut     Thu Feb 20 10:12:44 PST 2026           5h 32m ago
[!] alabama         (no log file)
    ohio            Thu Feb 20 15:41:22 PST 2026           3m ago
    florida         Thu Feb 20 15:40:01 PST 2026           5m ago

2 bot(s) stale, 48 healthy
```
