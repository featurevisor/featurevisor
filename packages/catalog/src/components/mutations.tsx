import * as React from "react";

import { CompactValue, fitsCell } from "./compactValue";
import { VariableValueView } from "./variables";

export function getMutationEntries(value: unknown): Array<[string, unknown]> {
  const entries = (item: unknown): Array<[string, unknown]> =>
    item && typeof item === "object" && !Array.isArray(item) ? Object.entries(item) : [];

  return Array.isArray(value) ? value.flatMap(entries) : entries(value);
}

/** What a mutation sets, as its file writes it: `path: value`, with a longer value below its path */
export function MutationEntry(props: { path: string; value: unknown }) {
  const { value } = props;
  const inline = (value === null || typeof value !== "object") && fitsCell(value);
  return (
    <div className={`min-w-0 text-xs leading-5 ${inline ? "flex flex-wrap gap-x-2" : ""}`}>
      <code className="block min-w-0 max-w-full text-muted [overflow-wrap:anywhere] after:text-faint after:content-[':']">
        {props.path}
      </code>
      <div data-mutation-value="" className="min-w-0 max-w-full text-text">
        {inline ? <CompactValue value={value} /> : <VariableValueView value={value} />}
      </div>
    </div>
  );
}

export function MutationView(props: { value: unknown }) {
  const entries = getMutationEntries(props.value);

  if (entries.length === 0) return <VariableValueView value={props.value} />;

  return (
    <ol aria-label="Mutations in application order" className="space-y-1.5">
      {entries.map(([path, value], index) => (
        <li key={index} className="flex min-w-0 gap-2">
          {/* The order only means something with more than one */}
          {entries.length > 1 && (
            <span className="font-mono text-xs leading-5 text-faint">{index + 1}.</span>
          )}
          <MutationEntry path={path} value={value} />
        </li>
      ))}
    </ol>
  );
}
