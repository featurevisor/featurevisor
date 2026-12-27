import * as React from "react";

import { Breakable } from "./breaks";
import { FIELD_CLASS, RULE_CHANGE_CLASS, RULE_CHANGES_CLASS, SENTENCE_CLASS } from "./ruleChanges";
import { ReadText } from "./schemaRules";
import { describeRead } from "./schemaNodes";
import { ValueParts } from "./value";

/** What every issue has for its message, one about any other key of an object that key besides */
const ALWAYS_THERE = ["refine", "title", "key"];

/** The names in a message that nothing says anything for yet, as `{{` and `}}` are but braces */
export function getUnsaidNames(message: unknown, values: object): string[] {
  const names = String(message ?? "").matchAll(/\{\{|\}\}|\{([^{}]*)\}/g);
  const missing = [...names].flatMap(([, name]) =>
    name && !ALWAYS_THERE.includes(name) && !(name in values) ? [name] : [],
  );
  return [...new Set(missing)];
}

/** A line of what a message has a name for, as its editor has it as well */
export function IssueValueLine(props: { name: React.ReactNode; children: React.ReactNode }) {
  return (
    <li data-part="property" className={RULE_CHANGE_CLASS}>
      <span className={`${FIELD_CLASS} font-mono text-xs leading-6 [overflow-wrap:anywhere]`}>
        {props.name}
      </span>
      <div className={SENTENCE_CLASS}>{props.children}</div>
    </li>
  );
}

export const NothingYet = () => <span className="text-faint">nothing yet</span>;

/** What a message says for each of its names: a value, or where that is read from */
export function IssueValues(props: { values: Record<string, unknown>; unsaid: string[] }) {
  return (
    <ul className={`${RULE_CHANGES_CLASS} text-muted`}>
      {Object.entries(props.values).map(([name, value]) => (
        <IssueValueLine key={name} name={<Breakable name={name} />}>
          {describeRead(value) ? (
            <span className="min-w-0">
              <ReadText read={value} />
            </span>
          ) : (
            <div className="min-w-0 text-xs">
              <ValueParts value={value} />
            </div>
          )}
        </IssueValueLine>
      ))}
      {props.unsaid.map((name) => (
        <IssueValueLine key={name} name={<Breakable name={name} />}>
          <NothingYet />
        </IssueValueLine>
      ))}
    </ul>
  );
}
