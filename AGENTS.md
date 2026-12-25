# Unify

This repository holds Unify, an independent Windows workspace for local coding assistants. RelayDesk is its monitoring and remote access component and keeps that name in code and runtime paths. Work only inside this project. Never bring in workspace content, credentials, live session records, personal paths, account identifiers or unrelated project history.

Geeber handles integration, the local data layer, Windows lifecycle and verification. Beeber uses only Claude Code Opus 5.6 with high effort and included first-party Max usage. Stop his task if the model or subscription is unavailable. No extra usage or model fallback.

Give Beeber the bulk of implementation and source review in isolated worktrees. Both Geeber and Beeber may delegate independent tasks to subagents when useful. Beeber’s subagents must follow the same model, effort and billing restrictions.

Use isolated edits for concurrent work. Use synthetic data and ephemeral ports in tests. Protect loopback access, require a second independent account check on the private listener and keep remote access disabled by default. Never enable network sharing during development. Commit explicit source paths only and review them for sensitive data before pushing to the private origin.
