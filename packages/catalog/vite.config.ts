import * as path from "path";
import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";

const publicDir = process.env.CATALOG_PUBLIC_DIR || "public";

/**
 * `npm run dev` re-exports into the public directory on every project change. Publishing a
 * new manifest is the end of an export, so reload the page then, as the CLI's watch mode does.
 */
function reloadOnCatalogExport(): Plugin {
  return {
    name: "featurevisor-catalog-reload",
    apply: "serve",
    configureServer(server) {
      const manifestPath = path.resolve(server.config.root, publicDir, "data", "manifest.json");
      let timer: ReturnType<typeof setTimeout> | undefined;
      const reload = (file: string) => {
        if (path.resolve(file) !== manifestPath) return;
        // The manifest is replaced by a rename, which can arrive as several events.
        clearTimeout(timer);
        timer = setTimeout(() => server.ws.send({ type: "full-reload" }), 50);
      };
      server.watcher.add(manifestPath);
      server.watcher.on("add", reload);
      server.watcher.on("change", reload);
    },
  };
}

/** The fonts every page opens with: Inter for text, Lexend for titles and JetBrains Mono for keys */
const FIRST_FONTS = /^(inter|lexend|jetbrains-mono)-latin-wght-normal-.*\.woff2$/;

/**
 * Asks for those fonts together with the script, rather than once it has drawn text in them, so
 * that a first visit does not see its words change shape.
 */
function preloadFonts(): Plugin {
  return {
    name: "featurevisor-catalog-fonts",
    apply: "build",
    transformIndexHtml: {
      order: "post",
      handler: (_html, { bundle = {} }) =>
        Object.keys(bundle)
          .filter((file) => FIRST_FONTS.test(path.basename(file)))
          .map((file) => ({
            tag: "link",
            attrs: {
              rel: "preload",
              href: `./${file}`,
              as: "font",
              type: "font/woff2",
              crossorigin: true,
            },
            injectTo: "head" as const,
          })),
    },
  };
}

/**
 * `npm run dev -- --editor` runs the server of the CLI's `editor` for the data and the
 * instructions, and gives its pages this server's app, which reloads as it is edited.
 */
const backend = process.env.CATALOG_BACKEND;

function editorialBackend(): Plugin {
  return {
    name: "featurevisor-catalog-editorial",
    apply: "serve",
    async transformIndexHtml(html) {
      if (!backend) return html;
      const page = await (await fetch(backend)).text();
      const [mark] = page.match(/<meta name="featurevisor-catalog-editorial"[^>]*>/) || [""];
      const [reload] = page.match(/<script>(?:(?!<\/script>)[^])*EventSource[^]*?<\/script>/) || [
        "",
      ];
      return html.replace("<head>", `<head>${mark}`).replace("</body>", `${reload}</body>`);
    },
  };
}

export default defineConfig({
  base: "./",
  plugins: [react(), reloadOnCatalogExport(), preloadFonts(), editorialBackend()],
  publicDir,
  server: backend
    ? {
        proxy: Object.fromEntries(
          ["/data", "/instructions", "/repository", "/__featurevisor_catalog_reload"].map(
            (path) => [path, backend],
          ),
        ),
      }
    : undefined,
  build: {
    outDir: "dist",
    emptyOutDir: true,
    rolldownOptions: {
      output: {
        // What edits is kept apart, so that an export leaves all of it out by leaving this out. A
        // chunk with any of it is loaded by nothing else, as pages only reach it on demand.
        chunkFileNames: ({ moduleIds }) =>
          `${moduleIds.some((id) => id.includes("/src/editorial/")) ? "editorial" : "assets"}/[name]-[hash].js`,
        assetFileNames: ({ names }) =>
          `${names.includes("editorial.css") ? "editorial" : "assets"}/[name]-[hash][extname]`,
      },
    },
  },
});
