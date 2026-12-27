# Which builds check who owns a reminder

Written on December 27, 2026, for the choice of a build to go back to. The owner names that build.

A reminder carries the account that made it since `9a0819d950` (December 15, 2026). Only that account sees it. A build from before that commit does not know the mark: with the switch off it shows every reminder on the phone to whoever is signed in, also those that a newer build wrote.
So a build to go back to has to contain `9a0819d950`.

| Build or line of work | Contains it |
| --- | --- |
| Portava 1.0.1 (7), put on a phone on December 12 from `51ce65ff2` | No |
| The local iPhone build of November 14 from `328a9768c` | No |
| `main` at `9cb623a50` | No |
| The four `release/` branches of December 16 | No |
| The staging and beta branches from before the beta release line: `codex/render-free-staging`, `codex/staging-trip-day-20261227`, `codex/beta-public-settings-20261226`, `codex/beta-notification-compatibility-20261226`, `codex/beta-schema-compatibility-20261226` | No |
| The signed build for a phone of December 17, Portava 1.0.1 (7), from the app source of `f49b8bc8a` ([record](claude-dec17-review.md)) | Yes |
| The simulator and unsigned builds of December 17 from `f49b8bc8a` | Yes |
| `codex/beta-verified-release-20261226` at `a0ca54dc5` | Yes |
| `claude/rumazi-release-candidate` at `1f98dfd5f` | Yes |

No record says that the signed build of December 17 was ever installed on a phone or started there. Whether its signing profile is still valid was not checked: look at that before you choose it.

The version number does not tell them apart: the builds of November 14, December 12 and December 17 all say 1.0.1 (7). Ask for the commit, and check it with

```sh
git merge-base --is-ancestor 9a0819d950 <commit> && echo yes
```

This looks at commits, not at installed apps. Which commit a phone has now was not read from the phone.
