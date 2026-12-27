import * as React from "react";

import { Icon } from "./icons";
import {
  getMutationEntries,
  getReached,
  getReachedIn,
  readKey,
  tellMissing,
  type Reached,
} from "./mutationPath";
import {
  CHANGES_CLASS,
  NAME_CLASS,
  NUMBER_CLASS,
  NUMBERED_CHANGES_CLASS,
  TIGHT_CLASS,
  TIGHT_NAME_CLASS,
  PathText,
  ValueParts,
  WIDE_CLASS,
} from "./value";
import { getShape } from "./valueShape";

const DefinitionContext = React.createContext<unknown>(undefined);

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

/** The same for what a feature sets by a key such as `hero.title`, which has the variable in it */
export function useMissingKey() {
  const definition = React.useContext(DefinitionContext);
  const getMissing = useMissing();
  return (key: string) => {
    const [name, path] = readKey(definition, key) || [];
    return path ? getMissing(path, name) : undefined;
  };
}

/** Under a change that does nothing, so that nobody takes it for one that does */
export const Missing = (props: { children: string }) => (
  <p className="flex items-start gap-1.5 font-sans text-xs leading-6 text-warning">
    <Icon name="warning" className="mt-1.5 h-3 w-3" />
    {props.children}, so this changes nothing
  </p>
);

/**
 * What a mutation sets: where, as its file writes it, and what is there then, on the same lines as
 * the parts of a value. They have numbers where their order may matter.
 */
export function MutationView(props: {
  value: unknown;
  isUnordered?: boolean;
  /** Of a feature, which one it is made to */
  variable?: string;
}) {
  const getMissing = useMissing();
  const entries = getMutationEntries(props.value);
  if (entries.length === 0) return <ValueParts value={props.value} />;
  const hasNumbers = entries.length > 1 && !props.isUnordered;

  return (
    <ol
      aria-label={props.isUnordered ? undefined : "Mutations in application order"}
      className={hasNumbers ? NUMBERED_CHANGES_CLASS : CHANGES_CLASS}
    >
      {entries.map(([path, value], index) => {
        const { kind } = getShape(value);
        const isWide = kind === "table" || kind === "items" || kind === "rows";
        const missing = getMissing(path, props.variable);
        return (
          <li key={index} className="col-span-full grid min-w-0 grid-cols-subgrid items-baseline">
            {hasNumbers && <span className={NUMBER_CLASS}>{index + 1}.</span>}
            <code
              className={`${NAME_CLASS} ${TIGHT_NAME_CLASS} ${hasNumbers ? "pr-6 @max-3xs:pr-0" : ""}`}
            >
              <PathText path={path} />
            </code>
            <div data-mutation-value="" className={isWide ? WIDE_CLASS : TIGHT_CLASS}>
              <ValueParts value={value} />
              {missing && <Missing>{missing}</Missing>}
            </div>
          </li>
        );
      })}
    </ol>
  );
}
