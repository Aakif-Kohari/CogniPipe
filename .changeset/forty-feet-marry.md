---
'@cognipipe/node-http': minor
---

Add the `captureSetCookie` option (default `false`). When enabled, the step output includes `setCookie`, a list of every `Set-Cookie` value from the final response; `headers['set-cookie']` keeps only one. Cookie values are secrets: they are stored in the workflow context and printed by `cognipipe run --verbose`.
