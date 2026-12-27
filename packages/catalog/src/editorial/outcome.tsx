import * as React from "react";

import { AllocationBar, ShareBar } from "../components/variations";
import type { Path, Places } from "../editable";
import { moveItem } from "./arrange";
import { ChangeMark, type Marked } from "./marks";
import { INLINE_BUTTON_CLASS, NumberText, Picker, Problems } from "./parts";
import { parsePercentage } from "./rollout";
import { Grip, useSortable } from "./sortable";
import { pairItems } from "./merge";
import { useField, useReached, useRead, type Field } from "./state";
import { getNames, NameControl } from "./texts";
import { isObject, type Value } from "./values";
import { moveEnd, round, setWeight, sum } from "./weights";

/** Whether those a rule matches get the feature, which they do unless it says otherwise */
export function EnabledControl({ at, children }: Places["enabled"] & React.PropsWithChildren) {
  const field = useField<boolean>([...at, "enabled"]);
  const ref = useReached<HTMLSpanElement>([...at, "enabled"], () => "button[role=switch]");
  const isOn = field.value !== false;
  // Rules enable whoever they match, and one that says so all the same is from before
  if (at[0] !== "force" && field.value === undefined) return children;
  return (
    <span ref={ref} className="relative">
      <ChangeMark field={field} was={field.original === false ? "false" : "true"} />
      <button
        type="button"
        role="switch"
        aria-checked={isOn}
        aria-label="Enabled"
        data-tip={at[0] === "force" ? `Change to ${!isOn}` : "Leave it out, as rules do"}
        onClick={() => field.set(at[0] === "force" ? !isOn : undefined)}
        className={INLINE_BUTTON_CLASS}
      >
        {children}
      </button>
      <Problems field={field} />
    </span>
  );
}

export function VariationControl({ at, children }: Places["variation"] & React.PropsWithChildren) {
  const field = useField<string>([...at, "variation"]);
  const names = getNames(useRead()(["variations"]), "value");
  return (
    <span className="relative inline-flex max-w-full">
      <ChangeMark field={field} was={field.original} />
      <Picker
        label="Which variation do they get?"
        options={[
          ...names.map((name) => ({ value: name })),
          { value: "", label: "none", detail: "by weight, as everyone else" },
        ]}
        chosen={field.value === undefined ? [] : [field.value]}
        onChoose={(name) => field.set(name || undefined)}
        className={INLINE_BUTTON_CLASS}
      >
        {children}
      </Picker>
    </span>
  );
}

interface Share {
  name: string;
  weight: number;
}

const isMap = (value: unknown): value is Record<string, number> => isObject(value);

/** A feature's own variations have their weights, and a rule has a weight for each by its name */
function readShares(value: unknown): Share[] {
  if (Array.isArray(value)) {
    return (value as Value[]).map((each) => ({
      name: String(each.value),
      weight: Number(each.weight) || 0,
    }));
  }
  return isMap(value)
    ? Object.keys(value)
        .sort((left, right) => left.localeCompare(right))
        .map((name) => ({ name, weight: Number(value[name]) || 0 }))
    : [];
}

function writeShares(value: unknown, shares: Share[]): unknown {
  if (Array.isArray(value)) {
    return (value as Value[]).map((each, index) =>
      each.weight === undefined && shares[index].weight === 0
        ? each
        : { ...each, weight: shares[index].weight },
    );
  }
  return Object.fromEntries(
    Object.keys(value as object).map((name) => [
      name,
      shares.find((share) => share.name === name)!.weight,
    ]),
  );
}

/** How variations split people, always all of them: what one gets more of, others have less of */
export function useShares(at: Path) {
  const field = useField(at);
  const shares = readShares(field.value);
  const weights = shares.map(({ weight }) => weight);
  const set = (next: number[]) =>
    field.update(
      (now) =>
        writeShares(
          now,
          shares.map(({ name }, index) => ({ name, weight: next[index] })),
        ),
      "weights",
    );
  return { field, shares, weights, set };
}

type Shares = Omit<ReturnType<typeof useShares>, "field">;

function ShareText({ shares, weights, set, index }: Shares & { index: number }) {
  const { name, weight } = shares[index];
  return (
    <NumberText
      label={`Weight of ${name}`}
      value={weight}
      parse={parsePercentage}
      takes="From 0 to 100"
      onChange={(next) => set(setWeight(weights, index, next))}
      onStep={(from, step) => Math.max(0, Math.min(100, round(from + step)))}
      suffix="%"
    />
  );
}

/** The share of one variation, on the line that it has to itself */
export function WeightControl({ at }: Places["weight"] & React.PropsWithChildren) {
  const index = Number(at[at.length - 1]);
  const ref = useReached<HTMLSpanElement>([...at, "weight"], () => "textarea");
  const all = useShares(at.slice(0, -1));
  return (
    <span ref={ref}>
      {/* It may be gone from the list a moment before its line is */}
      {all.shares[index] && <ShareText {...all} index={index} />}
    </span>
  );
}

/** Shares are typed below the bar, or their ends dragged along it */
export function WeightsControl({ at, bare }: Places["weights"] & React.PropsWithChildren) {
  const all = useShares(at);
  const { field, shares, weights } = all;
  const was = readShares(field.original);
  const total = sum(weights);
  // A feature's own have names to change, and an order, which who gets which goes by
  const isOwn = Array.isArray(field.value);
  const ends = <ShareEnds {...all} />;

  return (
    <div className="relative">
      <ChangeMark
        field={{
          ...field,
          ...(bare
            ? // The rows below have marks of their own for what is new, moved or called otherwise
              getSplitChange(field)
            : {
                changed: field.changed && !sameShares(shares, was),
                // The shares alone, and only between the same ones
                putBack: sameNames(shares, was)
                  ? () => field.update((now) => writeShares(now, inOrder(was, shares)))
                  : undefined,
              }),
        }}
        was={was.map(({ name, weight }) => `${name} ${weight}%`).join(", ")}
      />
      {bare ? (
        <ShareBar items={shares}>{ends}</ShareBar>
      ) : (
        <AllocationBar
          Item={isOwn && shares.length > 1 ? OrderedShare : undefined}
          items={shares.map(({ name, weight }, index) => ({
            label: (
              <span className="font-mono text-xs">
                {isOwn ? (
                  <NameControl at={[...at, index]} what="variation" again>
                    {name}
                  </NameControl>
                ) : (
                  name
                )}
              </span>
            ),
            weight,
            shown: <ShareText {...all} index={index} />,
          }))}
        >
          {ends}
        </AllocationBar>
      )}
      {total !== 100 && shares.length > 0 && (
        <p className="mt-2 text-xs text-warning">They come to {total}%, and not to 100%.</p>
      )}
      <Problems field={field} />
    </div>
  );
}

/** Where one share ends and the next begins, over the bar that shows them */
function ShareEnds({ shares, weights, set }: Shares) {
  const barRef = React.useRef<HTMLDivElement | null>(null);
  const total = sum(weights);
  const ends = weights.slice(0, -1).map((_, index) => sum(weights.slice(0, index + 1)));
  return (
    <div ref={barRef} className="absolute inset-0">
      {total > 0 &&
        ends.map((end, index) => (
          <span
            key={index}
            role="slider"
            tabIndex={0}
            aria-label={`Between ${shares[index].name} and ${shares[index + 1].name}`}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={end}
            style={{ left: `${(end / total) * 100}%` }}
            onPointerDown={(event) => {
              if (event.button === 0) event.currentTarget.setPointerCapture(event.pointerId);
            }}
            onPointerMove={(event) => {
              const bar = barRef.current?.getBoundingClientRect();
              if (!bar || !event.currentTarget.hasPointerCapture(event.pointerId)) return;
              const at = ((event.clientX - bar.left) / bar.width) * 100;
              // Whole percents, or tenths of one while Shift is held
              const parts = event.shiftKey ? 10 : 1;
              set(moveEnd(weights, index, Math.round(at * parts) / parts));
            }}
            onKeyDown={(event) => {
              const step = { ArrowLeft: -1, ArrowRight: 1 }[event.key];
              if (!step) return;
              event.preventDefault();
              set(moveEnd(weights, index, end + step * (event.shiftKey ? 10 : 1)));
            }}
            className="group/end absolute -inset-y-1.5 -ml-2 flex w-4 cursor-ew-resize touch-none justify-center rounded outline-none focus-visible:ring-2 focus-visible:ring-accent"
          >
            <span className="w-[3px] rounded-full bg-text opacity-0 shadow-soft transition-opacity group-hover/end:opacity-100 group-focus-visible/end:opacity-100 group-active/end:opacity-100 pointer-coarse:opacity-100" />
          </span>
        ))}
    </div>
  );
}

/** Whether people are split otherwise than the file has it, and what puts back that alone */
function getSplitChange(field: Field): Pick<Marked, "changed" | "putBack"> {
  const { value, original } = field;
  if (!Array.isArray(value) || !Array.isArray(original)) return { changed: false };
  const pairs = pairItems(original, value, "variations");
  const had = readShares(original).map(({ weight }) => weight);
  const back = readShares(value).map((share, position) => ({
    ...share,
    weight: had[pairs.indexOf(position)] ?? 0,
  }));
  return {
    changed: !sameShares(back, readShares(value)),
    // Not while one is gone that people would have to go back to
    putBack:
      sum(back.map(({ weight }) => weight)) === sum(had)
        ? () => field.update((now) => writeShares(now, back))
        : undefined,
  };
}

/** One of a feature's variations below the bar, whose colour gives way to what it is taken by */
function OrderedShare(props: { index: number; className: string; children: React.ReactNode }) {
  const list = useField<Value[]>(["variations"]);
  const sortable = useSortable({
    label: String(list.value?.[props.index]?.value),
    layout: "words",
    onMove: (from, to) => list.update((now) => moveItem(now || [], from, to)),
  });
  return (
    <li {...sortable.item} className={`group/row relative ${props.className}`}>
      {props.children}
      <Grip {...sortable.grip} className="-left-2 items-center bg-elevated" />
    </li>
  );
}

const inOrder = (shares: Share[], like: Share[]) =>
  like.map(({ name }) => shares.find((share) => share.name === name)!);

const sameNames = (left: Share[], right: Share[]) =>
  left.length === right.length &&
  left.every(({ name }) => right.some((share) => share.name === name));

const sameShares = (left: Share[], right: Share[]) =>
  left.length === right.length &&
  left.every(
    ({ name, weight }, index) => right[index].name === name && right[index].weight === weight,
  );
