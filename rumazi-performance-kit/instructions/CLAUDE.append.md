# Claude instruction integration

Merge this import into the repository-root `CLAUDE.md` if a bridge to the shared repository instructions is needed:

```md
@AGENTS.md
```

Keep useful existing Claude-specific instructions and hooks. Do not replace the entire file with this snippet without reviewing it. Confirm in the installed client's context display that the intended instructions loaded.

Current Claude Code documentation describes direct AGENTS.md support with version/configuration conditions. The import remains documented for mixed-tool repositories and sessions where direct loading is unavailable. It is unnecessary to print the same instructions again through a SessionStart hook.

Source: https://code.claude.com/docs/en/memory
