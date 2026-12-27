import * as React from "react";

import type { Path, Places } from "../editable";
import { useCatalogIndex } from "../useCatalogIndex";
import { EditArea } from "./parts";
import type { Schema } from "./schemas";
import { getEmbedSchema, getTargetSchema, joinTags, type Project } from "./shapes";
import { RowComments } from "./texts";
import { useConfig, useField, useOpened, useReader, useShown } from "./state";
import { getAssertionSchema } from "./testShapes";
import { equal, isObject, omit, stepOf, type Value } from "./values";
import { ValueInput } from "./valueEditor";

/** One assertion of a spec, as it is read until it is pressed, and then with all it says */
export function AssertionControl({ at, children }: Places["assertion"] & React.PropsWithChildren) {
  const test = useField<Value>([]).value || {};
  return (
    <>
      <RowComments at={at} />
      <RecordArea
        at={at}
        label="Edit this assertion"
        getSchema={(project, value) => getAssertionSchema(project, test, value)}
      >
        {children}
      </RecordArea>
    </>
  );
}

const NOT_SELECTION = ["key", "description", "metadata", "promotable"];

/** What a target selects, beside whatever else its file says of it */
export function SelectionControl({ children }: Places["selection"] & React.PropsWithChildren) {
  return (
    <RecordArea
      at={[]}
      label="Edit what it selects"
      without={NOT_SELECTION}
      getSchema={getTargetSchema}
      settle={joinTags}
    >
      {children}
    </RecordArea>
  );
}

/** The schema each environment uses in place of rules of its own */
export function EmbedControl({ children }: React.PropsWithChildren) {
  const { detail } = useShown();
  return (
    <RecordArea
      at={["embed"]}
      label="Edit what it embeds"
      getSchema={(project) => getEmbedSchema(project, detail.key)}
    >
      {children}
    </RecordArea>
  );
}

/** A part of a definition that says many things, each on a line of its own once it is changed */
function RecordArea(props: {
  at: Path;
  label: string;
  getSchema: (project: Project, value: Value) => Schema;
  /** What is there as well, and is changed elsewhere */
  without?: string[];
  /** Has what was changed say one thing only */
  settle?: (value: Value) => Value;
  children?: React.ReactNode;
}) {
  const { at, label, without = [], settle = (next) => next } = props;
  const field = useField<Value>(at);
  const { setKey } = useShown();
  const { index } = useCatalogIndex(setKey);
  const config = useConfig();
  const read = useReader(field.definition.set);
  const [open, setOpen] = React.useState(false);
  useOpened(at, () => setOpen(true));
  const value = isObject(field.value) ? field.value : {};
  // Of all that a definition has, only what is changed here says whether something is
  const changed =
    field.changed && !equal(omit(value, ...without), omit(field.original || {}, ...without));
  const problems =
    without.length > 0
      ? field.problems.filter(({ path = "" }) => !without.includes(path.split("/")[1]))
      : field.problems;

  const put = (next: Value, step?: string) =>
    field.update((now) => {
      const kept = Object.entries(now || {}).filter(([key]) => without.includes(key));
      return { ...Object.fromEntries(kept), ...next };
    }, step);

  return (
    <EditArea
      label={label}
      field={{
        ...field,
        changed,
        problems,
        putBack: () => put(omit(field.original || {}, ...without)),
      }}
      open={open}
      setOpen={setOpen}
      editor={() => (
        <ValueInput
          label={label.replace(/^Edit /, "")}
          schema={props.getSchema({ index, config, read }, value)}
          value={omit(value, ...without)}
          onChange={(next) => put(settle(next as Value), stepOf(omit(value, ...without), next))}
          read={read}
        />
      )}
    >
      {props.children}
    </EditArea>
  );
}
