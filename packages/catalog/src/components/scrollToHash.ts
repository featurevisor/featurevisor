import * as React from "react";
import { useLocation } from "react-router-dom";

import { decodeRouteSegment } from "../entityTypes";

/** What the address leads to, which is there once what it is in has been drawn */
export function useScrollToHash(dependencies: React.DependencyList) {
  // Of the route, which in an export for any host is itself in the hash of the address. A link that
  // is followed once more leads there once more, with another key.
  const { hash, key } = useLocation();

  React.useEffect(() => {
    const id = decodeRouteSegment(hash.slice(1));
    if (!id) return;
    const frame = window.requestAnimationFrame(() => {
      // Links from before overrides were with their variable lead to them apart
      const target =
        document.getElementById(id) ??
        document.getElementById(id.replace("-overrides-", "-variables-"));
      target?.scrollIntoView({ block: "start" });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [hash, key, ...dependencies]);
}
