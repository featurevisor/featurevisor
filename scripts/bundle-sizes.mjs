import { gzipSync } from "node:zlib";
import { Buffer } from "node:buffer";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import process from "node:process";

import { minify as minifyWithTerser } from "terser";
import { build } from "vite";

const rootDir = process.cwd();

const packages = [
  {
    name: "@featurevisor/sdk",
    entry: path.join(rootDir, "packages/sdk/src/index.ts"),
    fileName: "featurevisor-sdk",
    // Terser plus gzip bytes. Raise deliberately, with the reason in the commit.
    // About five percent above the measured size after the evaluation contract:
    // observeEvaluation, read kinds, key and evaluateEntry.
    budget: 18_850,
    external: [],
  },
  {
    name: "@featurevisor/react",
    entry: path.join(rootDir, "packages/react/src/index.ts"),
    fileName: "featurevisor-react",
    budget: 1_700,
    external: [
      "react",
      "react-dom",
      "@featurevisor/sdk",
      "@featurevisor/signals",
      "@featurevisor/signals/react",
    ],
  },
  {
    name: "@featurevisor/vue",
    entry: path.join(rootDir, "packages/vue/src/index.ts"),
    fileName: "featurevisor-vue",
    budget: 1_150,
    external: ["vue", "@featurevisor/sdk", "@featurevisor/signals", "@featurevisor/signals/vue"],
  },
  {
    name: "@featurevisor/signals",
    entry: path.join(rootDir, "packages/signals/src/index.ts"),
    fileName: "featurevisor-signals",
    budget: 3_050,
    external: ["@featurevisor/sdk"],
  },
  {
    name: "@featurevisor/signals/react",
    entry: path.join(rootDir, "packages/signals/src/react.ts"),
    fileName: "featurevisor-signals-react",
    budget: 250,
    external: ["react"],
  },
  {
    name: "@featurevisor/signals/vue",
    entry: path.join(rootDir, "packages/signals/src/vue.ts"),
    fileName: "featurevisor-signals-vue",
    budget: 300,
    external: ["vue"],
  },
  {
    name: "@featurevisor/signals/preact",
    entry: path.join(rootDir, "packages/signals/src/preact.ts"),
    fileName: "featurevisor-signals-preact",
    budget: 3_100,
    external: ["@featurevisor/sdk", "@preact/signals-core"],
  },
  {
    name: "@featurevisor/signals/tc39",
    entry: path.join(rootDir, "packages/signals/src/tc39.ts"),
    fileName: "featurevisor-signals-tc39",
    budget: 3_100,
    external: ["@featurevisor/sdk", "signal-polyfill"],
  },
  {
    name: "@featurevisor/schemas",
    entry: path.join(rootDir, "packages/schemas/src/index.ts"),
    fileName: "featurevisor-schemas",
    // About five percent above the measured size, as the other budgets, after
    // mutations by environment, nested rules, option schemas and sources, schema
    // conditions evaluated with modules, and validations as observed evaluations.
    // Raised from 14,350 for failing closed on unknown keywords, entry params,
    // `dependents`, `progress`, `hash` and `orderIssues`, measured at 15,289. Raised
    // again for keywords that read their value, lookups, the formats,
    // exclusive bounds, `multipleOf` and `dependentRequired`, measured at 18,678. Raised
    // again for reading what people enter, `excluded`, `blank`, `trim` and `payload`, and for
    // `reads` and `dependents` following what mutations write, measured at 20,729, and
    // once more for changes to one use of a schema and for variants, measured at 22,123.
    // Raised for validators by type, one place per walk, views that copy only what
    // changes, answers that always wait when a check can, and actions that fail a
    // submit, measured at 24,964. Raised for form data read by the rules its own value
    // brings, rows and variants included, versions of only what the rules read, progress,
    // checks with params and in order, and paths that quote a key, measured at 30,312.
    budget: 31_800,
    external: ["@featurevisor/sdk"],
  },
  {
    name: "@featurevisor/schemas-react",
    entry: path.join(rootDir, "packages/schemas-react/src/index.tsx"),
    fileName: "featurevisor-schemas-react",
    // The hooks alone, since applications install @featurevisor/schemas beside them,
    // measured at 2,730 when they moved here from @featurevisor/schemas/react. Raised for
    // handles that are new when their rules are, measured at 3,020, and for a view kept
    // for its input, measured at 3,178. Raised for answers kept by what a check read and
    // forgotten on request, checks on a whole form while other rules fail, issues worded
    // again after a language switch and field handles kept from view to view, measured
    // at 4,547. Raised for concurrent rendering without refs written while rendering,
    // handles kept by place, the provider's words as a store and answers asked again when
    // the context a check reads changes, measured at 6,240.
    budget: 6_560,
    external: [
      "react",
      "react-dom",
      "@featurevisor/sdk",
      "@featurevisor/react",
      "@featurevisor/schemas",
      "@featurevisor/schemas/internal",
    ],
  },
  {
    name: "@featurevisor/openfeature-provider-web",
    entry: path.join(rootDir, "packages/openfeature-provider-web/src/index.ts"),
    fileName: "featurevisor-openfeature-provider-web",
    // Bundles the SDK, so it keeps the SDK's own headroom: the SDK can grow to its
    // budget before this one fails.
    budget: 26_650,
    external: [
      // "@openfeature/web-sdk"
    ],
  },
];

function formatBytes(bytes) {
  if (bytes < 1024) {
    return `${bytes} B`;
  }

  return `${(bytes / 1024).toFixed(2)} kB`;
}

function pad(text, width) {
  const value = String(text);

  if (value.length >= width) {
    return value;
  }

  return `${value}${" ".repeat(width - value.length)}`;
}

async function bundlePackage(packageConfig, minify) {
  const tempDir = await mkdtemp(path.join(tmpdir(), "featurevisor-bundle-sizes-"));
  const outDir = path.join(tempDir, minify ? "minified" : "original");

  try {
    await build({
      configFile: false,
      logLevel: "silent",
      build: {
        outDir,
        emptyOutDir: true,
        lib: {
          entry: packageConfig.entry,
          formats: ["es"],
          fileName: () => `${packageConfig.fileName}.js`,
        },
        minify,
        sourcemap: false,
        reportCompressedSize: false,
        target: "es2015",
        rollupOptions: {
          external: packageConfig.external,
        },
      },
    });

    return readFile(path.join(outDir, `${packageConfig.fileName}.js`));
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
}

function getSizes(content) {
  return {
    bytes: content.byteLength,
    gzippedBytes: gzipSync(content).byteLength,
  };
}

async function minifyPackageWithTerser(content) {
  const result = await minifyWithTerser(content.toString(), {
    module: true,
    compress: {
      passes: 2,
    },
  });

  if (!result.code) {
    throw new Error("Terser did not produce a bundle");
  }

  return Buffer.from(result.code);
}

async function main() {
  const rows = [];
  const overBudget = [];

  for (const packageConfig of packages) {
    const originalContent = await bundlePackage(packageConfig, false);
    const original = getSizes(originalContent);
    const esbuild = getSizes(await bundlePackage(packageConfig, "esbuild"));
    const terser = getSizes(await minifyPackageWithTerser(originalContent));

    if (terser.gzippedBytes > packageConfig.budget) {
      overBudget.push(
        `${packageConfig.name} is ${terser.gzippedBytes} B after Terser and gzip, over its ${packageConfig.budget} B budget.`,
      );
    }

    rows.push({
      packageName: packageConfig.name,
      original: formatBytes(original.bytes),
      esbuild: formatBytes(esbuild.bytes),
      esbuildGzip: formatBytes(esbuild.gzippedBytes),
      terser: formatBytes(terser.bytes),
      terserGzip: formatBytes(terser.gzippedBytes),
    });
  }

  const widths = {
    packageName: Math.max("Package".length, ...rows.map((row) => row.packageName.length)),
    original: Math.max("Original".length, ...rows.map((row) => row.original.length)),
    esbuild: Math.max("esbuild".length, ...rows.map((row) => row.esbuild.length)),
    esbuildGzip: Math.max("esbuild + gzip".length, ...rows.map((row) => row.esbuildGzip.length)),
    terser: Math.max("Terser".length, ...rows.map((row) => row.terser.length)),
    terserGzip: Math.max("Terser + gzip".length, ...rows.map((row) => row.terserGzip.length)),
  };

  const header = [
    pad("Package", widths.packageName),
    pad("Original", widths.original),
    pad("esbuild", widths.esbuild),
    pad("esbuild + gzip", widths.esbuildGzip),
    pad("Terser", widths.terser),
    pad("Terser + gzip", widths.terserGzip),
  ].join("  ");

  const separator = [
    "-".repeat(widths.packageName),
    "-".repeat(widths.original),
    "-".repeat(widths.esbuild),
    "-".repeat(widths.esbuildGzip),
    "-".repeat(widths.terser),
    "-".repeat(widths.terserGzip),
  ].join("  ");

  console.log("Featurevisor bundle sizes");
  console.log(header);
  console.log(separator);

  for (const row of rows) {
    console.log(
      [
        pad(row.packageName, widths.packageName),
        pad(row.original, widths.original),
        pad(row.esbuild, widths.esbuild),
        pad(row.esbuildGzip, widths.esbuildGzip),
        pad(row.terser, widths.terser),
        pad(row.terserGzip, widths.terserGzip),
      ].join("  "),
    );
  }

  for (const message of overBudget) console.error(message);
  if (overBudget.length) process.exitCode = 1;
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
