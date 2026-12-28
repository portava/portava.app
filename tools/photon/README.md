# Rumazi Photon place lookup

The private Supabase function serves reverse POI searches from a compact index
of the [Photon 1.x Portugal extract](https://download1.graphhopper.com/public/europe/portugal/).
The source is © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright).
The derived database in `supabase/functions/discovery-photon/tiles.ts` is available
under the [Open Database License 1.0](https://opendatacommons.org/licenses/odbl/1-0/).
The index includes named records matching Discovery categories. It contains
OpenStreetMap identifiers, centroids, classification and names, without live
hours or availability. The data date comes from the dump metadata.

## Refresh the extract

Run from the repository root with Node 24 and zstd. Download and check the
published file before running the importer. The importer replaces the regional
index. Keep the previous file until the output and tests have been checked.

```sh
set -o pipefail
zstd -dc photon-dump-portugal-1.0-latest.jsonl.zst | node tools/photon/index.mjs
cd artifacts/api-server
node --import tsx/esm --test src/test/discoveryPhoton*.test.ts
```

Deploy all four files under `supabase/functions/discovery-photon/` to the
matching Supabase environment, staging first. Use the repository's function
configuration. The endpoint verifies a timestamped signature of the form body.
It accepts neither unsigned requests nor user JWTs. The API and function use
their own environment's existing server-side secrets. Do not put them in app
code or copy them into the query.

The service works independently of Komoot's public demo. Regions outside the
index return no fallback results unless a hosted service is configured. An
optional server-only `HEIGIT_API_KEY` in the function environment enables the
[HeiGIT Photon API](https://api.heigit.org/) for misses. Confirm service terms,
quotas, attribution and live responses on staging before enabling it in production.
