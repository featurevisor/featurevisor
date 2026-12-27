import * as React from "react";
import { Link, useLocation, useNavigate, useSearchParams } from "react-router-dom";

import { getSettings, type Setting } from "./changes";
import { CompactValue, DifferenceLines } from "./compactValue";
import { fitsCell } from "./valuePieces";
import { Badge } from "./ui";
import { isBrief, ValueView } from "./value";
import { slugifyFragment } from "./variables";
import { useDefinition } from "./mutations";
import { Icon } from "./icons";
import { ConditionViewToggle, SharedConditionView, useConditionViews } from "./trees";
import { getSettingId, Settings, useSettings } from "./settings";
import { isSame, readMutation } from "./valueShape";
import { Editable, useEditorial, type Path } from "../editable";

type VariationRecord = Record<string, unknown>;

/** Lists the variations that a reader opened, and those that were closed of what starts open */
const OPENED_PARAM = "variables";
const CLOSED_PARAM = "variables-closed";
const OPEN_BY_DEFAULT_LIMIT = 8;

const readList = (searchParams: URLSearchParams, name: string) =>
  new Set((searchParams.get(name) || "").split(",").filter(Boolean));

function writeList(searchParams: URLSearchParams, name: string, values: Set<string>) {
  if (values.size === 0) searchParams.delete(name);
  else searchParams.set(name, [...values].sort().join(","));
}

/** The page's address with a variation opened or closed */
function withOpen(searchParams: URLSearchParams, slug: string, open: boolean) {
  const next = new URLSearchParams(searchParams);
  const [opened, closed] = [OPENED_PARAM, CLOSED_PARAM].map((name) => readList(next, name));
  (open ? opened : closed).add(slug);
  (open ? closed : opened).delete(slug);
  writeList(next, OPENED_PARAM, opened);
  writeList(next, CLOSED_PARAM, closed);
  return next;
}

export function getVariationSlug(variation: VariationRecord) {
  return slugifyFragment(String(variation.value ?? "variation"));
}

function useScrollToHash(dependencies: React.DependencyList) {
  React.useEffect(() => {
    if (typeof window === "undefined" || !window.location.hash) {
      return;
    }

    const targetId = decodeURIComponent(window.location.hash.slice(1));

    if (!targetId) {
      return;
    }

    const frame = window.requestAnimationFrame(() => {
      const targetElement = document.getElementById(targetId);

      if (!targetElement) {
        return;
      }

      targetElement.scrollIntoView({ block: "start" });
    });

    return () => {
      window.cancelAnimationFrame(frame);
    };
  }, dependencies);
}

/** Has the variation open that the address leads into */
function useOpenedByHash(variations: VariationRecord[], searchParams: URLSearchParams) {
  const location = useLocation();
  const navigate = useNavigate();

  React.useEffect(() => {
    const hash = decodeURIComponent(location.hash.slice(1));
    const [, slug] = /^(.+)-variables-.+$/.exec(hash) || [];
    if (!slug || !variations.some((variation) => getVariationSlug(variation) === slug)) return;
    if (readList(searchParams, OPENED_PARAM).has(slug)) return;
    // Keep the anchor while expanding, so the scroll to it still happens afterwards.
    navigate(
      {
        pathname: location.pathname,
        search: `?${withOpen(searchParams, slug, true)}`,
        hash: location.hash,
      },
      { replace: true },
    );
  }, [location.hash, location.pathname, navigate, searchParams, variations]);
}

function VariationValue(props: { value: unknown }) {
  if (typeof props.value === "string") {
    return (
      <span className="font-mono text-ui font-medium text-text [overflow-wrap:anywhere]">
        {props.value}
      </span>
    );
  }

  return <ValueView value={props.value} />;
}

/** Whether a cell of the table has room for all there is to say of a variable */
const fitsTable = ({ entries, overrides }: Setting) =>
  overrides.length === 0 &&
  entries.every(({ path }) => path === "") &&
  entries.every(({ value }) => fitsCell(value));

/**
 * What a variation sets that its column of the table cannot say whole: a value too large for a
 * cell, a change of a part of one, or another one for some of those who get it.
 */
function VariationCard(props: {
  variation: VariationRecord;
  index: number;
  settings: Setting[];
  isOpen: boolean;
  onToggle: () => void;
  setKey?: string;
}) {
  const { settings, isOpen } = props;
  return (
    <section className="card overflow-hidden">
      <h3>
        <button
          type="button"
          className="group/toggle flex w-full min-w-0 cursor-pointer items-center gap-2.5 px-4 py-3 text-left outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent"
          onClick={props.onToggle}
          aria-expanded={isOpen}
        >
          <span
            aria-hidden="true"
            className={`h-2 w-2 shrink-0 rounded-sm ${variationColor(props.index)}`}
          />
          <VariationValue value={props.variation.value} />
          <span className="ml-auto flex items-center gap-2 text-ui text-faint transition-colors group-hover/toggle:text-text">
            {!isOpen && (
              <>
                {settings.length} {settings.length === 1 ? "variable" : "variables"}
              </>
            )}
            <Icon
              name="chevronRight"
              className={`h-3.5 w-3.5 transition-transform ${isOpen ? "rotate-90" : ""}`}
            />
          </span>
        </button>
      </h3>
      {isOpen && (
        <div className="border-t border-border p-4">
          <Settings
            settings={settings}
            at={["variations", props.index]}
            idPrefix={getVariationSlug(props.variation)}
            setKey={props.setKey}
          />
        </div>
      )}
    </section>
  );
}

export function FeatureVariationsList(props: { variations: VariationRecord[]; setKey?: string }) {
  const [searchParams, setSearchParams] = useSearchParams();
  const location = useLocation();
  const definition = useDefinition();
  const hasViews = useConditionViews();

  useOpenedByHash(props.variations, searchParams);
  useScrollToHash([props.variations.length, searchParams.toString(), location.hash]);

  const cards = props.variations.map((variation, index) => ({
    variation,
    index,
    settings: getSettings(definition, variation).filter((setting) => !fitsTable(setting)),
  }));
  if (cards.every(({ settings }) => settings.length === 0)) return null;
  const hasConditions = cards.some(({ settings }) =>
    settings.some(({ overrides }) => overrides.length > 0),
  );

  return (
    <SharedConditionView.Provider value>
      <section className="space-y-3">
        <div className="flex items-center justify-between gap-4">
          <h2 className="section-title">In full</h2>
          {hasViews && hasConditions && <ConditionViewToggle />}
        </div>
        {cards.map(({ variation, index, settings }) => {
          if (settings.length === 0) return null;
          const slug = getVariationSlug(variation);
          const isOpen =
            readList(searchParams, OPENED_PARAM).has(slug) ||
            (settings.length <= OPEN_BY_DEFAULT_LIMIT &&
              !readList(searchParams, CLOSED_PARAM).has(slug));

          return (
            <VariationCard
              key={String(variation.value ?? index)}
              variation={variation}
              index={index}
              settings={settings}
              isOpen={isOpen}
              onToggle={() => setSearchParams(withOpen(searchParams, slug, !isOpen))}
              setKey={props.setKey}
            />
          );
        })}
      </section>
    </SharedConditionView.Provider>
  );
}

function hasOwn(value: unknown, key: string) {
  return Boolean(value) && Object.prototype.hasOwnProperty.call(value, key);
}

function getDescription(variation: VariationRecord) {
  return typeof variation.description === "string" ? variation.description.trim() : "";
}

/**
 * A feature's variations, a line for each below how they split people: what it is called, its share
 * and what it is. What they set is compared in a table of its own.
 */
export function VariationRows(props: {
  variations: VariationRecord[];
  /** The variation it still has while the feature is disabled */
  whenDisabled?: unknown;
}) {
  const weights = props.variations.map(({ weight }) => Number(weight) || 0);
  return (
    <div className="card @container">
      <div className="p-4">
        <Editable kind="weights" at={["variations"]} bare>
          <ShareBar items={weights.map((weight) => ({ weight }))} />
        </Editable>
      </div>
      <div className="divide-y divide-border border-t border-border">
        {props.variations.map((variation, index) => {
          const at = ["variations", index];
          return (
            <Editable key={index} kind="row" at={at} what="variation">
              <div className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-4 px-4 py-2.5 text-ui leading-5 @xl:grid-cols-[14rem_3.5rem_minmax(0,1fr)]">
                <div className="flex min-w-0 gap-2.5">
                  <span
                    aria-hidden="true"
                    className={`mt-1.5 h-2 w-2 shrink-0 rounded-sm ${variationColor(index)}`}
                  />
                  <span className="min-w-0 font-mono text-text [overflow-wrap:anywhere]">
                    <Editable kind="name" at={at} what="variation">
                      {String(variation.value)}
                    </Editable>
                  </span>
                </div>
                <div className="text-right tabular-nums text-text">
                  <Editable kind="weight" at={at}>
                    {weights[index]}%
                  </Editable>
                </div>
                <div className="col-span-full flex min-w-0 flex-wrap items-baseline gap-x-2 pl-4.5 text-muted @xl:col-span-1 @xl:pl-0">
                  {props.whenDisabled !== undefined && props.whenDisabled === variation.value && (
                    <span data-tip="Given while the feature is disabled">
                      <Badge>when disabled</Badge>
                    </span>
                  )}
                  <Editable
                    kind="text"
                    at={[...at, "description"]}
                    label="description"
                    offer="with-row"
                  >
                    {getDescription(variation)}
                  </Editable>
                </div>
              </div>
            </Editable>
          );
        })}
      </div>
    </div>
  );
}

/** As many changes of a value as a cell has room for */
const MOST_CHANGES = 2;

/** What is too much for a cell, as much as it has room for, and leads to the whole of it */
function SettingBrief(props: { setting: Setting; defaultValue: unknown }) {
  const { entries, overrides } = props.setting;
  const whole = entries.find(({ path }) => path === "");
  const changes = entries.filter(({ path }) => path !== "");
  return (
    <span className="block text-xs leading-5 underline-offset-2 group-hover/cell:underline">
      {whole && (
        <span className="block">
          {isSame(whole.value, props.defaultValue) ? (
            <span className="text-faint">same as default</span>
          ) : (
            <CompactValue value={whole.value} />
          )}
        </span>
      )}
      <DifferenceLines
        differences={changes.map(({ path, value }) => readMutation(path, value))}
        most={MOST_CHANGES}
      />
      {overrides.length > 0 && (
        <span className="block text-muted">
          {entries.length === 0 && "default, "}
          {overrides.length} {overrides.length === 1 ? "override" : "overrides"}
        </span>
      )}
    </span>
  );
}

/** In view as the variations scroll by, over the marks that their changes have */
const NAME_COLUMN = "first-column !z-[3]";

/**
 * Every variable against every variation, so "what does treatment get?" is one glance. A value
 * links to its place in the variation below, and defaults are muted.
 */
export function VariableValuesTable(props: {
  variations: VariationRecord[];
  variablesSchema: Record<string, unknown>;
  /** Who checks each variation, by its value. */
  checkedBy?: Map<string, React.ReactNode>;
}) {
  const location = useLocation();
  const isEditorial = useEditorial();
  const definition = useDefinition();
  const settings = props.variations.map(
    (variation) =>
      new Map(getSettings(definition, variation).map((setting) => [setting.name, setting])),
  );
  const names = Object.keys(props.variablesSchema).sort((left, right) => left.localeCompare(right));
  // A variable no variation touches has nothing to compare, so it is a name below the table
  const isSet = (name: string) => settings.some((each) => each.has(name));
  const compared = names.filter((name) => isEditorial || isSet(name));
  const untouched = names.filter((name) => !compared.includes(name));
  const checked = props.variations.some((variation) =>
    props.checkedBy?.has(String(variation.value)),
  );
  const hasTable = compared.length > 0 || checked;
  if (!hasTable && untouched.length === 0) return null;
  const anchor = (id: string) => ({
    pathname: location.pathname,
    search: location.search,
    hash: id,
  });

  return (
    <section>
      <h2 className="section-title mb-3">{names.length > 0 ? "What each sets" : "About each"}</h2>
      {hasTable && (
        <div data-pinned={isBrief(compared) || undefined} className="card overflow-x-auto">
          <table className="w-full text-ui">
            <thead className="caption border-b border-border text-left">
              <tr>
                <th className={`px-3 py-2 font-normal first:pl-4 ${NAME_COLUMN}`}>
                  {compared.length > 0 ? "Variable" : <span className="sr-only">About</span>}
                </th>
                {/* Wide enough for a colour or a word, past which the table scrolls */}
                {compared.length > 0 && <th className="min-w-32 px-3 py-2 font-normal">Default</th>}
                {props.variations.map((variation, index) => (
                  <th key={index} className="min-w-32 px-3 py-2 font-normal text-text last:pr-4">
                    <span className="inline-flex items-center gap-1.5">
                      <span
                        aria-hidden="true"
                        className={`h-2 w-2 shrink-0 rounded-sm ${variationColor(index)}`}
                      />
                      <span className="font-mono">
                        <Editable kind="name" at={["variations", index]} what="variation" again>
                          {String(variation.value)}
                        </Editable>
                      </span>
                    </span>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {compared.map((name) => {
                const schema = props.variablesSchema[name] as Record<string, unknown> | undefined;
                return (
                  <tr key={name}>
                    <td
                      className={`px-3 py-2 first:pl-4 last:pr-4 align-top font-mono text-xs leading-5 text-text ${NAME_COLUMN}`}
                    >
                      {name}
                    </td>
                    <td className="px-3 py-2 first:pl-4 last:pr-4 align-top text-muted">
                      <Editable
                        kind="value"
                        at={["variablesSchema", name, "defaultValue"]}
                        label={`default of ${name}`}
                        cell
                      >
                        {schema && hasOwn(schema, "defaultValue") ? (
                          <CompactValue value={schema.defaultValue} />
                        ) : (
                          <span className="text-faint">none</span>
                        )}
                      </Editable>
                    </td>
                    {props.variations.map((variation, index) => {
                      const slug = getVariationSlug(variation);
                      const setting = settings[index].get(name);
                      // With no card below, a link to this value lands on its cell
                      const isWhole = !setting || fitsTable(setting);
                      return (
                        <td
                          key={index}
                          id={isWhole ? getSettingId(slug, name) : undefined}
                          className="scroll-mt-20 px-3 py-2 align-top last:pr-4 target:bg-accent-surface"
                        >
                          {isWhole ? (
                            <Editable
                              kind="value"
                              at={["variations", index, "variables", name]}
                              label={`${name} of ${String(variation.value)}`}
                              cell
                            >
                              {setting ? (
                                <CompactValue value={setting.entries[0].value} />
                              ) : (
                                <span className="text-xs leading-5 text-faint">default</span>
                              )}
                            </Editable>
                          ) : (
                            <Link
                              to={anchor(getSettingId(slug, name))}
                              className="group/cell block text-text"
                            >
                              <SettingBrief setting={setting} defaultValue={schema?.defaultValue} />
                            </Link>
                          )}
                        </td>
                      );
                    })}
                  </tr>
                );
              })}
              {checked && (
                <tr>
                  <td
                    className={`py-2.5 pl-4 pr-3 align-top leading-6 text-muted ${NAME_COLUMN}`}
                    data-tip="Their conditions check for this variation, so renaming or removing it changes them."
                  >
                    Checked by
                  </td>
                  {compared.length > 0 && <td />}
                  {props.variations.map((variation, index) => (
                    <td key={index} className="px-3 py-2.5 align-top last:pr-4">
                      <div className="flex flex-wrap gap-1">
                        {props.checkedBy?.get(String(variation.value))}
                      </div>
                    </td>
                  ))}
                </tr>
              )}
            </tbody>
          </table>
        </div>
      )}
      {untouched.length > 0 && (
        <p className={`text-ui leading-6 text-muted ${hasTable ? "mt-3" : ""}`}>
          {compared.length > 0
            ? "Every variation leaves these at their default:"
            : "No variation sets a variable, so these keep their default unless a rule says otherwise:"}{" "}
          {untouched.map((name, index) => (
            <React.Fragment key={name}>
              {index > 0 && ", "}
              <Link
                to={{ pathname: "../variables", hash: slugifyFragment(name) }}
                className="font-mono text-xs text-text hover:text-primary hover:underline"
              >
                {name}
              </Link>
            </React.Fragment>
          ))}
        </p>
      )}
    </section>
  );
}

// The hues of the logo and the website, clear of the green, amber and red that mean status
const WEIGHT_COLORS = [
  "bg-sky-500",
  "bg-violet-400",
  "bg-teal-400",
  "bg-pink-400",
  "bg-indigo-400",
  "bg-slate-400",
];

/** A variation's colour, from its place among the variations shown together */
export function variationColor(index: number) {
  return WEIGHT_COLORS[Math.max(0, index) % WEIGHT_COLORS.length];
}

/** The shares alone. They are people, so in ticks as every rollout is, though of any number. */
export function ShareBar(props: {
  items: Array<{ weight: number; muted?: boolean }>;
  /** On top of the bar */
  children?: React.ReactNode;
}) {
  const total = props.items.reduce((sum, item) => sum + Math.max(0, item.weight), 0);
  return (
    <div className="relative">
      <div aria-hidden="true" className="ticks !w-full flex h-3 [--tick-gap:2px] [--tick:3px]">
        {props.items.map((item, index) =>
          item.weight > 0 ? (
            <div
              key={index}
              className={item.muted ? "bg-slate-300" : variationColor(index)}
              style={{ width: `${total > 0 ? (item.weight / total) * 100 : 0}%` }}
            />
          ) : null,
        )}
      </div>
      {props.children}
    </div>
  );
}

/** The shares with what each is on a line below them */
export function AllocationBar(props: {
  items: Array<{
    label: React.ReactNode;
    weight: number;
    /** The weight in words, unless as a percentage */
    shown?: React.ReactNode;
    muted?: boolean;
  }>;
  /** On top of the bar */
  children?: React.ReactNode;
  /** What holds an item below the bar, where there is more to one than reading it */
  Item?: React.ComponentType<{ index: number; className: string; children: React.ReactNode }>;
}) {
  const { Item } = props;

  return (
    <div className="space-y-2.5">
      <ShareBar items={props.items}>{props.children}</ShareBar>
      <ul className="flex flex-wrap gap-x-6 gap-y-1 text-ui">
        {props.items.map((item, index) => {
          const className = "inline-flex items-center gap-2";
          const content = (
            <>
              <span
                className={`h-2 w-2 shrink-0 rounded-sm ${
                  item.muted ? "bg-slate-300" : variationColor(index)
                }`}
              />
              <span className="text-text">{item.label}</span>
              <span className="tabular-nums text-muted">{item.shown ?? `${item.weight}%`}</span>
            </>
          );
          return Item ? (
            <Item key={index} index={index} className={className}>
              {content}
            </Item>
          ) : (
            <li key={index} className={className}>
              {content}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/** What a force entry gives those it matches, besides variables */
export function ForceOutcome(props: {
  row: Record<string, unknown>;
  at: Path;
  className?: string;
}) {
  const { row } = props;
  const hasEnabled = typeof row.enabled === "boolean";
  const hasVariation = row.variation !== undefined;
  if (!hasEnabled && !hasVariation) return null;

  return (
    <div className={`space-y-1.5 ${props.className || ""}`}>
      <h3 className="caption @2xl:sr-only">Outcome</h3>
      <dl className="grid grid-cols-[3.75rem_minmax(0,1fr)] gap-x-3 text-ui leading-6">
        {hasEnabled && (
          <>
            <dt className="text-faint">Enabled</dt>
            <dd className="font-mono">
              <Editable kind="enabled" at={props.at}>
                <span className={row.enabled ? "text-success" : "text-muted"}>
                  {String(row.enabled)}
                </span>
              </Editable>
            </dd>
          </>
        )}
        {hasVariation && (
          <>
            <dt className="text-faint">Variation</dt>
            <dd className="font-mono text-text [overflow-wrap:anywhere]">
              <Editable kind="variation" at={props.at}>
                {String(row.variation)}
              </Editable>
            </dd>
          </>
        )}
      </dl>
    </div>
  );
}

/**
 * Which variation those get that a rule gives the feature to: one for all of them, a split of its
 * own, or else the feature's. How many get it at all is up to its rollout, and nothing else.
 */
export function RuleVariation(props: {
  row: Record<string, unknown>;
  at: Path;
  /** Those of the feature */
  variations: Array<{ value?: unknown; weight?: unknown }>;
  className?: string;
}) {
  const { row, at } = props;
  const names = props.variations.map(({ value }) => String(value));
  const own = row.variationWeights as Record<string, unknown> | undefined;
  const place = names.indexOf(String(row.variation));
  const toItem = (name: string, weight: unknown) => ({
    label: <span className="font-mono text-xs">{name}</span>,
    weight: Number(weight) || 0,
  });

  return (
    <div className={`space-y-1.5 ${props.className || ""}`}>
      <h3 className="caption @2xl:sr-only">Variation</h3>
      {row.variation !== undefined ? (
        <div className="flex text-ui leading-6">
          <Editable kind="variation" at={at}>
            <span className="flex min-w-0 gap-2">
              {place !== -1 && (
                <span
                  aria-hidden="true"
                  className={`mt-2 h-2 w-2 shrink-0 rounded-sm ${variationColor(place)}`}
                />
              )}
              <span className="min-w-0 text-left font-mono text-text [overflow-wrap:anywhere]">
                {String(row.variation)}
              </span>
            </span>
          </Editable>
        </div>
      ) : (
        // The bar is on one line with the rollout beside it
        <div className="space-y-1.5 @2xl:pt-1.5">
          {own ? (
            <Editable kind="weights" at={[...at, "variationWeights"]}>
              <AllocationBar
                items={orderVariations(Object.keys(own), names).map((name) =>
                  toItem(name, own[name]),
                )}
              />
            </Editable>
          ) : (
            <AllocationBar
              items={props.variations.map(({ weight }, index) => toItem(names[index], weight))}
            />
          )}
          <p className="text-xs text-faint">
            {own ? "Weights of its own" : "From the feature’s weights"}
          </p>
        </div>
      )}
    </div>
  );
}

/** Names in the order the feature has its variations, as their place is what gives them a colour */
export function orderVariations(names: string[], variations: string[]) {
  const placeOf = (name: string) =>
    variations.includes(name) ? variations.indexOf(name) : variations.length;
  return [...names].sort(
    (left, right) => placeOf(left) - placeOf(right) || left.localeCompare(right),
  );
}

/** The variables that a matching rule or force entry sets */
export function RuleValues(props: {
  row: Record<string, unknown>;
  at: Path;
  idPrefix: string;
  setKey?: string;
  className?: string;
}) {
  const settings = useSettings(props.row);
  if (settings.length === 0) return null;

  return (
    <div className={props.className}>
      <h3 className="caption mb-1">Variables</h3>
      <Settings settings={settings} at={props.at} idPrefix={props.idPrefix} setKey={props.setKey} />
    </div>
  );
}
