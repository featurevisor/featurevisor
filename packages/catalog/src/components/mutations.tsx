import * as React from "react";

import { Breakable } from "./breaks";
import { isOrdered, readChange, type Deed } from "./changes";
import { Icon } from "./icons";
import type { IconName } from "./iconSets/shapes";
import {
  getMutationEntries,
  getReached,
  getReachedIn,
  tellMissing,
  type Reached,
} from "./mutationPath";
import {
  CHANGE_CLASS,
  CHANGES_CLASS,
  NAME_CLASS,
  NUMBER_CLASS,
  NUMBERED_CHANGES_CLASS,
  partAt,
  TIGHT_CHANGE_CLASS,
  ValueParts,
  WIDE_CHANGE_CLASS,
  type Base,
} from "./value";
import { isLarge } from "./valueShape";

const DefinitionContext = React.createContext<unknown>(undefined);

/** The definition that is shown, for what is said of one part of it by another */
export const useDefinition = () => React.useContext(DefinitionContext);

/** Has every change below be looked at in the definition it is part of */
export const ChangesOf = (props: React.PropsWithChildren<{ definition: unknown }>) => (
  <DefinitionContext.Provider value={props.definition}>{props.children}</DefinitionContext.Provider>
);

/**
 * Says what a change does not find where it goes, as it does nothing then. Within a feature it is
 * told which variable it is of.
 */
export function useMissing() {
  const definition = React.useContext(DefinitionContext);
  return React.useMemo(() => {
    const known = new Map<string | undefined, Reached | undefined>();
    return (path: string, variable?: string) => {
      if (!known.has(variable)) {
        known.set(
          variable,
          variable === undefined ? getReached(definition) : getReachedIn(definition, variable),
        );
      }
      const reached = known.get(variable);
      return reached && tellMissing(reached, path);
    };
  }, [definition]);
}

/** Under a change that does nothing, so that nobody takes it for one that does */
export const Missing = (props: { children: string }) => (
  <p className="flex items-start gap-1.5 font-sans text-xs leading-6 text-warning">
    <Icon name="warning" className="mt-1.5 h-3 w-3" />
    {props.children}, so this changes nothing
  </p>
);

const SIGNS: Record<Deed, [icon: IconName, said: string]> = {
  set: ["arrowRight", "becomes"],
  add: ["plus", "with"],
  take: ["minus", "without"],
  remove: ["minus", ""],
};

/** What a change does there, as every change of the Catalog has it: another value, more or less */
export function Sign(props: { deed: Deed; className?: string }) {
  const [icon, said] = SIGNS[props.deed];
  return (
    <span className={`inline-flex h-6 items-center self-start text-faint ${props.className || ""}`}>
      <Icon name={icon} className="h-3 w-3" />
      <span className="sr-only">{said}</span>
    </span>
  );
}

/** Where a change goes, with how its file writes that a hover away */
export function Place(props: { path: string }) {
  const { place, side } = readChange(props.path);
  const isWritten = place === props.path;
  return (
    <span data-tip={isWritten ? undefined : props.path || undefined}>
      {side && <span className="font-sans text-faint">{side} </span>}
      <Breakable name={place} />
    </span>
  );
}

/** Instead of what a change puts there, for one that only takes away */
export const Removed = () => <span className="font-sans text-ui text-muted">removed</span>;

/** One change on a line of its own: where, what it does there, and with what */
export function ChangeLine(props: {
  path: string;
  value: unknown;
  /** Where the order of all of them matters */
  number?: number;
  missing?: string;
  /** What the value is that it changes */
  base?: Base;
}) {
  const { path, value, number, missing, base } = props;
  const { deed, place } = readChange(path);
  const isWide = isLarge(value);
  return (
    <li className={CHANGE_CLASS}>
      {number !== undefined && <span className={NUMBER_CLASS}>{number}.</span>}
      <code className={`${NAME_CLASS} ${place ? "pr-3" : ""}`}>
        <Place path={path} />
      </code>
      <Sign deed={deed} className="pr-2.5" />
      <div data-mutation-value="" className={isWide ? WIDE_CHANGE_CLASS : TIGHT_CHANGE_CLASS}>
        {deed === "remove" ? <Removed /> : <ValueParts value={value} base={partAt(base, path)} />}
        {missing && <Missing>{missing}</Missing>}
      </div>
    </li>
  );
}

/** What an override comes to that has yet to say what differs */
export const ChangesNothing = () => (
  <span className="text-xs leading-6 text-faint">changes nothing</span>
);

/**
 * What a mutation changes, a line for each: where, and what is there then. They have numbers only
 * where another order would come to something else.
 */
export function MutationView(props: {
  value: unknown;
  /** Of a feature, which one it is made to */
  variable?: string;
  base?: Base;
}) {
  const getMissing = useMissing();
  const entries = getMutationEntries(props.value);
  if (entries.length === 0) return <ChangesNothing />;
  const hasNumbers = isOrdered(entries.map(([path]) => path));

  return (
    <ol
      aria-label="Mutations in application order"
      className={hasNumbers ? NUMBERED_CHANGES_CLASS : CHANGES_CLASS}
    >
      {entries.map(([path, value], index) => (
        <ChangeLine
          key={index}
          path={path}
          value={value}
          number={hasNumbers ? index + 1 : undefined}
          missing={getMissing(path, props.variable)}
          base={props.base}
        />
      ))}
    </ol>
  );
}
