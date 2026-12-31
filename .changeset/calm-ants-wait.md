---
'@cognipipe/core': patch
---

A step retry delay longer than about 24.8 days no longer retries after 1 ms. It now waits for the longest time a Node.js timer can hold.
