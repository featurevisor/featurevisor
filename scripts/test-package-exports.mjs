import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const rootDirectory = dirname(dirname(fileURLToPath(import.meta.url)));
const packages = [
  {
    directory: "expressions",
    name: "@featurevisor/expressions",
    runtimeExports: {
      compile: "function",
      containsExpression: "function",
      expandConditions: "function",
      formatExpression: "function",
      isEntityKey: "function",
      isExpression: "function",
      print: "function",
      treeToExpression: "function",
    },
  },
  {
    directory: "sdk",
    name: "@featurevisor/sdk",
    runtimeExports: {
      createFeaturevisor: "function",
      MAX_BUCKETED_NUMBER: "number",
    },
  },
  {
    directory: "signals",
    name: "@featurevisor/signals",
    runtimeExports: {
      createReader: "function",
      createSignals: "function",
      createValue: "function",
      sameValue: "function",
    },
    subpaths: {
      "./react": { useSource: "function" },
      "./vue": { useSource: "function" },
      "./preact": { createSignals: "function", toSignal: "function" },
      // signal-polyfill is published as ESM only, so this subpath has no require condition.
      "./tc39": { createSignals: "function", toSignal: "function", esmOnly: true },
    },
  },
  {
    directory: "schemas",
    name: "@featurevisor/schemas",
    runtimeExports: {
      createSchemas: "function",
      flattenIssues: "function",
      orderIssues: "function",
      formAction: "function",
      initialFormState: "object",
      SchemaError: "function",
    },
    subpaths: {
      "./internal": { getInternals: "function", standardProps: "function" },
    },
  },
  {
    directory: "schemas-react",
    name: "@featurevisor/schemas-react",
    runtimeExports: {
      SchemasProvider: "function",
      useSchema: "function",
      useSchemas: "function",
      useSearch: "function",
      useValidation: "function",
    },
  },
  {
    directory: "react",
    name: "@featurevisor/react",
    runtimeExports: {
      FeaturevisorProvider: "function",
      FeaturevisorScope: "function",
      useScopeContext: "function",
      useFlag: "function",
      useFlags: "function",
      useEveryFlag: "function",
      useSomeFlag: "function",
      useRevision: "function",
      useSignals: "function",
    },
  },
  {
    directory: "vue",
    name: "@featurevisor/vue",
    runtimeExports: {
      setupApp: "function",
      provideFeaturevisorScope: "function",
      useSdk: "function",
      useFlag: "function",
      useFlags: "function",
      useEveryFlag: "function",
      useSomeFlag: "function",
      useRevision: "function",
      useSignals: "function",
    },
  },
  {
    directory: "openfeature-provider-core",
    name: "@featurevisor/openfeature-provider-core",
    runtimeExports: {
      FeaturevisorProvider: "function",
    },
  },
  {
    directory: "openfeature-provider-node",
    name: "@featurevisor/openfeature-provider-node",
    runtimeExports: {
      FeaturevisorOpenFeatureProvider: "function",
    },
    exposesFeaturevisor: true,
  },
  {
    directory: "openfeature-provider-web",
    name: "@featurevisor/openfeature-provider-web",
    runtimeExports: {
      FeaturevisorOpenFeatureProvider: "function",
    },
    exposesFeaturevisor: true,
  },
];

function assertFileExists(packageDirectory, target, description) {
  if (typeof target !== "string") {
    throw new Error(`${description} is not configured`);
  }

  statSync(join(packageDirectory, target));
}

function assertRuntimeExports(packageDetails, module, moduleType) {
  for (const [exportName, expectedType] of Object.entries(packageDetails.runtimeExports)) {
    if (typeof module[exportName] !== expectedType) {
      throw new Error(
        `${packageDetails.name} does not expose ${exportName} as a ${expectedType} via ${moduleType}`,
      );
    }
  }
}

// TypeScript 4 cannot parse const type parameters, which TypeScript 5.0 added, and
// reports that even with skipLibCheck. A union with [] infers the same tuples.
const TYPESCRIPT_5_TYPE_PARAMETER = /<\s*const\s+[A-Za-z_$]/;

function declarationFiles(directory) {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const target = join(directory, entry.name);
    if (entry.isDirectory()) return declarationFiles(target);
    return entry.name.endsWith(".d.ts") ? [target] : [];
  });
}

// React.JSX is missing from older @types/react releases, such as 18.0, which the
// React package's peer range still covers, so its components declare ReactElement.
const REACT_JSX_NAMESPACE = /\bJSX\./;

function assertDeclarations(directory) {
  for (const output of ["cjs", "esm", "node-esm", "lib", "dist"]) {
    const outputDirectory = join(rootDirectory, "packages", directory, output);
    if (!existsSync(outputDirectory)) continue;
    for (const file of declarationFiles(outputDirectory)) {
      const declarations = readFileSync(file, "utf8");
      if (TYPESCRIPT_5_TYPE_PARAMETER.test(declarations)) {
        throw new Error(`${file} has a const type parameter, which TypeScript 4 cannot parse`);
      }
      if (
        ["react", "schemas", "schemas-react"].includes(directory) &&
        REACT_JSX_NAMESPACE.test(declarations)
      ) {
        throw new Error(`${file} names the JSX namespace, which older @types/react releases lack`);
      }
    }
  }
}

// React server components, such as a Next.js page, cannot create a context.
// Modules that do, and the components a server component renders, must reach
// them as client modules, which bundlers recognise by a leading "use client".
const CLIENT_DIRECTIVE = /^(?:\s|\/\/[^\n]*\n|\/\*[\s\S]*?\*\/)*"use client";/;
const REACT_CLIENT_COMPONENTS = ["FeaturevisorProvider.js", "FeaturevisorScope.js"];

function assertSchemasReactClientModule() {
  for (const output of ["cjs", "esm", "node-esm"]) {
    const file = join(rootDirectory, "packages", "schemas-react", output, "index.js");
    if (!CLIENT_DIRECTIVE.test(readFileSync(file, "utf8"))) {
      throw new Error(
        `schemas-react/${output}/index.js must start with "use client" for server components`,
      );
    }
  }
}

function assertReactClientModules() {
  for (const output of ["cjs", "esm", "node-esm"]) {
    const outputDirectory = join(rootDirectory, "packages", "react", output);
    for (const name of readdirSync(outputDirectory)) {
      if (!name.endsWith(".js")) continue;
      const source = readFileSync(join(outputDirectory, name), "utf8");
      const needsClient =
        REACT_CLIENT_COMPONENTS.includes(name) || source.includes("createContext(");
      if (needsClient && !CLIENT_DIRECTIVE.test(source)) {
        throw new Error(`${output}/${name} must start with "use client" for server components`);
      }
    }
  }
}

async function main() {
  for (const directory of [
    "types",
    "expressions",
    "sdk",
    "signals",
    "react",
    "vue",
    "schemas",
    "schemas-react",
  ]) {
    assertDeclarations(directory);
  }
  assertReactClientModules();
  assertSchemasReactClientModule();
  for (const entry of readdirSync(join(rootDirectory, "packages"), { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const directory = entry.name;
    const manifest = JSON.parse(
      readFileSync(join(rootDirectory, "packages", directory, "package.json"), "utf8"),
    );
    if (manifest.repository?.directory !== `packages/${directory}`) {
      throw new Error(`${manifest.name} must link to its repository package directory`);
    }
    if (
      ["sdk", "signals", "react", "vue", "types", "schemas", "schemas-react"].includes(directory) &&
      manifest.sideEffects !== false
    ) {
      throw new Error(`${manifest.name} must retain its reviewed sideEffects declaration`);
    }
  }
  for (const packageDetails of packages) {
    const packageDirectory = join(rootDirectory, "packages", packageDetails.directory);
    const packageJson = JSON.parse(readFileSync(join(packageDirectory, "package.json"), "utf8"));
    const rootExports = packageJson.exports?.["."];

    for (const field of ["main", "module", "types"]) {
      assertFileExists(packageDirectory, packageJson[field], `${packageDetails.name} ${field}`);
    }

    for (const condition of ["types", "require", "import"]) {
      assertFileExists(
        packageDirectory,
        rootExports?.[condition],
        `${packageDetails.name} exports["."].${condition}`,
      );
    }

    assertFileExists(
      packageDirectory,
      packageJson.exports?.["./package.json"],
      `${packageDetails.name} package.json export`,
    );

    assertRuntimeExports(packageDetails, require(packageDetails.name), "require()");
    assertRuntimeExports(packageDetails, await import(packageDetails.name), "import");

    for (const [subpath, expected] of Object.entries(packageDetails.subpaths || {})) {
      const { esmOnly, ...runtimeExports } = expected;
      const conditions = esmOnly ? ["types", "import"] : ["types", "require", "import"];
      for (const condition of conditions) {
        assertFileExists(
          packageDirectory,
          packageJson.exports?.[subpath]?.[condition],
          `${packageDetails.name} exports["${subpath}"].${condition}`,
        );
      }
      const specifier = packageDetails.name + subpath.slice(1);
      const subpathDetails = { name: specifier, runtimeExports };
      if (!esmOnly) assertRuntimeExports(subpathDetails, require(specifier), "require()");
      assertRuntimeExports(subpathDetails, await import(specifier), "import");
    }

    if (packageDetails.exposesFeaturevisor) {
      const declarations = readFileSync(join(packageDirectory, rootExports.types), "utf8");
      if (!declarations.includes("readonly featurevisor: Featurevisor;")) {
        throw new Error(`${packageDetails.name} does not expose a typed Featurevisor instance`);
      }
      if (declarations.includes("readonly featurevisor: any;")) {
        throw new Error(`${packageDetails.name} exposes its Featurevisor instance as any`);
      }
    }
  }

  console.log("Package CommonJS, ESM, declaration, and export-map artifacts are valid.");
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
