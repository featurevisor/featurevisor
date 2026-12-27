import * as React from "react";

import { fetchDatafile } from "../api";
import { useRevision } from "../context/CatalogContext";
import { getComparedValues } from "./engine";

/**
 * Each attribute's values the conditions compare, in the datafile a query reads unless it names
 * environments: the last environment's, or the project's own. A query evaluating features has it
 * loaded already, and one datafile, rather than each environment's, keeps a large project light.
 */
export function useComparedValues(
  wanted: boolean,
  environments: string[],
  setKey: string | undefined,
) {
  const [values, setValues] = React.useState<Record<string, unknown[]>>();
  const revision = useRevision();
  const environment = environments[environments.length - 1] ?? null;
  React.useEffect(() => {
    if (!wanted) return;
    let active = true;
    fetchDatafile(environment, setKey)
      .then((datafile) => {
        if (active) setValues(Object.fromEntries(getComparedValues([datafile])));
      })
      // Without datafiles, as from an older export, values are simply not offered
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [wanted, environment, setKey, revision]);
  return values;
}
