import * as React from "react";
import type { Instruction, ListResult } from "@featurevisor/types";

import { useRevision } from "../context/CatalogContext";
import { execute } from "./client";
import { toComparable } from "./sameConditions";
import { useConfig } from "./state";

/** The segment that is of the same ones already, as a second name for them tells nobody more */
export function useSameSegment(conditions: unknown, set?: string): string | undefined {
  const revision = useRevision();
  const config = useConfig();
  const [segments, setSegments] = React.useState<Array<[key: string, conditions: string]>>();
  const isAsked = conditions !== undefined && conditions !== "*";

  React.useEffect(() => {
    if (!isAsked) return;
    let active = true;
    const instruction = { op: "list", type: "segment", values: ["/conditions", "/archived"] };
    execute({ set, instructions: [instruction as Instruction] })
      .then(({ results }) => {
        const { items = [] } = (results[0] as ListResult | undefined) ?? {};
        const next = items.flatMap((item): Array<[string, string]> => {
          const { "/conditions": own, "/archived": isArchived } = item.values ?? {};
          const text = isArchived ? undefined : toComparable(own, { ...config });
          return text ? [[(item as { segment: string }).segment, text]] : [];
        });
        if (active) setSegments(next);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [isAsked, revision, set, config]);

  const own = isAsked ? toComparable(conditions, { ...config }) : undefined;
  return own && segments?.find(([, text]) => text === own)?.[0];
}
