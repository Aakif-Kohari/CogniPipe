---
'@cognipipe/node-http': minor
---

`node-http` now resolves redirects itself (max 5 hops, one shared timeout). It refuses an `https:` → `http:` hop and any non-http(s) hop, drops `Authorization`, `Cookie`, `Proxy-Authorization` and `X-Api-Key` when a hop leaves the configured origin, and applies RFC 9110 method rewriting (`303`, and `301`/`302` after a `POST`, become `GET`). Network error text and `.cause` are bounded and have credential-header values redacted. `HttpNodeOutput` is unchanged.

**Behaviour change:** a workflow that relied on an https→http redirect now fails with `STEP_EXECUTION_FAILED`. A redirect to another origin is still followed, but without `Authorization`, `Cookie`, `Proxy-Authorization` and `X-Api-Key`, so a workflow that relied on those being forwarded may now get a 401 from the second origin.

A `url` containing `user:password@`, a redirect `Location` containing credentials, and an invalid header name or value are rejected before anything is sent, and are never flagged `outcomeUnknown`. Credential-header detection is pattern based (`Authorization`, `Cookie`, `Proxy-Authorization`, `X-Api-Key`, `Api-Key`, `X-Auth-Token`, `X-Goog-Api-Key`, `Ocp-Apim-Subscription-Key`, …) for both the cross-origin drop and error redaction. A URL echoed in an error has its query string replaced with `?[redacted]`.
