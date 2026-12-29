# App links and Discovery SQL under review

These six SQL files preserve the source from the app-links branch at `41b239e5ff`. The local integration keeps them outside the migration runner. The approved 144-file release list and the 143 rollback scripts are unchanged.

| Source numbers | Purpose | Current use |
| --- | --- | --- |
| 4463 and 4464 | Stamp styles and print editions | The isolated stamp style test applies both files to PGlite. Shared style storage needs this schema. Readers can omit decorations when the table is unavailable. |
| 4467 and 4469 | Behavioral and Discovery indexes on rank events | Optional database optimizations. The release already assigns both numbers to different files. |
| 4468 and 4470 | Discovery scheduler and visibility queries | The isolated PostgreSQL scripts test these versions. The release already assigns both numbers to different files. |

Any later release proposal needs to reconcile the stamp receipts and the four conflicting numbers, verify the resulting migration order and recovery plan, and record approval of the exact list. This directory carries no deployment approval.
