#!/usr/bin/env node

// Node keeps the code it compiles between runs, in the system's temporary directory, so every
// command starts faster from the second run on. The first is slower for it, and a CI machine is new
// each time, so it keeps nothing there. NODE_DISABLE_COMPILE_CACHE=1 turns it off.
// eslint-disable-next-line
if (!process.env.CI) require("node:module").enableCompileCache?.();
// eslint-disable-next-line
require("./lib/index");
