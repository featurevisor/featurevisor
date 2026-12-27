import * as React from "react";
import type { DatafileContent } from "@featurevisor/types";

import { Icon } from "../components/icons";
import { BUTTON_CLASS } from "../components/ui";
import { useOptionalCatalog, useRevision } from "../context/CatalogContext";
import type { Editorial, Places } from "../editable";
import type { CatalogEntityType, EntityDetail } from "../types";
import { idOf, type Definition } from "./client";
import { openCreate } from "./wanted";
import { ActionsControl, KeyControl } from "./header";
import {
  drafts,
  getLanes,
  locate,
  ShownDefinition,
  useDrafted,
  useField,
  useShown,
  useWatched,
  valueOf,
} from "./state";
import { TextControl } from "./texts";

/** The datafiles with what is unsaved, or without any what it is that is wrong */
interface Built {
  datafiles?: Map<string | null, DatafileContent>;
  wrong?: Definition;
}

/** How long after a change they are built again */
const BUILD_DELAY = 250;

/** Each once, whichever sets it is in */
const toNamed = (definitions: Definition[]) => [
  ...new Map(
    definitions.map(({ kind, key }) => [
      `${kind}:${key}`,
      { type: kind as CatalogEntityType, key },
    ]),
  ).values(),
];

/** Saved queries have no page of their own, so what the Query page shows of one stands for it */
const toDetail = (key: string): EntityDetail => ({
  type: "query" as CatalogEntityType,
  key,
  entity: {},
});

/** A saved query as it is typed on the Query page, which is a draft of its file */
export const useQueryDraft: Editorial["useQueryDraft"] = (key, setKey) => {
  const manifest = useOptionalCatalog()?.manifest;
  const { definition } = locate({ detail: toDetail(key ?? ""), setKey }, [], manifest);
  const [entry] = useWatched(key ? [definition] : []);
  if (!key || (entry?.missing && !entry.draft)) return undefined;
  const text = valueOf(entry)?.query;
  if (typeof text !== "string") return { change: () => undefined };
  // A block in YAML ends in a line break, which stays in the file and out of the editor
  const [end] = text.match(/\s*$/)!;
  return {
    text: text.trimEnd(),
    change: (typed) =>
      drafts.change(definition, (value) => ({ ...value, query: typed.trimEnd() + end }), "query"),
  };
};

/** Beside the menus of the Query page: what is open there, or a way to keep what was typed */
export function QueryControl({ saved, text, setKey }: Places["query"]) {
  const detail = React.useMemo(() => saved && toDetail(saved), [saved]);
  if (detail) {
    return (
      <ShownDefinition key={saved} detail={detail} setKey={setKey}>
        <SavedQuery />
      </ShownDefinition>
    );
  }
  return (
    <button
      type="button"
      className={BUTTON_CLASS}
      onClick={() => openCreate({ type: "query", setKey, value: { query: `${text.trimEnd()}\n` } })}
    >
      <Icon name="plus" className="h-3.5 w-3.5 text-faint" />
      Save query
    </button>
  );
}

function SavedQuery() {
  const { detail } = useShown();
  const description = useField<string>(["description"]).value;
  return (
    <div className="flex min-w-0 items-center gap-3 pl-1">
      <span className="shrink-0 font-mono text-xs leading-5 text-text">
        <KeyControl>{detail.key}</KeyControl>
      </span>
      <span className="min-w-0 text-ui leading-5 text-muted">
        <TextControl at={["description"]} label="description" offer>
          {description && <span className="line-clamp-1">{description}</span>}
        </TextControl>
      </span>
      <ActionsControl />
    </div>
  );
}

/**
 * What the Query page evaluates with: the datafiles as saving everything would leave them. They
 * are built again soon after a change, and what was built stays in view until then.
 */
export const useUnsaved: Editorial["useUnsaved"] = (environments, setKey) => {
  const manifest = useOptionalCatalog()?.manifest;
  const revision = useRevision();
  const lanes = getLanes(manifest);
  // Has this looked at again with every change
  useDrafted();
  // Where environments are sets of their own, each of them has a datafile without any
  const sets = lanes ? environments.map((environment) => environment ?? undefined) : [setKey];
  const entries = sets.flatMap((set) => drafts.getBuilt(set));
  const undecided = sets.flatMap((set) => drafts.getUndecided(set));
  const key = JSON.stringify([
    revision,
    environments,
    sets,
    entries.map(({ definition, draft }) => [idOf(definition), draft!.text?.source, draft!.value]),
  ]);
  const [built, setBuilt] = React.useState<{ key: string } & Built>();
  const isAsked = environments.length > 0 && entries.length > 0;
  const isFirst = built === undefined;

  React.useEffect(() => {
    if (!isAsked) return setBuilt(undefined);
    let active = true;
    const build = async (): Promise<Built> => {
      if (!lanes) return drafts.build(setKey, environments);
      const all = await Promise.all(sets.map((set) => drafts.build(set, [null])));
      const wrong = all.find(({ datafiles }) => !datafiles);
      if (wrong) return wrong;
      return {
        datafiles: new Map(
          environments.map((environment, index) => [environment, all[index].datafiles!.get(null)!]),
        ),
      };
    };
    // Someone may be typing in another window
    const timer = setTimeout(
      () =>
        void build().then((next) => {
          if (active) setBuilt({ key, ...next });
        }),
      isFirst ? 0 : BUILD_DELAY,
    );
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [key, isAsked]);

  if (environments.length === 0 || entries.length + undecided.length === 0) return undefined;
  return {
    datafiles: isAsked ? built?.datafiles : undefined,
    isReady: !isAsked || built?.key === key,
    definitions: toNamed(entries.map(({ definition }) => definition)),
    wrong: built?.wrong && toNamed([built.wrong])[0],
    undecided: toNamed(undecided.map(({ definition }) => definition)),
  };
};
