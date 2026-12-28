# Rumazi regional place searches

A successful Overpass answer wins, including a successful empty response. After a failed read, Render sends a rounded destination, search radius and category tags to the matching signed Supabase function. The request excludes account IDs, search text and precise device positions.

## Automatic updates

Portugal and the 21 catalog areas use the [Protomaps daily OpenStreetMap releases](https://docs.protomaps.com/basemaps/downloads) on demand. Render checks the city footprint and signs the existing skip_hosted option for catalog lookups. The function recognizes Portugal from the regional cells and nearby matches. Both paths try the current spatial index before returning a bundled snapshot. Most searches outside those areas go to hosted HeiGIT first and use the daily index during provider errors or quota pauses.

The lookup checks the build list on first use. A worker remembers the two most recent compatible builds for ten minutes and retries an unavailable list after one minute. Each release has its own tile cache. The reported date comes from the OSM replication timestamp in the archive. A failed release can fall back to the prior one or the Source Cooperative mirror within the request deadline. The dated regional copies take precedence over older results when they have matching rows. A result page normally stays in the Discovery cache for two hours.

Daily updates require no code deployment, scheduler or account change. They refresh the area being searched. The service does not download entire countries at runtime. Sparse locations and searches over large radii may have fewer results because remote reads cover a limited area. Older matching address and meal details are supplemental. The catalog cannot confirm live opening hours.

## Bundled outage copies

These files are release assets. They stay at their recorded dates until rebuilt. Run these commands from the repository root when packaging a newer offline copy.

For Portugal, download the [Photon 1.x extract and checksum](https://download1.graphhopper.com/public/europe/portugal/). Verify the checksum before import. The importer reads the dataset timestamp from the dump.

```sh
set -o pipefail
zstd -dc photon-dump-portugal-1.0-latest.jsonl.zst | node tools/photon/index.mjs
```

For the dated city index, use Deno. The builder checks the configured categories, city coverage and build dates before writing the compact copy. The older Photon catalog remains available for missing areas and detail matching. Never update a data date by hand.

```sh
deno run --no-lock --no-config \
  --allow-read=artifacts/api-server/src/lib \
  --allow-write=artifacts/api-server/src/lib/discoveryCityIndex.ts \
  --allow-net=build-metadata.protomaps.dev,build.protomaps.com,data.source.coop \
  tools/photon/cities.ts
deno check --no-config --no-lock supabase/functions/discovery-photon/index.ts
deno test --no-config --no-lock supabase/functions/discovery-photon/archive_test.ts
cd artifacts/api-server
node --import tsx/esm --test src/test/discoveryPhoton*.test.ts src/test/discoveryCatalog.test.ts
```

## Deployment and verification

Deploy index.ts, handler.ts, archive.ts, daily.ts, lookup.ts and tiles.ts as discovery-photon through the Supabase integration, then verify the matching Render API. Start with staging. Check fresh city, mainland, island and nonregional searches, source dates, coordinates and repeat IDs before production. The function checks its own timestamped HMAC signature. An unsigned POST must return 401. Keep the signing key and HEIGIT_API_KEY server-side in their existing environments.

The public place data comes from © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright) through Photon and Protomaps. Derived databases are available under the [Open Database License 1.0](https://opendatacommons.org/licenses/odbl/1-0/).
