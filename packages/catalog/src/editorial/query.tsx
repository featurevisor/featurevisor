import * as React from "react";

import { Icon } from "../components/icons";
import { BUTTON_CLASS } from "../components/ui";
import { useOptionalCatalog } from "../context/CatalogContext";
import type { Editorial, Places } from "../editable";
import type { CatalogEntityType, EntityDetail } from "../types";
import { openCreate } from "./create";
import { ActionsControl, KeyControl } from "./header";
import { drafts, locate, ShownDefinition, useField, useShown, useWatched, valueOf } from "./state";
import { TextControl } from "./texts";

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
  const text = key ? valueOf(entry)?.query : undefined;
  if (typeof text !== "string") return undefined;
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
