import * as React from "react";

import { Breakable } from "./breaks";
import type { Change } from "./changes";
import { getMutationEntries, getPlace } from "./mutationPath";
import { ChangesNothing, Removed, Sign } from "./mutations";
import { readRuleChange, wordAfter, type RuleChange } from "./ruleWords";
import { readRule } from "./schemaRules";
import { tellBrief, ValueParts } from "./value";
import { isEntries, isLarge } from "./valueShape";

export const RULE_CHANGES_CLASS =
  "grid min-w-0 grid-cols-[fit-content(45%)_minmax(0,1fr)] pr-7 text-ui leading-6";
export const RULE_CHANGE_CLASS =
  "relative col-span-full grid min-w-0 grid-cols-subgrid items-baseline";
export const FIELD_CLASS = "min-w-0 pr-4";
/*
 * Where a card is so narrow that its labels are above what they label, a value that has no room
 * beside its words goes under them, and one that has parts of its own under all of its line.
 */
export const SENTENCE_CLASS = "flex min-w-0 items-baseline gap-x-1.5 text-muted @max-lg:flex-wrap";
export const PARTS_LINE_CLASS =
  "@max-lg:flex @max-lg:flex-wrap @max-lg:gap-x-1.5 @max-lg:[&>:first-child]:-mr-1.5";
export const PARTS_SENTENCE_CLASS = "@max-lg:contents";
const VALUE_CLASS = "min-w-0 text-xs leading-6";
/** Whether a value has parts that are read below each other */
export const hasParts = (value: unknown) => isEntries(value) || isLarge(value);
export const getRuleValueClass = (value: unknown) =>
  hasParts(value) ? `${VALUE_CLASS} flex-1 @max-lg:basis-full @max-lg:pl-3` : VALUE_CLASS;

/** The field that a change is about, by the names on the way to it */
export function FieldName({ change }: { change: RuleChange }) {
  return (
    <>
      {change.field ? (
        <code className="font-mono text-xs text-text [overflow-wrap:anywhere]">
          <Breakable name={change.field} />
        </code>
      ) : (
        <span className="text-text">all of it</span>
      )}
      {change.form !== undefined && <span className="text-faint"> in form {change.form}</span>}
    </>
  );
}

/** What stands before what a change puts there */
export function RuleBefore({ change }: { change: RuleChange }) {
  const { before, name, deed, hasSign } = change;
  return (
    <>
      {before && <span className="shrink-0">{before}</span>}
      {name && <code className="min-w-0 font-mono text-xs [overflow-wrap:anywhere]">{name}</code>}
      {hasSign && deed !== "remove" && <Sign deed={deed} className="px-0.5" />}
    </>
  );
}

/** How the file writes a change, and what there is without it, for who points at it */
export function tellRuleChange(path: string, schema: unknown): string {
  const now = /:[A-Za-z]+$/.test(path) ? undefined : getPlace(schema, path);
  return now === undefined ? path : `${path}, otherwise ${tellBrief(now)}`;
}

/** Whether a change is of the same field as the one above it, which has its name */
export const isOfSame = (changes: Change[], index: number) => {
  if (index === 0) return false;
  const [now, before] = [changes[index], changes[index - 1]].map((change) =>
    readRuleChange(...change),
  );
  return now.field === before.field && now.form === before.form;
};

function RuleChangeLine(props: { change: Change; schema: unknown; isRepeated: boolean }) {
  const [path, value] = props.change;
  const change = readRuleChange(path, value);
  const tip = tellRuleChange(path, props.schema);
  const said = change.choices?.find(({ isSaid }) => isSaid)?.label;
  const read = change.rule && readRule(change.rule, value);
  const isWide = hasParts(value);
  return (
    <li className={`${RULE_CHANGE_CLASS} ${isWide ? PARTS_LINE_CLASS : ""}`}>
      <span className={FIELD_CLASS} data-tip={tip}>
        <span className={props.isRepeated ? "opacity-0" : undefined}>
          <FieldName change={change} />
        </span>
      </span>
      {said || read ? (
        <span className="min-w-0 text-muted [overflow-wrap:anywhere]" data-tip={tip}>
          {said ?? read}
        </span>
      ) : (
        <div className={`${SENTENCE_CLASS} ${isWide ? PARTS_SENTENCE_CLASS : ""}`}>
          <span className="contents" data-tip={tip}>
            <RuleBefore change={change} />
          </span>
          {change.deed === "remove" ? (
            <Removed />
          ) : typeof value === "number" ? (
            <span className="text-text">{value}</span>
          ) : (
            <div data-mutation-value="" className={getRuleValueClass(value)}>
              <ValueParts value={value} />
            </div>
          )}
          {change.after && <span className="shrink-0">{wordAfter(value, change.after)}</span>}
        </div>
      )}
    </li>
  );
}

/** What a mutation makes of a schema's rules, each as the sentence that its page has for the rule */
export function RuleChangesView(props: { value: unknown; schema: unknown }) {
  const changes = getMutationEntries(props.value) as Change[];
  if (changes.length === 0) return <ChangesNothing />;
  return (
    <ul className={RULE_CHANGES_CLASS}>
      {changes.map((change, index) => (
        <RuleChangeLine
          key={index}
          change={change}
          schema={props.schema}
          isRepeated={isOfSame(changes, index)}
        />
      ))}
    </ul>
  );
}
