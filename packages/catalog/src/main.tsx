import * as React from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter, HashRouter } from "react-router-dom";

import { fetchManifest, setCatalogCacheTtl, setCatalogRouterMode, setCatalogStorage } from "./api";
import { App } from "./App";
import { getCatalogBasePath } from "./basePath";
import { EmptyShell } from "./components/shell";
import { PageSkeleton } from "./components/ui";
import type { Editorial } from "./editable";
import { setPromotionOrder } from "./environmentOrder";
import { EDITORIAL_MARK } from "./served";
import { applyTheme, watchSystemTheme } from "./theme";
import type { CatalogManifest } from "./types";
import "@fontsource-variable/inter/wght.css";
import "@fontsource-variable/lexend/wght.css";
import "./mono.css";
import "./styles.css";

applyTheme();
watchSystemTheme();

const root = createRoot(document.getElementById("root") as HTMLElement);
let shown: CatalogManifest | undefined;
/** Watch mode ended, so what is shown is no longer kept up to date */
let stopped = false;
let editorial: Editorial | undefined;

/** What edits, which only the server of `catalog --editorial` has and says so. Without it, or
 * should it not arrive, everything here is for reading. */
const editing = document.querySelector(`meta[name="${EDITORIAL_MARK}"]`)
  ? import("./editorial/index")
      .then((module) => {
        editorial = module.editorial;
      })
      .catch(() => undefined)
  : undefined;

function render(manifest: CatalogManifest) {
  const Router = manifest.router === "hash" ? HashRouter : BrowserRouter;

  root.render(
    <React.StrictMode>
      <Router basename={manifest.router === "hash" ? undefined : getCatalogBasePath()}>
        <App
          manifest={manifest}
          live={import.meta.env.DEV}
          stopped={stopped}
          editorial={editorial}
        />
      </Router>
    </React.StrictMode>,
  );
}

async function load() {
  const [manifest] = await Promise.all([fetchManifest(), editing]);
  // Asked again to be sure, as after connecting, and there is nothing new
  if (
    shown?.generatedAt === manifest.generatedAt &&
    JSON.stringify(shown.dev) === JSON.stringify(manifest.dev)
  )
    return;
  setCatalogRouterMode(manifest.router);
  setCatalogStorage(manifest.storage, manifest.dev?.pending);
  const { environments, environmentSets } = manifest.projectConfig;
  setPromotionOrder(environmentSets ? environments : undefined);
  // Without storage the same address gives newer data after an export, so only dedupe close
  // requests there. A block's address changes with what is in it.
  if (import.meta.env.DEV && !manifest.storage) setCatalogCacheTtl(2000);
  shown = manifest;
  render(manifest);
}

// Watch mode may still be reading a large project, and a page that stays blank looks broken
setTimeout(() => {
  if (shown || failed) return;
  root.render(
    <EmptyShell>
      <PageSkeleton label="Reading the project" variant="list" />
    </EmptyShell>,
  );
}, 200);

let loading = false;
let outdated = false;
let failed = false;

/** Shows the newest Catalog in place, so scroll, search and everything open stay as they are */
function refresh() {
  if (loading) {
    outdated = true;
    return;
  }
  loading = true;
  load()
    .catch((error: Error) => {
      failed = true;
      if (!shown) root.render(<div className="p-8 text-danger">{error.message}</div>);
    })
    .finally(() => {
      loading = false;
      if (!outdated) return;
      outdated = false;
      refresh();
    });
}

// What the watch mode server's own script passes on
window.addEventListener("featurevisor-catalog:refresh", (event) => {
  event.preventDefault();
  refresh();
});
// Something may have been ready between reading the first manifest and listening for the next
window.addEventListener("featurevisor-catalog:connect", refresh);
window.addEventListener("featurevisor-catalog:disconnect", () => {
  stopped = true;
  if (shown) render(shown);
});

refresh();
