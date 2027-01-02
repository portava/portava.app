# December 31 approval through 4501

The owner approved the [160 files in order](dec29-local-4501.csv) with SHA-256
`4734ba059a3999302042abaa3fc3d1db4cc5e30ebea7b4409ac3dffc9f8d6034`.
The [earlier 151](dec29-through-4496.md) retain their SQL, checksums and relative order.
The nine additions are 4486, 4487, 4488, 4490, 4497, 4498, 4499, 4500 and 4501.

The separate permission for portava-ci covers only those additions after a fresh
inventory, backup, verified restore, rollback rehearsal and idle check. Keep
4383 withheld. Exclude 4435, 4436, the Buddy companion and any later proposals.
The production and beta databases, the PostGIS maintenance window and broader
release remain on hold. The ordinary migration runner keeps its hold.

## Recovery

Both engines matched the [local rehearsal](dec29-local-4501.md) and the
[rollback results](evidence/README.md). The nine additions reversed cleanly.
The four earlier payout refusals remain intentional. Preserve a verified backup.
For installations that started at 151, reverse the nine additions in descending
installation order using the [reversal checks](README.md#what-stops-a-rollback-on-a-database-in-use).
Export location timestamps before removing 4501. Stop if any state, checksum,
guard or receipt differs from the verified baseline. Never treat a file-list
approval as a live inventory or an instruction to release.
