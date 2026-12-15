'use strict';

// Loaded by every node package's Jest config (setupFiles). The operator allow-lists are read from
// the process environment, so a developer who exports them for their own work would otherwise
// make unrelated tests fail. Tests that exercise the policy set the variables themselves.
delete process.env.COGNIPIPE_ALLOWED_ENV_VARS;
delete process.env.COGNIPIPE_ALLOWED_HOSTS;
