# Traveler

Turns a trip into a video: a satellite globe, a camera that follows a plane, train, car, bus, ferry or hiker, and routes that follow real roads, rails and ferry lines. Everything runs in the browser. There is no server, account or API key.

## Run it

```bash
npm install
npm run data
npm run dev
```

`npm run data` downloads and prepares the map and place data, which is not part of the repository (see [Map data](#map-data)). It is needed once, and takes a minute and about 120 MB.

This gives you a simple world map: 2 km per pixel, towns above 10,000 people, and straight lines between stops. For real roads, railways and ferries, a sharp map and small villages, choose the [larger data set](#choosing-the-data) for Europe, Chile and Argentina, or make your own.

`npm run build` writes the finished app to `dist/` (about 40 MB, or 550 MB with the larger data set). Put that folder on any static host, or try it with `npm run preview`. It needs a web server: opening `index.html` straight from the disk does not work, because browsers block pages from reading files that way.

## Put it on GitHub Pages

The website has two parts that are updated separately: the frontend, built from the code, and the map data, kept as one file in the GitHub release `map-data`.

| When | What happens |
|---|---|
| You open or update a pull request | [`check.yml`](.github/workflows/check.yml) builds the frontend and runs the tests with the data uploaded last. It publishes nothing |
| A push to `main` changes the frontend | [`deploy.yml`](.github/workflows/deploy.yml) builds the frontend and publishes it with the data uploaded last. It never builds data |
| You run `npm run data:upload` | Uploads the data in your `public/` folder, then starts that deploy |
| You run **Build map data** in the Actions tab | [`data.yml`](.github/workflows/data.yml) downloads and builds the data of the config file you enter, uploads it, then starts that deploy |

To set it up once:

1. In the repository's **Settings → Pages**, set **Source** to **GitHub Actions**.
2. Push to `main`. This first deploy fails, because there is no data yet.
3. Upload the data in one of the two ways above. `npm run data:upload` needs the [GitHub CLI](https://cli.github.com), signed in with `gh auth login`.
4. For the address `traveler.talli.hu`, enter it under **Settings → Pages → Custom domain**, then add a DNS record at the provider of `talli.hu`: type `CNAME`, name `traveler`, value `tallosim.github.io`. Turn on **Enforce HTTPS** once GitHub has made the certificate. The repository needs no `CNAME` file, because the site is published by a workflow.

For a [watermark](#watermark) on the website, add a repository variable `VITE_WATERMARK` under **Settings → Secrets and variables → Actions → Variables**. It is used from the next deploy on.

The upload takes the data set chosen in `.env` and replaces the one before. When a code change needs new data, upload the data as well: a push alone keeps the old. GitHub Pages allows 1 GB per site, and the upload stops if the data is too big for that.

## Make a video

1. Add stops by city name, national park, airport code (`CPH`) or coordinates (`47.5, 19.04`). Drag to reorder, or insert a stop above or below another from its `…` menu. **Select** ticks several stops to move, copy, cut, paste or delete them together, also into another trip.
2. Choose how you got to each stop. In the `…` menu a stop can be renamed, changed to a different place, moved to exact coordinates, or turned into a pass-through point that only bends the route.
3. Missing a place? Choose "Add your own place" in the search, or open **My places**. Type the coordinates or pick the spot on the map.
4. Set the opening title, subtitle and how long they stay, the shape, the colours of the route and the countries, speed and overlays under **Look**. Without a title of its own, the video opens with the trip's name. Water comes in two versions: bright blue, or satellite, where rivers and lakes are shown exactly as photographed and the sea has NASA's original colours.
5. **Export** to MP4, MOV, WebM or GIF; square, 9:16, 4:5 or 16:9; 720p to 4K; 30 or 60 fps. For Instagram stories and the like, **Split into parts** saves the video as several equally long files of up to 15, 30 or 60 seconds, numbered in order (not for GIF).

Trips and your own places are saved in this browser's local storage. **Download** saves the open trip as a file, **Upload** opens one (or drop it on the window), and **Back up all** saves everything. Uploading never overwrites a trip you already have.

Use Chrome or Edge for exporting. Other browsers work if they can encode the chosen video type, and the app says so if they can't.

## Watermark

A build can put a short text, such as the address of your site, in the top right corner of every video. Set it in `.env` or in the environment, which wins over `.env`:

```bash
echo "VITE_WATERMARK=example.com" >> .env
```

It is on by default, in the preview and in exports, and can be turned off for each trip with **Watermark** under **Look**. The text is fixed when the app is built, so run `npm run build` again after changing it. Without `VITE_WATERMARK` there is no watermark and no such setting.

## What to expect from the routes

- **Car, bus, train**: main roads and railways in the [configured regions](#the-config-file). The default has none; `configs/europe-south-america.json` has roads in Europe, Chile and Argentina, and railways in Europe. Its Europe ends at 46° east and includes Turkey and Cyprus. Elsewhere the leg is a direct line, marked "direct" in the list.
- **Ferry**: a real ferry line if there is one. Otherwise, in the configured regions, the boat finds its own way over lakes, rivers, locks and along the coast, so canal boats and river cruises work too. Long voyages take the shortest way over the sea.
- **Plane**: great circle. Flying the same pair again fans the lines out to both sides, closer together the more flights there are.
- **Hike**: a winding line for illustration. There is no trail data.

Countries light up as the vehicle enters them, also those it only drives, rides or sails through, and all of them count in the totals at the end. Countries a plane flies over do not count.

One-way streets and timetables are ignored, so distances are close but not exact.

## Map data

The prepared data is in `public/`. A config file in [`configs/`](configs) says what goes into it, and one command downloads and builds it:

```bash
npm run data
```

| Command | What it does |
|---|---|
| `npm run data` | Downloads what is missing, then builds |
| `npm run data:plan` | Shows what the config asks for, what is missing and roughly how big it is |
| `npm run data:fetch` | Only downloads |
| `npm run data:build` | Only builds, from what is downloaded |

Add `-- --only parks,places` to run single steps (`node scripts/data.mjs --help` lists them). Downloads are kept in `.data-cache/`, so a second run only fetches what is new; delete the folder to start over or to get fresh data.

### Choosing the data

| Config file | Contents | Downloads | Finished app |
|---|---|---|---|
| [`configs/default.json`](configs/default.json) | World map at 2 km per pixel, towns above 10,000 people, airports, national parks. No regions | 120 MB, one minute | 40 MB |
| [`configs/europe-south-america.json`](configs/europe-south-america.json) | Also Europe, Chile and Argentina at 125 m per pixel, with routes and villages | 9 GB, ten minutes | 550 MB |

To use another file than the default, put its path in a `.env` file in the project folder:

```bash
echo "DATA_CONFIG=configs/europe-south-america.json" > .env
```

Then `npm run data`, `npm run dev`, `npm run build` and `npm test` all use it. `DATA_CONFIG` can also be set in the environment, which wins over `.env`. For a single run of the data scripts, add the path to the command:

```bash
npm run data -- --config configs/europe-south-america.json
```

Your own data set is a copy of one of these files under a new name. After changing the config, run `npm run data` and then `npm run build`. Both files write to `public/`, so building one replaces the other; to keep two side by side, give them different `paths.output` folders.

### The config file

`regions` holds everything that is set per area. The rest of the file applies to the whole world.

| In each of `regions` | Meaning |
|---|---|
| `id`, `name` | Short id for file names; name shown in the app |
| `box` | `[west, south, east, north]` in degrees; routes are mapped inside it |
| `imageryBox` | Box for the detailed imagery, if it should differ |
| `countries` | Two-letter codes of the countries in the region |
| `network.roads` | Any of `motorway`, `trunk`, `primary`, `secondary`, or `[]` for none. Without `secondary` the download and the routing data are much smaller, but many smaller towns are only reached by a straight line |
| `network.rail`, `ferries`, `rivers` | `true` or `false`: railways, ferry lines, and rivers for boat trips |
| `everySettlement` | Where even the smallest village can be found: `true` for all countries of the region, `false` for none, a list like `["DK", "SE"]` for only these, or `{ "except": ["RU"] }` for all but these |
| `limits` | Box to cut a country's villages to, for example `{ "RU": [19, -90, 60, 90] }` for Russia up to the Urals |
| `coarseBorders` | Countries that use the simpler border shape |

A network setting that is left out counts as on; `everySettlement` counts as `false`.

| For the whole world | Meaning |
|---|---|
| `imagery.month` | NASA image of that month of 2004: `july` is green, `january` has snow in the north |
| `imagery.worldLevel` | World map: `3` = 2 km per pixel, `4` = 1 km, 0.4 GB more to download. Must be `4` with regions |
| `imagery.sentinel` | `false` leaves out Sentinel-2: a much smaller download, but only 500 m per pixel |
| `imagery.detailLevel` | `7` = 125 m per pixel, `6` = 250 m, `5` = 500 m, inside the regions. Each step down makes the app much smaller |
| `places.worldMinPopulation` | Smallest town outside `everySettlement`, from `500` people. Capitals and regional seats are always included |
| `places.airports`, `nationalParks` | `true` or `false` |
| `paths.cache`, `paths.output` | Folders for downloads and for the finished data |

| What | Source | Licence |
|---|---|---|
| Imagery, worldwide | NASA Blue Marble with bathymetry, 1 km per pixel | Public domain |
| Imagery detail, configured regions | Sentinel-2 composite 2021, ESA WorldCover (contains modified Copernicus Sentinel data), 148 m per pixel | CC BY 4.0 |
| Airports | OurAirports | Public domain |
| Places | GeoNames | CC BY 4.0 |
| National parks | Wikidata | CC0 |
| Roads, rails, ferries, rivers, lakes | OpenStreetMap, through OpenFreeMap / OpenMapTiles vector tiles | ODbL |
| Coastline | OpenStreetMap, from osmdata.openstreetmap.de: full detail with regions, otherwise simplified | ODbL |
| Country borders, with regions | OpenStreetMap, through Nominatim (inside the regions) and Overture Maps (elsewhere, coarser) | ODbL |
| Country borders without regions, country lookup for places | Natural Earth 1:10m | Public domain |
| Flags | flag-icons | MIT |

How the map is put together:

- `build-textures.mjs` cuts NASA's image into tiles and paints water from OpenStreetMap shapes, because tidal flats and muddy water look like land from space. Each tile also stores the distance to the shore, from which the globe draws a sharp coastline at any zoom.
- `build-detail.mjs` adds the detailed levels. Fine structure comes from Sentinel-2, overall colour from NASA, so the look stays the same when zooming.
- `build-borders.mjs` prepares the country highlight. It only stores borders on land. The coast of a highlighted country is drawn by the globe from its own shoreline, so outline and picture always match.

If you share videos, keep the credit: OpenStreetMap, Copernicus/ESA and GeoNames require it. It appears with the totals at the end. If you turn the totals off, add the credit yourself, for example in the caption.

## Code

- `src/engine`: globe, routes, camera timeline, vehicles, frame renderer, export. A frame depends only on its time, so preview and export match.
- `src/data`: place search (cities load at the start, villages in small files by their first letters while typing), road and rail routing, sea routing.
- `src/ui`, `src/store.ts`: the editor and saving.
- `scripts`: the data pipeline. `data.mjs` is the entry point and `config.mjs` reads the config; `upload-data.mjs` uploads the result for the website; the others are its steps.
- `npm test` checks routes against known distances, place search, camera smoothness and trip files. Tests of real routes and villages need the data of `configs/europe-south-america.json` and are skipped without it.

## Licence

The code is under the [MIT licence](LICENSE). The map data is not part of the repository and keeps the licences of its sources, listed under [Map data](#map-data).
