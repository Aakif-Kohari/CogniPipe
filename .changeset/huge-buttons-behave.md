---
'@cognipipe/node-http': minor
---

`node-http` now resolves redirects itself (max 5 hops, one shared timeout). It refuses an `https:` → `http:` hop and any non-http(s) hop, drops `Authorization`, `Cookie`, `Proxy-Authorization` and `X-Api-Key` when a hop leaves the configured origin, and applies RFC 9110 method rewriting (`303`, and `301`/`302` for unsafe methods, become `GET`). Network error text and `.cause` are bounded and have credential-header values redacted. `HttpNodeOutput` is unchanged.

**Behaviour change:** a workflow that relied on an https→http redirect, or on credentials being forwarded to another origin, now fails with `STEP_EXECUTION_FAILED` instead of proceeding.
