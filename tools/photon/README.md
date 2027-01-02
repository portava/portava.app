# Rumazi worldwide place searches

Only a server with `PORTAVA_DEPLOYMENT_ENV` set to `production` or `beta` uses any of this. Every other process, a local one or a test run, asks Overpass alone.

A successful Overpass answer wins, including a successful empty response. After a failed read, Render sends a rounded destination, search radius and category tags to the matching signed Supabase function. The request excludes account IDs, search text and precise device positions.

## Automatic updates

The first fallback worldwide is the latest compatible [Protomaps daily OpenStreetMap release](https://docs.protomaps.com/basemaps/downloads). Matching saved Portugal or city rows remain available during outages. Render sets skip_hosted when it already has a matching offline answer or the hosted provider is paused. With no matches in the daily index or the applicable saved copies, the function can request HeiGIT. One daily match is enough to avoid a hosted request. Keep the quota reset and Retry-After checks enabled.

An uncached successful Overpass lookup also prepares the area in the background. It preserves the primary response, including a successful empty response. This work is best effort, limited to two requests at once and deduplicated by rounded center for ten minutes per API process. It asks for a fixed category without using a hosted credit. Only map tile offsets go to the daily publisher.

The lookup checks the build list on first use. A worker remembers the two most recent compatible builds for ten minutes and retries an unavailable list after one minute. Each release has its own tile cache. The reported date comes from the OSM replication timestamp in the archive. A failed release can fall back to the prior one or the Source Cooperative mirror within the request deadline. The dated regional copies take precedence over older results when they have matching rows. Places from here stay in the memory of one server process for ten minutes and are never written to the shared Discovery cache, where they would stand in for the whole city. Because the lookup covers a small area, the page still names Overpass as a source that was not read, and the category counts are not taken from here.

Daily updates require no code deployment, scheduler or account change. They refresh the area being searched. The service does not download entire countries at runtime. Sparse locations and searches over large radii may have fewer results because remote reads cover a limited area. Older matching address and meal details are supplemental. The catalog cannot confirm live opening hours.

## Shared neighbourhood catalogs

The server reads up to four zoom-15 tiles and one zoom-14 tile around a rounded center. Each successfully decoded daily tile is saved for all eight supported categories. Other map labels are excluded to keep dense areas compact. The tile key, daily build, actual OSM date, compressed public map features and refresh time are the only columns. No user identifier, search text, query category or device position belongs in this table. Empty tiles are valid. Failed tile reads are retried on later lookups. The undated mirror never writes to the catalog.

A complete current catalog answers a different radius or category without downloading map tiles. Newer daily builds refresh on demand. An interrupted update can use older rows with their own date. Database errors leave direct map reads available. The database accepts up to five tiles per call, skips older revisions, expires tiles from reads after 14 days, and prunes expired rows and entries beyond 4,096 on writes. Each gzip payload is limited to 64 KiB as base64 and 512 KiB decoded. Oversize tiles still answer the live request. User traffic, location coverage and map density determine the actual size. No global import or scheduled job is required.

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
deno test --no-config --no-lock supabase/functions/discovery-photon/{archive,catalog}_test.ts
cd artifacts/api-server
node --import tsx/esm --test src/test/discovery{Photon,PhotonEdge,Catalog,OsmCatalog.pglite,PlaceBackup}.test.ts
```

## Deployment and verification

docs/qualification/migration-crosswalk-dec18/held/4466_discovery_osm_catalog.sql has no approval yet. Apply it in the target database only once the owner has approved it, unless the objects are there already (docs/migrations.md). The lookup also works without them, only slower. Verify that only the service role can use the table and RPC among the API roles. Deploy index.ts, handler.ts, archive.ts, catalog.ts, daily.ts, lookup.ts and tiles.ts as discovery-photon through the Supabase integration, then verify the matching Render API. Start with staging. Check a previously uncovered area, repeat with a different category and radius and verify an OSM catalog hit without a rewrite. Check both a hosted gap and a complete daily answer. Inspect source dates, coordinates and repeat IDs before production. The function checks its own timestamped HMAC signature. An unsigned POST must return 401. Keep the signing key and HEIGIT_API_KEY server-side in their existing environments.

The public place data comes from © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright) through Photon and Protomaps. Derived databases are available under the [Open Database License 1.0](https://opendatacommons.org/licenses/odbl/1-0/).
