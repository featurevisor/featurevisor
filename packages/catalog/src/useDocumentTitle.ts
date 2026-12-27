import * as React from "react";

import { useIsEditorial } from "./editable";

/** Sets the browser tab's title, the most specific part first, which ends with what is open */
export function useDocumentTitle(...parts: Array<string | undefined | false>) {
  const name = useIsEditorial() ? "Featurevisor Editor" : "Featurevisor Catalog";
  const title = [...parts.filter(Boolean), name].join(" · ");

  React.useEffect(() => {
    document.title = title;
  }, [title]);
}
