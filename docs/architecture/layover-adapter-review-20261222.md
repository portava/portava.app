# Independent review of historical layover replay · 2026-12-22

Codex reviewed the offline comparison of stored decisions for the eleven sources below. This records adapter equivalence only. The release hold remains in place. No owner export, deployment attribution, database round trip or device certification was authorized or performed.

The reviewed implementation is in `933b1c739` with adapter blob `592fe2ac9a6960a791e122e0d7bd7db8c240d40a` and cohort blob `c5350956281884fcb683507e654b7cad8c4ffaa7`. The subsequent interruption fix changed shutdown handling only.

## Reviewed sources

Each source ran 600 valid controls, 600 null-rule cases and 600 one-microsecond alterations per timestamp across three fields. All controls matched and all changes were detected. The collapsed-code column counts the additional multi-code arrays combined into one string, all detected. Baseline comparisons include altered columns, incomplete inputs, foreign versions and historical golden scenarios where available.

| Release commit | Rule set | Baseline comparisons | Collapsed codes | Engine source digest |
|---|---:|---:|---:|---|
| `1fe72289bb73` | 1 | 3080 | 535 | `d871da5bf4e67ef0ac4568ff2d689bfff28e77cb4d59860e7f1ead1715b9fdc8` |
| `e0d858f28791` | 1 | 3080 | 535 | `00f3b83b97f80c7ea78f2f5a66df23b102d60546b6f43d5f527d51dce40eb1c3` |
| `74890f9065d1` | 1 | 3080 | 535 | `22b76eab51a74735884463be2ef036d7e66a25380d93cf20027f747613829279` |
| `9018c19667ac` | 1 | 3124 | 452 | `1cef6917785731c55f89fb40b9fe9c86b3ad8937c4f090c7c4bc0f49e5b08f72` |
| `234e942b00ec` | 1 | 3124 | 452 | `74a3addb95277872db51da152024c6ae97329e36bf3829103da8ab4f620dd4ec` |
| `d0e96a6dd590` | 1 | 3138 | 469 | `0508f7382c4fbe9f5882dfeefc5392d66c14cb446d0eeba3b12bc35c6b68c822` |
| `f1e9aaa5f239` | 1 | 3173 | 470 | `80655daac6bf06efc1ed09720f40a9b8277bd1f258a0775fc2eef375d574b3f8` |
| `6070aeeb54a8` | 1 | 3173 | 470 | `783668d04a3229c940d930602d6aea3b5405d037609d8ca28e32b92f188c9607` |
| `2de186f820bb` | 1 | 3173 | 470 | `6462a8381275191e7c488027b860638cd510f6c6e7d1cd025cb632d84a3a2928` |
| `72a5b11a2609` | 2 | 3173 | 470 | `ea4974ebfa1a8b63e1535fbd8a44ab3ee35e5b9849674a174946e6166481b91a` |
| `f5cd81ef380b` | 2 | 3173 | 470 | `925b66062dd0af9676e62f3196a714dbf53068ae13ee78ea3de151226a4feb1c` |

## Evidence and limits

The offline review extracted 19 trees from Git and verified their source digests. For the eleven older trees the reference was the native comparator from `aeae2749964e` with imports redirected to the historical engine. The other eight also ran their own comparator. The baseline reproduced 85,193 comparisons across all 19 trees. Additional runner checks verified that stricter offline validation rejects the malformed cases that historical comparison alone accepted.

For the October rule change, 36 of 600 rows from `2de186f82` differed only in rules when replayed by `72a5b11a2`. All 600 were rejected with null rules. A match cannot establish the writer. Use verified deployment records and block ambiguous rows.

The audit handoff `chat11-layover-historical-replay-20261222/codex-review/strict-replay/` contains the procedure in `REVIEW.md`, baseline output in `proof`, the runner in `recheck.mjs` and per-build counts in `recheck.jsonl`. Review any replacement source separately.

## Release integration verification

The release also rejects invalid calendar days and 24-hour timestamps that roll into the next day. At integration, the 19 source extractions, baseline comparisons and per-build runner results reproduced the independent evidence after this change. The reviewed adapter SHA-256 is `206aec266de71c0f1eb7b0ebddbfa74b3a4bfbc1497ea610ff7b9661ea19bd0c`. An absent or different digest leaves the adapter unreviewed. The deployment record and owner cohort remain separate requirements.
