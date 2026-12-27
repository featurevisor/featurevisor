/* global process */

import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const rootDirectory = dirname(dirname(fileURLToPath(import.meta.url)));
const temporaryDirectory = mkdtempSync(join(tmpdir(), "featurevisor-packages-"));
const packageDirectories = [
  "types",
  "expressions",
  "sdk",
  "schemas",
  "schemas-react",
  "signals",
  "react",
  "vue",
  "catalog",
  "parsers",
  "core",
  "cli",
  "openfeature-provider-core",
  "openfeature-provider-node",
  "openfeature-provider-web",
];

function run(command, args, options = {}) {
  const result = spawnSync(command, args, {
    cwd: rootDirectory,
    encoding: "utf8",
    stdio: options.capture ? "pipe" : "inherit",
    env: {
      ...process.env,
      npm_config_cache: join(temporaryDirectory, "npm-cache"),
    },
    ...options,
  });

  if (result.status !== 0) {
    throw new Error(
      `${command} ${args.join(" ")} failed${result.stderr ? `\n${result.stderr}` : ""}`,
    );
  }

  return result.stdout || "";
}

try {
  const tarballs = [];

  for (const directory of packageDirectories) {
    const packageDirectory = join(rootDirectory, "packages", directory);
    const output = run("npm", ["pack", "--json", "--pack-destination", temporaryDirectory], {
      cwd: packageDirectory,
      capture: true,
    });
    const [{ filename }] = JSON.parse(output);
    const tarball = join(temporaryDirectory, filename);
    tarballs.push(tarball);

    const entries = run("tar", ["-tf", tarball], { capture: true }).trim().split("\n");
    const forbidden = entries.filter(
      (entry) =>
        /\.spec\.[cm]?[jt]sx?(?:\.map)?$/.test(entry) ||
        /\/(?:jest\.config\.[cm]?js|tsconfig(?:\.[^/]+)?\.json)$/.test(entry) ||
        entry.includes("instance.test-fixtures") ||
        (["core", "parsers", "catalog"].includes(directory) && entry.startsWith("package/src/")),
    );
    if (forbidden.length > 0) {
      throw new Error(
        `@featurevisor/${directory} contains non-runtime files:\n${forbidden.join("\n")}`,
      );
    }
  }

  const consumerDirectory = join(temporaryDirectory, "consumer");
  mkdirSync(consumerDirectory);
  // Every Featurevisor package resolves to its own tarball, through a peer range
  // too, so a range naming the version being released installs before it is
  // published.
  const dependencies = Object.fromEntries(
    tarballs.map((tarball) => [
      JSON.parse(run("tar", ["-xOf", tarball, "package/package.json"], { capture: true })).name,
      `file:${tarball}`,
    ]),
  );
  const overrides = Object.fromEntries(Object.keys(dependencies).map((name) => [name, "$" + name]));
  writeFileSync(
    join(consumerDirectory, "package.json"),
    JSON.stringify({ private: true, type: "module", dependencies, overrides }, null, 2),
  );

  run("npm", ["install", "--ignore-scripts", "--no-audit", "--no-fund", "--package-lock=false"], {
    cwd: consumerDirectory,
  });

  writeFileSync(
    join(consumerDirectory, "consumer.cjs"),
    `
const sdk = require("@featurevisor/sdk");
const react = require("@featurevisor/react");
const vue = require("@featurevisor/vue");
const core = require("@featurevisor/core");
const nodeProvider = require("@featurevisor/openfeature-provider-node");
const schemas = require("@featurevisor/schemas");
const schemasReact = require("@featurevisor/schemas-react");

for (const [name, value] of Object.entries({
  createFeaturevisor: sdk.createFeaturevisor,
  createSchemas: schemas.createSchemas,
  useSchema: schemasReact.useSchema,
  FeaturevisorProvider: react.FeaturevisorProvider,
  setupApp: vue.setupApp,
  buildDatafile: core.buildDatafile,
  FeaturevisorOpenFeatureProvider: nodeProvider.FeaturevisorOpenFeatureProvider,
})) {
  if (typeof value !== "function") throw new Error(name + " is not callable");
}
`,
  );
  run(process.execPath, ["consumer.cjs"], { cwd: consumerDirectory });

  writeFileSync(
    join(consumerDirectory, "consumer.mjs"),
    `
import { createFeaturevisor } from "@featurevisor/sdk";
import { FeaturevisorProvider, useVariable as useReactVariable } from "@featurevisor/react";
import { setupApp, useVariable as useVueVariable } from "@featurevisor/vue";
import { FeaturevisorOpenFeatureProvider } from "@featurevisor/openfeature-provider-web";
import { createSchemas } from "@featurevisor/schemas";
import { useSchema } from "@featurevisor/schemas-react";

for (const [name, value] of Object.entries({
  createFeaturevisor,
  createSchemas,
  useSchema,
  FeaturevisorProvider,
  useReactVariable,
  setupApp,
  useVueVariable,
  FeaturevisorOpenFeatureProvider,
})) {
  if (typeof value !== "function") throw new Error(name + " is not callable");
}
`,
  );
  run(process.execPath, ["consumer.mjs"], { cwd: consumerDirectory });

  writeFileSync(
    join(consumerDirectory, "consumer.ts"),
    `
import {
  createFeaturevisor,
  type Featurevisor,
  type FeaturevisorOptions,
  type EvaluatedFeatures,
  type EvaluatedVariables,
  type ObjectValue,
  type VariableValue,
  type VariationValue,
} from "@featurevisor/sdk";
import {
  FeaturevisorProvider,
  FeaturevisorScope as ReactFeaturevisorScope,
  type FeaturevisorScopeProps,
  useFeaturevisor,
  useEveryFlag as useReactEveryFlag,
  useFlags as useReactFlags,
  useRevision as useReactRevision,
  useSomeFlag as useReactSomeFlag,
  useVariable as useReactVariable,
  useVariation as useReactVariation,
} from "@featurevisor/react";
import {
  FeaturevisorScope as VueFeaturevisorScope,
  provideFeaturevisorScope,
  setupApp,
  useEveryFlag as useVueEveryFlag,
  useFlags as useVueFlags,
  useRevision as useVueRevision,
  useSomeFlag as useVueSomeFlag,
  useVariable as useVueVariable,
  useVariation as useVueVariation,
} from "@featurevisor/vue";
import { FeaturevisorOpenFeatureProvider } from "@featurevisor/openfeature-provider-web";
import { createSchemas, type SchemaResult } from "@featurevisor/schemas";
import type { Ref } from "vue";

type IsAny<T> = 0 extends 1 & T ? true : false;
type IsExact<TActual, TExpected> = IsAny<TActual> extends true
  ? IsAny<TExpected>
  : IsAny<TExpected> extends true
    ? false
    : [TActual] extends [TExpected]
      ? [TExpected] extends [TActual]
        ? true
        : false
      : false;
type Assert<T extends true> = T;

interface CheckoutConfig {
  title: string;
  maxItems: number;
}

const options: FeaturevisorOptions = {};
const featurevisor: Featurevisor = createFeaturevisor(options);
const variation = featurevisor.getVariation("checkout");
const typedVariation = featurevisor.getVariation<"control" | "treatment">("checkout");
const variable = featurevisor.getVariable("checkout", "config");
const typedVariable = featurevisor.getVariable<CheckoutConfig>("checkout", "config");
const globalVariable = featurevisor.getVariable("supportEmail");
const typedGlobalVariable = featurevisor.getVariable<string>("supportEmail", { country: "nl" });
const arrayVariable = featurevisor.getVariableArray("checkout", "items");
const typedArrayVariable = featurevisor.getVariableArray<number>("checkout", "items");
const objectVariable = featurevisor.getVariableObject("checkout", "config");
const typedObjectVariable = featurevisor.getVariableObject<CheckoutConfig>("checkout", "config");
const jsonVariable = featurevisor.getVariableJSON("checkout", "config");
const typedJsonVariable = featurevisor.getVariableJSON<CheckoutConfig>("checkout", "config");
const globalVariableKeys = featurevisor.getVariableKeys();
const featureVariableKeys = featurevisor.getVariableKeys("checkout");
const featureEvaluations = featurevisor.getFeatureEvaluations({}, ["checkout"]);
const variableEvaluations = featurevisor.getVariableEvaluations({}, ["supportEmail"]);

type _Variation = Assert<IsExact<typeof variation, VariationValue | null>>;
type _TypedVariation = Assert<
  IsExact<typeof typedVariation, "control" | "treatment" | null>
>;
type _Variable = Assert<IsExact<typeof variable, VariableValue | null>>;
type _TypedVariable = Assert<IsExact<typeof typedVariable, CheckoutConfig | null>>;
type _GlobalVariable = Assert<IsExact<typeof globalVariable, VariableValue | null>>;
type _TypedGlobalVariable = Assert<IsExact<typeof typedGlobalVariable, string | null>>;
type _ArrayVariable = Assert<IsExact<typeof arrayVariable, unknown[] | null>>;
type _TypedArrayVariable = Assert<IsExact<typeof typedArrayVariable, number[] | null>>;
type _ObjectVariable = Assert<IsExact<typeof objectVariable, ObjectValue | null>>;
type _TypedObjectVariable = Assert<
  IsExact<typeof typedObjectVariable, CheckoutConfig | null>
>;
type _JsonVariable = Assert<IsExact<typeof jsonVariable, VariableValue | null>>;
type _TypedJsonVariable = Assert<IsExact<typeof typedJsonVariable, CheckoutConfig | null>>;
type _GlobalVariableKeys = Assert<IsExact<typeof globalVariableKeys, string[]>>;
type _FeatureVariableKeys = Assert<IsExact<typeof featureVariableKeys, string[]>>;
type _FeatureEvaluations = Assert<IsExact<typeof featureEvaluations, EvaluatedFeatures>>;
type _VariableEvaluations = Assert<IsExact<typeof variableEvaluations, EvaluatedVariables>>;

const child = featurevisor.spawn();
const childBroadVariation = child.getVariation("checkout");
const childVariation = child.getVariation<"control" | "treatment">("checkout");
const childBroadVariable = child.getVariable("checkout", "config");
const childVariable = child.getVariable<CheckoutConfig>("checkout", "config");
const childGlobalVariable = child.getVariable<string>("supportEmail");
const childFeatureEvaluations = child.getFeatureEvaluations({}, ["checkout"]);
const childVariableEvaluations = child.getVariableEvaluations({}, ["supportEmail"]);
type _ChildBroadVariation = Assert<
  IsExact<typeof childBroadVariation, VariationValue | null>
>;
type _ChildVariation = Assert<
  IsExact<typeof childVariation, "control" | "treatment" | null>
>;
type _ChildBroadVariable = Assert<IsExact<typeof childBroadVariable, VariableValue | null>>;
type _ChildVariable = Assert<IsExact<typeof childVariable, CheckoutConfig | null>>;
type _ChildGlobalVariable = Assert<IsExact<typeof childGlobalVariable, string | null>>;
type _ChildFeatureEvaluations = Assert<
  IsExact<typeof childFeatureEvaluations, EvaluatedFeatures>
>;
type _ChildVariableEvaluations = Assert<
  IsExact<typeof childVariableEvaluations, EvaluatedVariables>
>;

const oldVariationMethod: (featureKey: string) => VariationValue | null =
  featurevisor.getVariation.bind(featurevisor);
const oldVariableMethod: (featureKey: string, variableKey: string) => VariableValue | null =
  featurevisor.getVariable.bind(featurevisor);

const variationMock: Featurevisor["getVariation"] = <
  TVariation extends VariationValue = VariationValue,
>(): TVariation | null => "control" as TVariation;
const variableMock: Featurevisor["getVariable"] = <TValue = VariableValue>(): TValue | null =>
  ({ title: "Checkout", maxItems: 5 }) as TValue;

const s = createSchemas(featurevisor);
const validation: SchemaResult<unknown> = s.validate("signUp", { email: "user-1@example.com" });
const schemaKeys: string[] = s.keys();

function checkFrameworkTypes() {
  const broadReactVariation = useReactVariation("checkout");
  const reactVariation = useReactVariation<"control" | "treatment">("checkout");
  const broadReactVariable = useReactVariable("checkout", "config");
  const reactVariable = useReactVariable<CheckoutConfig>("checkout", "config");
  const reactGlobalVariable = useReactVariable<string>("supportEmail");
  const broadVueVariation = useVueVariation("checkout");
  const vueVariation = useVueVariation<"control" | "treatment">("checkout");
  const broadVueVariable = useVueVariable("checkout", "config");
  const vueVariable = useVueVariable<CheckoutConfig>("checkout", "config");
  const vueGlobalVariable = useVueVariable<string>("supportEmail");

  type _BroadReactVariation = Assert<
    IsExact<typeof broadReactVariation, VariationValue | null>
  >;
  type _ReactVariation = Assert<
    IsExact<typeof reactVariation, "control" | "treatment" | null>
  >;
  type _BroadReactVariable = Assert<
    IsExact<typeof broadReactVariable, VariableValue | null>
  >;
  type _ReactVariable = Assert<IsExact<typeof reactVariable, CheckoutConfig | null>>;
  type _ReactGlobalVariable = Assert<IsExact<typeof reactGlobalVariable, string | null>>;
  // Vue composables return readonly refs.
  type _BroadVueVariation = Assert<
    IsExact<typeof broadVueVariation, Readonly<Ref<VariationValue | null>>>
  >;
  type _VueVariation = Assert<
    IsExact<typeof vueVariation, Readonly<Ref<"control" | "treatment" | null>>>
  >;
  type _BroadVueVariable = Assert<
    IsExact<typeof broadVueVariable, Readonly<Ref<VariableValue | null>>>
  >;
  type _VueVariable = Assert<IsExact<typeof vueVariable, Readonly<Ref<CheckoutConfig | null>>>>;
  type _VueGlobalVariable = Assert<IsExact<typeof vueGlobalVariable, Readonly<Ref<string | null>>>>;

  return [
    broadReactVariation,
    reactVariation,
    broadReactVariable,
    reactVariable,
    reactGlobalVariable,
    broadVueVariation,
    vueVariation,
    broadVueVariable,
    vueVariable,
    vueGlobalVariable,
  ];
}

function checkUseFeaturevisorTypes(api: ReturnType<typeof useFeaturevisor>) {
  const broadHookVariation = api.getVariation("checkout");
  const hookVariation = api.getVariation<"control" | "treatment">("checkout");
  const broadHookVariable = api.getVariable("checkout", "config");
  const hookVariable = api.getVariable<CheckoutConfig>("checkout", "config");
  const hookGlobalVariable = api.getVariable<string>("supportEmail");

  type _BroadHookVariation = Assert<
    IsExact<typeof broadHookVariation, VariationValue | null>
  >;
  type _HookVariation = Assert<
    IsExact<typeof hookVariation, "control" | "treatment" | null>
  >;
  type _BroadHookVariable = Assert<IsExact<typeof broadHookVariable, VariableValue | null>>;
  type _HookVariable = Assert<IsExact<typeof hookVariable, CheckoutConfig | null>>;
  type _HookGlobalVariable = Assert<IsExact<typeof hookGlobalVariable, string | null>>;

  return [
    broadHookVariation,
    hookVariation,
    broadHookVariable,
    hookVariable,
    hookGlobalVariable,
  ];
}

function checkScopeTypes() {
  const reactScope: FeaturevisorScopeProps = { context: { plan: "paid" }, children: null };
  provideFeaturevisorScope({ plan: "paid" });
  provideFeaturevisorScope(() => ({ plan: "paid" }));
  // @ts-expect-error A scope needs a context.
  const missingContext: FeaturevisorScopeProps = { children: null };

  return [reactScope, missingContext, ReactFeaturevisorScope, VueFeaturevisorScope];
}

function checkMultipleFlagTypes(runtimeKeys: string[]) {
  const reactFlags = useReactFlags(["checkout", "liveChat", "wishlist"]);
  const reactRuntimeFlags = useReactFlags(runtimeKeys, { userId: "user-1" });
  const reactEvery: boolean = useReactEveryFlag(["checkout", "liveChat"]);
  const reactSome: boolean = useReactSomeFlag(runtimeKeys);
  const vueFlags = useVueFlags(["checkout", "liveChat", "wishlist"]);
  const vueRuntimeFlags = useVueFlags(runtimeKeys, { userId: "user-1" });
  const vueEvery: Readonly<Ref<boolean>> = useVueEveryFlag(["checkout", "liveChat"]);
  const vueSome: Readonly<Ref<boolean>> = useVueSomeFlag(runtimeKeys);
  const vueGetterContext = useVueFlags(["checkout"], () => ({ country: "nl" }));
  const reactRevision = useReactRevision();
  const vueRevision = useVueRevision();

  type _ReactFlags = Assert<IsExact<typeof reactFlags, readonly [boolean, boolean, boolean]>>;
  type _ReactRuntimeFlags = Assert<IsExact<typeof reactRuntimeFlags, readonly boolean[]>>;
  type VueFlag = Readonly<Ref<boolean>>;
  type _VueFlags = Assert<IsExact<typeof vueFlags, readonly [VueFlag, VueFlag, VueFlag]>>;
  type _VueRuntimeFlags = Assert<IsExact<typeof vueRuntimeFlags, readonly VueFlag[]>>;
  type _VueGetterContext = Assert<IsExact<typeof vueGetterContext, readonly [VueFlag]>>;
  type _ReactRevision = Assert<IsExact<typeof reactRevision, string>>;
  type _VueRevision = Assert<IsExact<typeof vueRevision, Readonly<Ref<string>>>>;

  // @ts-expect-error A literal empty list is rejected.
  useReactEveryFlag([]);
  // @ts-expect-error A literal empty list is rejected.
  useVueSomeFlag([]);

  return [
    reactFlags,
    reactRuntimeFlags,
    reactEvery,
    reactSome,
    vueFlags,
    vueRuntimeFlags,
    vueGetterContext,
    vueEvery,
    vueSome,
    reactRevision,
    vueRevision,
  ];
}

// @ts-expect-error Variation types must remain strings.
featurevisor.getVariation<number>("checkout");

void FeaturevisorProvider;
void setupApp;
void oldVariationMethod;
void oldVariableMethod;
void variationMock;
void variableMock;
void validation;
void schemaKeys;
void checkFrameworkTypes;
void checkUseFeaturevisorTypes;
void checkMultipleFlagTypes;
void checkScopeTypes;
void new FeaturevisorOpenFeatureProvider({ featurevisor });
`,
  );
  run(
    join(rootDirectory, "node_modules", ".bin", "tsc"),
    [
      "--strict",
      "--noEmit",
      "--skipLibCheck",
      "--target",
      "ES2020",
      "--module",
      "Node16",
      "--moduleResolution",
      "Node16",
      "consumer.ts",
    ],
    { cwd: consumerDirectory },
  );

  console.log(
    `Packed package contents and clean CommonJS, ESM, and TypeScript consumers are valid for ${tarballs
      .map((tarball) => basename(tarball))
      .join(", ")}.`,
  );
} finally {
  rmSync(temporaryDirectory, { recursive: true, force: true });
}
