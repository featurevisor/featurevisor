import * as React from "react";

import { Editable, useIsEditorial, type Path } from "../editable";
import { applyChanges, type Change } from "./changes";
import { Icon } from "./icons";
import { getMutationEntries } from "./mutationPath";
import { MutationView } from "./mutations";
import {
  CORNER_BUTTON_CLASS,
  CORNER_CLASS,
  ENDS_CLASS,
  getIcons,
  ValueView,
  type Base,
} from "./value";
import { isLarge, isPlain } from "./valueShape";

/** In the corner of changes, or at the end of their last line on a touch screen */
export const CHANGES_CORNER_CLASS = `${CORNER_CLASS} pointer-coarse:absolute pointer-coarse:-bottom-1.5 pointer-coarse:right-[var(--menu,0rem)] pointer-coarse:!mr-0 pointer-coarse:!mt-0`;
/** Around changes with that corner */
export const CHANGES_FRAME_CLASS = `group/value relative pointer-coarse:pr-9 ${ENDS_CLASS} [.card_&]:pointer-coarse:pr-[calc(var(--ends)+2.25rem)]`;

/**
 * What some get of a value, which is all of it or what it changes of the one there is without it,
 * its `base`. Changes are the shorter to read, and what they come to is a press away.
 */
export function Given(props: {
  /** The override it is of, or the row of the feature that says it `of` a variable */
  at: Path;
  of?: string;
  label: string;
  value?: unknown;
  mutate?: unknown;
  base?: Base;
}) {
  const { at, of, value, mutate, base } = props;
  const isChanged = mutate !== undefined;
  // One that changes nothing yet is about to be made of all there is
  const isEditorial = useIsEditorial();
  const [isWhole, setWhole] = React.useState(
    () => isEditorial && isChanged && getMutationEntries(mutate).length === 0,
  );
  const from = value === undefined ? base?.value : value;
  const result = React.useMemo(
    () => (isChanged ? applyChanges(from, getMutationEntries(mutate) as Change[]) : value),
    [isChanged, from, mutate, value],
  );
  // What others make of it is not known here, nor is there more to show of one without parts
  const canBeWhole = isChanged && !isPlain(result) && result !== undefined;
  const isShownWhole = !isChanged || (canBeWhole && isWhole);
  // Within a feature an override is told which variable it is of by where it is
  const variable =
    of ?? (at[at.length - 3] === "variableOverrides" ? at[at.length - 2] : undefined);

  // It stands in another box once it is pressed, where the keyboard goes along
  const toggle = React.useRef<HTMLButtonElement | null>(null);
  const byKeyboard = React.useRef(false);
  React.useEffect(() => {
    if (byKeyboard.current) toggle.current?.focus();
    byKeyboard.current = false;
  }, [isWhole]);
  const corner = canBeWhole && (
    <button
      ref={toggle}
      type="button"
      aria-pressed={isWhole}
      aria-label={`Show all of ${of ?? "the value"}`}
      data-tip={isWhole ? "Show only what differs" : "Show all of it"}
      onClick={(event) => {
        byKeyboard.current = event.detail === 0;
        setWhole(!isWhole);
      }}
      className={`${CORNER_BUTTON_CLASS} ${isWhole ? "bg-raised !text-text !opacity-100" : ""}`}
    >
      <Icon name="unfold" className="h-3.5 w-3.5" />
    </button>
  );

  return (
    // Whoever has it beside something else may give it all the room it takes
    <div data-large={(isShownWhole && isLarge(result)) || undefined} className="min-w-0">
      <Editable
        kind="given"
        at={at}
        of={of}
        label={props.label}
        value={result}
        base={base}
        isWhole={isShownWhole}
        onWhole={setWhole}
        corner={corner}
      >
        {isShownWhole ? (
          <ValueView value={result} base={base} corner={corner} />
        ) : (
          <div className={CHANGES_FRAME_CLASS} style={getIcons(corner ? 1 : 0)}>
            {value !== undefined && <ValueView value={value} base={base} />}
            <MutationView
              value={mutate}
              variable={variable === undefined ? undefined : String(variable)}
              base={base}
            />
            {corner && <div className={CHANGES_CORNER_CLASS}>{corner}</div>}
          </div>
        )}
      </Editable>
    </div>
  );
}
