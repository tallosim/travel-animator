/** National parks of the world from Wikidata (CC0) -> parks/parks.json in the cache */
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { CACHE, plan } from './config.mjs';

const OUT = `${CACHE}parks/`, have = existsSync(`${OUT}parks.json`);
plan('list', 1, have ? 0 : 1, 2);
if (have) { console.log('already there'); process.exit(0); }
const query = `SELECT ?p (SAMPLE(?en) AS ?name) (SAMPLE(?any) AS ?other) (SAMPLE(?c) AS ?cc) (SAMPLE(?xy) AS ?at) (MAX(?n) AS ?links) (GROUP_CONCAT(DISTINCT ?l; separator="|") AS ?labels) WHERE {
  ?p wdt:P31/wdt:P279* wd:Q46169 ; wdt:P625 ?xy ; wikibase:sitelinks ?n .
  OPTIONAL { ?p wdt:P17/wdt:P297 ?c }
  OPTIONAL { ?p rdfs:label ?en FILTER(LANG(?en) = "en") }
  OPTIONAL { ?p rdfs:label ?any FILTER(LANG(?any) IN ("es", "de", "fr", "da", "hu", "pt", "it", "mul")) }
  OPTIONAL { ?p rdfs:label ?l FILTER(LANG(?l) IN ("es", "de", "fr", "da", "hu", "pt", "it", "sv", "nb")) }
  FILTER NOT EXISTS { ?p wdt:P576 ?gone }
} GROUP BY ?p`;
const res = await fetch('https://query.wikidata.org/sparql', {
  method: 'POST', headers: { Accept: 'application/sparql-results+json', 'User-Agent': 'travel-animator-setup/1.0', 'Content-Type': 'application/x-www-form-urlencoded' },
  body: new URLSearchParams({ query }), signal: AbortSignal.timeout(75_000),
});
if (!res.ok) throw new Error(`Wikidata: HTTP ${res.status} ${(await res.text()).slice(0, 200)}`);
const parks = (await res.json()).results.bindings.flatMap((b) => {
  const m = /Point\(([-\d.]+) ([-\d.]+)\)/.exec(b.at?.value ?? ''), name = b.name?.value ?? b.other?.value;
  return m && name ? [{ name, cc: b.cc?.value ?? '', lon: +m[1], lat: +m[2], links: +b.links.value, labels: (b.labels?.value ?? '').split('|').filter(Boolean) }] : [];
});
mkdirSync(OUT, { recursive: true });
writeFileSync(`${OUT}parks.json`, JSON.stringify(parks));
console.log(`${parks.length} national parks`);
