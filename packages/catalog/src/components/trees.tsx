import * as React from "react";
import { Link } from "react-router-dom";

import { treeToExpression } from "@featurevisor/expressions";
import type { Conditions } from "@featurevisor/types";

import {
  hasConditionViews,
  namesEveryone,
  useConditionView,
  type ConditionView,
} from "../conditionView";
import { Editable } from "../editable";
import { useOptionalCatalog } from "../context/CatalogContext";
import {
  conditionsOf,
  describeConditions,
  parseConditions,
  ConditionOutline,
  type ConditionNode,
} from "./conditionExpression";
import { getEntityRoute } from "../entityTypes";
import {
  colourExpression,
  expressionParts,
  type ExpressionReference,
  type ExpressionTokenType,
} from "./expressionTokens";
import { slugifyFragment } from "./variables";
import { formatComparisonOperator } from "./valueFormat";
import { Icon, type IconName } from "./icons";

function formatValue(value: unknown): string {
  if (typeof value === "undefined") return "";
  if (value === "") return '""';
  if (value === null) return "null";
  if (Array.isArray(value)) return value.map((item) => formatValue(item)).join(", ");
  if (typeof value === "object") return JSON.stringify(value);

  return String(value);
}

/** The comparison operator in a condition, set lighter than the operands around it. */
export function Operator(props: { children: React.ReactNode }) {
  return (
    <span className="text-slate-500">
      {typeof props.children === "string"
        ? formatComparisonOperator(props.children)
        : props.children}
    </span>
  );
}

/** Condition operands read as literal values: monospace on a pale tint. */
export function ValueTokens(props: { value: unknown }) {
  const values = Array.isArray(props.value) ? props.value : [props.value];

  if (values.length === 0) {
    return <code className="font-mono text-xs text-slate-800">[]</code>;
  }

  return (
    <>
      {values.map((value, index) => (
        <code
          key={index}
          className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-xs text-slate-800 [overflow-wrap:anywhere]"
        >
          {formatValue(value)}
        </code>
      ))}
    </>
  );
}

const VIEWS: { value: ConditionView; label: string; icon: IconName }[] = [
  { value: "tree", label: "Tree", icon: "tree" },
  { value: "expression", label: "Expression", icon: "code" },
];

/** Shows conditions as the outline or as expressions, for every condition at once */
export function ConditionViewToggle(props: { className?: string }) {
  const [view, choose] = useConditionView();

  return (
    <div
      role="group"
      aria-label="Show conditions as"
      className={`flex shrink-0 gap-px ${props.className || ""}`}
    >
      {VIEWS.map(({ value, label, icon }) => (
        <button
          key={value}
          type="button"
          aria-pressed={view === value}
          data-tip={`Show as ${value === "tree" ? "a tree" : "an expression"}`}
          onClick={(event) => choose(value, event.currentTarget)}
          className={`inline-flex h-6 w-6 cursor-pointer items-center justify-center rounded outline-none transition-colors focus-visible:ring-2 focus-visible:ring-accent ${
            view === value ? "bg-raised text-text" : "text-faint hover:text-text"
          }`}
        >
          <Icon name={icon} className="h-3.5 w-3.5" />
          <span className="sr-only">{label}</span>
        </button>
      ))}
    </div>
  );
}

/** Whether conditions can show as either, as in a project that writes expressions */
export function useConditionViews() {
  return hasConditionViews(useOptionalCatalog()?.manifest.projectConfig?.conditionExpressions);
}

/** A list that has one switch for all its conditions, so none of them brings its own */
export const SharedConditionView = React.createContext(false);

// The website's expression colours, in palette steps the dark theme remaps, so they read in both
export const TOKEN_CLASSES: Record<ExpressionTokenType, string> = {
  name: "text-text",
  segment: "rounded bg-slate-100 px-1 text-text",
  logic: "font-medium text-violet-800",
  operator: "text-slate-500",
  comment: "text-slate-500",
  call: "text-rose-700",
  string: "text-sky-800",
  constant: "text-amber-800",
  regex: "text-emerald-700",
  punctuation: "text-faint",
  guide: "inline-block border-l border-violet-200 align-top",
  plain: "",
};

// A linked part's underline: always there but transparent, fading in on hover or focus in its
// own colour at under half strength, so the link shows without competing with the colours. The
// group is named, since a condition can sit in a card that is a group of its own for its
// permalink, and an unnamed group-hover would light every link in the card at once.
const LINKED_TOKEN =
  "underline decoration-transparent decoration-1 underline-offset-[3px] transition-[text-decoration-color] duration-150 group-hover/reference:decoration-[color:color-mix(in_oklab,currentColor_45%,transparent)] group-focus-visible/reference:decoration-[color:color-mix(in_oklab,currentColor_45%,transparent)]";

/** Where a reference in an expression leads, as the tree view links the same leaf */
function referenceRoute(reference: ExpressionReference, setKey?: string) {
  if (reference.type === "feature" && reference.variable !== undefined) {
    const feature = getEntityRoute("feature", reference.key, setKey);
    return `${feature}/variables#${slugifyFragment(reference.variable)}`;
  }
  return getEntityRoute(reference.type, reference.key, setKey);
}

/**
 * An expression coloured by meaning, one condition a line as fmt writes it. Each segment,
 * attribute, feature and variable it names links to its definition, as in the tree view,
 * keeping its colour.
 */
export function ExpressionText(props: { source: string; setKey?: string }) {
  const lines = React.useMemo(() => colourExpression(props.source), [props.source]);
  return (
    <pre className="whitespace-pre-wrap font-mono text-xs leading-6 text-text [overflow-wrap:anywhere]">
      {lines.map((line, index) => (
        <div key={index}>
          {expressionParts(line).map((part, k) => {
            const tokens = part.tokens.map((token, j) => (
              <span
                key={j}
                className={
                  [TOKEN_CLASSES[token.type], part.reference && LINKED_TOKEN]
                    .filter(Boolean)
                    .join(" ") || undefined
                }
              >
                {token.text}
              </span>
            ));
            return part.reference ? (
              <Link
                key={k}
                to={referenceRoute(part.reference, props.setKey)}
                className="group/reference rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-accent"
              >
                {tokens}
              </Link>
            ) : (
              <React.Fragment key={k}>{tokens}</React.Fragment>
            );
          })}
        </div>
      ))}
    </pre>
  );
}

/**
 * Conditions as expressions have them, which say the same with fewer words than a tree may: a list
 * at the root rather than an `and` of one, and no group around a single condition.
 */
function withoutNeedlessGroups(conditions: unknown, isRoot = true): unknown {
  if (!conditions || typeof conditions !== "object") return conditions;
  const all = Array.isArray(conditions) ? conditions : (conditions as { and?: unknown }).and;
  const { or, not } = conditions as { or?: unknown; not?: unknown };
  const list = Array.isArray(all) ? all : Array.isArray(or) ? or : not;
  if (!Array.isArray(list)) return conditions;
  const items = list.map((item) => withoutNeedlessGroups(item, false));
  if (list === not) return { not: items };
  if (items.length === 1) return isRoot ? withoutNeedlessGroups(items[0]) : items[0];
  return list === or ? { or: items } : isRoot ? items : { and: items };
}

/** Conditions as an expression laid out as fmt writes it, or undefined without an expression form */
export function toExpression(conditions: unknown, namespaceCharacter?: string): string | undefined {
  if (conditions === undefined) return undefined;
  const plain = withoutNeedlessGroups(conditions);
  // everyone, or a segment named on its own, reads the same in an expression
  if (typeof plain === "string") return plain === "*" ? "'*'" : plain;
  // `input(...)` reads a schema's value, which only schemas' mutations and issues hold.
  return treeToExpression(plain as Conditions, { namespaceCharacter, indent: 2, input: true });
}

/** Says conditions on one line, in the form the reader sees them in everywhere else */
export function useConditionLine() {
  const projectConfig = useOptionalCatalog()?.manifest.projectConfig;
  const [view] = useConditionView();
  const isExpression =
    view === "expression" && hasConditionViews(projectConfig?.conditionExpressions);
  const namespaceCharacter = projectConfig?.namespaceCharacter;
  return React.useCallback(
    (conditions: unknown) => {
      const node = parseConditions(conditions);
      if (!node) return undefined;
      const expression =
        isExpression && node.kind !== "everyone"
          ? toExpression(conditions, namespaceCharacter)
          : undefined;
      return (
        expression
          ?.replace(/([([])\n\s*/g, "$1")
          .replace(/\n\s*([)\]])/g, "$1")
          .replace(/\n\s*/g, " ") ?? describeConditions(node)
      );
    },
    [isExpression, namespaceCharacter],
  );
}

/**
 * Conditions as the outline, or, in a project that writes expressions, as an expression laid
 * out as fmt writes it when the reader chooses. A condition with no expression form, such as a
 * disabled feature's variation, stays an outline.
 */
function ConditionBody(props: { node: ConditionNode; conditions: unknown; setKey?: string }) {
  const projectConfig = useOptionalCatalog()?.manifest.projectConfig;
  const offered = hasConditionViews(projectConfig?.conditionExpressions);
  const shared = React.useContext(SharedConditionView);
  const [view] = useConditionView();
  const namespaceCharacter = projectConfig?.namespaceCharacter;
  const expression = React.useMemo(
    () => (offered ? toExpression(props.conditions, namespaceCharacter) : undefined),
    [offered, props.conditions, namespaceCharacter],
  );
  const outline = <ConditionOutline node={props.node} setKey={props.setKey} />;
  if (!offered || (props.node.kind === "everyone" && namesEveryone())) return outline;

  return (
    <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between sm:gap-4">
      {!shared && <ConditionViewToggle className="self-end sm:self-start" />}
      <div className="min-w-0 flex-1 sm:order-first">
        {view === "expression" && expression !== undefined ? (
          <ExpressionText source={expression} setKey={props.setKey} />
        ) : (
          outline
        )}
        {view === "expression" && expression === undefined && (
          <p className="mt-1 text-xs text-muted">
            Shown as a tree, since it has no expression form.
          </p>
        )}
      </div>
    </div>
  );
}

/** All selectors and gates share the same expression renderer. */
export function ConditionTree(props: {
  conditions?: Conditions;
  setKey?: string;
  /** Within something that has a frame of its own */
  isBare?: boolean;
}) {
  const node = parseConditions(props.conditions);
  if (node && props.isBare) {
    return (
      <SharedConditionView.Provider value>
        <ConditionBody node={node} conditions={props.conditions} setKey={props.setKey} />
      </SharedConditionView.Provider>
    );
  }
  return node ? (
    <div className="well px-4 py-3">
      <ConditionBody node={node} conditions={props.conditions} setKey={props.setKey} />
    </div>
  ) : (
    <p className="text-ui text-muted">No conditions</p>
  );
}

/** The root gate above Rules and Overrides: what it guards, then its conditions. */
export function RootConditionsBox(props: {
  node: ConditionNode;
  children: React.ReactNode;
  setKey?: string;
}) {
  return (
    <section className="card p-4">
      <h3 className="section-title">Root conditions</h3>
      <p className="mt-0.5 text-ui leading-5 text-muted">{props.children}</p>
      <div className="mt-3">
        <Editable kind="conditions" at={["conditions"]}>
          <ConditionBody
            node={props.node}
            conditions={conditionsOf(props.node)}
            setKey={props.setKey}
          />
        </Editable>
      </div>
    </section>
  );
}
