---
'@cognipipe/node-http': minor
---

Add an opt-in host allow-list and an outcome-unknown flag. When the operator sets `COGNIPIPE_ALLOWED_HOSTS` (comma-separated hosts, `*.example.com` for subdomains), a `url` or a redirect to any other host is refused; unset or blank means no restriction. A `POST`, `PUT`, `PATCH` or `DELETE` that fails after the request was sent (timeout, dropped connection, unreadable response) now carries `context.outcomeUnknown: true`, because the server may have acted. A refused redirect and any `GET` are never flagged.
