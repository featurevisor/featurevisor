#!/usr/bin/env node

// Node keeps the code it compiles between runs, in the system's temporary directory, so every
// command starts faster. NODE_DISABLE_COMPILE_CACHE=1 turns it off.
// eslint-disable-next-line
require("node:module").enableCompileCache?.();
// eslint-disable-next-line
require("./lib/index");
