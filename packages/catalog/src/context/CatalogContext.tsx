import * as React from "react";

import type { CatalogManifest } from "../types";

interface CatalogContextValue {
  manifest: CatalogManifest;
  /** Watch mode, where the Catalog is exported again on every project change. */
  live: boolean;
  /** Watch mode ended while the page was open */
  stopped: boolean;
}

const CatalogContext = React.createContext<CatalogContextValue | null>(null);

export function CatalogProvider(props: {
  children: React.ReactNode;
  manifest: CatalogManifest;
  live?: boolean;
  stopped?: boolean;
}) {
  const live = Boolean(props.live || props.manifest.dev);
  const stopped = Boolean(props.stopped);
  const value = React.useMemo(
    () => ({ manifest: props.manifest, live, stopped }),
    [props.manifest, live, stopped],
  );

  return <CatalogContext.Provider value={value}>{props.children}</CatalogContext.Provider>;
}

/** The Catalog's context, or null outside a CatalogProvider, for parts that also render alone */
export function useOptionalCatalog() {
  return React.useContext(CatalogContext);
}

/**
 * Changes with every export that watch mode shows in place. An effect that reads data depends on
 * it to read again, and keeps what it has until then.
 */
export function useRevision() {
  return useOptionalCatalog()?.manifest.generatedAt;
}

export function useCatalog() {
  const context = React.useContext(CatalogContext);

  if (!context) {
    throw new Error("useCatalog must be used inside CatalogProvider.");
  }

  return context;
}
