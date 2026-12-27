import * as React from "react";

import type { Change } from "../components/changes";
import { Icon } from "../components/icons";
import { Removed } from "../components/mutations";
import {
  FIELD_CLASS,
  FieldName,
  getRuleValueClass,
  hasParts,
  isOfSame,
  PARTS_LINE_CLASS,
  PARTS_SENTENCE_CLASS,
  RULE_CHANGE_CLASS,
  RULE_CHANGES_CLASS,
  RuleBefore,
  SENTENCE_CLASS,
  tellRuleChange,
} from "../components/ruleChanges";
import { readRuleChange, wordAfter } from "../components/ruleWords";
import { mutationPath } from "../components/schemaNodes";
import type { Path } from "../editable";
import { listChangeable, toRuleAt, toTypedWay, type Changeable, type Way } from "./changeable";
import {
  ADD_CLASS,
  bringIntoView,
  Floating,
  focusFirst,
  INLINE_BUTTON_CLASS,
  OptionList,
  Picker,
  useFloating,
  type Option,
} from "./parts";
import { MissingInput, ReadInput, useNamed } from "./readInput";
import { isRead } from "./reads";
import { getMutatedRuleSchema } from "./rules";
import type { Read, Schema } from "./schemas";
import { useField, useReached, useRead } from "./state";
import { useAdder, ValueInput } from "./valueEditor";
import { RemoveButton } from "./valueInputs";
import { isObject, stepOf } from "./values";
import { useSchemaAt } from "./variables";

/*
 * What a mutation makes of a schema, each change the sentence that it is read as, and each found
 * by the field it is about before what is to become of that.
 */

interface Around {
  /** What has the mutation, whose rules it changes */
  schema: Schema | undefined;
  /** All of what that is in */
  root: Schema;
  at: Path;
  read: Read;
}

const idOfField = ({ name, form }: Pick<Changeable, "name" | "form">) => `${name}#${form ?? ""}`;
const ALL = "all of it";

/** First which field, then what of it. Both can be typed at once, as `tax pattern`. */
function RuleOptions(props: {
  around: Around;
  /** Which field it starts with */
  field?: string;
  chosen?: string;
  onChoose: (way: Way) => void;
}) {
  const { schema, root, read } = props.around;
  const fields = React.useMemo(() => listChangeable(schema, root, read), [schema, root]);
  // A schema that is no object has only itself to change
  const [id, setId] = React.useState(fields.length === 1 ? idOfField(fields[0]) : props.field);
  const field = fields.find((each) => idOfField(each) === id);
  const ways = new Map<string, Way>();
  const toOption = (way: Way, index: number, of: Changeable, isDeeper: boolean): Option => {
    const value = `${way.path} ${of.name} ${index}`;
    ways.set(value, way);
    return isDeeper
      ? { value, label: of.name || ALL, detail: way.says, words: way.words }
      : { value, label: way.says, detail: way.detail, words: way.words, inWords: true };
  };
  const options = field
    ? field.ways.map((way, index) => toOption(way, index, field, false))
    : fields.map(
        (each): Option => ({
          value: idOfField(each),
          label: each.name || ALL,
          detail: each.detail,
          inWords: !each.name,
          isMode: true,
        }),
      );
  const deeper = () =>
    fields.flatMap((each) => each.ways.map((way, index) => toOption(way, index, each, true)));
  // Told apart by what they come from, as another list has another first one
  return (
    <OptionList
      key={id}
      isWide
      label={field ? "What of it?" : "What changes?"}
      options={options}
      listDeeper={field ? undefined : deeper}
      chosen={props.chosen ? options.map(({ value }) => value).filter(isOf(props.chosen)) : []}
      within={
        field && fields.length > 1
          ? { label: field.name || ALL, onLeave: () => setId(undefined) }
          : undefined
      }
      create={(typed) =>
        /[.:]/.test(typed) && toTypedWay(schema, root, typed, read) ? `Change ${typed}` : undefined
      }
      onChoose={(value) => {
        const way = ways.get(value);
        if (way) return props.onChoose(way);
        if (fields.some((each) => idOfField(each) === value)) return setId(value);
        const typed = toTypedWay(schema, root, value, read);
        if (typed) props.onChoose(typed);
      }}
    />
  );
}

const isOf = (path: string) => (value: string) => value.startsWith(`${path} `);

function RulePicker(
  props: React.ComponentProps<typeof RuleOptions> & {
    label: string;
    className: string;
    tip?: string;
    children: React.ReactNode;
  },
) {
  const { label, className, tip, children, onChoose, ...options } = props;
  const floating = useFloating();
  return (
    <>
      <button {...floating.button} data-tip={tip} aria-description={label} className={className}>
        {children}
      </button>
      <Floating {...floating.layer} label={label} isSteady>
        <RuleOptions
          {...options}
          onChoose={(way) => {
            floating.layer.onClose(true);
            onChoose(way);
          }}
        />
      </Floating>
    </>
  );
}

/** What a change puts there, where its sentence has it */
function RuleValue(props: {
  around: Around;
  change: Change;
  onChange: (change: Change, step?: string) => void;
  /** Whether it was only just added, and whether what it reads is chosen next */
  added?: "all" | "read";
  adder: HTMLElement | null;
}) {
  const { around, onChange, added } = props;
  const { root, schema, at, read } = around;
  const [path, value] = props.change;
  const { deed, choices, rule } = readRuleChange(path, value);
  const said = choices?.find(({ isSaid }) => isSaid);
  const setKey = useField(at).definition.set;
  const named = useNamed(rule ?? "", value);
  if (choices && said) {
    return (
      <Picker
        label="Which of them?"
        options={choices.map(({ label, detail }) => ({ value: label, detail, inWords: true }))}
        chosen={[said.label]}
        onChoose={(chosen) => onChange(choices.find(({ label }) => label === chosen)!.change)}
        className={INLINE_BUTTON_CLASS}
      >
        {said.label}
      </Picker>
    );
  }
  if (deed === "remove") return <Removed />;
  const takes = getMutatedRuleSchema(schema, path, root, read);
  const set = (next: unknown) => onChange([path, next], stepOf(value, next));
  const isAsked = (added === "read" && !named.hasLeft) || named.typed !== undefined;
  if (rule && (isAsked || isRead(rule, value))) {
    const shared = { value: value as never, onChange: set, read };
    const initial = typeof value === "number" || Array.isArray(value) ? value : 0;
    return (
      <span className="flex min-w-0 flex-wrap items-baseline gap-x-1.5">
        <ReadInput
          {...shared}
          onClosed={() => isAsked && named.leave()}
          typed={named.typed}
          label={rule}
          rule={rule}
          at={[...at, ...toRuleAt(path)]}
          root={root}
          setKey={setKey}
          initial={initial}
          initiallyOpen={isAsked}
        />
        {isRead(rule, value) && <MissingInput {...shared} schema={takes} initial={initial} />}
      </span>
    );
  }
  return (
    <div
      data-mutation-value=""
      onKeyDownCapture={named.onKeyDownCapture}
      className={
        typeof value === "number"
          ? "min-w-0 text-text [&_*]:!font-sans [&_*]:!text-ui"
          : `${getRuleValueClass(value)} text-text`
      }
    >
      <ValueInput
        isPart
        label={path}
        schema={takes}
        value={value}
        onChange={set}
        read={read}
        adder={props.adder}
        autoFocus={added || named.hasLeft ? "all" : false}
        takes={named.takes}
      />
    </div>
  );
}

function RuleChangeRow(props: {
  around: Around;
  change: Change;
  /** Whether the one above it is of the same field, and has its name */
  isRepeated: boolean;
  onChange: (change: Change, step?: string) => void;
  onRemove: () => void;
  added?: "all" | "read";
}) {
  const { around, onChange } = props;
  const [path, value] = props.change;
  const change = readRuleChange(path, value);
  const [adder, adderPlace] = useAdder();
  const isWide = hasParts(value);
  const said = change.choices?.find(({ isSaid }) => isSaid)?.label;
  const told = [change.field || ALL, said ?? change.before ?? change.name]
    .filter(Boolean)
    .join(" ");
  const remove = (className?: string) => (
    <RemoveButton
      ofPart
      label={`Leave out that ${told}`}
      tip="Remove"
      onClick={props.onRemove}
      className={className}
    />
  );
  return (
    <li data-part="property" className={`${RULE_CHANGE_CLASS} ${isWide ? PARTS_LINE_CLASS : ""}`}>
      <span data-own="" className={FIELD_CLASS}>
        <RulePicker
          label={`What changes, instead of ${told}?`}
          around={around}
          field={idOfField({ name: change.field, form: change.form })}
          chosen={path}
          tip={tellRuleChange(path, around.schema)}
          onChoose={(way) => {
            // The same rule of another field goes on with what it says
            const isSame =
              !change.choices &&
              mutationPath(way.path).rest.join() === mutationPath(path).rest.join() &&
              isObject(way.value) === isObject(value);
            onChange([way.path, isSame ? value : way.value]);
          }}
          className={`${INLINE_BUTTON_CLASS} ${
            props.isRepeated
              ? "opacity-0 hover:opacity-100 focus-visible:opacity-100 aria-expanded:opacity-100"
              : ""
          }`}
        >
          <span className="min-w-0">
            <FieldName change={change} />
          </span>
        </RulePicker>
      </span>
      <div data-own="" className={`flex min-w-0 items-start ${isWide ? PARTS_SENTENCE_CLASS : ""}`}>
        <div
          data-given=""
          className={`${SENTENCE_CLASS} ${isWide ? `flex-1 ${PARTS_SENTENCE_CLASS}` : ""}`}
        >
          <span className="contents" data-tip={tellRuleChange(path, around.schema)}>
            <RuleBefore change={change} />
          </span>
          <RuleValue
            around={around}
            change={props.change}
            onChange={onChange}
            added={props.added}
            adder={isWide ? adder : null}
          />
          {change.after && <span className="shrink-0">{wordAfter(value, change.after)}</span>}
        </div>
        {!isWide && remove("-mr-7 ml-1")}
      </div>
      {isWide && (
        <span data-own="" className="absolute -right-7 top-0 flex">
          {adderPlace}
          {remove()}
        </span>
      )}
    </li>
  );
}

export function RuleChangesEditor(props: {
  at: Path;
  changes: Change[];
  put: (changes: Change[], step?: string) => void;
  /** Which of them is to be said next, by where it goes */
  wanted?: string;
}) {
  const { at, changes, put } = props;
  const page = useRead();
  const { read } = useSchemaAt(at);
  const own = at.slice(0, Math.max(0, at.indexOf("mutations")));
  const around: Around = {
    at: own,
    schema: page(own) as Schema | undefined,
    root: (page([]) || {}) as Schema,
    read,
  };
  const ref = useReached<HTMLDivElement>([...at, "", "add"], () => ":scope > button");
  const [added, setAdded] = React.useState<{ index: number; how: "all" | "read" }>();
  const paths = changes.map(([path]) => path);
  const wanted = props.wanted === undefined ? -1 : paths.lastIndexOf(props.wanted);
  React.useEffect(() => {
    if (added && added.index < changes.length) lead(added.index);
  }, [added]);

  /** On to what it says, unless a field of its own took the keyboard as it came */
  const lead = (index: number) => {
    const line = ref.current?.querySelectorAll(":scope > ul > li")[index];
    if (!line) return;
    if (!line.contains(document.activeElement)) focusFirst(line.querySelector("[data-given]"));
    bringIntoView(line);
  };

  const add = (way: Way) => {
    // Of names in one place there is one object, which has this one as well then
    const index = paths.indexOf(way.path);
    const there = changes[index]?.[1];
    if (isObject(there) && isObject(way.value)) {
      put(
        changes.map((change, position) =>
          position === index ? [way.path, { ...there, ...(way.value as object) }] : change,
        ),
      );
      return setAdded({ index, how: "all" });
    }
    put([...changes, [way.path, way.value]]);
    setAdded({ index: changes.length, how: way.isRead ? "read" : "all" });
  };

  return (
    <div ref={ref}>
      <ul className={`mb-1 empty:hidden ${RULE_CHANGES_CLASS}`}>
        {changes.map((change, index) => (
          <RuleChangeRow
            key={index}
            around={around}
            change={change}
            isRepeated={isOfSame(changes, index)}
            added={
              added?.index === index ? added.how : !added && wanted === index ? "all" : undefined
            }
            onChange={(next, step) => {
              const isOther = next[0] !== change[0];
              put(
                changes.map((each, position) => (position === index ? next : each)),
                step && `change ${index} ${step}`,
              );
              if (isOther) setAdded({ index, how: "all" });
            }}
            onRemove={() => {
              setAdded(undefined);
              put(changes.filter((_, position) => position !== index));
            }}
          />
        ))}
      </ul>
      <RulePicker
        label="What changes?"
        around={around}
        onChoose={add}
        className={`-ml-1.5 ${ADD_CLASS}`}
      >
        <Icon name="plus" className="h-3.5 w-3.5" />
        Add a change
      </RulePicker>
    </div>
  );
}
