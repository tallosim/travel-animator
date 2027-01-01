# Travel Animator

Turns a trip into a video: a satellite globe, a camera that follows a plane, train, car, bus, ferry or hiker, and routes that follow real roads, rails and ferry lines. Everything runs in the browser. There is no server, account or API key.

## Run it

```bash
npm install
npm run data
npm run dev
```

`npm run data` downloads and prepares the map and place data, which is not part of the repository (see [Map data](#map-data)). It is needed once.

`npm run build` writes the finished app to `dist/` (about 500 MB, most of it map imagery). Put that folder on any static host, or try it with `npm run preview`. It needs a web server: opening `index.html` straight from the disk does not work, because browsers block pages from reading files that way.

## Make a video

1. Add stops by city name, national park, airport code (`CPH`) or coordinates (`47.5, 19.04`). Drag to reorder, or insert a stop above or below another from its `…` menu. **Select** ticks several stops to move, copy, cut, paste or delete them together, also into another trip.
2. Choose how you got to each stop. In the `…` menu a stop can be renamed, changed to a different place, moved to exact coordinates, or turned into a pass-through point that only bends the route.
3. Missing a place? Choose "Add your own place" in the search, or open **My places**. Type the coordinates or pick the spot on the map.
4. Set the opening title, subtitle and how long they stay, the shape, the colours of the route and the countries, speed and overlays under **Look**. Without a title of its own, the video opens with the trip's name. Water comes in two versions: bright blue, or satellite, where rivers and lakes are shown exactly as photographed and the sea has NASA's original colours.
5. **Export** to MP4, MOV, WebM or GIF; square, 9:16, 4:5 or 16:9; 720p to 4K; 30 or 60 fps.

Trips and your own places are saved in this browser's local storage. **Download** saves the open trip as a file, **Upload** opens one (or drop it on the window), and **Back up all** saves everything. Uploading never overwrites a trip you already have.

Use Chrome or Edge for exporting. Other browsers work if they can encode the chosen video type, and the app says so if they can't.

## What to expect from the routes

- **Car, bus, train**: main roads (motorway, trunk, primary, secondary) and railways in Europe, Chile and Argentina. Europe ends at 46° east and includes Turkey and Cyprus. Elsewhere the leg is a direct line, marked "direct" in the list.
- **Ferry**: a real ferry line if there is one. Otherwise, in the configured regions, the boat finds its own way over lakes, rivers, locks and along the coast, so canal boats and river cruises work too. Long voyages take the shortest way over the sea.
- **Plane**: great circle. Flying the same pair again fans the lines out to both sides, closer together the more flights there are.
- **Hike**: a winding line for illustration. There is no trail data.

Countries light up as the vehicle enters them, also those it only drives, rides or sails through, and all of them count in the totals at the end. Countries a plane flies over do not count.

One-way streets and timetables are ignored, so distances are close but not exact.

## Map data

The prepared data is in `public/`. What goes into it is set in one file, [`data.config.json`](data.config.json), and one command downloads and builds it:

```bash
npm run data
```

| Command | What it does |
|---|---|
| `npm run data` | Downloads what is missing, then builds |
| `npm run data:plan` | Shows what the config asks for, what is missing and roughly how big it is |
| `npm run data:fetch` | Only downloads |
| `npm run data:build` | Only builds, from what is downloaded |

Add `-- --only parks,places` to run single steps (`node scripts/data.mjs --help` lists them) and `-- --config other.json` to use another file. The config file can also be set as `DATA_CONFIG`, in the environment or in a `.env` file. Everything takes about 9 GB of downloads and ten minutes. Downloads are kept in `.data-cache/`, so a second run only fetches what is new; delete the folder to start over or to get fresh data.

### `data.config.json`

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
| `imagery.sentinel` | `false` leaves out Sentinel-2: a much smaller download, but only 500 m per pixel |
| `imagery.detailLevel` | `7` = 125 m per pixel, `6` = 250 m, `5` = 500 m, inside the regions. Each step down makes the app much smaller |
| `places.worldMinPopulation` | Smallest town outside `everySettlement`: `500`, `1000`, `5000` or `15000` people |
| `places.airports`, `nationalParks` | `true` or `false` |
| `paths.cache`, `paths.output` | Folders for downloads and for the finished data |

After changing the config, run `npm run data` and then `npm run build`. `npm run dev` and `npm run build` use the same config, so a second dataset can live next to the first: give it its own `paths.output` and set `DATA_CONFIG` for both commands.

| What | Source | Licence |
|---|---|---|
| Imagery, worldwide | NASA Blue Marble with bathymetry, 1 km per pixel | Public domain |
| Imagery detail, configured regions | Sentinel-2 composite 2021, ESA WorldCover (contains modified Copernicus Sentinel data), 148 m per pixel | CC BY 4.0 |
| Airports | OurAirports | Public domain |
| Places | GeoNames: everywhere above 5,000 people; every settlement in the EU, the Schengen countries, the UK, Chile and Argentina | CC BY 4.0 |
| National parks | Wikidata | CC0 |
| Roads, rails, ferries, rivers, lakes | OpenStreetMap, through OpenFreeMap / OpenMapTiles vector tiles | ODbL |
| Coastline | OpenStreetMap, full detail, from osmdata.openstreetmap.de | ODbL |
| Country borders | OpenStreetMap, through Nominatim (Europe, Chile, Argentina) and Overture Maps (elsewhere, coarser) | ODbL |
| Country lookup for places | Natural Earth 1:10m | Public domain |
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
- `scripts`: the data pipeline. `data.mjs` is the entry point and `config.mjs` reads the config; the others are its steps.
- `npm test` checks routes against known distances, place search, camera smoothness and trip files.
