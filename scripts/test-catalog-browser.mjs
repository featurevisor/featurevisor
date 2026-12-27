/* global process */

// Build Catalog before running. Only temporary fixtures and an isolated Chrome profile are used.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const {
  createCatalogApi,
  exportCatalog,
  serveCatalog,
  startCatalogDevMode,
  resolveCatalogRequestPath,
} = require("../packages/catalog/lib/index.js");
const temporary = mkdtempSync(join(tmpdir(), "featurevisor-catalog-browser-"));
const featureKey = "checkout/cart 100% β";
const scenarioKey = "quality/cart.ready";
const specKey = "features/cart";
const setKeys = ["dev", "production β"];
const encode = (value) => encodeURIComponent(value).replace(/%2F/gi, "%252F");
const json = JSON.stringify;
// What pages ask of any other host. A Catalog has everything it needs beside it, fonts included.
const outside = new Set();
let chrome;
let cdp;

// An interrupted run must not leave a headless browser behind. Normal and failed
// runs close it in main's finally block.
function killChrome() {
  if (chrome && chrome.exitCode === null && chrome.signalCode === null) chrome.kill("SIGKILL");
}
process.on("exit", killChrome);
for (const [signal, code] of [
  ["SIGINT", 130],
  ["SIGTERM", 143],
  ["SIGHUP", 129],
]) {
  process.once(signal, () => {
    killChrome();
    rmSync(temporary, { recursive: true, force: true });
    process.exit(code);
  });
}
let server;
let browserLog = "";

async function until(read, label, timeout = 15000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const value = await read();
    if (value) return value;
    await delay(25);
  }
  throw new Error("Timed out: " + label);
}

async function connect(url) {
  const socket = new WebSocket(url);
  await once(socket, "open");
  let sequence = 0;
  const pending = new Map();
  const listeners = new Set();
  socket.addEventListener("message", ({ data }) => {
    const message = JSON.parse(data);
    if (message.id) {
      const request = pending.get(message.id);
      if (!request) return;
      pending.delete(message.id);
      clearTimeout(request.timer);
      if (message.error) request.reject(new Error(json(message.error)));
      else request.resolve(message.result);
    } else {
      for (const listener of listeners) listener(message);
    }
  });
  socket.addEventListener("close", () => {
    for (const request of pending.values()) {
      clearTimeout(request.timer);
      request.reject(new Error("Browser connection closed"));
    }
    pending.clear();
  });
  return {
    send(method, params = {}) {
      return new Promise((resolve, reject) => {
        const id = ++sequence;
        const timer = setTimeout(() => {
          pending.delete(id);
          reject(new Error("Browser command timed out: " + method));
        }, 15000);
        pending.set(id, { resolve, reject, timer });
        socket.send(json({ id, method, params }));
      });
    },
    listen(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    close() {
      socket.close();
    },
  };
}

async function evaluate(expression) {
  const result = await cdp.send("Runtime.evaluate", {
    expression,
    returnByValue: true,
    awaitPromise: true,
    userGesture: true,
  });
  if (result.exceptionDetails) throw new Error(json(result.exceptionDetails));
  return result.result.value;
}

async function waitFor(expression, label = expression) {
  try {
    // From one page to the next there is a moment without either
    return await until(() => evaluate("document.body !== null && (" + expression + ")"), label);
  } catch (error) {
    const page = await evaluate(
      "({url: location.href, keyboard: document.activeElement.outerHTML.slice(0, 200), text: document.body.innerText.slice(0, 6000)})",
    ).catch(() => null);
    throw new Error(error.message + "\n" + JSON.stringify(page, null, 2), { cause: error });
  }
}

async function click(selector) {
  await waitFor("document.querySelector(" + json(selector) + ") !== null");
  await evaluate("document.querySelector(" + json(selector) + ").click()");
}

/** Clicks what a reader knows by this name, which may have a count after it, as tabs and sets do */
const tooltip = "document.querySelector('[role=tooltip]')";
const centreOf = (selector) =>
  evaluate(
    "(() => { const box = document.querySelector(" +
      json(selector) +
      ").getBoundingClientRect(); return { x: box.x + box.width / 2, y: box.y + box.height / 2 }; })()",
  );
const mouse = (type, point, button = "none", clickCount = 1) =>
  cdp.send("Input.dispatchMouseEvent", { type, ...point, button, clickCount });

async function clickText(tag, text) {
  const expression =
    "[...document.querySelectorAll(" +
    json(tag) +
    ")].find(el => el.textContent.trim().replace(/\\s*\\d+( features?)?$/, '') === " +
    json(text) +
    ")";
  await waitFor("Boolean(" + expression + ")", "Find " + tag + ": " + text);
  await evaluate("(" + expression + ").click()");
}

async function input(selector, value) {
  await waitFor("Boolean(document.querySelector(" + json(selector) + "))");
  await evaluate(
    "(() => { const el = document.querySelector(" +
      json(selector) +
      "); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, " +
      json(value) +
      "); el.dispatchEvent(new Event('input', { bubbles: true })); })()",
  );
}

// Real key events through the browser, so focus, default actions and React handlers all run.
const keys = {
  ArrowDown: { code: "ArrowDown", keyCode: 40 },
  ArrowUp: { code: "ArrowUp", keyCode: 38 },
  ArrowRight: { code: "ArrowRight", keyCode: 39 },
  Escape: { code: "Escape", keyCode: 27 },
  Enter: { code: "Enter", keyCode: 13, text: "\r" },
  Tab: { code: "Tab", keyCode: 9 },
  Backspace: { code: "Backspace", keyCode: 8 },
  Space: { key: " ", code: "Space", keyCode: 32, text: " " },
  "/": { code: "Slash", keyCode: 191, text: "/" },
  f: { code: "KeyF", keyCode: 70, text: "f" },
  g: { code: "KeyG", keyCode: 71, text: "g" },
  r: { code: "KeyR", keyCode: 82, text: "r" },
};

async function press(key) {
  const { code, keyCode, text, key: name = key } = keys[key];
  await cdp.send("Input.dispatchKeyEvent", {
    type: text ? "keyDown" : "rawKeyDown",
    key: name,
    code,
    windowsVirtualKeyCode: keyCode,
    text,
  });
  await cdp.send("Input.dispatchKeyEvent", {
    type: "keyUp",
    key: name,
    code,
    windowsVirtualKeyCode: keyCode,
  });
}

/** Ctrl+Space, which opens the Query editor's completions */
async function pressCtrlSpace() {
  for (const type of ["rawKeyDown", "keyUp"]) {
    await cdp.send("Input.dispatchKeyEvent", {
      type,
      key: " ",
      code: "Space",
      windowsVirtualKeyCode: 32,
      modifiers: 2,
    });
  }
}

async function reload() {
  const previous = await evaluate("performance.timeOrigin");
  await cdp.send("Page.reload", { ignoreCache: true });
  await waitFor("performance.timeOrigin !== " + previous, "New document after reload");
}

/** A timestamp some days from now, which deadlines need */
function inDays(days) {
  return new Date(Date.now() + days * 24 * 60 * 60 * 1000).toISOString();
}

function fixture(
  directory,
  {
    sets,
    names = setKeys,
    promotionFlows,
    asEnvironments = false,
    promotions = {},
    environments,
    inherit,
    metadata,
    base,
    plans = ["free", "premium"],
    queries = {},
    /** Features beside the usual three, on in staging, the first of them half way in production */
    more = [],
    /** What every feature says, read anew by each export */
    describe = (set) => "Feature in " + (set || "root"),
  },
) {
  const configuration = {
    sets,
    promotionFlows,
    catalogSetsAsEnvironments: asEnvironments,
    tags: ["web", "mobile"],
    namespaceCharacter: "/",
    catalogBasePath: base,
    ...(metadata
      ? {
          metadataSchema: {
            type: "object",
            properties: {
              deadlines: {
                properties: {
                  review: { description: "Check the flag still earns its place" },
                  remove: { description: "Remove the flag and its code" },
                },
              },
            },
          },
        }
      : {}),
    ...(environments ? { environments: ["staging", "production"] } : {}),
    ...(inherit
      ? {
          environments: ["dev", "staging", "production"],
          inheritEnvironments: { dev: { from: "staging" } },
        }
      : {}),
    catalogDirectoryPath: join(directory, "catalog"),
    setsDirectoryPath: join(directory, "sets"),
    ...Object.fromEntries(
      ["features", "variables", "segments", "attributes", "targets", "schemas", "tests"].map(
        (name) => [name + "DirectoryPath", join(directory, name)],
      ),
    ),
  };
  const mixedConditions = {
    and: [
      "audience/premium",
      { attribute: "plan", operator: "equals", value: "premium" },
      { feature: "mobileOnly", enabled: false },
      { variable: "checkout/policy", path: ["limit"], operator: "greaterThan", value: 0 },
      { feature: "mobileOnly", variable: "button.label", operator: "notNull" },
    ],
  };
  const rules = [
    {
      key: "everyone",
      conditions: mixedConditions,
      percentage: 100,
      enabled: true,
      variableOverrides: { "button.label": [{ conditions: mixedConditions, value: "Ready" }] },
    },
  ];
  const plan = "$" + "{{ plan }}";
  function source(set = "") {
    return {
      getExtension: () => "yml",
      listSets: async () => names,
      forSet: source,
      listHistoryEntries: async () =>
        Array.from({ length: 55 }, (_, index) => ({
          commit: (set || "root") + "-" + String(index).padStart(6, "0"),
          author: "Catalog browser suite",
          subject: "Catalog change " + index,
          timestamp: new Date(Date.UTC(2026, 0, 1, 0, 55 - index)).toISOString(),
          entities: [
            { type: "feature", key: featureKey },
            { type: "scenario", key: scenarioKey },
          ],
        })),
      // mobileUploads requires mobileOnly, which production leaves off, so its dot is amber
      listFeatures: async () => [featureKey, "mobileOnly", "mobileUploads", ...more],
      readFeature: async (key) => ({
        key,
        description:
          key === "mobileOnly"
            ? "Kept for [the app](https://app.example.invalid)\n\n![The old app](https://images.example.invalid/app.png)"
            : describe(set),
        tags: [key === featureKey ? "web" : "mobile"],
        bucketBy: "userId",
        variablesSchema: { "button.label": { type: "string", defaultValue: "Continue" } },
        ...(key === featureKey ? { conditions: "audience/eligible" } : {}),
        ...(key === "mobileUploads" ? { conditions: [{ feature: "mobileOnly" }] } : {}),
        ...(metadata
          ? {
              metadata:
                key === featureKey
                  ? {
                      owner: "checkout-team",
                      jira: "CHECKOUT-1",
                      links: { design: "https://example.com/design" },
                      deadlines: {
                        review: { by: "2000-01-01T09:00:00Z" },
                        remove: { by: inDays(10), ticket: "CHECKOUT-2" },
                      },
                    }
                  : {
                      owner: "growth-team",
                      deadlines: { review: { by: "2000-01-01T09:00:00Z", done: true } },
                    },
            }
          : {}),
        ...(key === featureKey
          ? {
              variations: [
                {
                  value: "on",
                  weight: 100,
                  variableOverrides: {
                    "button.label": [{ conditions: mixedConditions, value: "Ready" }],
                  },
                },
              ],
            }
          : {}),
        ...(key === featureKey
          ? {
              force: environments
                ? { staging: [{ conditions: mixedConditions, enabled: true }], production: [] }
                : [{ conditions: mixedConditions, enabled: true }],
            }
          : {}),
        rules: environments
          ? {
              staging:
                key === featureKey ? rules : [{ key: "all", conditions: "*", percentage: 100 }],
              production:
                key === "mobileUploads" || key === more[0]
                  ? [{ key: "half", conditions: "*", percentage: 50 }]
                  : [],
            }
          : key === featureKey
            ? rules
            : [{ key: "all", conditions: "*", percentage: 100 }],
      }),
      listSegments: async () => ["audience/premium", "audience/eligible"],
      readSegment: async (key) => ({
        key,
        conditions:
          key === "audience/eligible"
            ? mixedConditions
            : [{ attribute: "plan", operator: "equals", value: "premium" }],
      }),
      listAttributes: async () => ["plan"],
      readAttribute: async (key) => ({ key, type: "string" }),
      listVariables: async () => [
        "checkout/message",
        "checkout/policy",
        "checkout/baseView",
        "checkout/view",
        "checkout/alias.message",
        "checkout/alias.view",
        "checkout/alias.json",
        "checkout/alias.json.chain",
        "legacy",
      ],
      readVariable: async (key) =>
        key === "checkout/view"
          ? {
              key,
              description: "Composed screen",
              conditions: mixedConditions,
              disabledValue: {
                label: "Unavailable",
                policy: null,
                view: null,
                alias: null,
                featureLabel: null,
              },
              compose: {
                label: { variable: "checkout/message" },
                policy: { variable: "checkout/policy" },
                view: { variable: "checkout/baseView" },
                alias: { variable: "checkout/alias.view" },
                featureLabel: { feature: featureKey, variable: "button.label" },
              },
              overrides: environments
                ? {
                    staging: [
                      {
                        key: "regional",
                        conditions: mixedConditions,
                        continue: true,
                        mutate: { label: "Premium", "policy.limit": 90 },
                        overrides: [
                          { key: "refined", conditions: "*", mutate: { label: "Ready" } },
                        ],
                      },
                    ],
                    production: [],
                  }
                : [
                    {
                      key: "regional",
                      conditions: mixedConditions,
                      continue: true,
                      mutate: { label: "Premium", "policy.limit": 90 },
                      overrides: [{ key: "refined", conditions: "*", mutate: { label: "Ready" } }],
                    },
                  ],
            }
          : key === "checkout/baseView"
            ? {
                key,
                conditions: "audience/eligible",
                compose: { label: { variable: "checkout/message" } },
              }
            : key === "checkout/alias.message"
              ? {
                  key,
                  compose: "checkout/message",
                  overrides: [{ key: "regional", conditions: "audience/premium", value: null }],
                }
              : key === "checkout/alias.view"
                ? { key, compose: "checkout/baseView" }
                : key === "checkout/alias.json"
                  ? { key, compose: "legacy" }
                  : key === "checkout/alias.json.chain"
                    ? { key, compose: "checkout/alias.json" }
                    : key === "checkout/policy"
                      ? {
                          key,
                          type: "object",
                          defaultValue: { limit: 10 },
                          overrides: [{ key: "raised", conditions: "*", mutate: { limit: 90 } }],
                        }
                      : key === "legacy"
                        ? { key, type: "json", defaultValue: '"null"' }
                        : { key, type: "string", defaultValue: "Hello" },
      listTargets: async () => [],
      listSchemas: async () => [],
      listTests: async () => [specKey],
      readTest: async () => ({
        feature: featureKey,
        assertions: [
          {
            key: "enabled",
            matrix: { plan: ["free", "premium"] },
            context: { plan },
            expectedToBeEnabled: true,
            ...(environments ? { environment: "staging" } : {}),
          },
        ],
      }),
      listQueries: async () => Object.keys(queries),
      readQuery: async (key) => ({ description: "Saved " + key, query: queries[key] }),
      listScenarios: async () => [scenarioKey],
      readScenario: async () => ({
        description: "Ready for " + plan,
        matrix: { plan: plans },
        context: { plan },
        ...(environments ? { environment: "staging" } : {}),
        checks: [
          { key: "cart", feature: featureKey, enabled: true },
          { key: "message", variable: "checkout/message", value: "Hello" },
        ],
        children: [{ checks: [{ key: "child-cart", feature: featureKey, enabled: true }] }],
      }),
    };
  }
  const datasource = source();
  const runtime = {
    getProjectSetExecutions: async () =>
      (sets ? names : [""]).map((set) => ({
        set,
        projectConfig: configuration,
        datasource: source(set),
      })),
    getCatalogTargetMemberships: async () => ({}),
    previewPromotions: async () => promotions,
  };
  return { configuration, datasource, runtime };
}

async function exportQuietly(data, directory, options) {
  const log = console.log;
  try {
    console.log = () => {};
    return await exportCatalog(data.runtime, directory, data.configuration, data.datasource, {
      compactStorage: true,
      ...options,
    });
  } finally {
    console.log = log;
  }
}

async function listen(host) {
  host.listen(0, "127.0.0.1");
  await once(host, "listening");
  return host.address().port;
}

async function startServer(data, directory, hash, liveReload = false) {
  if (hash && !liveReload) {
    // A plain static host, deliberately without the SPA fallback supplied by serveCatalog.
    const host = http.createServer(async (request, response) => {
      const base = data.configuration.catalogBasePath;
      if (!request.url.startsWith(base)) {
        response.writeHead(404).end();
        return;
      }
      const resolution = await resolveCatalogRequestPath(
        data.configuration.catalogDirectoryPath,
        "/" + request.url.slice(base.length),
      );
      try {
        if (resolution.status !== "ok") throw new Error("Invalid path");
        const content = readFileSync(resolution.filePath);
        const mime = resolution.filePath.endsWith(".js")
          ? "text/javascript"
          : resolution.filePath.endsWith(".css")
            ? "text/css"
            : resolution.filePath.endsWith(".json")
              ? "application/json"
              : resolution.filePath.endsWith(".png")
                ? "image/png"
                : "text/html";
        response.writeHead(200, { "Content-Type": mime }).end(content);
      } catch {
        response.writeHead(404).end();
      }
    });
    const port = await listen(host);
    return {
      origin: "http://127.0.0.1:" + port,
      close: () =>
        new Promise((resolve) => {
          host.close(resolve);
          // The isolated browser may retain test connections after navigation.
          host.closeAllConnections();
        }),
    };
  }
  const port = await reservePort();
  const handle = await serveCatalog(data.runtime, directory, data.configuration, data.datasource, {
    port,
    liveReload,
    thread: liveReload,
  });
  return { ...handle, origin: "http://127.0.0.1:" + port };
}

async function reservePort() {
  const reservation = http.createServer();
  const port = await listen(reservation);
  await new Promise((resolve) => reservation.close(resolve));
  return port;
}

async function runCase({ base, hash, sets, environments }, index) {
  const label = [
    hash ? "hash/static" : "browser/server",
    base,
    sets ? "sets" : "root",
    environments ? "environments" : "flat rules",
  ].join(" ");
  const directory = join(temporary, "fixture-" + index);
  const data = fixture(directory, { base, sets, environments });
  await exportQuietly(data, directory, { browserRouter: !hash });
  server = await startServer(data, directory, hash);
  const errors = [];
  const requests = [];
  const unlisten = cdp.listen(({ method, params }) => {
    if (method === "Runtime.exceptionThrown") errors.push(params.exceptionDetails);
    if (method === "Network.responseReceived" && params.response.url.startsWith(server.origin)) {
      requests.push(params.response.url);
      if (params.response.status >= 400)
        errors.push({ status: params.response.status, url: params.response.url });
    }
  });
  const scope = sets ? "/sets/" + encode(setKeys[0]) : "";
  const entity = scope + "/features/" + encode(featureKey);
  const url = (route) => server.origin + base + (hash ? "#" + route : route.replace(/^\//, ""));
  const at = (route) => "location.href === " + json(url(route));
  const clickRoute = async (route) => {
    const link =
      "[...document.querySelectorAll('a')].find(el => el.href === " + json(url(route)) + ")";
    await waitFor("Boolean(" + link + ")", "Link to " + route);
    await evaluate("(" + link + ").click()");
  };
  const loadedEntity = "document.querySelector('h1')?.textContent === " + json(featureKey);
  const navigate = async (route, ready) => {
    const result = await cdp.send("Page.navigate", { url: url(route) });
    assert.equal(result.errorText, undefined);
    await waitFor(at(route));
    await waitFor(ready);
  };
  try {
    if (index === 0) {
      // A server that still reads its project answers late, and until then the frame is there
      await cdp.send("Fetch.enable", { patterns: [{ urlPattern: "*manifest*" }] });
      await navigate(entity, "document.body.innerText.includes('Reading the project')");
      await cdp.send("Fetch.disable");
      await waitFor(loadedEntity);
    }
    // A fresh direct deep link fetches the entry, lazy chunks and data from the mount.
    await navigate(entity, loadedEntity);
    assert.equal(await evaluate("document.querySelector('base') === null"), true);
    assert.equal(
      await evaluate("document.querySelector('meta[name=featurevisor-catalog-base]').content"),
      base,
    );
    await waitFor(
      "[...document.querySelectorAll('aside img')].length >= 2 && [...document.querySelectorAll('aside img')].every(img => img.complete && img.naturalWidth > 0)",
      "Catalog logos load",
    );
    await click("button[aria-label=" + json("Copy " + featureKey) + "]");
    await waitFor("document.body.innerText.includes(" + json("Copied " + featureKey) + ")");
    assert.equal(await evaluate("window.__copied"), featureKey);

    await clickText("main a", "Tests");
    await waitFor(at(entity + "/tests"));
    await waitFor("document.body.innerText.includes('2 cases')");
    await click('a[aria-label^="Link to assertion "]');
    const permalink = await evaluate("location.href");
    assert.match(permalink, /assertion=/);
    await reload();
    await waitFor(
      "location.href === " +
        json(permalink) +
        ' && Boolean(document.querySelector(\'article[id^="assertion-"][aria-current="true"]\'))',
      "Assertion permalink survives reload",
    );
    await clickText("a", "Open " + scenarioKey);
    const scenarioRoute = scope + "/tests/" + encode(scenarioKey);
    await waitFor(at(scenarioRoute));
    const countCheckLinks = "document.querySelectorAll('a[aria-label^=\"Link to check \"]').length";
    await waitFor(countCheckLinks + " === 3", "The first case of a matrix is open");
    await clickText("button", "Expand all");
    await waitFor(countCheckLinks + " === 6", "Scenario expands matrix and child checks");
    await evaluate(
      "[...document.querySelectorAll('a[aria-label^=\"Link to check \"]')].at(-1).click()",
    );
    const checkPermalink = await evaluate("location.href");
    assert.match(checkPermalink, /assertion=.*check/);
    await reload();
    await waitFor(
      "location.href === " +
        json(checkPermalink) +
        ' && Boolean(document.querySelector(\'[role="listitem"][id^="assertion-"][aria-current="true"]\'))',
      "Named matrix child check permalink survives reload",
    );

    // An image in a description is a link to it, since the page would otherwise load it from there
    await navigate(
      scope + "/features/mobileOnly",
      "[...document.querySelectorAll('main a')].some(a => a.textContent === 'The old app' && a.href === 'https://images.example.invalid/app.png') && !document.querySelector('main img')",
    );
    await navigate(
      scope + "/features",
      "Boolean(document.querySelector('input[placeholder=\"Search features…\"]'))",
    );
    // The dot counts the features a feature depends on: mobileUploads' own rules reach users in
    // production, and the feature's own rules reach users in a project without environments
    const rowSays = (key, label) =>
      "[...document.querySelectorAll('main a')].some(a => a.innerText.includes(" +
      json(key) +
      ") && a.querySelector('[role=img]')?.getAttribute('aria-label') === " +
      json(label) +
      ")";
    await waitFor(
      environments
        ? rowSays("mobileUploads", "Enabled outside production only")
        : rowSays(featureKey, "Disabled"),
      "A feature's dot counts the features it depends on",
    );
    await input('input[placeholder="Search features…"]', "tag:web");
    await waitFor(
      "document.querySelector('input[placeholder=\"Search features…\"]').value === 'tag:web' && !document.querySelector('main').innerText.includes('mobileOnly')",
    );
    const filtered = await evaluate("location.href");
    assert.match(filtered, /q=tag/);
    await clickRoute(entity);
    await waitFor(loadedEntity);
    await evaluate("history.back()");
    await waitFor(
      "location.href === " +
        json(filtered) +
        " && document.querySelector('input')?.value === 'tag:web'",
      "Back retains filter",
    );
    await evaluate("history.forward()");
    await waitFor(loadedEntity);

    await clickText("main a", "Rules");
    await waitFor("Boolean(document.querySelector('a[aria-label=\"Link to this rule\"]'))");
    assert.equal(await evaluate("document.body.innerText.includes('staging')"), environments);
    const beforeRule = await evaluate("location.href");
    await click('a[aria-label="Link to this rule"]');
    await waitFor(
      "location.href.startsWith(" + json(beforeRule + "#") + ")",
      "Rule fragment stays on the deep route",
    );
    await waitFor(loadedEntity);
    await reload();
    await waitFor(loadedEntity);

    // The name of a variable leads to it, also where the route is in the hash of the address
    await clickText("main a", "Variables");
    await waitFor("Boolean(document.querySelector('#button-label h2 a'))");
    const beforeVariable = await evaluate("location.href");
    for (const link of ["h2 a", 'a[aria-label="Link to this variable"]']) {
      await click("#button-label " + link);
      await waitFor(
        "location.href === " + json(beforeVariable + "#button-label"),
        "A variable stays on the deep route",
      );
      await waitFor(loadedEntity);
    }

    await navigate(entity + "/history", "document.body.innerText.includes('Catalog change 0')");
    await clickText("button", "Load older commits");
    await waitFor("document.body.innerText.includes('Catalog change 54')");
    await navigate(
      scope + "/tests",
      "Boolean(document.querySelector('input[placeholder=\"Search tests…\"]'))",
    );
    await clickText("button", "Kind");
    await click('[data-option="kind:scenario"]');
    await waitFor(
      "document.querySelector('input[placeholder=\"Search tests…\"]').value.includes('kind:scenario') && !document.querySelector('main').innerText.includes(" +
        json(specKey) +
        ")",
    );
    await clickRoute(scenarioRoute);
    await waitFor(at(scenarioRoute));

    const composedRoute = scope + "/variables/" + encode("checkout/view");
    const checkMutationSpacing = async (path) => {
      const measurements = await evaluate(`(() => {
        return [...document.querySelectorAll('[data-mutation-value]')].map(value => {
          const path = value.closest('li').querySelector('code');
          // The words themselves, as their box may have the space beside them in it
          const words = document.createRange();
          words.selectNodeContents(path);
          const p = words.getBoundingClientRect();
          const v = (value.firstElementChild || value).getBoundingClientRect();
          return { path: path.textContent, value: value.textContent,
            horizontalGap: v.left - p.right, verticalGap: v.top - p.bottom };
        });
      })()`);
      assert.ok(measurements.some((entry) => entry.path === path && entry.value === "90"));
      for (const entry of measurements) {
        assert.ok(
          entry.verticalGap >= -0.5 || entry.horizontalGap >= 4,
          "Mutation path/value must be on separate lines or at least 4px apart: " + json(entry),
        );
      }
    };
    const checkPageFits = async () => {
      assert.equal(
        await evaluate("document.documentElement.scrollWidth <= innerWidth"),
        true,
        "Changed Catalog page fits the viewport",
      );
    };
    for (const width of [1280, 402]) {
      await cdp.send("Emulation.setDeviceMetricsOverride", {
        width,
        height: 900,
        deviceScaleFactor: 1,
        mobile: false,
      });
      const segmentRoute = scope + "/segments/" + encode("audience/eligible");
      const referencedFeature = scope + "/features/mobileOnly";
      const policyRoute = scope + "/variables/" + encode("checkout/policy");
      const assertConditionLinks = async () => {
        for (const route of [
          scope + "/segments/" + encode("audience/premium"),
          referencedFeature,
          referencedFeature + "/variables#button-label",
          policyRoute,
          scope + "/attributes/plan",
        ]) {
          assert.equal(
            await evaluate(
              "[...document.querySelectorAll('main a')].some(a => a.href === " +
                json(url(route)) +
                ")",
            ),
            true,
            "Unified condition reference links to " + route,
          );
        }
        // Outline chips move to their own line before wrapping, so only a key wider than the row breaks.
        assert.deepEqual(
          await evaluate(
            "[...document.querySelectorAll('main ol a')].filter(a => a.getBoundingClientRect().height > 24 && a.getBoundingClientRect().width < a.closest('div').getBoundingClientRect().width - 1).map(a => a.textContent)",
          ),
          [],
          "Condition chips are never squeezed narrower than their row",
        );
        await checkPageFits();
      };
      await navigate(entity, loadedEntity);
      await waitFor("document.querySelector('main')?.textContent.includes('Root conditions')");
      // A segment opens in place, so a chain of segments reads as one expression.
      await click('button[aria-label="Show conditions of segment audience/eligible"]');
      await waitFor(
        "[...document.querySelectorAll('main [data-segment-conditions] a')].some(a => a.href === " +
          json(url(scope + "/segments/" + encode("audience/premium"))) +
          ")",
        "Expanded segment shows the segment it uses",
      );
      await checkPageFits();
      await click('button[aria-label="Hide conditions of segment audience/eligible"]');
      await waitFor("!document.querySelector('main [data-segment-conditions]')");
      await clickRoute(segmentRoute);
      await waitFor(at(segmentRoute));
      await waitFor("document.querySelector('h1')?.textContent === 'audience/eligible'");
      await assertConditionLinks();

      // The Usage tab opens with a dependency map, linking what the segment depends on, and a
      // drag pans it without opening the entity the drag started on
      const usageRoute = segmentRoute + "/usage";
      await navigate(usageRoute, "Boolean(document.querySelector('[data-dependency-map]'))");
      await waitFor(
        "[...document.querySelectorAll('[data-dependency-map] a')].some(a => a.href === " +
          json(url(scope + "/segments/" + encode("audience/premium"))) +
          ")",
        "The dependency map links the segment it uses",
      );
      // Feature boxes in the map carry the same dot as their list rows, inside on the left
      const mapDot = (key, label) =>
        "[...document.querySelectorAll('[data-dependency-map] a')].some(a => a.dataset.tip?.startsWith(" +
        json(key + "\n") +
        ") && a.firstElementChild?.querySelector('[role=img]')?.getAttribute('aria-label') === " +
        json(label) +
        ")";
      await waitFor(
        mapDot("mobileOnly", environments ? "Enabled outside production only" : "Enabled"),
        "A feature box in the map shows its dot",
      );
      await waitFor(
        mapDot(featureKey, environments ? "Disabled everywhere" : "Disabled"),
        "A feature box in the map counts the features it depends on",
      );
      const drag = await evaluate(`(async () => {
        const map = document.querySelector('[data-dependency-map]');
        // A map that fits has nowhere to go, so a click on it is a click
        if (map.scrollWidth <= map.clientWidth) return { overflows: false };
        map.scrollLeft = 0;
        const node = map.querySelector('a');
        const box = node.getBoundingClientRect();
        const pointer = (x) => ({
          bubbles: true, pointerType: 'mouse', pointerId: 1, button: 0, buttons: 1,
          clientX: x, clientY: box.y + 10,
        });
        node.dispatchEvent(new PointerEvent('pointerdown', pointer(box.x + 80)));
        map.dispatchEvent(new PointerEvent('pointermove', pointer(box.x + 20)));
        map.dispatchEvent(new PointerEvent('pointerup', pointer(box.x + 20)));
        node.click();
        await new Promise((resolve) => setTimeout(resolve, 50));
        return { overflows: true, scrolled: map.scrollLeft, href: location.href };
      })()`);
      if (width < 768) assert.ok(drag.overflows, "The map is wider than a phone");
      if (drag.overflows) {
        assert.equal(drag.href, url(usageRoute), "A drag never opens an entity");
        assert.ok(drag.scrolled > 0, "A drag pans a map wider than its frame");
        // A map larger than its frame opens in a full view, which Escape closes
        await click('[aria-label="Open the map in a full view"]');
        await waitFor(
          "Boolean(document.querySelector('[role=dialog][aria-modal=true] [data-dependency-map=full] a'))",
          "The full view opens",
        );
        await waitFor(at(usageRoute + "?map=full"), "The full view is in the URL");
        assert.equal(await evaluate("document.documentElement.style.overflow"), "hidden");
        // It zooms in steps, from its buttons or the keyboard, and its zoom resets to 100%
        const zoomShown = (percent) =>
          "document.querySelector('[role=group][aria-label=Zoom] button:nth-child(2)')?.textContent === " +
          json(percent);
        await click('[aria-label="Zoom out"]');
        await waitFor(zoomShown("90%"), "Zoom out steps to 90%");
        await evaluate("document.dispatchEvent(new KeyboardEvent('keydown', { key: '+' }))");
        await waitFor(zoomShown("100%"), "+ steps back to 100%");
        await click('[aria-label="Zoom in"]');
        await waitFor(zoomShown("110%"), "Zoom in steps to 110%");
        await click('[aria-label$="reset to 100%"]');
        await waitFor(zoomShown("100%"), "The zoom resets to 100%");
        await evaluate("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))");
        await waitFor(
          at(usageRoute) +
            " && !document.querySelector('[role=dialog][aria-modal=true]') && document.documentElement.style.overflow === ''",
          "Escape closes the full view, takes it out of the URL and lets the page scroll",
        );
      }
      // A link to the full view opens it, and closing it keeps the reader on the page
      await navigate(
        usageRoute + "?map=full",
        "Boolean(document.querySelector('[role=dialog][aria-modal=true] [data-dependency-map=full] a'))",
      );
      await evaluate("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))");
      await waitFor(
        at(usageRoute) + " && !document.querySelector('[role=dialog][aria-modal=true]')",
        "Closing a full view opened from a link stays on the page",
      );
      await checkPageFits();
      await navigate(
        segmentRoute,
        "document.querySelector('h1')?.textContent === 'audience/eligible'",
      );
      await clickRoute(referencedFeature + "/variables#button-label");
      await waitFor("Boolean(document.querySelector('section#button-label'))");
      await reload();
      await waitFor("Boolean(document.querySelector('section#button-label'))");
      for (const tab of ["rules", "force"]) {
        await navigate(entity + "/" + tab + (environments ? "/staging" : ""), loadedEntity);
        await waitFor("document.querySelector('main')?.textContent.includes('Conditions')");
        await assertConditionLinks();
      }
      await navigate(entity + "/variations", loadedEntity);
      await waitFor("document.querySelector('main')?.textContent.includes('In full')");
      await assertConditionLinks();
      await navigate(
        scope + "/segments/" + encode("audience/premium") + "/usage",
        // "Used by" groups its direct users by type.
        "[...document.querySelectorAll('main h3')].some(h => h.firstChild?.textContent === 'Segments')",
      );
      const assertUsageTarget = async (route, label) => {
        assert.equal(
          await evaluate(
            "[...document.querySelectorAll('main li li a')].some(a => a.href === " +
              json(url(route)) +
              " && a.textContent === " +
              json(label) +
              ")",
          ),
          true,
          "Reverse condition usage targets " + route,
        );
      };
      // Everything in a segment is its conditions, so a segment user links by its key alone.
      const assertOwnerLink = async (route) => {
        assert.equal(
          await evaluate(
            "[...document.querySelectorAll('main li > div > a')].some(a => a.href === " +
              json(url(route)) +
              ")",
          ),
          true,
          "Usage links the owner " + route,
        );
      };
      await assertOwnerLink(segmentRoute);
      // Entities reaching it only through others name the chain between them.
      assert.equal(
        await evaluate(
          "[...document.querySelectorAll('main h3')].some(h => h.firstChild?.textContent === 'Through other entities') && [...document.querySelectorAll('main li a')].some(a => a.href === " +
            json(url(scope + "/variables/" + encode("checkout/baseView"))) +
            " && a.closest('span')?.textContent.startsWith('through'))",
        ),
        true,
        "Indirect usage shows the chain through checkout/baseView",
      );
      await checkPageFits();
      for (const route of [referencedFeature, policyRoute]) {
        await navigate(
          route + "/usage",
          "[...document.querySelectorAll('main h3')].some(h => h.firstChild?.textContent === 'Segments')",
        );
        await assertOwnerLink(segmentRoute);
        await assertUsageTarget(composedRoute, "conditions");
        const environment = environments ? "/staging" : "";
        const anchorEnvironment = environments ? "staging-" : "";
        await assertUsageTarget(
          entity + "/rules" + environment + "#rules-" + anchorEnvironment + "everyone",
          "rules" + (environments ? " › staging" : "") + " › everyone",
        );
        await assertUsageTarget(
          entity + "/force" + environment + "#force-" + anchorEnvironment + "1",
          "force" + (environments ? " › staging" : "") + " › entry 1",
        );
        await assertUsageTarget(
          entity + "/variations#on-variables-button-label",
          "variation on › variable button.label › override 1",
        );
        // A link from before overrides were with their variable leads there all the same
        await cdp.send("Page.navigate", {
          url: url(entity + "/variations#on-overrides-button-label"),
        });
        await waitFor(
          "document.getElementById('on-variables-button-label')?.getBoundingClientRect().top" +
            " < innerHeight && document.scrollingElement.scrollTop > 0",
          "It comes into view",
        );
        await checkPageFits();
      }
      await navigate(
        scope + "/variables",
        "Boolean(document.querySelector('input[placeholder=\"Search variables…\"]'))",
      );
      // The Type menu lists types in order, then compositions
      await clickText("button", "Type");
      await waitFor(
        "Boolean(document.querySelector('[role=dialog] [data-option]'))",
        "Type menu opens",
      );
      const options = await evaluate(
        "[...document.querySelectorAll('[role=dialog] [data-option]')].map(option => option.dataset.option)",
      );
      assert.ok(options.indexOf("type:json") < options.indexOf("type:object"));
      assert.ok(options.indexOf("type:object") < options.indexOf("with:composition"));
      assert.equal(
        await evaluate(
          "[...document.querySelectorAll('a')].find(a => a.href === " +
            json(url(composedRoute)) +
            ")?.textContent.includes('composed')",
        ),
        true,
      );
      // The menu stays open while its filters toggle, and the page still fits around it
      await click('[data-option="with:composition"]');
      await waitFor(
        "document.querySelector('input[placeholder=\"Search variables…\"]').value.includes('with:composition') && !document.querySelector('main').innerText.includes('checkout/policy')",
      );
      assert.equal(
        await evaluate("document.querySelector('main').innerText.includes('6 of 9')"),
        true,
      );
      await checkPageFits();
      await click('[data-option="type:json"]');
      await waitFor("document.querySelector('main').innerText.includes('2 of 9')");
      await evaluate("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))");
      await waitFor("!document.querySelector('[role=dialog]')", "Escape closes the menu");
      assert.equal(
        await evaluate(
          "[...document.querySelectorAll('main code')].filter(code => code.textContent === 'json, decoded').length",
        ),
        2,
      );
      await checkPageFits();
      for (const [key, source, type] of [
        ["checkout/alias.message", "checkout/message", "string"],
        ["checkout/alias.view", "checkout/baseView", "object"],
        ["checkout/alias.json", "legacy", "json, decoded"],
        ["checkout/alias.json.chain", "checkout/alias.json", "json, decoded"],
      ]) {
        const aliasRoute = scope + "/variables/" + encode(key);
        const sourceRoute = scope + "/variables/" + encode(source);
        await navigate(aliasRoute, "document.querySelector('h1')?.textContent === " + json(key));
        await waitFor("[...document.querySelectorAll('h2')].some(h => h.textContent === 'Alias')");
        assert.equal(
          await evaluate(
            "[...document.querySelectorAll('main span')].some(s => s.textContent === " +
              json(type) +
              ")",
          ),
          true,
        );
        assert.equal(
          await evaluate(
            "[...document.querySelectorAll('main span')].some(s => s.textContent === 'composed')",
          ),
          true,
        );
        assert.equal(
          await evaluate(
            "Boolean(document.querySelector('tbody')) || document.querySelector('main').innerText.includes('Default value')",
          ),
          false,
        );
        if (type === "json, decoded") {
          assert.equal(
            await evaluate(
              "document.querySelector('main').innerText.includes('The alias receives the evaluated, decoded JSON value, which may be an object, array, scalar or null.')",
            ),
            true,
          );
          assert.equal(
            await evaluate("document.querySelector('main').innerText.includes('Structure')"),
            false,
          );
        }
        await checkPageFits();
        await clickRoute(sourceRoute);
        await waitFor(at(sourceRoute));
        await navigate(
          sourceRoute + "/usage",
          "[...document.querySelectorAll('main h3')].some(h => h.firstChild?.textContent === 'Variables')",
        );
        assert.equal(
          await evaluate(
            "[...document.querySelectorAll('main li')].some(li => li.querySelector(':scope > div > a')?.href === " +
              json(url(aliasRoute)) +
              " && [...li.querySelectorAll('li a')].some(a => a.textContent === " +
              // The page is the source, so the alias needs no repeat of its key.
              json("alias") +
              " && a.href === " +
              json(url(aliasRoute)) +
              "))",
          ),
          true,
          "Usage shows the alias owner followed by its source",
        );
        await checkPageFits();
        await navigate(
          aliasRoute + "/overrides",
          "document.querySelector('h1')?.textContent === " + json(key),
        );
        await waitFor(
          "document.body.innerText.includes(" +
            json(
              key === "checkout/alias.message"
                ? "The source variable is evaluated first."
                : "Everyone gets the source variable value, including null.",
            ) +
            ")",
        );
        assert.equal(
          await evaluate(
            "/default value|assembled object|Accumulating value preview/i.test(document.querySelector('main').innerText)",
          ),
          false,
        );
        await checkPageFits();
        const aliasOverridesURL = await evaluate("location.href");
        await reload();
        await waitFor("location.href === " + json(aliasOverridesURL));
      }
      await navigate(
        composedRoute,
        "document.querySelector('h1')?.textContent === 'checkout/view'",
      );
      await waitFor(
        "document.querySelector('main').innerText.includes('Checked before composition sources and overrides.')",
      );
      assert.equal(
        await evaluate("document.querySelector('main').innerText.includes('Unavailable')"),
        true,
      );
      assert.equal(
        await evaluate("document.querySelector('main').innerText.includes('Default value')"),
        false,
      );
      await assertConditionLinks();
      await waitFor(
        "document.body.textContent.includes('Each property starts with its source value. Overrides then run in order and can change it.')",
        "Composition caption describes overrides",
      );
      assert.equal(
        await evaluate(
          "[...document.querySelectorAll('main span')].some(span => span.textContent === 'composed')",
        ),
        true,
      );
      assert.equal(
        await evaluate(
          "[...document.querySelectorAll('tbody tr')].find(row => row.cells[0]?.textContent === 'view')?.cells[2].textContent",
        ),
        "Composed variable",
      );
      assert.equal(await evaluate("document.querySelector('thead th')?.textContent"), "Property");
      assert.equal(
        await evaluate(
          "[...document.querySelectorAll('tbody tr')].find(row => row.cells[0]?.textContent === 'alias')?.cells[2].textContent",
        ),
        "Composed variable",
        "A map property can read a string alias source",
      );
      await checkPageFits();
      await evaluate("document.activeElement?.blur()");
      await press("/");
      await waitFor("Boolean(document.querySelector('[role=dialog] input'))");
      await cdp.send("Input.insertText", { text: "featureLabel" });
      await waitFor(
        "[...document.querySelectorAll('[role=option]')].some(option => option.textContent.includes('Property: featureLabel'))",
        "Map search matches are labelled Property",
      );
      await checkPageFits();
      await press("Escape");
      await waitFor("!document.querySelector('[role=dialog]')");
      const sourceRoute = entity + "/variables#button-label";
      await clickRoute(sourceRoute);
      await waitFor(at(sourceRoute));
      await waitFor("Boolean(document.querySelector('section#button-label'))");
      await checkPageFits();
      await reload();
      await waitFor("Boolean(document.querySelector('section#button-label'))");
      await waitFor(at(sourceRoute));
      await navigate(
        scope + "/variables/" + encode("checkout/alias.view") + "/usage",
        "document.body.innerText.includes('property alias')",
      );
      assert.equal(
        await evaluate("document.querySelector('main').innerText.includes('compose alias')"),
        false,
      );
      await checkPageFits();
      await navigate(
        scope + "/variables/" + encode("checkout/baseView"),
        "document.querySelector('h1')?.textContent === 'checkout/baseView'",
      );
      await waitFor(
        "document.body.textContent.includes('Each property contains its source value.')",
        "Composition caption without overrides",
      );
      assert.equal(
        await evaluate(
          "[...document.querySelectorAll('main code')].some(code => code.textContent === 'null')",
        ),
        true,
        "A composition without disabledValue displays its null gate fallback",
      );
      await checkPageFits();
      await navigate(
        scope + "/variables/" + encode("checkout/policy") + "/overrides",
        "Boolean(document.querySelector('[data-mutation-value]'))",
      );
      await checkMutationSpacing("limit");
      await checkPageFits();
      await navigate(
        composedRoute,
        "document.querySelector('h1')?.textContent === 'checkout/view'",
      );
      await clickText("a", "Overrides");
      await waitFor(
        "document.body.innerText.includes('All composition sources are evaluated first.')",
      );
      assert.equal(
        await evaluate("document.body.innerText.includes('Accumulating value preview')"),
        false,
      );
      await waitFor(
        "document.querySelectorAll('a[aria-label=\"Link to this override\"]').length === 2",
      );
      await checkMutationSpacing("policy.limit");
      await assertConditionLinks();
      await checkPageFits();
      const expectedComposedPermalink = await evaluate(
        "document.querySelector('a[aria-label=\"Link to this override\"]').href",
      );
      await click('a[aria-label="Link to this override"]');
      await waitFor("location.href === " + json(expectedComposedPermalink));
      const composedPermalink = await evaluate("location.href");
      assert.ok(new URL(composedPermalink).hash.length > 1);
      await reload();
      await waitFor(
        "location.href === " +
          json(composedPermalink) +
          " && document.body.innerText.includes('All composition sources are evaluated first.')",
      );
    }
    await cdp.send("Emulation.clearDeviceMetricsOverride");

    if (sets) {
      await navigate(entity, loadedEntity);
      await click('button[aria-label^="Switch catalog set"]');
      await clickText("[role=menu] [role=menuitemradio]", setKeys[1]);
      await waitFor(at("/sets/" + encode(setKeys[1]) + "/features/" + encode(featureKey)));
      await waitFor("document.body.innerText.includes(" + json("Feature in " + setKeys[1]) + ")");
    }
    assert.equal(
      requests.some((request) => request.includes("/data/blocks/")),
      true,
    );
    assert.equal(
      requests.some((request) => request.includes("/assets/EntityDetailPage")),
      true,
    );
    assert.equal(
      requests.every((request) => new URL(request).pathname.startsWith(base)),
      true,
    );
    assert.deepEqual(errors, [], "Browser errors in " + label);
    console.log("PASS " + label);
  } finally {
    unlisten();
    await cdp.send("Page.navigate", { url: "about:blank" });
    await server.close();
    server = undefined;
  }
}

async function runInheritance(sets) {
  const directory = join(temporary, "inherit-" + sets);
  const data = fixture(directory, { base: "/", sets, environments: true, inherit: true });
  await exportQuietly(data, directory, { browserRouter: true });
  server = await startServer(data, directory, false);
  const errors = [];
  const unlisten = cdp.listen(({ method, params }) => {
    if (method === "Runtime.exceptionThrown") errors.push(params.exceptionDetails);
  });
  const scope = sets ? "/sets/" + encode(setKeys[0]) : "";
  const entity = scope + "/features/" + encode(featureKey);
  const has = (text) => "document.body.innerText.includes(" + json(text) + ")";
  try {
    // dev has no rules of its own, so it shows staging's and says where they come from
    await cdp.send("Page.navigate", { url: server.origin + entity + "/rules/dev" });
    await waitFor(has("Inherited from"), "The notice shows");
    await waitFor(has("everyone"), "Inherited rules show");
    await click('p a[href$="/rules/staging"]');
    await waitFor("location.pathname.endsWith('/rules/staging')");
    await waitFor(has("everyone"));
    assert.equal(await evaluate(has("Inherited from")), false);

    await cdp.send("Page.navigate", { url: server.origin + entity });
    await waitFor(has("Rules from staging"), "The Overview says whose rules dev has");

    await cdp.send("Page.navigate", {
      url: server.origin + scope + "/features?q=" + encodeURIComponent("inherited:dev"),
    });
    await waitFor(has("Inherited in dev"), "The filter chip shows");
    await waitFor(has(featureKey), "The filter finds it");

    assert.deepEqual(errors, []);
    console.log("✓ inheritance " + (sets ? "sets and environments" : "environments"));
  } finally {
    unlisten();
    await server.close();
    server = undefined;
  }
}

/** Sets shown as a project's environments when it asks for that, and sets kept apart otherwise */
async function runEnvironmentSets() {
  const lanes = {
    names: ["dev", "staging", "production"],
    promotionFlows: [
      { from: "dev", to: "staging" },
      { from: "staging", to: "production" },
    ],
  };
  const changed = (from, to, undoes) => ({
    from,
    to,
    changes: [
      { path: ["description"], current: "Feature in " + to, next: "Feature in " + from, undoes },
    ],
  });
  const has = (text) => "document.body.innerText.includes(" + json(text) + ")";
  const at = (path) => "location.pathname + location.search === " + json(path);
  const errors = [];
  const unlisten = cdp.listen(({ method, params }) => {
    if (method === "Runtime.exceptionThrown") errors.push(params.exceptionDetails);
  });
  const open = async (name, options) => {
    const directory = join(temporary, "environment-sets-" + name);
    const data = fixture(directory, { base: "/", sets: true, ...options });
    await exportQuietly(data, directory, { browserRouter: true });
    server = await startServer(data, directory, false);
  };
  const close = async () => {
    await server?.close();
    server = undefined;
  };
  try {
    await open("lanes", {
      ...lanes,
      asEnvironments: true,
      promotions: {
        ["feature:" + featureKey]: [
          changed("dev", "staging", false),
          changed("staging", "production", true),
        ],
      },
    });
    const entity = "/features/" + encode(featureKey);

    // A link from when each set had pages of its own opens the same definition, as it is there
    await cdp.send("Page.navigate", { url: server.origin + "/sets/dev" + entity });
    await waitFor(at(entity + "?in=dev"), "The set's link opens the project's page");
    await waitFor(has("Feature in dev"), "The definition is dev's");
    assert.equal(
      await evaluate("Boolean(document.querySelector('[aria-label^=\"Switch catalog set\"]'))"),
      false,
    );

    await click('button[aria-label^="Show the definition in"]');
    await clickText("[role=menu] [role=menuitemradio]", "production");
    await waitFor(at(entity), "Production is where a page starts");
    await waitFor(has("Feature in production"));
    await waitFor(
      has("Promoting staging to production would undo"),
      "What only production has shows",
    );
    await waitFor(has("Differs between environments"), "Everything else that differs shows");

    await cdp.send("Page.navigate", { url: server.origin + "/" });
    await waitFor(has("On the way to production"), "The overview says what is underway");
    await clickText("main a", "Promoting to production would undo");
    await waitFor(
      "location.pathname === '/features' && new URLSearchParams(location.search).get('q') === 'undone:production'",
      "The overview leads to what a promotion would undo",
    );
    await waitFor(has("Changed only in production"), "The filter chip shows");
    await waitFor(has(featureKey), "The filter finds it");
    await cdp.send("Page.navigate", { url: server.origin + "/sets/staging" });
    await waitFor(at("/"), "A set's overview is the project's");
    await cdp.send("Page.navigate", { url: server.origin + "/sets/dev/features?q=cart" });
    await waitFor(at("/features?q=cart"), "A set's list is the project's, with its search");
    await close();

    // The same sets and flows stay apart in a project that does not ask for one
    await open("lanes-apart", lanes);
    await cdp.send("Page.navigate", { url: server.origin + "/" });
    await waitFor(
      "document.querySelectorAll('main a[href^=\"/sets/\"]').length === 3",
      "The page about every set links to each",
    );
    assert.equal(await evaluate(has("On the way to production")), false);
    await cdp.send("Page.navigate", { url: server.origin + "/sets/dev" + entity });
    await waitFor(has("Feature in dev"));
    await waitFor(
      "Boolean(document.querySelector('header button[aria-label^=\"Switch catalog set\"]'))",
      "The switcher is in the top bar",
    );
    await click('button[aria-label^="Switch catalog set"]');
    await clickText("[role=menu] [role=menuitemradio]", "production");
    await waitFor(at("/sets/production" + entity), "The switcher keeps the definition");
    await waitFor(has("Feature in production"));
    await close();

    await open("apart", { environments: true });
    await cdp.send("Page.navigate", { url: server.origin + "/" });
    await waitFor(
      "document.querySelectorAll('main a[href^=\"/sets/\"]').length === " + setKeys.length,
      "The page about every set links to each",
    );
    // A section belongs to a set, so a shortcut to one opens the first set's
    await press("g");
    await press("f");
    await waitFor(at("/sets/" + encode(setKeys[0]) + "/features"), "g then f opens a set's list");
    await click('button[aria-label^="Switch catalog set"]');
    await clickText("[role=menu] [role=menuitemradio]", "All sets");
    await waitFor(at("/"), "The switcher leads back to every set");

    assert.deepEqual(errors, []);
    console.log("✓ sets as environments, and sets apart");
  } finally {
    unlisten();
    await close();
  }
}

async function runMetadata(sets) {
  const directory = join(temporary, "metadata-" + sets);
  const data = fixture(directory, { base: "/", sets, environments: true, metadata: true });
  await exportQuietly(data, directory, { browserRouter: true });
  server = await startServer(data, directory, false);
  const errors = [];
  const unlisten = cdp.listen(({ method, params }) => {
    if (method === "Runtime.exceptionThrown") errors.push(params.exceptionDetails);
  });
  const scope = sets ? "/sets/" + encode(setKeys[0]) : "";
  const has = (text) => "document.body.innerText.includes(" + json(text) + ")";
  // section titles are uppercased by CSS, which innerText reads
  const hasText = (text) => "document.body.textContent.includes(" + json(text) + ")";
  const listed = (key) =>
    "[...document.querySelectorAll('main a')].some(link => link.textContent.includes(" +
    json(key) +
    "))";
  try {
    // the Overview says who owns it, what it plans and what else the team recorded
    await cdp.send("Page.navigate", {
      url: server.origin + scope + "/features/" + encode(featureKey),
    });
    await waitFor(has("Overdue by"), "The overdue deadline shows");
    await waitFor(has("Due in 10 days"), "The upcoming deadline shows");
    await waitFor(has("Remove the flag and its code"), "The type's description shows");
    await waitFor(has("CHECKOUT-2"), "The type's own field shows");
    await waitFor(has("CHECKOUT-1"), "The rest of the metadata shows");
    assert.equal(
      await evaluate("document.querySelector('a[href=\"https://example.com/design\"]')?.target"),
      "_blank",
    );

    // the owner links to everything that owner owns
    await click('a[data-tip="Everything checkout-team owns"]');
    await waitFor("location.search.includes('owner')", "The owner filter opens");
    await waitFor(listed(featureKey), "The owner's feature is listed");
    assert.equal(await evaluate(listed("mobileOnly")), false);

    // deadline filters describe one deadline together, and the menu stays open between them
    await cdp.send("Page.navigate", { url: server.origin + scope + "/features" });
    await clickText("button", "Deadlines");
    await waitFor(
      "Boolean(document.querySelector('[role=dialog][aria-label=\"Deadlines filters\"]'))",
      "The Deadlines menu opens",
    );
    await click('[data-option="deadline:overdue"]');
    await waitFor(
      "document.querySelector('[data-option=\"deadline:overdue\"]')?.getAttribute('aria-checked') === 'true'",
    );
    await waitFor(listed(featureKey));
    await click('[data-option="deadline:remove"]');
    await waitFor(has("No features match"), "No removal is overdue");
    await click('[data-option="deadline:overdue"]');
    await waitFor(listed(featureKey), "Its removal is coming up");

    // the home page sends overdue deadlines to the Deadlines page
    await cdp.send("Page.navigate", { url: server.origin + (scope || "/") });
    await waitFor(has("Overdue deadlines"), "The home row shows");
    await waitFor(hasText("Coming up"), "What is coming up shows");
    assert.equal(
      await evaluate("document.querySelector('a[href$=\"/rollouts\"]')"),
      null,
      "A few features need no page beside the table",
    );
    await click('a[href*="status=overdue"]');
    await waitFor(
      "location.pathname.endsWith('/deadlines') && location.search.includes('overdue')",
    );
    const headed = (text) =>
      "[...document.querySelectorAll('main h2')].some(heading => heading.textContent.startsWith(" +
      json(text) +
      "))";
    await waitFor(headed("Overdue"), "The overdue deadlines have a heading");
    await click('a[href*="status=done"]');
    await waitFor("location.search.includes('done')");
    await waitFor(listed("mobileOnly"), "The done review shows");
    assert.equal(await evaluate(headed("Overdue")), false);

    if (sets) {
      // switching Sets keeps the page
      await click('button[aria-label^="Switch catalog set"]');
      await clickText("[role=menu] [role=menuitemradio]", setKeys[1]);
      await waitFor(
        "location.pathname === " + json("/sets/" + encode(setKeys[1]) + "/deadlines"),
        "The Set switches on the Deadlines page",
      );
    }

    assert.deepEqual(errors, []);
    console.log("✓ metadata " + (sets ? "with sets" : "without sets"));
  } finally {
    unlisten();
    await server.close();
    server = undefined;
  }
}

async function runRollout() {
  const directory = join(temporary, "rollout");
  const data = fixture(directory, {
    base: "/",
    sets: true,
    environments: true,
    metadata: true,
    more: ["a", "b", "c", "d", "e", "f", "g", "h"].map((name) => "chat/" + name),
  });
  await exportQuietly(data, directory, { browserRouter: true });
  server = await startServer(data, directory, false);
  const errors = [];
  const unlisten = cdp.listen(({ method, params }) => {
    if (method === "Runtime.exceptionThrown") errors.push(params.exceptionDetails);
  });
  const scope = "/sets/" + encode(setKeys[0]);
  const at = (route) => "location.pathname + location.search === " + json(route);
  const squares = (count) => "document.querySelectorAll('main [data-mark]').length === " + count;
  const has = (text) => "document.body.innerText.includes(" + json(text) + ")";
  try {
    // The overview sums it up, and leads to a square for each feature
    await cdp.send("Page.navigate", { url: server.origin + scope });
    await waitFor(has("See every feature"), "The overview has the bar");
    const part = (position) => "main li:nth-child(" + position + ") > a[data-mark]";
    const lengths =
      "[...document.querySelectorAll('main li > a[data-mark]')].map((link) => link.querySelector('span > span').getBoundingClientRect().width)";
    for (const width of [1280, 390]) {
      // On a phone the words of a part need more room than its one feature would. The gap after
      // it takes two pixels of its length.
      await cdp.send("Emulation.setDeviceMetricsOverride", {
        width,
        height: 800,
        deviceScaleFactor: 1,
        mobile: false,
      });
      await waitFor(
        "(([one, ten, ...more]) => !more.length && Math.abs(ten / 10 - one) < 2.5)(" +
          lengths +
          ")",
        "Ten features are ten times as long as one at " + width,
      );
    }
    await cdp.send("Emulation.setDeviceMetricsOverride", {
      width: 1280,
      height: 800,
      deviceScaleFactor: 1,
      mobile: false,
    });
    await mouse("mouseMoved", await centreOf(part(2)));
    await waitFor(
      tooltip + "?.textContent === '91% of features: nobody gets them'",
      "A part says what it is",
    );
    await mouse("mouseMoved", await centreOf(part(1)));
    await waitFor(
      tooltip + "?.textContent === '9% of features: a share of users gets them so far'",
      "So does the next one",
    );
    await click(part(2));
    await waitFor("location.pathname === " + json(scope + "/features"));
    await waitFor(has("10 of 11"), "A part leads to the features it counts");
    await evaluate("history.back()");
    await waitFor(has("See every feature"));
    await clickText("main a", "See every feature");
    await waitFor(at(scope + "/rollouts"), "The overview leads to the Rollouts page");
    await waitFor(squares(11), "Every feature has a square");
    await waitFor(has("1 rolling out"), "Production has one feature on its way");

    // What the page shows is in its address
    await clickText("main button", "staging");
    await waitFor(at(scope + "/rollouts?in=staging"), "The environment is in the address");
    await waitFor(has("10 on for everyone"));
    await clickText("main button", "Owner");
    await click('[data-option="owner:checkout-team"]');
    await waitFor(squares(1), "Only what the owner has is left");
    await waitFor(has("1 of 11"));
    await reload();
    await waitFor(squares(1), "A reload keeps the environment and the filter");
    await click('[aria-label^="Switch catalog set"]');
    await clickText("[role=menu] [role=menuitemradio]", setKeys[1]);
    await waitFor(
      "location.pathname === " + json("/sets/" + encode(setKeys[1]) + "/rollouts"),
      "The Set switches on the Rollouts page",
    );

    // A count leads to the features it counts, and the keyboard back to them all
    await cdp.send("Page.navigate", { url: server.origin + scope + "/rollouts" });
    await waitFor(squares(11));
    await clickText("main li a", "10 off");
    await waitFor("location.pathname === " + json(scope + "/features"));
    await waitFor(has("10 of 11"), "The list has as many as the count says");
    await press("g");
    await press("r");
    await waitFor(at(scope + "/rollouts"), "g then r opens the page");

    assert.deepEqual(errors, []);
    console.log("✓ rollout, on the overview and on a page of its own");
  } finally {
    unlisten();
    await server.close();
    server = undefined;
  }
}

async function runLiveReload(hash) {
  const directory = join(temporary, "live-" + hash);
  const base = "/before/catalog/";
  let description = "As first written";
  const data = fixture(directory, {
    base,
    sets: false,
    environments: false,
    describe: () => description,
  });
  await exportQuietly(data, directory, { browserRouter: !hash });
  server = await startServer(data, directory, hash, true);
  const sources = [];
  const unlisten = cdp.listen(({ method, params }) => {
    if (method === "Network.responseReceived" && params.type === "EventSource") {
      sources.push(params.response.url);
    }
  });
  try {
    const route = "/features/" + encode(featureKey) + "/tests?assertion=unknown";
    const suffix = hash ? "#" + route : route.slice(1) + "#main-content";
    await cdp.send("Page.navigate", { url: server.origin + base + suffix });
    await waitFor("document.body.innerText.includes('2 cases')");
    await until(
      () => sources.includes(server.origin + base + "__featurevisor_catalog_reload"),
      "Original live reload connection",
    );
    data.configuration.catalogBasePath = "/after/catalog/";
    await exportQuietly(data, directory, {
      browserRouter: !hash,
      copyAssets: false,
      preserveAssets: true,
    });
    server.setBasePath(data.configuration.catalogBasePath);
    server.triggerReload();
    await waitFor(
      "location.href === " + json(server.origin + data.configuration.catalogBasePath + suffix),
      "Live prefix migration retains route, query and fragment",
    );
    await waitFor(
      "document.querySelector('meta[name=featurevisor-catalog-base]')?.content === '/after/catalog/' && document.body.innerText.includes('2 cases')",
    );
    await until(
      () => sources.includes(server.origin + "/after/catalog/__featurevisor_catalog_reload"),
      "New live reload connection",
    );
    const oldMount = await fetch(server.origin + base + "data/manifest.json");
    assert.equal(oldMount.status, 404);
    // On an unchanged prefix the page stays, and takes what is new in place
    await evaluate("(window.__opened = true)");
    description = "Changed while it was open";
    await exportQuietly(data, directory, { browserRouter: !hash, copyAssets: false });
    server.triggerReload();
    await waitFor(
      "window.__opened && document.body.innerText.includes('Changed while it was open')",
      "Unchanged prefix refreshes the page in place",
    );
    console.log("PASS live prefix migration and reload " + (hash ? "hash" : "browser"));
  } finally {
    unlisten();
    await cdp.send("Page.navigate", { url: "about:blank" });
    await server.close();
    server = undefined;
  }
}

/** Keyboard, focus and collapsed permalink behaviour, which static rendering cannot cover. */
/** Watch mode from its first moment to its last, with each stage held until it was seen */
async function runStart() {
  const directory = join(temporary, "start");
  let description = "As first written";
  const data = fixture(directory, {
    base: "/",
    sets: false,
    environments: true,
    describe: () => {
      if (!description) throw new Error("features/cart.yml:3:1: Not YAML");
      return description;
    },
  });
  mkdirSync(join(directory, "features"), { recursive: true });
  const edit = (next) => {
    description = next;
    writeFileSync(join(directory, "features", "cart.yml"), next);
  };
  const api = createCatalogApi(data.runtime);
  const releases = {};
  const hold = (name, run) => {
    const released = new Promise((resolve) => (releases[name] = resolve));
    return (...args) => released.then(() => run(...args));
  };
  // Definitions take a while, and history longer still, which the export waits for
  const { listHistoryEntries } = data.datasource;
  data.datasource.listHistoryEntries = hold("history", listHistoryEntries);
  const previewCatalog = hold("definitions", api.previewCatalog);
  const port = await reservePort();
  const start = () =>
    startCatalogDevMode(
      data.runtime,
      { ...api, previewCatalog },
      directory,
      data.configuration,
      data.datasource,
      { _: [], port },
    );
  const has = (text) => "document.body.innerText.includes(" + json(text) + ")";
  const footer = (text) =>
    "document.querySelector('footer p')?.textContent.includes(" + json(text) + ")";
  const { log, error } = console;
  console.log = () => {};
  console.error = () => {};
  let starting = start();
  try {
    const origin = "http://127.0.0.1:" + port;
    await until(() => fetch(origin).then(Boolean, () => false), "The page is there first");
    await cdp.send("Page.navigate", { url: origin + "/features" });
    await waitFor(
      footer("Reading definitions…") + " && Boolean(document.querySelector('main [role=status]'))",
      "The shell shows before anything was read",
    );
    await evaluate("(window.__opened = true)");

    releases.definitions();
    await waitFor(has("As first written") + " && " + footer("Reading Git history…"));
    // What Targets deliver is not known yet, which only the rows wait for, not what is typed
    await evaluate("document.querySelector('main input').focus()");
    await cdp.send("Input.insertText", { text: "without:targets" });
    await waitFor(
      "document.querySelector('main [role=status]')?.textContent === 'Loading features'",
      "The rows wait for the Targets",
    );
    assert.equal(await evaluate("document.activeElement.value"), "without:targets");
    await clickText("aside a", "History");
    await waitFor(
      "document.querySelector('main [role=status]')?.textContent === 'Loading history'",
      "History waits rather than being empty",
    );
    // While this thread is busy, as with a large project, the page is still answered
    await evaluate(
      "(window.__answered = new Promise((done) => setTimeout(done, 100)).then(async () => { const asked = performance.now(); await fetch('/'); return performance.now() - asked; }), true)",
    );
    await delay(50);
    for (const busy = performance.now() + 1000; performance.now() < busy; );
    assert.ok((await evaluate("window.__answered")) < 500);

    releases.history();
    const controller = await starting;
    await waitFor(has("Catalog change 0") + " && " + footer("Refreshed"));

    await clickText("aside a", "Features");
    await waitFor("location.search.includes('targets') && " + has("As first written"));
    edit("As changed since");
    await waitFor(has("As changed since"), "An edit shows in place");
    edit("");
    await waitFor(
      "document.querySelector('[role=alert]')?.textContent.includes('features/cart.yml:3:1') && " +
        has("As changed since"),
      "A failed read says why, beside the last Catalog",
    );
    edit("As repaired");
    await waitFor(has("As repaired") + " && !document.querySelector('[role=alert]')");

    await controller.stop();
    await waitFor(footer("Watch mode has stopped") + " && " + has("As repaired"));
    assert.equal(await evaluate("window.__opened"), true);
    starting = start();
    await waitFor("!window.__opened && " + has("As repaired"), "The page is back with the server");
    log("PASS watch mode start, edits, errors and restart");
  } finally {
    Object.assign(console, { log, error });
    await cdp.send("Page.navigate", { url: "about:blank" });
    Object.values(releases).forEach((release) => release());
    await (await starting).stop();
  }
}

async function runInteractions() {
  const directory = join(temporary, "interactions");
  mkdirSync(directory, { recursive: true });
  // A GitHub remote gives every entity source links. The branch is explicit, as in CI.
  spawnSync("git", ["init", "-q", directory]);
  spawnSync("git", [
    "-C",
    directory,
    "remote",
    "add",
    "origin",
    "https://github.com/acme/flags.git",
  ]);
  const data = fixture(directory, {
    base: "/",
    sets: false,
    environments: false,
    plans: ["free", "basic", "premium", "enterprise"],
  });
  await exportQuietly(data, directory, { browserRouter: true, branch: "main" });
  server = await startServer(data, directory, false);
  const errors = [];
  const unlisten = cdp.listen(({ method, params }) => {
    if (method === "Runtime.exceptionThrown") errors.push(params.exceptionDetails);
  });
  const caseButton = (position) =>
    "[...document.querySelectorAll('h3 button[aria-expanded]')][" + position + "]";
  const active = "document.activeElement";
  const caret = "document.querySelector('button[aria-label=\"More ways to open this file\"]')";
  try {
    // A collapsed case opens when a newly followed permalink points inside it.
    const scenarioRoute = "/tests/" + encode(scenarioKey);
    await cdp.send("Page.navigate", { url: server.origin + scenarioRoute });
    await waitFor(
      "document.querySelectorAll('h3 button[aria-expanded=\"false\"]').length === 4",
      "Four matrix cases start collapsed",
    );
    await evaluate(caseButton(1) + ".click()");
    await waitFor(caseButton(1) + ".getAttribute('aria-expanded') === 'true'");
    await evaluate(caseButton(1) + ".click()");
    await waitFor(caseButton(1) + ".getAttribute('aria-expanded') === 'false'");
    const checkLink =
      "[...document.querySelectorAll('a')].find(a => a.textContent.startsWith('Case 1.2 ·'))";
    await waitFor("Boolean(" + checkLink + ")", "Check link into the collapsed case");
    await evaluate("(" + checkLink + ").click()");
    await waitFor(
      caseButton(1) + ".getAttribute('aria-expanded') === 'true'",
      "Following the permalink reopens its case",
    );
    await waitFor(
      '(() => { const target = document.querySelector(\'[role="listitem"][id^="assertion-"][aria-current="true"]\'); if (!target) return false; const box = target.getBoundingClientRect(); return box.top >= 0 && box.bottom <= innerHeight; })()',
      "The selected check is rendered and scrolled into view",
    );

    // The source link menu: arrows open it and move focus, Escape returns focus, and an
    // outside click closes it. Paths are encoded.
    await cdp.send("Page.navigate", {
      url: server.origin + "/features/" + encode(featureKey),
    });
    await waitFor("document.querySelector('h1')?.textContent === " + json(featureKey));
    assert.equal(
      await evaluate(
        "[...document.querySelectorAll('a')].find(a => a.textContent === 'View on GitHub')?.href",
      ),
      "https://github.com/acme/flags/blob/main/features/checkout/cart%20100%25%20%CE%B2.yml",
    );
    await evaluate(caret + ".focus()");
    await press("ArrowDown");
    await waitFor(
      active +
        ".getAttribute('role') === 'menuitem' && " +
        active +
        ".textContent === 'Propose change'",
      "ArrowDown opens the menu on its first item",
    );
    assert.match(await evaluate(active + ".dataset.tip"), /on main, where you can propose/);
    await press("ArrowDown");
    await waitFor(active + ".textContent === 'Propose change'", "Arrow keys wrap within the menu");
    await press("Escape");
    await waitFor(
      "!document.querySelector('[role=menu]') && " + active + " === " + caret,
      "Escape closes the menu and returns focus to its button",
    );
    await evaluate(caret + ".click()");
    await waitFor("Boolean(document.querySelector('[role=menu]'))");
    await cdp.send("Input.dispatchMouseEvent", {
      type: "mousePressed",
      x: 5,
      y: 400,
      button: "left",
      clickCount: 1,
    });
    await cdp.send("Input.dispatchMouseEvent", {
      type: "mouseReleased",
      x: 5,
      y: 400,
      button: "left",
      clickCount: 1,
    });
    await waitFor("!document.querySelector('[role=menu]')", "An outside click closes the menu");

    // Search: stored recents with unknown types are ignored, as is the definition on screen, the
    // active option is announced, and Escape returns focus to where it was.
    await evaluate(
      "localStorage.setItem('featurevisor-catalog:recent:/', " +
        json(
          json([
            { type: "group", key: "removed" },
            { type: "toString", key: "inherited" },
            { type: "feature", key: featureKey },
            { type: "feature", key: "mobileOnly" },
          ]),
        ) +
        ")",
    );
    await evaluate(caret + ".focus()");
    await press("/");
    const searchInput = "document.querySelector('[role=dialog] input')";
    await waitFor(active + " === " + searchInput, "Slash opens search with the input focused");
    await waitFor(
      "document.querySelector('[role=dialog]').textContent.includes('Recently viewed') && document.querySelectorAll('[role=option][id*=\"option\"] code, [role=option] [translate=no]').length === 1",
      "Only the valid recent entry is listed",
    );
    await cdp.send("Input.insertText", { text: "cart" });
    await waitFor(
      "document.querySelectorAll('[role=option]').length >= 2 && " +
        searchInput +
        ".getAttribute('aria-activedescendant') === 'catalog-search-option-0'",
      "Results announce the first active option",
    );
    await waitFor(
      "/result/.test(document.querySelector('[role=dialog] [role=status]').textContent)",
    );
    await press("ArrowDown");
    await waitFor(
      searchInput +
        ".getAttribute('aria-activedescendant') === 'catalog-search-option-1' && document.getElementById('catalog-search-option-1').getAttribute('aria-selected') === 'true'",
      "ArrowDown moves the active option",
    );
    await press("Escape");
    await waitFor(
      "!document.querySelector('[role=dialog]') && " + active + " === " + caret,
      "Escape closes search and restores focus",
    );
    assert.deepEqual(errors, [], "Browser errors during interactions");
    console.log("PASS keyboard, focus and collapsed permalink interactions");
  } finally {
    unlisten();
    await cdp.send("Page.navigate", { url: "about:blank" });
    await server.close();
    server = undefined;
  }
}

/** What a pointer and a finger do: tooltips, a menu that closes, the theme and the phone's drawer */
async function runPointer() {
  const directory = join(temporary, "pointer");
  const data = fixture(directory, { base: "/", sets: false, environments: true });
  await exportQuietly(data, directory, { browserRouter: true });
  server = await startServer(data, directory, false);
  const errors = [];
  const unlisten = cdp.listen(({ method, params }) => {
    if (method === "Runtime.exceptionThrown") errors.push(params.exceptionDetails);
  });
  const touch = (type, x) =>
    cdp.send("Input.dispatchTouchEvent", {
      type,
      touchPoints: type === "touchEnd" ? [] : [{ x, y: 560 }],
    });
  const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  try {
    await cdp.send("Emulation.setDeviceMetricsOverride", {
      width: 1280,
      height: 800,
      deviceScaleFactor: 1,
      mobile: false,
    });
    await cdp.send("Page.navigate", { url: server.origin + "/features" });
    const sidebarButton = '[aria-label="Collapse sidebar"]';
    const themeButton = '[aria-label^="Theme:"]';
    await waitFor("Boolean(document.querySelector(" + json(sidebarButton) + "))");

    // The first tooltip waits, so that crossing the page opens none, and its neighbour does not
    await mouse("mouseMoved", { x: 600, y: 600 });
    await mouse("mouseMoved", await centreOf(sidebarButton));
    assert.equal(await evaluate("Boolean(" + tooltip + ")"), false, "The first tooltip waits");
    await waitFor("Boolean(" + tooltip + ")", "The tooltip shows once the pointer rests");
    assert.equal(await evaluate(tooltip + ".textContent"), "Collapse sidebar[");
    await mouse("mouseMoved", await centreOf(themeButton));
    await waitFor(tooltip + "?.textContent.startsWith('Theme')", "The next one follows");
    assert.equal(
      await evaluate(tooltip + ".classList.contains('pop-in')"),
      false,
      "A neighbour's tooltip is there at once",
    );

    // A press puts it away, and the menu it opens says the rest
    const theme = await centreOf(themeButton);
    await mouse("mousePressed", theme, "left");
    await mouse("mouseReleased", theme, "left");
    await waitFor("Boolean(document.querySelector('[role=menu]')) && !" + tooltip);
    await clickText("[role=menu] [role=menuitemradio]", "Light");
    await waitFor("document.documentElement.dataset.theme === 'light'", "The theme changes");
    await waitFor(
      "!document.querySelector('[role=menu]') && !document.querySelector('.pop-out')",
      "The menu leaves once it has faded",
    );
    await waitFor("!('themeChanging' in document.documentElement.dataset)", "Colours fade again");

    // On a phone the sidebar is a drawer, which a swipe puts away and a wavering finger does not
    await cdp.send("Emulation.setDeviceMetricsOverride", {
      width: 390,
      height: 844,
      deviceScaleFactor: 2,
      mobile: true,
    });
    await cdp.send("Emulation.setTouchEmulationEnabled", { enabled: true });
    await reload();
    await click('[aria-label="Open navigation"]');
    const drawer = "document.querySelector('[role=dialog][aria-label=\"Catalog navigation\"]')";
    await waitFor(
      "Boolean(" + drawer + ") && " + drawer + ".getBoundingClientRect().left === 0",
      "The drawer slides in",
    );
    await touch("touchStart", 200);
    for (const x of [195, 185, 180]) {
      await pause(60);
      await touch("touchMove", x);
    }
    await touch("touchEnd");
    await waitFor(drawer + ".getBoundingClientRect().left === 0", "It returns to its place");
    await touch("touchStart", 220);
    for (const x of [190, 130, 60]) await touch("touchMove", x);
    await touch("touchEnd");
    await waitFor("!document.querySelector('.drawer')", "A swipe puts the drawer away");
    assert.equal(await evaluate("location.pathname"), "/features", "A swipe opens no link");
    assert.deepEqual(errors, [], "Browser errors with a pointer");
    console.log("PASS tooltips, menus, theme and drawer with a pointer and a finger");
  } finally {
    unlisten();
    await cdp.send("Emulation.setTouchEmulationEnabled", { enabled: false });
    await cdp.send("Emulation.clearDeviceMetricsOverride");
    await cdp.send("Page.navigate", { url: "about:blank" });
    await server.close();
    server = undefined;
  }
}

async function runQueryEditor() {
  const directory = join(temporary, "query-editor");
  mkdirSync(directory, { recursive: true });
  // Queries the project keeps, one in a namespace, which the Saved menu groups by it
  const saved = {
    ownerless: "FROM features\nWHERE owner notExists\nSELECT key\n",
    "lists/segments": "FROM segments\nSELECT key\n",
  };
  const data = fixture(directory, {
    base: "/",
    sets: false,
    environments: false,
    queries: saved,
  });
  // A datafile the page evaluates with, every feature on for everyone, so reads explain themselves
  const everyone = {
    bucketBy: "userId",
    traffic: [{ key: "everyone", conditions: "*", percentage: 100000, allocation: [] }],
  };
  data.runtime.getCatalogDatafiles = async () => [
    {
      environment: null,
      datafile: {
        schemaVersion: "4",
        revision: "1",
        // A segment comparing a plan, which a context in the editor offers as a value
        segments: {
          pro: { conditions: json([{ attribute: "plan", operator: "equals", value: "pro" }]) },
        },
        features: { [featureKey]: everyone, mobileOnly: everyone },
      },
    },
  ];
  await exportQuietly(data, directory, { browserRouter: true });
  server = await startServer(data, directory, false);
  const errors = [];
  const unlisten = cdp.listen(({ method, params }) => {
    if (method === "Runtime.exceptionThrown") errors.push(params.exceptionDetails);
  });
  const editor = "document.querySelector('textarea[aria-label=\"FQL query\"]')";
  const state = (value, caret) =>
    editor +
    ".value === " +
    json(value) +
    " && " +
    editor +
    ".selectionStart === " +
    caret +
    " && " +
    editor +
    ".selectionEnd === " +
    caret;
  const open = async (query, caret) => {
    await cdp.send("Page.navigate", {
      url: server.origin + "/query#" + new URLSearchParams({ q: query }),
    });
    await waitFor(editor + "?.value === " + json(query), "The editor shows " + query);
    await evaluate(
      editor + ".focus(); " + editor + ".setSelectionRange(" + caret + ", " + caret + ")",
    );
  };
  const completions = (label) =>
    "[...document.querySelectorAll('[role=option]')].some(option => option.textContent.startsWith(" +
    json(label) +
    "))";
  const bodyRowsOf = (...keys) =>
    json(keys) +
    ".join() === [...document.querySelectorAll('table tbody tr')].map(row => row.innerText.split(/\\s/)[0]).join()";
  try {
    // Completing from within a word replaces all of it and leaves the caret after it. Typing
    // elsewhere afterwards leaves the caret where the typing is.
    const query = "FROM features SELECT key, owner, tags";
    await open(query.replace("owner", "ownr"), 28);
    await pressCtrlSpace();
    await waitFor(completions("owner"), "Completions for a word the caret is inside");
    await press("Tab");
    await waitFor(state(query, 31), "The caret moves past the completed word");
    await evaluate(editor + ".setSelectionRange(8, 8)");
    await cdp.send("Input.insertText", { text: "X" });
    await waitFor(
      state("FROM feaXtures SELECT key, owner, tags", 9),
      "Typing elsewhere keeps the caret after what was typed",
    );

    // A keyword's own space is not doubled before a space, and Undo takes a completion back
    await open("FROM features WHE owner notExists", 17);
    await pressCtrlSpace();
    await waitFor(completions("WHERE"), "Completions for a keyword");
    await press("Tab");
    await waitFor(state("FROM features WHERE owner notExists", 20), "One space after WHERE");
    await evaluate("document.execCommand('undo')");
    await waitFor(
      editor + ".value === " + json("FROM features WHE owner notExists"),
      "Undo takes the completion back",
    );

    // A query that runs with errors keeps the last results, dimmed and out of reach, and closes
    // the Why panel, which explained them
    const why = "document.querySelector('[aria-label^=\"Why:\"]')";
    const results = "document.querySelector('table')";
    await open("FROM features SELECT key, feature(key)", 13);
    await waitFor(
      "!!document.querySelector('button[data-tip=\"Why?\"]')",
      "Results with Why buttons",
    );
    await evaluate("document.querySelector('button[data-tip=\"Why?\"]').click()");
    await waitFor("!!" + why, "The Why panel opens");
    await evaluate(editor + ".focus(); " + editor + ".setSelectionRange(13, 13)");
    await cdp.send("Input.insertText", { text: " ownr" });
    await press("Escape");
    await waitFor(
      "!!" + results + "?.closest('[inert]') && !" + why,
      "Errors dim the last results and close the Why panel",
    );
    await evaluate("document.execCommand('undo')");
    await waitFor(
      "!!" + results + " && !" + results + ".closest('[inert]')",
      "Fixing the query brings its results back",
    );

    // The list opens by itself where the query waits for something, as after WHERE. While it is
    // open, a query that does not parse yet waits to run, and it runs once the list closes.
    await open("FROM features SELECT key", 13);
    await waitFor("!!" + results, "Results to begin with");
    await cdp.send("Input.insertText", { text: " WHERE " });
    await waitFor(completions("owner"), "Completions open after WHERE and a space");
    await new Promise((resolve) => setTimeout(resolve, 800));
    assert.ok(
      await evaluate("!" + results + ".closest('[inert]')"),
      "An unfinished query waits while completions are open",
    );
    await press("Escape");
    await waitFor("!!" + results + "?.closest('[inert]')", "It runs once the list closes");

    // Deleting a letter offers what the word may have been, and Escape sends that away for as long
    // as it is the same word
    const isListed = "Boolean(document.querySelector('[role=option]'))";
    const chosen = "document.querySelector('[role=option][aria-selected=true]')";
    await open("FROM features", 13);
    await press("Backspace");
    await waitFor(chosen + "?.innerText.startsWith('features')", "Deleting offers it again");
    await press("Escape");
    await waitFor("!" + isListed);
    await press("Backspace");
    await waitFor(state("FROM featur", 11));
    assert.equal(await evaluate(isListed), false, "Escape keeps the list away from its word");

    // Where nothing has to follow, what could is shown without taking Enter from the text
    await open("FROM segments", 13);
    await cdp.send("Input.insertText", { text: " " });
    await waitFor(completions("WHERE") + " && !" + chosen, "Clauses are shown, none chosen");
    await press("Enter");
    await waitFor(state("FROM segments \n", 15), "Enter is a new line");
    await waitFor(completions("WHERE") + " && !" + chosen);
    await press("ArrowDown");
    await press("Enter");
    await waitFor(state("FROM segments \nWHERE ", 21), "The arrows still reach it");
    await waitFor("Boolean(" + chosen + ")", "and what has to follow is chosen");

    // A context offers the values the project's conditions compare, read from its datafiles
    await open("FROM features CONTEXT { plan: ", 30);
    await pressCtrlSpace();
    await waitFor(completions("'pro'"), "A context offers the values conditions compare");
    await press("Escape");

    // Pressing a heading puts the report in the order of its column, in the query itself, from A
    // first and from Z when pressed again. A list opens as a query with its search and its order.
    const heading =
      "[...document.querySelectorAll('th button')].find(el => el.innerText.trim() === 'key')";
    await open("FROM features SELECT key LIMIT 2", 0);
    await waitFor("Boolean(" + heading + ")");
    for (const order of ["ORDER BY key", "ORDER BY key DESC"]) {
      await evaluate(heading + ".click()");
      await waitFor(
        editor + ".value === " + json("FROM features SELECT key " + order + " LIMIT 2"),
        "The query says " + order,
      );
      await waitFor(
        heading +
          ".closest('th').ariaSort === " +
          json(order.endsWith("DESC") ? "descending" : "ascending"),
      );
    }
    await cdp.send("Page.navigate", {
      url: server.origin + "/features?" + new URLSearchParams({ q: "mobile" }),
    });
    const listed = "[...document.querySelectorAll('main a[href^=\"/features/\"]')].length";
    await waitFor(listed + " === 2");
    await clickText("a", "Open in Query");
    await waitFor(
      bodyRowsOf("mobileOnly", "mobileUploads") + " && " + editor + "?.value.includes('WHERE')",
    );

    // A phone has room for one column, which is the date where that is the order
    await cdp.send("Emulation.setDeviceMetricsOverride", {
      width: 390,
      height: 844,
      deviceScaleFactor: 1,
      mobile: false,
    });
    const hasDates = "document.querySelector('main')?.innerText.includes('uncommitted')";
    await cdp.send("Page.navigate", { url: server.origin + "/features?sort=created" });
    await waitFor(hasDates, "In the order of a date it shows the date");
    await cdp.send("Page.navigate", { url: server.origin + "/features" });
    await waitFor("document.querySelector('main')?.innerText.includes('100%') && !" + hasDates);
    await cdp.send("Emulation.clearDeviceMetricsOverride");

    // A long result shows its first 500 rows, and the rest a chunk per frame once asked for:
    // three features for 167 plans is 501 rows
    const plans = Array.from({ length: 167 }, (_, index) => `'plan-${index}'`).join(", ");
    await open(`FROM features SELECT key, feature(key) FOR EACH plan [${plans}]`, 0);
    const bodyRows = "document.querySelectorAll('table tbody tr').length";
    const showAll =
      "[...document.querySelectorAll('button')].find(button => button.textContent === 'Show all 501 rows')";
    await waitFor(bodyRows + " === 500 && !!" + showAll, "A long result shows its first 500 rows");
    await evaluate(showAll + ".click()");
    await waitFor(bodyRows + " === 501 && !" + showAll, "Show all adds the rest");

    // A link to a saved query opens its text, without the line break its file ends in, and the
    // Saved menu groups them by namespace
    await cdp.send("Page.navigate", { url: server.origin + "/query#key=lists/segments" });
    await waitFor(
      editor + "?.value === " + json(saved["lists/segments"].trimEnd()),
      "A link by key opens the saved query",
    );
    await waitFor(
      "(() => { const labels = [...document.querySelectorAll('button')].map(button => button.textContent.trim()); const saved = labels.findIndex(label => label.startsWith('Saved')); return saved !== -1 && saved < labels.findIndex(label => label.startsWith('Examples')); })()",
      "The Saved menu comes before Examples",
    );
    await evaluate(
      "[...document.querySelectorAll('button')].find(button => button.textContent.trim().startsWith('Saved')).click()",
    );
    await waitFor(
      "[...document.querySelectorAll('[role=menu] div')].some(node => node.textContent === 'lists')",
      "The Saved menu names the namespace",
    );
    await evaluate(
      "[...document.querySelectorAll('[role=menuitem]')].find(item => item.textContent.startsWith('ownerless')).click()",
    );
    await waitFor(
      "location.hash === '#key=ownerless' && " +
        editor +
        ".value === " +
        json(saved.ownerless.trimEnd()),
      "Choosing a saved query opens it by its key",
    );
    assert.deepEqual(errors, [], "Browser errors in the Query editor");
    console.log(
      "PASS Query editor completions keep the caret where it belongs, open where the query waits, offer compared values, come back as a letter is deleted, take no key where nothing has to follow, errors dim stale results, long results show in stages, and saved queries open",
    );
  } finally {
    unlisten();
    await cdp.send("Page.navigate", { url: "about:blank" });
    await server.close();
    server = undefined;
  }
}

/** The editor, as the CLI serves it, with a project of files to write */
async function runEditorial() {
  const directory = join(temporary, "editorial");
  const file = (...names) => join(directory, ...names);
  const read = (...names) => readFileSync(file(...names), "utf8");
  const written = [
    "description: The way to pay # with a comment that stays",
    "tags:",
    "  - web",
    "",
    "bucketBy: userId",
    "",
    "rules:",
    "  - key: everyone",
    '    conditions: "*"',
    "    percentage: 10",
    "",
  ].join("\n");
  for (const name of ["attributes", "features", "targets"]) {
    mkdirSync(file(name), { recursive: true });
  }
  writeFileSync(file("featurevisor.config.js"), "module.exports = { tags: ['web', 'ios'] };\n");
  writeFileSync(file("attributes", "userId.yml"), "type: string\ndescription: Who it is\n");
  writeFileSync(
    file("attributes", "country.yml"),
    "type: string\ndescription: Where they are\nenum:\n  - nl\n  - de\n",
  );
  writeFileSync(file("targets", "web.yml"), "description: For the web\ntag: web\n");
  writeFileSync(file("features", "checkout.yml"), written);

  const cli = join(import.meta.dirname, "../packages/cli/bin.js");
  const port = await reservePort();
  const origin = "http://127.0.0.1:" + port;
  const running = spawn(process.execPath, [cli, "editor", "--port=" + port], {
    cwd: directory,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  for (const stream of [running.stdout, running.stderr]) {
    stream.on("data", (chunk) => (output += chunk));
  }
  const has = (text) => "document.body.innerText.includes(" + json(text) + ")";
  const type = (text) => cdp.send("Input.insertText", { text });
  const named = (label) => "[aria-label=" + json(label) + "]";
  // Named with its keys, which differ by platform, and unlike what saves or opens a query
  const saveButton =
    "[...document.querySelectorAll('button')].find(el => /^Save\\b(?! query)/.test(el.innerText))";
  const save = "Boolean(" + saveButton + ")";
  try {
    await until(() => {
      assert.equal(running.exitCode, null, output);
      return fetch(origin + "/data/manifest.json").then(
        ({ ok }) => ok,
        () => false,
      );
    }, "The editor starts");
    await cdp.send("Emulation.setDeviceMetricsOverride", {
      width: 1280,
      height: 900,
      deviceScaleFactor: 1,
      mobile: false,
    });
    // Until its file is here a page is only for reading, or what is typed that soon would be lost
    const { identifier } = await cdp.send("Page.addScriptToEvaluateOnNewDocument", {
      source:
        "const ask = window.fetch; window.fetch = async (...request) => {" +
        " if (String(request[0]).includes('/instructions')) await new Promise(later => setTimeout(later, 1000));" +
        " return ask(...request); };",
    });
    await cdp.send("Page.navigate", { url: origin + "/features/checkout" });
    await waitFor(has("The way to pay"));
    const editable = "Boolean(document.querySelector('" + named("Edit description") + "'))";
    assert.equal(await evaluate(editable), false, "It cannot be changed before its file is here");
    await waitFor(editable, "It can be changed once its file is here");
    await cdp.send("Page.removeScriptToEvaluateOnNewDocument", { identifier });
    await cdp.send("Page.navigate", { url: origin + "/features/checkout" });

    // A change shows at once, and is only written once it is saved
    await click(named("Edit description"));
    await waitFor("document.activeElement.tagName === 'TEXTAREA'");
    await evaluate("document.activeElement.select()");
    await type("One page to pay");
    await waitFor(save, "There is something to save");
    assert.equal(read("features", "checkout.yml"), written);
    await evaluate(saveButton + ".click()");
    await waitFor(has("Saved features/checkout.yml"));
    // Saved from within a field, that goes on being typed in
    assert.equal(await evaluate("document.activeElement.value"), "One page to pay");
    await press("Enter");
    await waitFor("document.activeElement.ariaLabel === 'Edit description'", "It is where it was");
    assert.equal(
      read("features", "checkout.yml"),
      written.replace("The way to pay", "One page to pay"),
    );
    await waitFor("!" + save);
    await clickText("button", "Undo");
    await until(() => read("features", "checkout.yml") === written, "The file is as it was");
    await waitFor("document.querySelector('main').innerText.includes('The way to pay')");

    // Conditions are written as an expression, with what can be said next offered
    await cdp.send("Page.navigate", { url: origin + "/features/checkout/rules" });
    await clickText("button", "Add a rule");
    await waitFor("Boolean(document.activeElement.closest('[role=dialog]'))");
    await type("country");
    await press("Enter");
    const expression = "document.querySelector('" + named("Conditions, as an expression") + "')";
    await waitFor(expression + "?.value === 'country '", "It goes on with what was chosen");
    // Whoever types a space means the one that is there already
    await press("Space");
    await type("== ");
    await waitFor("document.querySelector('[role=option]')?.innerText.includes('nl')");
    await press("Enter");
    await waitFor(expression + ".value === \"country == 'nl'\"");
    await press("Escape");
    const names = "[...document.querySelectorAll('[data-grip]')].map(el => el.ariaLabel.slice(5))";
    const [first] = await evaluate(names);
    assert.deepEqual(await evaluate(names), [first, "everyone"]);

    // Rules are put in order by dragging them or with the arrow keys, and Escape lets go
    const drag = async (from, by, release) => {
      const start = await centreOf(named("Move " + from));
      await mouse("mousePressed", start, "left");
      for (const part of [0.3, 0.7, 1]) {
        await mouse("mouseMoved", { x: start.x, y: start.y + by * part }, "left");
      }
      await waitFor("Boolean(document.querySelector('[data-sort=lifted]'))");
      if (release) await release();
      await mouse("mouseReleased", { x: start.x, y: start.y + by }, "left");
      await waitFor("!document.querySelector('[data-sorting], [data-sort=settling]')");
    };
    await drag(first, 60, () => press("Escape"));
    assert.deepEqual(await evaluate(names), [first, "everyone"]);
    await drag(first, 60);
    await waitFor(json(["everyone", first]) + ".every((name, at) => " + names + "[at] === name)");
    // Below one that takes everyone it would never be reached, which is said right there
    await clickText("button", "Move it above");
    await waitFor(json([first, "everyone"]) + ".every((name, at) => " + names + "[at] === name)");
    await waitFor("!" + has("this is never reached"));
    await drag(first, 60);
    await waitFor(has("this is never reached"));
    await evaluate("document.querySelector('" + named("Move " + first) + "').focus()");
    await press("ArrowUp");
    await waitFor(json([first, "everyone"]) + ".every((name, at) => " + names + "[at] === name)");
    assert.equal(await evaluate("document.activeElement.ariaLabel"), "Move " + first);

    // A field that closes leaves the keyboard with what took its place
    await evaluate("document.querySelector('" + named("Rename everyone") + "').focus()");
    await press("Enter");
    await waitFor("document.activeElement.ariaLabel === 'Name of this rule'");
    await press("Escape");
    await waitFor("document.activeElement.ariaLabel === 'Rename everyone'", "It is not lost");

    // and Tab out of what opened over the page closes it, to go on from its button
    const inLayer = "Boolean(document.activeElement.closest('body > [role=dialog]'))";
    await evaluate(
      "[...document.querySelectorAll('button')].find(el => el.innerText === 'Add a rule').focus()",
    );
    await press("Enter");
    await waitFor(inLayer);
    for (let stop = 0; stop < 8 && (await evaluate(inLayer)); stop++) await press("Tab");
    await waitFor("!document.querySelector('body > [role=dialog]')", "It does not stay open");
    assert.equal(await evaluate("document.activeElement === document.body"), false);

    // One that is deleted leaves a mark where it was, and the keyboard with what is left
    const menuItem = (label) =>
      "[...document.querySelectorAll('[role=menuitem]')].find(el => el.innerText.startsWith('" +
      label +
      "'))";
    await evaluate(
      "[...document.querySelectorAll('[aria-label^=\"More for rule \"]')].at(-1).focus()",
    );
    await press("Enter");
    await waitFor("document.activeElement.role === 'menuitem'");
    await evaluate(menuItem("Delete") + ".focus()");
    await press("Enter");
    await waitFor(
      "document.activeElement.ariaLabel?.startsWith('More for rule ')",
      "It goes on nearby",
    );
    await click(named("everyone was here. Put it back"));
    await waitFor(names + ".length === 2 && " + names + "[1] === 'everyone'", "It is back");
    await evaluate(saveButton + ".click()");
    await waitFor(has("Saved features/checkout.yml"));
    assert.match(
      read("features", "checkout.yml"),
      /rules:\n {2}- key: .+\n {4}conditions:\n {6}attribute: country\n[^]+- key: everyone/,
    );
    writeFileSync(file("features", "checkout.yml"), written);
    await cdp.send("Page.navigate", { url: origin + "/features/checkout" });

    // A variation is named and given its share in its line, and a new one asks for both in turn
    await cdp.send("Page.navigate", { url: origin + "/features/checkout/variations" });
    await waitFor(has("Split into variations"));
    await clickText("button", "Split into variations");
    await waitFor("document.activeElement.value === 'treatment'", "The new one is named next");
    assert.equal(await evaluate("document.activeElement.ariaLabel"), "Name of this variation");
    await evaluate("document.activeElement.select()");
    await type("roomy");
    await press("Enter");
    await clickText("button", "Add a variation");
    await waitFor("document.activeElement.ariaLabel === 'Name of this variation'");
    await type("airy");
    await press("Enter");
    await waitFor("document.activeElement.ariaLabel === 'Weight of airy'", "Its share is next");
    await type("20");
    await press("Enter");
    const shares =
      "[...document.querySelectorAll('[aria-label^=\"Weight of\"]')].map(el => el.value).join()";
    await waitFor(shares + " === '50,30,20'", "The one beside it makes room");
    await clickText("button", "Split evenly");
    await waitFor(shares + " === '33.34,33.33,33.33'");
    await waitFor("!" + has("Split evenly"), "It is only offered while it does something");
    await evaluate(saveButton + ".click()");
    await waitFor(has("Saved features/checkout.yml"));
    assert.match(
      read("features", "checkout.yml"),
      /- value: control\n {4}weight: 33.34\n\n? {2}- value: roomy\n {4}weight: 33.33\n\n? {2}- value: airy\n/,
    );
    writeFileSync(file("features", "checkout.yml"), written);
    await cdp.send("Page.navigate", { url: origin + "/features/checkout" });

    // The mark on what was changed puts it back. Pressed twice, Save is not taken back again.
    const describe = async (text) => {
      await click(named("Edit description"));
      await waitFor("document.activeElement.tagName === 'TEXTAREA'");
      await evaluate("document.activeElement.select()");
      await type(text);
      await waitFor(save);
    };
    await describe("Something else");
    await press("Enter");
    await click("main [data-put-back]");
    await waitFor("!" + save + " && " + has("The way to pay"), "It is as it was");
    await describe("Pressed twice");
    const twice = await evaluate(
      "(() => { const box = " +
        saveButton +
        ".getBoundingClientRect(); return { x: box.right - 12, y: box.y + box.height / 2 }; })()",
    );
    await mouse("mousePressed", twice, "left");
    await mouse("mouseReleased", twice, "left");
    await waitFor(has("Saved features/checkout.yml"));
    await mouse("mousePressed", twice, "left", 2);
    await mouse("mouseReleased", twice, "left", 2);
    await delay(100);
    assert.match(read("features", "checkout.yml"), /Pressed twice/);
    writeFileSync(file("features", "checkout.yml"), written);
    await waitFor(has("The way to pay"));

    // The palette does what the page can, and makes what it does not find
    await click(named("Search the catalog"));
    await type("rena");
    await waitFor("document.querySelector('[role=option]')?.innerText === 'Rename'");
    await press("Enter");
    await waitFor("document.activeElement.ariaLabel === 'Key'", "The title is typed over");
    await press("Escape");
    // What is on another tab of the page as well, and Enter is about all that was typed
    await click(named("Search the catalog"));
    await type("add a rule");
    await press("Enter");
    await waitFor("location.pathname.endsWith('/rules') && " + inLayer, "Its first field is open");
    await press("Escape");
    await cdp.send("Page.navigate", { url: origin + "/features/checkout" });
    // Also over a definition that only says the same somewhere
    writeFileSync(
      file("features", "checkout.yml"),
      written.replace("The way to pay", "A new attribute to pay by"),
    );
    await waitFor(has("A new attribute to pay by"));
    await click(named("Search the catalog"));
    await type("new attribute");
    await waitFor("document.querySelector('[role=option]')?.innerText === 'New attribute'");
    await waitFor(
      "[...document.querySelectorAll('[role=option]')].some(el => el.innerText.includes('checkout'))",
    );
    await press("Escape");
    writeFileSync(file("features", "checkout.yml"), written);
    await waitFor(has("The way to pay"));
    await click(named("Search the catalog"));
    await type("giftWrap");
    await waitFor(has("Nothing is called “giftWrap” yet"));
    await press("Enter");
    await waitFor("document.activeElement.ariaLabel === 'Description'", "It has its name already");
    assert.equal(
      await evaluate("document.querySelector('" + named("Key") + "').value"),
      "giftWrap",
    );
    await press("Escape");

    // One with Markdown in it is a section of the page, though not while it is being typed
    const isSection =
      "[...document.querySelectorAll('h2')].some((each) => each.innerText === 'Description')";
    await click(named("Edit description"));
    await waitFor("document.activeElement.tagName === 'TEXTAREA'");
    await evaluate("document.activeElement.select()");
    for (const part of ["One ", "`page` ", "to pay"]) await type(part);
    await waitFor("document.activeElement.value === 'One `page` to pay'", "Nothing is lost");
    assert.equal(await evaluate(isSection), false, "It stays where it is typed");
    await press("Enter");
    await waitFor(isSection);

    // What was not saved is still there after loading again, on top of what others wrote
    await click(named("Edit description"));
    await waitFor("document.activeElement.tagName === 'TEXTAREA'");
    await evaluate("document.activeElement.select()");
    await type("Not saved yet");
    await waitFor(save);
    await reload();
    await waitFor(has("Not saved yet") + " && " + save, "Drafts outlive the page");
    writeFileSync(file("features", "checkout.yml"), written.replace("10", "35"));
    await waitFor(has("35%") + " && " + has("Not saved yet"), "Both changes show");
    await clickText("button", "Cancel");
    await waitFor("!" + save + " && " + has("The way to pay"));

    // Where both changed the same it is asked which it is to be, and either can be gone back from
    const undo =
      "document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', bubbles: true," +
      " [/Mac/.test(navigator.platform) ? 'metaKey' : 'ctrlKey']: true }))";
    const rollout = "document.querySelector('" + named("Rollout of everyone, in percent") + "')";
    writeFileSync(file("features", "checkout.yml"), written);
    await waitFor(rollout + ".value === '10'");
    await evaluate(rollout + ".focus(); " + rollout + ".select()");
    await type("20");
    await press("Enter");
    await waitFor(save + " && " + rollout + ".value === '20'", "Enter keeps what was typed");
    writeFileSync(file("features", "checkout.yml"), written.replace("10", "35"));
    await waitFor(has("percentage is 35 in the file by now, and 20 here"));
    await clickText("button", "Use the file");
    await waitFor("!" + save + " && " + rollout + ".value === '35'");
    await evaluate(undo);
    await waitFor(save + " && " + rollout + ".value === '20'", "What was typed is back");
    await evaluate(saveButton + ".click()");
    await waitFor(has("Saved features/checkout.yml"));
    assert.equal(read("features", "checkout.yml"), written.replace("10", "20"));
    await evaluate(undo);
    await waitFor(save + " && " + rollout + ".value === '35'", "What was saved is gone back from");
    await clickText("button", "Cancel");
    await waitFor("!" + save + " && " + rollout + ".value === '20'");

    // More than there can be is not taken for the part of it that could be
    await evaluate(rollout + ".focus(); " + rollout + ".select()");
    for (const digit of "150") await type(digit);
    await evaluate(rollout + ".blur()");
    await waitFor("!" + save + " && " + rollout + ".value === '20'", "It stays what it was");

    // Each part can be linked to, and typing as fast as a machine does loses nothing
    await cdp.send("Page.navigate", { url: origin + "/features/checkout/tests" });
    await waitFor(has("New test"));
    assert.deepEqual(await evaluate("window.__errors"), []);
    await cdp.send("Page.navigate", { url: origin + "/features/checkout/source" });
    const field = "document.querySelector('main textarea')";
    await waitFor(field + "?.value.includes('percentage: 20')");
    const file20 = read("features", "checkout.yml");

    // The file itself offers what can be said next, and has a mark beside each line that changed
    const caretAfter = (text) =>
      evaluate(
        "(() => { const field = " +
          field +
          "; field.blur(); field.focus(); const at = field.value.indexOf(" +
          json(text) +
          ") + " +
          text.length +
          "; field.setSelectionRange(at, at); })()",
      );
    const options =
      "[...document.querySelectorAll('[role=option]')].map(el => el.innerText.trim())";
    await caretAfter("bucketBy: userId");
    await press("Enter");
    await type("arch");
    await waitFor(options + "[0]?.startsWith('archived')");
    await press("Enter");
    await waitFor(options + ".join() === 'true,false'", "It goes on with what the key can be");
    await press("Enter");
    const archived = file20.replace("userId\n", "userId\narchived: true\n");
    await waitFor(field + ".value === " + json(archived));
    await waitFor("document.querySelectorAll('[data-put-back]').length === 1");
    await clickText("button", "Changes");
    await waitFor(
      "!" + field + " && " + has("archived: true"),
      "The changes are shown by themselves",
    );
    await clickText("button", "Changes");
    await waitFor("Boolean(" + field + ")");
    await click("[data-put-back=added]");
    await waitFor("!" + save + " && " + field + ".value === " + json(file20), "It is put back");

    // Deleting a letter offers the word again, a new line what else the file can say, and Enter is
    // only taken where something of it is chosen
    const isChosen = "Boolean(document.querySelector('[role=option][aria-selected=true]'))";
    await caretAfter("bucketBy: userId");
    await press("Backspace");
    await waitFor(options + "[0]?.startsWith('userId') && " + isChosen);
    await press("Enter");
    await waitFor("!" + save + " && " + field + ".value === " + json(file20));
    await press("Enter");
    await waitFor(options + ".length > 1 && !" + isChosen, "Keys are shown, none chosen");
    await press("Enter");
    await waitFor(field + ".value === " + json(file20.replace("userId\n", "userId\n\n\n")));
    await press("Escape");
    await waitFor("!document.querySelector('[role=option]')");
    assert.ok(await evaluate("document.activeElement === " + field), "Escape sends only it away");
    await press("Backspace");
    await press("Backspace");
    await waitFor("!" + save + " && " + field + ".value === " + json(file20));

    // The dash that a completion brings, and one typed all the same, are one
    await caretAfter("bucketBy: userId");
    await press("Enter");
    await type("variat");
    await waitFor(options + "[0]?.startsWith('variations')");
    await press("Enter");
    await waitFor(field + ".value.includes('userId\\nvariations:\\n  - ')");
    await type("-");
    await press("Space");
    await waitFor(
      field + ".value === " + json(file20.replace("userId\n", "userId\nvariations:\n  - \n")),
    );
    await clickText("button", "Cancel");
    await waitFor("!" + save + " && " + field + ".value === " + json(file20));

    // What is wrong is told at the end of its line, with the likely one a press away
    await caretAfter("bucketB");
    await type("u");
    await waitFor(has('Unknown key "bucketBuy".'));
    await clickText("button", "Use bucketBy");
    await waitFor("!" + save + " && " + field + ".value === " + json(file20));
    await cdp.send("Page.navigate", { url: origin + "/features/checkout" });
    await click(named("Edit description"));
    await waitFor("document.activeElement.tagName === 'TEXTAREA'");
    await evaluate(
      "document.activeElement.select();" +
        " for (let i = 0; i < 120; i++) document.execCommand('insertText', false, 'a')",
    );
    await waitFor(save + " && document.activeElement.value === 'a'.repeat(120)");
    assert.deepEqual(await evaluate("window.__errors"), []);
    await clickText("button", "Cancel");
    await waitFor("!" + save);

    // What a change would break in others is told with it, and leads there
    const byCountry = written.replace('conditions: "*"', "conditions: country == 'nl'");
    writeFileSync(file("features", "checkout.yml"), byCountry);

    // A press beside what is being edited closes it, and still does what it is for
    await cdp.send("Page.navigate", { url: origin + "/features/checkout/rules" });
    await click(named("Edit conditions of everyone"));
    await waitFor("document.activeElement === " + expression);
    const add =
      "[...document.querySelectorAll('button')].find(el => el.innerText.trim() === 'Add a rule')";
    const below = await evaluate(
      "(() => { const box = " +
        add +
        ".getBoundingClientRect(); return { x: box.x + box.width / 2, y: box.y + box.height / 2 }; })()",
    );
    await mouse("mousePressed", below, "left");
    await mouse("mouseReleased", below, "left");
    await waitFor("Boolean(document.activeElement.closest('[role=dialog]'))", "It is not lost");
    await waitFor("!" + expression);

    await cdp.send("Page.navigate", { url: origin + "/attributes/country" });
    await click(named("More for this attribute"));
    await waitFor("Boolean(document.querySelector('[role=menuitem]'))");
    await evaluate(
      "[...document.querySelectorAll('[role=menuitem]')].find(el => /^Archive/.test(el.innerText)).click()",
    );
    await clickText("button", "1 problem");
    await click("[aria-label='Unsaved changes'] a[href='/features/checkout/rules']");
    await waitFor("location.pathname === '/features/checkout/rules'", "Right where it is");
    await cdp.send("Page.navigate", { url: origin + "/attributes/country" });
    await clickText("button", "Cancel");
    await waitFor("!" + save);

    // What cannot be read yet is kept as it was typed, and not written until it can be
    const saveKeys = undo.replace("'z'", "'s'").replace("document.body", "document.activeElement");
    await cdp.send("Page.navigate", { url: origin + "/features/checkout/rules" });
    await click(named("Edit conditions of everyone"));
    await waitFor("document.activeElement === " + expression);
    await evaluate(expression + ".setSelectionRange(1e4, 1e4)");
    await type(" and ");
    await waitFor(save);
    await evaluate(saveKeys);
    await waitFor("Boolean(document.querySelector('[role=alert]'))", "It says what is missing");
    await waitFor("document.activeElement === " + expression, "The caret stays where it was");
    assert.equal(read("features", "checkout.yml"), byCountry);
    // On a page that is only just opened, where it is still to be opened to be put right
    await cdp.send("Page.navigate", { url: origin + "/features/checkout/rules" });
    await waitFor(save + " && Boolean(document.querySelector('main [data-problem]'))");
    await evaluate(saveButton + ".click()");
    await waitFor("document.activeElement === " + expression, "It opens where the problem is");
    await evaluate("document.activeElement.blur()");
    await clickText("button", "Cancel");
    await waitFor("!" + save);
    writeFileSync(file("features", "checkout.yml"), written);

    // Turning a feature off leaves its rules as they were, and turning it on leaves nothing behind
    await cdp.send("Page.navigate", { url: origin + "/features/checkout/rules" });
    await click(named("More for this feature"));
    await waitFor("Boolean(" + menuItem("Turn off") + ")");
    await evaluate(menuItem("Turn off") + ".click()");
    await waitFor(save + " && document.querySelector('main').innerText.includes('Disabled')");
    await evaluate(saveButton + ".click()");
    await waitFor(has("Saved features/checkout.yml"));
    const off = read("features", "checkout.yml");
    assert.ok(off.includes("percentage: 10"));
    assert.match(off, /force:\n {2}- conditions: "\*"\n {4}enabled: false/);
    await click(named("More for this feature"));
    await waitFor("Boolean(" + menuItem("Turn back on") + ")");
    await evaluate(menuItem("Turn back on") + ".click()");
    await waitFor(save);
    await evaluate(saveButton + ".click()");
    await until(() => read("features", "checkout.yml") === written, "The file is as it was");

    // A segment that is missed is made on the way, and so far it is said who is in it
    await clickText("button", "Add a rule");
    await waitFor("Boolean(document.activeElement.closest('[role=dialog]'))");
    await type("hobbits");
    await waitFor("document.querySelector('[role=option]')?.innerText === 'New segment hobbits'");
    await press("Enter");
    await waitFor("document.activeElement.ariaLabel === 'Description'", "It has its name already");
    await type("Those with hairy feet");
    await press("Enter");
    await waitFor("document.activeElement.ariaLabel === 'Who is in it?'");
    await type("country");
    await waitFor("document.querySelector('[role=option]')?.innerText.startsWith('country')");
    await press("Enter");
    await waitFor("document.activeElement.innerText === 'Create'");
    await press("Enter");
    await waitFor("location.pathname === '/segments/hobbits'");
    await waitFor(expression + "?.value === 'country '", "It goes on with who that is");
    await type("== 'nl'");
    await evaluate(saveKeys);
    await waitFor(has("Saved segments/hobbits.yml"));
    await cdp.send("Page.navigate", { url: origin + "/features/checkout/rules" });
    await waitFor(save + " && " + names + "[0] === 'hobbits'", "The rule for it is there");
    await clickText("button", "Cancel");
    await waitFor("!" + save);

    // What a rule is for gets a name, which for the same ones is that of the segment there is
    writeFileSync(file("features", "checkout.yml"), byCountry);
    await cdp.send("Page.navigate", { url: origin + "/features/checkout/rules" });
    await waitFor(has("country == 'nl'"));
    await click(named("More for rule everyone"));
    await waitFor("Boolean(" + menuItem("Turn conditions into a segment") + ")");
    await evaluate(menuItem("Turn conditions into a segment") + ".click()");
    await waitFor(has("hobbits has the same conditions already."));
    await clickText("button", "Use it");
    await waitFor(save + " && " + has("hobbits") + " && !" + has("country == 'nl'"));
    await clickText("button", "Cancel");
    await waitFor("!" + save);
    writeFileSync(file("features", "checkout.yml"), written);
    await cdp.send("Page.navigate", { url: origin + "/features/checkout/rules" });

    // One that is there by the time it is needed is said right there, with what it gets next
    writeFileSync(file("attributes", "member.yml"), "type: boolean\ndescription: Of the club\n");
    await clickText("button", "Add a rule");
    await waitFor("Boolean(document.activeElement.closest('[role=dialog]'))");
    await type("members");
    await press("Enter");
    await waitFor("document.activeElement.ariaLabel === 'Description'");
    await type("Those of the club");
    await press("Enter");
    await waitFor("document.activeElement.ariaLabel === 'Who is in it?'");
    // What cannot be read would have everybody be in it, so it is gone on with where it was typed
    await type("member = true");
    await press("Enter");
    await waitFor(
      has("does not compare. Use == to compare") +
        " && document.activeElement.value === 'member = true'",
    );
    assert.equal(existsSync(file("segments", "members.yml")), false);
    await evaluate("document.activeElement.select()");
    await type("member");
    await waitFor("document.querySelector('[role=option]')?.innerText.startsWith('member')");
    await press("Enter");
    await waitFor("document.activeElement.innerText === 'Create'");
    await press("Enter");
    await waitFor(
      "document.activeElement.ariaLabel === 'Rollout of members, in percent'",
      "The rule for it goes on with its percentage",
    );
    assert.match(read("segments", "members.yml"), /attribute: member\n/);
    await clickText("button", "Cancel");
    await waitFor("!" + save);

    // A file that is gone is not a change that is lost
    await cdp.send("Page.navigate", { url: origin + "/segments/hobbits" });
    await describe("Those with a second breakfast");
    rmSync(file("segments", "hobbits.yml"));
    await clickText("button", "Put it back");
    await until(() => existsSync(file("segments", "hobbits.yml")), "Its file is back");
    assert.match(read("segments", "hobbits.yml"), /description: Those with a second breakfast\n/);
    await waitFor("!" + has("Put it back"));
    rmSync(file("segments", "hobbits.yml"));
    await waitFor(has("Segment hobbits does not exist"), "Without a change it is only gone");
    rmSync(file("segments"), { recursive: true });
    rmSync(file("attributes", "member.yml"));

    // A list by what a Target delivers, whose menu stays where it is once one is on
    await cdp.send("Page.navigate", { url: origin + "/features" });
    await clickText("button", "Targets");
    const menu = "document.querySelector('[role=dialog][aria-label=\"Targets filters\"]')";
    await waitFor("Boolean(" + menu + ")");
    const place = "JSON.stringify(" + menu + ".getBoundingClientRect().toJSON(), ['x', 'y'])";
    const before = await evaluate(place);
    await click('[data-option="target:web"]');
    await waitFor("location.search === '?q=target%3Aweb' && " + has("Reset"));
    await waitFor("Boolean(document.querySelector('main a[href=\"/features/checkout\"]'))");
    assert.equal(await evaluate(place), before);
    await input("main input", "without:targets");
    await waitFor(has("No features match"));

    // A definition of its own, from nothing to gone
    await cdp.send("Page.navigate", { url: origin + "/features" });
    await waitFor(has("New feature"));
    const opener =
      "[...document.querySelectorAll('button')].find(el => el.innerText === 'New feature')";
    await evaluate(opener + ".focus()");
    await press("Enter");
    const inDialog = "Boolean(document.activeElement.closest('[role=dialog]'))";
    await waitFor(inDialog);
    for (let stop = 0; stop < 8; stop++) {
      await press("Tab");
      assert.ok(await evaluate(inDialog), "Tab goes around within it");
    }
    await press("Escape");
    await waitFor("document.activeElement === " + opener, "It goes back to what opened it");
    await press("Enter");
    await waitFor("document.activeElement.ariaLabel === 'Key'");
    await type("giftWrap");
    await press("Enter");
    await waitFor("document.activeElement.ariaLabel === 'Description'", "Enter goes on");
    await waitFor(has("No application gets it until it has a tag."), "It says what it starts as");
    await evaluate("document.activeElement.blur()");
    await clickText("button", "Create");
    await waitFor(has("It needs a description."), "It says what is missing");
    await waitFor("document.activeElement.ariaLabel === 'Description'", "And leads there");
    await type("Wrapped as a gift");
    await press("Enter");
    await waitFor("document.activeElement.ariaLabel === 'Add a tag'", "Then to its tags");
    await type("web");
    await press("Enter");
    await waitFor("Boolean(document.querySelector('" + named("Remove web") + "'))");
    await press("Enter");
    await waitFor("document.activeElement.innerText === 'Create'", "Enter is done choosing");
    await press("Enter");
    await waitFor("location.pathname === '/features/giftWrap'", "It opens once it is there");
    const gift = read("features", "giftWrap.yml");
    assert.match(gift, /tags:\n {2}- web\n\nbucketBy: userId/);

    // Without a tag no target has it, which its page says and offers to change
    writeFileSync(file("features", "giftWrap.yml"), gift.replace("tags:\n  - web\n\n", ""));
    await waitFor(has("so no application gets it"), "It is in no target");
    await clickText("button", "Add a tag");
    await waitFor("document.activeElement.ariaLabel === 'Find a tag'");
    await type("web");
    await press("Enter");
    await press("Enter");
    await waitFor("!" + has("so no application gets it"), "What it is in follows its tags");
    await evaluate(saveButton + ".click()");
    await waitFor(has("Saved features/giftWrap.yml"));
    assert.equal(read("features", "giftWrap.yml"), gift);
    await click(named("More for this feature"));
    await clickText("[role=menuitem]", "Delete");
    await until(() => !existsSync(file("features", "giftWrap.yml")), "Its file is gone");
    await clickText("button", "Undo");
    await until(() => existsSync(file("features", "giftWrap.yml")), "Its file is back");

    // What a feature buckets by comes with the first one, and goes with it again
    const others = ["checkout.yml", "giftWrap.yml"].map((name) => [name, read("features", name)]);
    const bucketed = (by) =>
      others.forEach(([name, text]) =>
        writeFileSync(file("features", name), text.replace("bucketBy: userId", "bucketBy: " + by)),
      );
    bucketed("country");
    rmSync(file("attributes", "userId.yml"));
    await cdp.send("Page.navigate", { url: origin + "/features" });
    await clickText("button", "New feature");
    await waitFor("Boolean(document.activeElement.closest('[role=dialog]'))");
    await type("loyalty");
    await waitFor(has("Comes with the attribute userId"), "It says what else is made");
    await press("Enter");
    await type("Points for coming back");
    await press("Enter");
    await waitFor("document.activeElement.ariaLabel === 'Add a tag'");
    await type("web");
    await press("Enter");
    await waitFor("Boolean(document.querySelector('" + named("Remove web") + "'))");
    await press("Enter");
    await waitFor("document.activeElement.innerText === 'Create'");
    await press("Enter");
    await waitFor("location.pathname === '/features/loyalty'");
    await waitFor(has("Created features/loyalty.yml and attributes/userId.yml"));
    assert.match(read("attributes", "userId.yml"), /type: string/);
    await clickText("button", "Undo");
    await until(
      () => ![file("features", "loyalty.yml"), file("attributes", "userId.yml")].some(existsSync),
      "Both are gone",
    );
    await waitFor("location.pathname !== '/features/loyalty'", "and so is the page of one");
    writeFileSync(file("attributes", "userId.yml"), "type: string\ndescription: Who it is\n");
    bucketed("userId");

    // A list of objects is changed in the table it is read in, right where it is pressed
    const methods = [
      "description: Ways to pay",
      "tags:",
      "  - web",
      "",
      "type: array",
      "items:",
      "  type: object",
      "  properties:",
      "    key:",
      "      type: string",
      "    label:",
      "      type: string",
      "    fee:",
      "      type: number",
      "",
      "defaultValue:",
      "  - key: card",
      "    label: Credit card",
      "    fee: 0",
      "  - key: paypal",
      "    label: PayPal",
      "    fee: 0.35",
      "",
      "overrides:",
      "  - key: dutch",
      "    conditions:",
      "      attribute: country",
      "      operator: equals",
      "      value: nl",
      "    mutate:",
      '      "[key=paypal].fee": 0',
      "",
    ].join("\n");
    mkdirSync(file("variables"), { recursive: true });
    writeFileSync(file("variables", "methods.yml"), methods);
    await cdp.send("Page.navigate", { url: origin + "/variables/methods" });
    await waitFor("Boolean(document.querySelector('" + named("Edit default value") + "'))");
    const pressText = async (table, text) => {
      const point = await evaluate(
        "(() => { const cells = [...document.querySelectorAll('[role=table]')][" +
          table +
          "].querySelectorAll('[role=cell]');" +
          " const range = document.createRange();" +
          " range.selectNodeContents([...cells].find(el => el.innerText.trim() === " +
          json(text) +
          ")); const box = range.getBoundingClientRect();" +
          " return { x: box.x + 4, y: box.y + box.height / 2 }; })()",
      );
      await mouse("mousePressed", point, "left");
      await mouse("mouseReleased", point, "left");
    };
    await pressText(0, "PayPal");
    await waitFor("document.activeElement.value === 'PayPal'", "It goes on where it was pressed");
    await evaluate("document.activeElement.select()");
    await type("Pay later");
    await waitFor(save);

    // What an item goes by is followed by the overrides that name it
    await evaluate(
      "document.querySelector('" +
        named("default value 2 › key") +
        "').focus();" +
        " document.activeElement.select()",
    );
    await type("invoice");

    // and what a property is called, which one press changes, by every value there is of it
    await press("Enter");
    await pressText(1, "fee");
    await waitFor("document.activeElement.value === 'fee'");
    await evaluate("document.activeElement.select()");
    await type("cost");
    await press("Enter");
    await waitFor("document.querySelector('[role=table]').innerText.includes('cost')");
    await evaluate(saveButton + ".click()");
    await waitFor(has("Saved variables/methods.yml"));
    const renamed = methods
      .replaceAll("fee", "cost")
      .replaceAll("paypal", "invoice")
      .replace("PayPal", "Pay later");
    assert.equal(read("variables", "methods.yml"), renamed);

    // Of a schema that is shared, those are in other files, which are saved with it
    const shared = renamed.replace(/items:\n[^]*?\n\n/, "items:\n  schema: method\n\n");
    const [, method] = /items:\n([^]*?\n)\n/.exec(renamed);
    mkdirSync(file("schemas"), { recursive: true });
    writeFileSync(file("schemas", "method.yml"), method.replace(/^ {2}/gm, ""));
    writeFileSync(file("variables", "methods.yml"), shared);
    await cdp.send("Page.navigate", { url: origin + "/schemas/method" });
    await waitFor(has("1 variable"), "It says who goes by it");
    await click(named("Edit its structure"));
    await waitFor("Boolean(document.querySelector('" + named("Rename cost") + "'))");
    await click(named("Rename cost"));
    await waitFor("document.activeElement.value === 'cost'");
    await evaluate("document.activeElement.select()");
    await type("price");
    await press("Enter");
    await waitFor(has("Save both"));
    await evaluate(saveButton + ".click()");
    await waitFor(has("Saved 2 files"));
    assert.equal(read("variables", "methods.yml"), shared.replaceAll("cost", "price"));
    assert.match(read("schemas", "method.yml"), /^ {2}price:$/m);

    // Deleting goes on from one property to the next, and at the end to what adds one
    await evaluate("document.querySelector('" + named("More for key") + "').focus()");
    for (const next of ["More for label", "More for price", "Add a property"]) {
      await press("Backspace");
      await waitFor(
        "(document.activeElement.ariaLabel || document.activeElement.innerText) === " + json(next),
        "Deleting goes on to " + next,
      );
    }
    await clickText("button", "Cancel");

    // An override that changes a part is read as what it comes to, and changed there as well
    await cdp.send("Page.navigate", { url: origin + "/variables/methods/overrides" });
    await waitFor("Boolean(document.querySelector('[aria-label^=\"Show all of\"]'))");
    await waitFor(has("Add an override"), "Its file is read, and until then nothing opens");
    await click("[aria-label^='Show all of']");
    await pressText(0, "Credit card");
    await waitFor("document.activeElement.value === 'Credit card'");
    await evaluate("document.activeElement.select()");
    await type("Kaart");
    await waitFor(save);
    await evaluate(saveButton + ".click()");
    await waitFor(has("Saved variables/methods.yml"));
    assert.match(
      read("variables", "methods.yml"),
      /mutate:\n {6}"\[key=invoice\]\.price": 0\n {6}"\[key=card\]\.label": Kaart\n/,
      "Only what differs is said",
    );

    // One override goes into another as a whole, with what the file says beside it
    const guests = "  # Until spring\n  - key: guests\n    conditions: '*'\n    mutate: {}\n";
    writeFileSync(
      file("variables", "methods.yml"),
      read("variables", "methods.yml").trimEnd() + "\n" + guests,
    );
    await cdp.send("Page.navigate", { url: origin + "/variables/methods/overrides" });
    const grip = "document.querySelector('" + named("Move guests") + "')";
    await waitFor("Boolean(" + grip + ")");
    await evaluate(grip + ".focus()");
    await press("ArrowRight");
    await waitFor(has("1 change"), "A move is one change");
    await waitFor(
      "document.activeElement.ariaLabel === 'Move guests' && " +
        "Boolean(document.activeElement.closest('[data-row] [data-row]'))",
      "It is in the one before it, and still has the keyboard",
    );
    await evaluate(saveButton + ".click()");
    await waitFor(has("Saved variables/methods.yml"));
    assert.match(
      read("variables", "methods.yml"),
      /\n {4}overrides:\n {6}# Until spring\n {6}- key: guests\n/,
      "Its comment goes along",
    );
    rmSync(file("variables"), { recursive: true });
    rmSync(file("schemas"), { recursive: true });

    // What a change means is said before it is saved, and so is who gets something else with it
    writeFileSync(file("features", "checkout.yml"), written);
    await cdp.send("Page.navigate", { url: origin + "/features/checkout/rules" });
    await waitFor("Boolean(" + rollout + ")");
    await evaluate(rollout + ".focus(); " + rollout + ".select()");
    await type("5");
    await press("Enter");
    await waitFor(has("1 warning"), "The bar says there is something to know");
    await clickText("button", "1 warning");
    await waitFor(has("goes down from 10% to 5%, so some matching users lose the feature."));
    await evaluate(
      "[...document.querySelectorAll('a')].findLast(el => el.innerText === 'Who gets this?').click()",
    );
    await waitFor(has("With what is unsaved in checkout, which changes one answer."));
    assert.match(await evaluate("document.querySelector('table').textContent"), /10%.*5%/);
    // The line leads back to what is unsaved, where it is saved or let go of
    await clickText("main p a", "checkout");
    await waitFor("location.pathname === '/features/checkout'");
    await clickText("button", "Cancel");
    await waitFor("!" + save);
    assert.equal(read("features", "checkout.yml"), written);

    // What has the keyboard or the pointer is copied as its file has it, and pasted after another
    await cdp.send("Page.navigate", { url: origin + "/features/checkout/rules" });
    const more = "document.querySelector('[data-clip] [aria-label^=\"More for rule \"]')";
    await waitFor("Boolean(" + more + ")");
    const command = "[/Mac/.test(navigator.platform) ? 'metaKey' : 'ctrlKey']: true";
    await evaluate(
      more +
        ".focus({ focusVisible: true }); " +
        more +
        ".dispatchEvent(new KeyboardEvent('keydown', { key: 'c', bubbles: true, cancelable: true, " +
        command +
        " }))",
    );
    await waitFor("window.__copied");
    const copied = await evaluate("window.__copied");
    assert.match(copied, /^- key: everyone\n {2}conditions: "\*"\n {2}percentage: 10\n$/);
    const paste = (text) =>
      evaluate(
        "(() => { const clipboardData = new DataTransfer(); clipboardData.setData('text/plain', " +
          json(text) +
          "); document.activeElement.dispatchEvent(new ClipboardEvent('paste'," +
          " { clipboardData, bubbles: true, cancelable: true })); })()",
      );
    await paste(copied.replace('"*"', "{ attribute: country, operator: equals, value: nl }"));
    await waitFor(save);
    // It has a name of its own, and is asked before the one that everyone matches
    await evaluate(saveButton + ".click()");
    await waitFor(has("Saved features/checkout.yml"));
    const pasted = read("features", "checkout.yml");
    assert.match(pasted, /key: everyone-2\n[^]*key: everyone\n/);
    // Where there is no place for it, it says where there is one
    await cdp.send("Page.navigate", { url: origin + "/features/checkout" });
    await waitFor("Boolean(document.querySelector('" + named("Edit description") + "'))");
    await paste(copied);
    await waitFor(has("A rule goes on a feature’s Rules tab"));
    writeFileSync(file("features", "checkout.yml"), written);

    // The keys of a code editor add one more of what has the keyboard, and move it, and the arrow
    // keys lead from value to value without changing any
    await cdp.send("Page.navigate", { url: origin + "/features/checkout/rules" });
    await waitFor("Boolean(" + more + ")");
    const key = (name, modifiers = "") =>
      evaluate(
        "document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: '" +
          name +
          "', bubbles: true, cancelable: true, " +
          modifiers +
          " }))",
      );
    const order =
      "[...document.querySelectorAll('textarea[aria-label^=\"Rollout of\"]')]" +
      ".map(el => el.ariaLabel.match(/of (.+),/)[1]).join()";
    await evaluate(more + ".focus({ focusVisible: true })");
    await key("ArrowDown", "altKey: true, shiftKey: true");
    await waitFor(order + " === 'everyone-2,everyone'", "One like it, where it matches any");
    await key("ArrowDown", "altKey: true");
    await waitFor(order + " === 'everyone,everyone-2'", "Which has the keyboard, and is moved");
    const percentage = "document.querySelector('textarea[aria-label^=\"Rollout of\"]')";
    const untouched = await evaluate(percentage + ".value");
    await evaluate(
      "document.querySelector('" + named("Edit conditions of everyone") + "').focus()",
    );
    await key("ArrowRight");
    assert.equal(await evaluate("document.activeElement === " + percentage), true);
    await key("ArrowDown");
    assert.equal(await evaluate(percentage + ".value"), untouched);
    assert.equal(await evaluate("document.activeElement === " + percentage), false);
    await clickText("button", "Cancel");
    await waitFor("!" + save);

    // A column that is asked for has the keyboard, and has nothing written for it until something is
    // typed there. What is true or false is the other one once it is pressed.
    const notices = [
      "description: What is said on top of the page",
      "type: array",
      "items:",
      "  type: object",
      "  properties:",
      "    title:",
      "      type: string",
      "    urgent:",
      "      type: boolean",
      "    note:",
      "      type: string",
      "",
      "defaultValue:",
      "  - title: Closed on Monday",
      "    urgent: false",
      "  - title: Free delivery",
      "    urgent: false",
      "",
    ].join("\n");
    mkdirSync(file("variables"), { recursive: true });
    writeFileSync(file("variables", "notices.yml"), notices);
    await cdp.send("Page.navigate", { url: origin + "/variables/notices" });
    await waitFor("Boolean(document.querySelector('" + named("Edit default value") + "'))");
    await pressText(0, "Closed on Monday");
    await click(named("Add another property"));
    await waitFor("document.activeElement.role === 'combobox'");
    await type("note");
    await press("Enter");
    const isIn = (start) =>
      "document.activeElement.ariaLabel.startsWith('" +
      start +
      "') && document.activeElement.ariaLabel.endsWith(' 1 › note')";
    await waitFor(isIn("default value"), "The new column has the keyboard");
    await press("Escape");
    await waitFor(isIn("Set default value") + " && !" + save, "Nothing is left of it");
    await key("U");
    await waitFor(isIn("default value"), "Typing says it after all");
    await type("Until noon");
    await waitFor(save);
    await clickText("button", "Cancel");
    await waitFor("!" + save);
    await cdp.send("Page.reload");
    await waitFor("Boolean(document.querySelector('" + named("Edit default value") + "'))");
    await pressText(0, "false");
    await waitFor(save);
    await evaluate(saveButton + ".click()");
    await waitFor(has("Saved variables/notices.yml"));
    assert.equal(read("variables", "notices.yml"), notices.replace("false", "true"));

    // An exception that says nothing yet stays open for what is typed, and what was wrong with its
    // file before is told apart, with a way to where that is
    const limits = [
      "description: Limits",
      "type: object",
      "tags: [shop]",
      "properties:",
      "  minimum:",
      "    type: integer",
      "  maximum:",
      "    type: integer",
      "defaultValue:",
      "  minimum: 1",
      "  maximum: 5",
      "overrides:",
      "  - key: nl",
      "    conditions: { attribute: country, operator: equals, value: nl }",
      "    mutate: {}",
      "",
    ].join("\n");
    mkdirSync(file("variables"), { recursive: true });
    writeFileSync(file("variables", "limits.yml"), limits);
    await cdp.send("Page.navigate", { url: origin + "/variables/limits/overrides" });
    const maximum = "document.querySelector('textarea[aria-label$=maximum]')";
    await waitFor("Boolean(" + maximum + ")");
    await evaluate(maximum + ".focus(); " + maximum + ".select()");
    await type("6");
    await waitFor(save);
    await type("0");
    await waitFor(maximum + "?.value === '60'", "Typing goes on after the first character");
    await waitFor(has("1 problem"));
    await evaluate(saveButton + ".click()");
    await waitFor(has("It was there before you changed anything"));
    assert.equal(read("variables", "limits.yml"), limits);
    await clickText("button", "tags › shop");
    await waitFor("location.pathname === '/variables/limits'");
    await waitFor("document.activeElement.ariaLabel === 'Edit tags'", "It leads to what is wrong");
    await clickText("button", "Cancel");
    await waitFor("!" + save);

    // An assertion is changed where it is read: one of its own values is what several take turns for
    const tests = [
      "feature: checkout",
      "",
      "assertions:",
      "  - at: 5",
      "    context:",
      "      country: nl",
      "    expectedToBeEnabled: true",
      "",
      "  - at: 50",
      "    context:",
      "      country: de",
      "    expectedToBeEnabled: false",
      "",
    ].join("\n");
    writeFileSync(file("variables", "limits.yml"), limits.replace("tags: [shop]\n", ""));
    mkdirSync(file("tests", "scenarios"), { recursive: true });
    writeFileSync(file("tests", "checkout.spec.yml"), tests);
    writeFileSync(
      file("tests", "scenarios", "paying.spec.yml"),
      "context: {}\nchecks:\n  - feature: checkout\n    enabled: false\n",
    );
    await cdp.send("Page.navigate", { url: origin + "/features/checkout/tests" });
    const plus = named("Set or expect something else");
    await waitFor("Boolean(document.querySelector('" + plus + "'))");
    await click(plus);
    for (const typed of ["matrix", "country"]) {
      await waitFor("document.activeElement.role === 'combobox'");
      await type(typed);
      await press("Enter");
    }
    await waitFor(has("1.1"));
    await waitFor("document.activeElement.role === 'combobox'", "It asks for another value");
    await type("de");
    await press("Enter");
    await waitFor(has("2 assertions, 3 cases"));
    assert.equal(await evaluate(has("1 change")), true, "What it fills in goes with it");
    await evaluate(saveButton + ".click()");
    await waitFor(has("Saved tests/checkout.spec.yml"));
    assert.match(
      read("tests", "checkout.spec.yml"),
      /- matrix:\n {6}country:\n {8}- nl\n {8}- de\n[^]*country: \$\{\{ country \}\}\n/,
    );

    // Tests that would fail are told once each, and what they would get can be what they expect
    // from now on, all of it in one step
    const buckets = tests.replace("at: 5\n", "at: 40\n").replace("Enabled: true", "Enabled: false");
    writeFileSync(file("tests", "checkout.spec.yml"), buckets);
    await cdp.send("Page.navigate", { url: origin + "/features/checkout/rules" });
    await waitFor("Boolean(" + percentage + ")");
    await evaluate(percentage + ".focus(); " + percentage + ".select()");
    await type("60");
    await waitFor(has("2 tests would fail"));
    await click(".save-bar [aria-expanded]");
    await waitFor(has("Assertion 1, at 40%"));
    await clickText("button", "Expect both instead");
    await waitFor(has("3 changes") + " && !" + has("would fail"));
    await key("z", command);
    await waitFor(has("1 change") + " && " + has("2 tests would fail"), "It is undone as one");
    // Saved as they are, it says so and leads there
    await evaluate(saveButton + ".click()");
    await waitFor(has("2 tests fail"));
    assert.equal(read("tests", "checkout.spec.yml"), buckets);
    writeFileSync(file("features", "checkout.yml"), written);
    writeFileSync(file("tests", "checkout.spec.yml"), tests);

    // One that is pasted before another is the one that is new, and the others are as they were
    await cdp.send("Page.navigate", { url: origin + "/features/checkout/tests" });
    const leading = "document.querySelector('" + named("Move assertion 1") + "')";
    await waitFor("Boolean(" + leading + ")");
    await evaluate(leading + ".focus({ focusVisible: true })");
    await paste("- at: 7\n  context: {}\n  expectedToBeEnabled: true\n");
    await waitFor(has("3 assertions"));
    assert.equal(
      await evaluate(
        "[...document.querySelectorAll('main article')].map(el =>" +
          " Boolean(el.closest('[data-row]').querySelector('[data-mark]'))).join()",
      ),
      // The last is that of the scenario
      "false,true,false,false",
    );
    await clickText("button", "Cancel");
    await waitFor("!" + save);

    // A check reads as a sentence, and is written as one from the keyboard alone
    await cdp.send("Page.navigate", { url: origin + "/tests/scenarios.paying" });
    await waitFor(
      "Boolean([...document.querySelectorAll('button')].find(el => el.innerText === 'Add a check'))",
    );
    await clickText("button", "Add a check");
    await waitFor("document.activeElement.role === 'combobox'");
    await type("limits");
    await press("Enter");
    const labelled = "document.activeElement.getAttribute('aria-label')";
    await waitFor(labelled + " === 'Say more of it'", "An object is asked for a part of it");
    await press("Enter");
    await waitFor("document.activeElement.role === 'combobox'");
    await type("maximum");
    await press("Enter");
    await waitFor(labelled + " === 'value' && document.activeElement.value === '5'", "By default");
    await type("4");
    await evaluate(saveButton + ".click()");
    await waitFor(has("Saved tests/scenarios/paying.spec.yml"));
    assert.match(
      read("tests", "scenarios", "paying.spec.yml"),
      /- variable: limits\n {4}path: maximum\n {4}operator: equals\n {4}value: 4\n/,
    );
    rmSync(file("tests"), { recursive: true });

    // The feature's weights are there to be changed in a rule, which has its own from then on
    writeFileSync(
      file("features", "checkout.yml"),
      written + "\nvariations:\n  - value: a\n    weight: 50\n  - value: b\n    weight: 50\n",
    );
    await cdp.send("Page.navigate", { url: origin + "/features/checkout/rules" });
    const weight = "document.querySelector('" + named("Weight of a") + "')";
    await waitFor("Boolean(" + weight + ")");
    await evaluate(weight + ".focus(); " + weight + ".select()");
    await type("70");
    await waitFor(has("Weights of its own"));
    await evaluate(weight + ".select()");
    await type("50");
    await waitFor("!" + save, "The same as the feature’s is no weights of its own");

    // A query that was typed can be kept, and is then typed over like anything else
    await cdp.send("Page.navigate", { url: origin + "/query" });
    await waitFor(
      "Boolean([...document.querySelectorAll('button')].find(el => el.innerText === 'Save query'))",
    );
    // Also before its file is read, which can take a while
    await evaluate(
      "(() => { const load = window.fetch; window.fetch = (...given) =>" +
        " new Promise(resolve => setTimeout(resolve, 300)).then(() => load(...given)); })()",
    );
    await clickText("button", "Save query");
    await waitFor("Boolean(document.activeElement.closest('[role=dialog]'))");
    await type("everything");
    await press("Enter");
    await type("All there is");
    await press("Enter");
    await waitFor("location.hash === '#key=everything'", "It opens by its key");
    // The button is gone, and one more Enter would follow whichever link was before the dialog
    await waitFor("document.activeElement.id === 'main-content'", "The page has the keyboard");
    const saved = read("queries", "everything.yml");
    assert.match(saved, /query: \|\n {2}FROM features/);
    const editor = "document.querySelector('[aria-label=\"FQL query\"]')";
    await waitFor("Boolean(" + editor + ")");
    await evaluate(editor + ".focus(); " + editor + ".setSelectionRange(1e4, 1e4)");
    await type(" LIMIT 1");
    await waitFor(save, "What is typed early is kept");
    assert.match(await evaluate(editor + ".value"), / LIMIT 1$/);
    assert.equal(await evaluate("location.hash"), "#key=everything");
    await evaluate(saveButton + ".click()");
    await waitFor(has("Saved queries/everything.yml"));
    assert.equal(read("queries", "everything.yml"), saved.trimEnd() + " LIMIT 1\n");

    // Once the project is in a repository, what is saved can be committed as well
    const git = (...args) => {
      const { status, stdout, stderr } = spawnSync("git", ["-C", directory, ...args]);
      assert.equal(status, 0, String(stderr));
      return String(stdout).trim();
    };
    const uncommitted = "header a[href='/changes']";
    assert.equal(await evaluate("document.querySelector(" + json(uncommitted) + ")"), null);
    git("init", "--quiet", "--initial-branch=main");
    git("config", "user.name", "Frodo");
    git("config", "user.email", "frodo@example.com");
    git("config", "commit.gpgsign", "false");
    git("config", "core.hooksPath", ".git/hooks");
    writeFileSync(file(".git", "info", "exclude"), "catalog\n");
    writeFileSync(file("features", "checkout.yml"), written);
    git("add", "--all");
    git("commit", "--quiet", "--message=Start");
    const remote = join(temporary, "editorial-remote.git");
    git("init", "--quiet", "--bare", "--initial-branch=main", remote);
    git("remote", "add", "origin", remote);
    git("push", "--quiet", "origin", "main");
    writeFileSync(
      file("features", "checkout.yml"),
      written.replace("percentage: 10", "percentage: 20"),
    );
    writeFileSync(file("attributes", "city.yml"), "type: string\ndescription: Where in it\n");
    await cdp.send("Page.navigate", { url: origin + "/features/checkout" });
    await waitFor(has("2 uncommitted"));
    await click(uncommitted);
    await waitFor("location.pathname === '/changes' && " + has("1 edited, 1 added"));
    await waitFor(has("percentage: 20"));
    const message = "document.querySelector('" + named("Message") + "')";
    assert.equal(
      await evaluate(message + ".value"),
      "Add attribute city and update feature checkout",
    );
    await click(named("Commit city"));
    await waitFor(has("1 of 2 chosen"));
    assert.equal(await evaluate(message + ".value"), "Roll out checkout to 20%");

    // Named with its keys as well
    const commit = async (label) => {
      const button =
        "[...document.querySelectorAll('button')].find(el => el.innerText.startsWith(" +
        json(label) +
        "))";
      await waitFor("Boolean(" + button + ")", label);
      await evaluate(button + ".click()");
    };
    const hook = file(".git", "hooks", "pre-commit");
    mkdirSync(file(".git", "hooks"), { recursive: true });
    writeFileSync(hook, "#!/bin/sh\necho 'It has to name a ticket' >&2\nexit 1\n", { mode: 0o755 });
    await commit("Commit 1 file");
    await waitFor(has("It has to name a ticket"), "It says why it is refused");
    assert.equal(git("rev-list", "--count", "HEAD"), "1");
    rmSync(hook);

    // On a branch of its own, called as the commit is unless something else is typed
    const branch = () => git("branch", "--show-current");
    const branches = "[data-commits] button[aria-haspopup]";
    await click(branches);
    await waitFor(has("New branch"));
    await press("Enter");
    await waitFor(has("Switched to the new branch roll-out-checkout-to-20"));
    assert.equal(branch(), "roll-out-checkout-to-20");
    await commit("Undo");
    await waitFor("document.querySelector(" + json(branches) + ").innerText.includes('main')");
    assert.equal(git("branch", "--format=%(refname:short)"), "main");
    await click(branches);
    await waitFor(has("New branch"));
    await type("frodo/reach more");
    await press("Enter");
    await waitFor(has("Switched to the new branch frodo/reach-more"));
    assert.equal(branch(), "frodo/reach-more");

    // What is suggested is typed over, and Enter goes on to say why
    await evaluate(message + ".focus()");
    await type("ABC-1: Reach more of them");
    await press("Enter");
    await waitFor("document.activeElement.ariaLabel === 'Description'");
    await type("It went well");
    // What comes while it is written is not in it by itself
    writeFileSync(file("attributes", "region.yml"), "type: string\ndescription: Part of it\n");
    await waitFor(has("1 of 3 chosen") + " && " + has("changed since you started"));
    rmSync(file("attributes", "region.yml"));
    await waitFor(has("1 of 2 chosen"));
    await commit("Commit 1 file");
    await waitFor(has("Committed 1 file as ") + " && " + has("1 uncommitted"));
    assert.equal(git("log", "-1", "--pretty=%B"), "ABC-1: Reach more of them\n\nIt went well");
    assert.equal(git("status", "--porcelain"), "?? attributes/city.yml");
    await clickText("button", "Undo");
    await waitFor(has("2 uncommitted"));
    assert.equal(await evaluate(message + ".value"), "ABC-1: Reach more of them");
    assert.equal(git("rev-list", "--count", "HEAD"), "1");
    await click(named("Commit city"));
    await commit("Commit 2 files");
    await waitFor(has("Everything is committed"));
    assert.equal(git("status", "--porcelain"), "");

    // As long as it is only here it is taken back later as well, with what it said
    await cdp.send("Page.navigate", { url: origin + "/changes" });
    await click(named("Take back “ABC-1: Reach more of them”"));
    await waitFor(has("Took back “ABC-1: Reach more of them”") + " && " + has("2 uncommitted"));
    assert.equal(git("rev-list", "--count", "HEAD"), "1");
    assert.equal(await evaluate(message + ".value"), "ABC-1: Reach more of them");
    await commit("Commit 2 files");
    await waitFor(has("Everything is committed"));
    assert.equal(git("log", "-1", "--pretty=%B"), "ABC-1: Reach more of them\n\nIt went well");
    assert.equal(git("status", "--porcelain"), "");

    // Only then it goes anywhere else, and to a branch of the same name
    const there = (name) => git("--git-dir", remote, "rev-parse", name);
    assert.equal(there("main"), git("rev-parse", "main"));
    await commit("Push 1");
    await waitFor(has("Pushed 1 commit to origin"));
    assert.equal(there("frodo/reach-more"), git("rev-parse", "HEAD"));
    assert.equal(there("main"), git("rev-parse", "HEAD~1"));
    const topBranches = "header button[aria-haspopup=dialog]";
    const readBranch = "document.querySelector(" + json(topBranches) + ").innerText";
    await waitFor(
      "/^Branch\\s+frodo\\/reach-more$/.test(" + readBranch + ".trim())",
      "It is all there",
    );
    assert.equal(await evaluate("document.querySelector(" + json(uncommitted) + ")"), null);

    // Back to where it began, with the files as they were there
    const lists = (name) =>
      "[...document.querySelectorAll('[role=dialog] [role=option]')].some(el => el.innerText.startsWith(" +
      json(name) +
      "))";
    await click("main button[aria-haspopup]");
    await waitFor(lists("main"));
    await type("main");
    await press("Enter");
    await waitFor(has("Switched to main"));
    await until(async () => read("features", "checkout.yml") === written, "Files of main");

    // Once the other one is merged there, this is behind it, which any page has a way to end
    git("--git-dir", remote, "update-ref", "refs/heads/main", "frodo/reach-more");
    git("--git-dir", remote, "branch", "samwise/look-again", "main~1");
    await cdp.send("Page.navigate", { url: origin + "/features/checkout" });
    await waitFor("Boolean(document.querySelector(" + json(topBranches) + "))");
    await click(topBranches);
    await waitFor(has("Up to date with origin"));
    assert.equal(await evaluate(has("samwise/look-again")), false);
    await click("[role=dialog] " + named("Sync"));
    await waitFor(has("Pulled 1 commit from origin"));
    assert.equal(git("rev-parse", "HEAD"), there("main"));
    // What else there is by now is there to go on with, and it says where that comes from
    await waitFor(has("samwise/look-again") + " && " + has("Frodo on origin"));
    await type("samwise");
    await press("Enter");
    await waitFor("location.pathname === '/features/checkout' && " + has("Switched to samwise"));
    assert.equal(branch(), "samwise/look-again");
    await waitFor("!document.querySelector('[role=dialog]')");
    await click(topBranches);
    await waitFor(has("1 new commit on main"));
    // A new one is made from the main one, unless it is to go on from here
    await type("next");
    await waitFor(has("from main") + " && " + has("from samwise/look-again"));
    await press("Enter");
    await waitFor(has("Switched to the new branch next"));
    assert.equal(git("rev-parse", "HEAD"), there("main"));
    await commit("Undo");
    await waitFor(readBranch + ".includes('samwise/look-again')");
    assert.equal(git("branch", "--list", "next"), "");
    await click(topBranches);
    await click("[role=dialog] " + named("Update"));
    await waitFor(has("Pulled 1 commit from main"));
    assert.equal(git("rev-parse", "HEAD"), there("main"));

    // Once it is merged and nobody has it any more, there is only the main one to go on from, which
    // is brought up to what was merged there
    git("branch", "--quiet", "--force", "main", "main~1");
    git("--git-dir", remote, "branch", "--quiet", "--delete", "--force", "samwise/look-again");
    await click("[role=dialog] " + named("Sync"));
    await waitFor(has("Gone from origin") + " && " + has("All of it is on main"));
    await clickText("button", "Switch to main");
    await waitFor(has("Switched to main, and pulled 1 commit from origin"));
    assert.equal(git("rev-parse", "main"), there("main"));
    await waitFor("!document.querySelector('[role=dialog]')");

    // What keeps it from being done is told right there, on whichever page
    writeFileSync(file("features", "checkout.yml"), written);
    git("--git-dir", remote, "branch", "--quiet", "--force", "samwise/look-again", "main");
    git("branch", "other", "main~1");
    writeFileSync(file("features", "checkout.yml"), written.replace("10", "15"));
    await waitFor(has("1 uncommitted"));
    await click(topBranches);
    await waitFor(lists("other"));
    await type("other");
    await press("Enter");
    await waitFor(has("Still on main, as features/checkout.yml is different on other"));
    await press("Escape");
    await waitFor("!document.querySelector('[role=dialog]')");
    git("checkout", "--quiet", "--", "features");
    git("branch", "--quiet", "--delete", "--force", "other");

    // It can be had as it was before that, which is a change like any other
    const committed = read("features", "checkout.yml");
    await cdp.send("Page.navigate", { url: origin + "/features/checkout/history" });
    await commit("Go back to this");
    await waitFor(save + " && " + has("percentage: 10"), "It shows what would change");
    assert.equal(read("features", "checkout.yml"), committed);
    await evaluate(saveButton + ".click()");
    await until(async () => read("features", "checkout.yml") === written, "As it was at first");
    // From there it is one press to where it is committed
    await clickText("a", "Commit");
    await waitFor("location.pathname === '/changes' && " + has("percentage: 10"));
    writeFileSync(file("features", "checkout.yml"), committed);

    // What nobody wants to commit is put back, unless they do after all
    const edited = committed.replace("percentage: 20", "percentage: 30");
    writeFileSync(file("features", "checkout.yml"), edited);
    await waitFor(has("1 uncommitted") + " && " + has("percentage: 30"));
    await click(named("Discard what changed in checkout"));
    await waitFor(has("Discarded what changed in checkout"));
    assert.equal(read("features", "checkout.yml"), committed);
    await commit("Undo");
    await waitFor(has("1 uncommitted"));
    assert.equal(read("features", "checkout.yml"), edited);
    assert.deepEqual(await evaluate("window.__errors"), []);

    // Whoever stops the server ends a hook that waits as well, and with it what Git holds on to
    writeFileSync(hook, "#!/bin/sh\nsleep 60\n", { mode: 0o755 });
    await commit("Commit 1 file");
    const left = () =>
      readdirSync(file(".git")).filter((name) => /index|lock/.test(name) && name !== "index");
    await until(async () => left().length > 0, "Git is at work");
    await until(async () => await evaluate(has("Committing")), "It says so");
    const closed = once(running, "exit");
    running.kill("SIGINT");
    await closed;
    assert.deepEqual(left(), []);
  } catch (error) {
    throw new Error(error.message + "\n" + output, { cause: error });
  } finally {
    await cdp.send("Emulation.clearDeviceMetricsOverride");
    await cdp.send("Page.navigate", { url: "about:blank" });
    // Ended by a signal it has no code
    if (running.exitCode === null && running.signalCode === null) {
      const closed = once(running, "exit");
      running.kill("SIGINT");
      await closed;
    }
  }

  // Exported into the same directory, it has nothing left to edit with
  const exported = spawnSync(process.execPath, [cli, "catalog", "export"], { cwd: directory });
  assert.equal(exported.status, 0, String(exported.stderr));
  assert.equal(existsSync(file("catalog", "editorial")), false);
  assert.doesNotMatch(read("catalog", "index.html"), /editorial/);
  // Nor does any of its code know where a change or a commit would be sent
  const sends = /[`'"](instructions|repository)[`'"]\s*,/;
  const readCode = (...names) =>
    readdirSync(join(...names))
      .filter((name) => name.endsWith(".js"))
      .map((name) => readFileSync(join(...names, name), "utf8"))
      .join("\n");
  assert.doesNotMatch(readCode(directory, "catalog", "assets"), sends);
  // It is the editor's own that does, or the line above would find nothing whatever there was
  assert.match(readCode(import.meta.dirname, "../packages/catalog/dist/editorial"), sends);
  await runReadOnly({ directory, cli, port });
  console.log(
    "PASS editing, ordering, saving, conflicts, undo, committing, branches, syncing and a Catalog of the same project that is only for reading",
  );
}

/** The Catalog of a project that was just edited, which has the same pages and nothing to do there */
async function runReadOnly({ directory, cli, port }) {
  const origin = "http://127.0.0.1:" + port;
  const running = spawn(process.execPath, [cli, "catalog", "--port=" + port], {
    cwd: directory,
    stdio: "ignore",
  });
  const has = (text) => "document.body.innerText.includes(" + json(text) + ")";
  // Whatever can be pressed, chosen or typed in, by what it is called
  const listControls = () =>
    evaluate(
      "[...document.querySelectorAll('button, a, input, textarea, select, [role=checkbox], [role=option], [contenteditable]')]" +
        ".map(el => [el.innerText, el.ariaLabel, el.placeholder, el.dataset.tip].filter(Boolean).join(' '))",
    );
  // What does something is called by that, and a key or a link may have any of these words in it
  const edits =
    /^(\d+ )?(save|commit|uncommitted|push|pull|sync|branch|switch|update|discard|undo|redo|rename|delete|add|new|create|edit|duplicate|copy to|move|cut|paste|remove|propose)\b/i;
  try {
    const answers = () =>
      fetch(origin + "/data/manifest.json").then(
        ({ ok }) => ok,
        () => false,
      );
    await until(answers, "The Catalog starts");
    // As wide as it takes for the navigation to be there as well
    const size = { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false };
    await cdp.send("Emulation.setDeviceMetricsOverride", size);
    for (const address of ["/instructions", "/repository", "/editorial/index.js"]) {
      assert.equal((await fetch(origin + address)).status, 404, address);
      assert.equal((await fetch(origin + address, { method: "POST" })).status, 405, address);
    }
    for (const [address, text] of [
      ["/", "Rollouts"],
      ["/features", "checkout"],
      ["/features/checkout", "The way to pay"],
      ["/features/checkout/rules", "everyone"],
      ["/features/checkout/history", "History"],
      ["/attributes/country", "Where they are"],
      ["/targets/web", "For the web"],
      ["/query", "Query"],
    ]) {
      await cdp.send("Page.navigate", { url: origin + address });
      await waitFor("location.pathname === " + json(address) + " && " + has(text), address);
      const editing = (await listControls()).filter((control) => edits.test(control));
      assert.deepEqual(editing, [], "Nothing to edit with on " + address);
    }
    // Pages that only editing has lead away
    await cdp.send("Page.navigate", { url: origin + "/changes" });
    await waitFor("location.pathname === '/'", "There is nothing to commit");
    await evaluate(
      "document.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', metaKey: true, ctrlKey: true, bubbles: true }))",
    );
    const palette = "document.querySelector('[role=dialog] input, dialog input')";
    await waitFor("Boolean(" + palette + ")", "The palette opens");
    for (const words of ["switch", "sync", "commit", "new"]) {
      await evaluate(palette + ".select()");
      await cdp.send("Input.insertText", { text: words });
      await delay(100);
      const editing = (await listControls()).filter((control) => edits.test(control));
      assert.deepEqual(editing, [], "No command for " + words);
    }
  } finally {
    await cdp.send("Emulation.clearDeviceMetricsOverride");
    await cdp.send("Page.navigate", { url: "about:blank" });
    const closed = once(running, "exit");
    running.kill("SIGINT");
    await closed;
  }
}

async function main() {
  try {
    const browser = [
      process.env.FEATUREVISOR_BROWSER_BIN,
      process.env.CHROME_BIN,
      "/usr/bin/google-chrome",
      "/usr/bin/google-chrome-stable",
      "/usr/bin/chromium",
      "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    ]
      .filter(Boolean)
      .find((candidate) => spawnSync(candidate, ["--version"], { stdio: "ignore" }).status === 0);
    assert.ok(browser, "No Chrome or Chromium found. Set FEATUREVISOR_BROWSER_BIN.");
    const profile = join(temporary, "browser-profile");
    chrome = spawn(
      browser,
      [
        "--headless=new",
        "--user-data-dir=" + profile,
        "--remote-debugging-port=0",
        "--remote-debugging-address=127.0.0.1",
        "--no-sandbox",
        "--disable-gpu",
        "--disable-background-networking",
        "--disable-extensions",
        "--no-first-run",
        "--no-default-browser-check",
        "about:blank",
      ],
      { stdio: ["ignore", "ignore", "pipe"] },
    );
    chrome.stderr.on("data", (chunk) => {
      browserLog = (browserLog + chunk).slice(-16000);
    });
    const portFile = join(profile, "DevToolsActivePort");
    await until(() => {
      if (chrome.exitCode !== null || chrome.signalCode !== null)
        throw new Error("Chrome exited: " + browserLog);
      return existsSync(portFile);
    }, "Chrome debug endpoint");
    const port = readFileSync(portFile, "utf8").split("\n")[0];
    const tabs = await (await fetch("http://127.0.0.1:" + port + "/json/list")).json();
    cdp = await connect(tabs.find((tab) => tab.type === "page").webSocketDebuggerUrl);
    await cdp.send("Page.enable");
    await cdp.send("Runtime.enable");
    await cdp.send("Network.enable");
    cdp.listen(({ method, params }) => {
      if (method !== "Network.requestWillBeSent") return;
      const { protocol, hostname } = new URL(params.request.url);
      if (/^(?:http|ws)/.test(protocol) && !["127.0.0.1", "localhost"].includes(hostname))
        outside.add(params.request.url);
    });
    await cdp.send("Emulation.setFocusEmulationEnabled", { enabled: true });
    // Capture the browser API boundary without touching the user's operating system clipboard.
    await cdp.send("Page.addScriptToEvaluateOnNewDocument", {
      source:
        "Object.defineProperty(navigator, 'clipboard', { value: { writeText: async value => { window.__copied = value; } } });" +
        "window.__errors = []; addEventListener('error', ({ message }) => window.__errors.push(message));",
    });
    let count = 0;
    for (const base of ["/", "/internal/catalog/"]) {
      for (const hash of [false, true]) {
        for (const shape of [
          { sets: false, environments: false },
          { sets: true, environments: false },
          { sets: true, environments: true },
        ]) {
          await runCase({ base, hash, ...shape }, ++count);
        }
      }
    }
    await runInheritance(false);
    await runInheritance(true);
    await runEnvironmentSets();
    await runMetadata(false);
    await runMetadata(true);
    await runRollout();
    await runLiveReload(false);
    await runLiveReload(true);
    await runStart();
    await runInteractions();
    await runPointer();
    await runQueryEditor();
    await runEditorial();
    assert.deepEqual([...outside], [], "Every request stays with the Catalog");
    console.log(
      "Catalog isolated Chrome suite passed: " +
        count +
        " deployment/project combinations, live reload in both routers, keyboard interactions, the Query editor and editing.",
    );
  } catch (error) {
    console.error(error);
    process.exitCode = 1;
  } finally {
    cdp?.close();
    if (chrome && chrome.exitCode === null && chrome.signalCode === null) {
      const exited = once(chrome, "exit");
      chrome.kill("SIGTERM");
      const timeout = setTimeout(() => chrome.kill("SIGKILL"), 5000);
      await exited;
      clearTimeout(timeout);
      // An updater that Chrome may have started goes on without it, and would hold this open
      chrome.stderr.destroy();
    }
    await server?.close();
    rmSync(temporary, { recursive: true, force: true });
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
