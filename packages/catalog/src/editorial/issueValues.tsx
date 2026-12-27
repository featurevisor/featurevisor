import * as React from "react";

import { Breakable } from "../components/breaks";
import { Icon } from "../components/icons";
import { getUnsaidNames, IssueValueLine, NothingYet } from "../components/issueValues";
import { RULE_CHANGES_CLASS } from "../components/ruleChanges";
import type { Places } from "../editable";
import { useInputs } from "./conditions";
import { ADD_CLASS, EditArea, ICON_BUTTON_CLASS, INLINE_BUTTON_CLASS, openInPlace } from "./parts";
import { ReadInput } from "./readInput";
import { ANY_VALUE, getSource } from "./reads";
import { renameKey } from "./references";
import { useField, useOpened, useRead, useReader } from "./state";
import { NameInput } from "./texts";
import { ValueInput } from "./valueEditor";
import { ASIDE, RemoveButton } from "./valueInputs";
import { isObject, omit, stepOf, type Value } from "./values";
import type { Schema } from "./schemas";

/** Where the value of a name that has none yet is asked for */
const NOTHING = "";

/**
 * What an issue's message says for its names, each a value that is written here or read from the
 * form or from around it. A name in the message that has none yet has its line already.
 */
export function IssueValuesControl({
  at,
  children,
}: Places["issueValues"] & React.PropsWithChildren) {
  const field = useField<Value | undefined>(at);
  const page = useRead();
  const read = useReader(field.definition.set);
  const inputs = useInputs(at);
  const values = isObject(field.value) ? field.value : {};
  const unsaid = getUnsaidNames(page([...at.slice(0, -1), "message"]), values);
  const [open, setOpen] = React.useState(false);
  // The one that where it is read from is asked for next
  const [asked, setAsked] = React.useState<string>();
  // The one that was only just written here, which goes on being typed
  const [written, setWritten] = React.useState<string>();
  const [isNaming, setNaming] = React.useState(false);
  useOpened(at, () => {
    setOpen(true);
    if (unsaid.length > 0) setAsked(unsaid[0]);
    else setNaming(true);
  });
  const root = (page([]) || {}) as Schema;

  /** Another of them, where none is left as none of them is */
  const put = (next: Value, step?: string) =>
    field.set(Object.keys(next).length > 0 ? next : undefined, step);

  const line = (name: string) => {
    const value = values[name];
    const isSaid = value !== undefined;
    const isReading = asked === name || Object.keys(getSource(value)).length > 0;
    const set = (next: unknown) => {
      setAsked(undefined);
      setWritten(name);
      put({ ...values, [name]: next }, stepOf(value, next));
    };
    return (
      <IssueValueLine
        key={name}
        name={
          <Name
            name={name}
            taken={Object.keys(values)}
            onRename={isSaid ? (to) => put(renameKey(values, name, to) as Value) : undefined}
          />
        }
      >
        {isReading || !isSaid ? (
          <span className="flex min-w-0 flex-wrap items-baseline gap-x-1.5">
            <ReadInput
              key={String(asked === name)}
              label={name}
              rule={ANY_VALUE}
              at={at}
              root={root}
              inputs={inputs}
              value={isSaid ? value : NOTHING}
              onChange={set}
              read={read}
              setKey={field.definition.set}
              initial={NOTHING}
              initiallyOpen={asked === name}
              empty={<NothingYet />}
            />
          </span>
        ) : (
          <>
            <div data-given="" className="min-w-0 text-xs text-text">
              <ValueInput
                isPart
                label={name}
                schema={undefined}
                value={value}
                onChange={set}
                read={read}
                autoFocus={value === NOTHING ? "all" : written === name}
              />
            </div>
            <button
              type="button"
              aria-label={`Read ${name} from elsewhere`}
              data-tip="Read it from elsewhere"
              {...ASIDE}
              onClick={() => setAsked(name)}
              className={`with-part self-start ${ICON_BUTTON_CLASS}`}
            >
              <Icon name="link" className="h-3.5 w-3.5" />
            </button>
          </>
        )}
        {isSaid && (
          <RemoveButton
            ofPart
            label={`Remove ${name}`}
            onClick={() => put(omit(values, name))}
            className="self-start"
          />
        )}
      </IssueValueLine>
    );
  };

  return (
    <EditArea
      label="Edit the values of its message"
      field={field}
      open={open || (field.value !== undefined && Object.keys(values).length === 0)}
      setOpen={(next, event) => {
        if (next && event) openInPlace(event, () => setOpen(true));
        else setOpen(next);
        if (!next) {
          setAsked(undefined);
          setNaming(false);
        }
      }}
      editor={() => (
        <>
          <ul className={`${RULE_CHANGES_CLASS} text-muted empty:hidden`}>
            {[...Object.keys(values), ...unsaid].map(line)}
          </ul>
          {isNaming ? (
            <span className="font-mono text-xs leading-6">
              <NameInput
                label="Its name in the message"
                value=""
                taken={Object.keys(values)}
                onDone={(name) => {
                  setNaming(false);
                  if (!name) return;
                  put({ ...values, [name]: NOTHING });
                  setAsked(name);
                }}
              />
            </span>
          ) : (
            <button
              type="button"
              onClick={() => setNaming(true)}
              className={`-ml-1.5 mt-1 ${ADD_CLASS}`}
            >
              <Icon name="plus" className="h-3.5 w-3.5" />
              Add a value
            </button>
          )}
        </>
      )}
    >
      {children}
    </EditArea>
  );
}

/** What a message calls it, which can be another name */
function Name(props: { name: string; taken: string[]; onRename?: (name: string) => void }) {
  const { name, onRename } = props;
  const [isNaming, setNaming] = React.useState(false);
  if (!onRename) return <Breakable name={name} />;
  if (isNaming) {
    return (
      <NameInput
        label="Its name in the message"
        value={name}
        taken={props.taken}
        onDone={(next) => {
          setNaming(false);
          if (next) onRename(next);
        }}
      />
    );
  }
  return (
    <button
      type="button"
      data-tip="Rename"
      aria-label={`Rename ${name}`}
      onClick={() => setNaming(true)}
      className={`${INLINE_BUTTON_CLASS} [overflow-wrap:anywhere]`}
    >
      <Breakable name={name} />
    </button>
  );
}
