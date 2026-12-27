import * as React from "react";

import { FullViewDialog } from "../components/fullView";
import { isMac } from "../platform";
import { OPERATORS } from "../query/complete";
import { DETAILS, PROPERTIES, type Detail, type PropertyType, type Subject } from "../query/report";

import { highlight } from "./queryHighlight";

/**
 * FQL at a glance, over the page as the full view is: the one rule, every clause, reads and
 * details, values, what WHERE compares, how to read results, the page itself, worked examples to
 * try, and every property with its type and kinds. The details, operators and properties come
 * from the registries the language itself uses, so the sheet never falls behind them.
 */

/** Text that is not FQL, such as a command or a link, in the code's own face, kept on one line */
function Mono(props: { children: string }) {
  return <code className="whitespace-nowrap font-mono text-xs text-text">{props.children}</code>;
}

/**
 * FQL coloured as the editor colours it. In a sentence it keeps to one line. As a block, it wraps
 * at spaces and before a path's dot, never inside a token, so `'growth-team'` never breaks at its
 * hyphen and `variable('checkoutSettings').currency` breaks before `.currency`.
 */
function Code(props: { children: string; block?: boolean }) {
  return (
    <code
      className={`${props.block ? "block whitespace-pre-wrap break-words" : "whitespace-nowrap"} font-mono text-xs leading-5 text-text`}
    >
      {highlight(props.children).map((segment, index) => (
        <React.Fragment key={index}>
          {segment.text === "." && <wbr />}
          {segment.className ? (
            <span className={`whitespace-nowrap ${segment.className}`}>{segment.text}</span>
          ) : (
            segment.text
          )}
        </React.Fragment>
      ))}
    </code>
  );
}

/** A section's heading, and what it is about when it says */
function SectionHead(props: { title: string; about?: React.ReactNode; className?: string }) {
  return (
    <div className={`min-w-0 space-y-2 ${props.className ?? ""}`}>
      <h3 className="section-title">{props.title}</h3>
      {props.about && <p className="text-ui leading-5 text-muted">{props.about}</p>}
    </div>
  );
}

function Section(props: { title: string; about?: React.ReactNode; children: React.ReactNode }) {
  return (
    <section className="min-w-0 space-y-2">
      <SectionHead title={props.title} about={props.about} />
      {props.children}
    </section>
  );
}

/**
 * FQL on the left, what it does on the right, or one above the other on a phone. Plain rows show
 * words as the page shows them rather than as FQL.
 */
function Rows(props: { rows: Array<[string, React.ReactNode]>; plain?: boolean }) {
  return (
    <dl className="card divide-y divide-border overflow-hidden">
      {props.rows.map(([code, text]) => (
        <div
          key={code}
          className="grid gap-1 px-4 py-2 sm:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)] sm:gap-4"
        >
          <dt className="min-w-0">
            {props.plain ? (
              // A cell's parts break at their dots, never inside one, as "treatment: Buy now". A
              // block of its own, so its first line starts level with the words beside it
              <span className="block font-mono text-xs leading-5 text-text">
                {code.split(" · ").map((part, index) => (
                  <React.Fragment key={index}>
                    {index > 0 && " · "}
                    <span className="whitespace-nowrap">{part}</span>
                  </React.Fragment>
                ))}
              </span>
            ) : (
              <Code block>{code}</Code>
            )}
          </dt>
          <dd className="text-ui leading-5 text-muted">{text}</dd>
        </div>
      ))}
    </dl>
  );
}

const CLAUSES: Array<[string, React.ReactNode]> = [
  [
    "FROM features, variables",
    "What each row is: features, variables, segments or attributes. Left out, each row is a context.",
  ],
  [
    "WHERE tags includes 'web'",
    "Keeps the rows that match, written as conditions are, with a single = for equals.",
  ],
  [
    "CONTEXT { country: 'nl', plan: 'pro' }",
    "The attributes every read is evaluated with. With what a feature buckets by, such as userId, its answer is exact, and without it a share. Left out, everyone.",
  ],
  [
    "AT 50",
    "Places them in every rollout, as test specs write at. AT 10, 90 makes a row for each place.",
  ],
  [
    "FOR EACH country ['nl', 'de', OTHER]",
    "A row for each value. Alone, FOR EACH country takes the values conditions compare, and FOR EACH * every attribute.",
  ],
  [
    "FOR EACH [{ country: 'nl', city: 'amsterdam' }, OTHER]",
    "A row for each context written out, so only real combinations are read, where FOR EACH country, city crosses every value with every other.",
  ],
  [
    "FOR EACH [{ city: 'amsterdam' } AS 'Amsterdam', OTHER AS Elsewhere]",
    "AS names a context, shown in place of its attributes in its column and across the top.",
  ],
  [
    "ENVIRONMENT staging, production",
    "Where to read, or * for all. Left out, the last environment configured.",
  ],
  [
    "SELECT key, rollout(feature(key)) AS share, owner AS 'Team name'",
    "The columns, each with a heading AS gives it: one word, or text in single quotes. WHERE and ORDER BY name a heading of one word.",
  ],
  ["GROUP BY owner", "Gathers rows, and SELECT count() counts each group."],
  ["ORDER BY owner, key DESC", "Orders the rows, ASC or DESC."],
  ["LIMIT 10", "Shows the first rows only."],
  ["PIVOT BY ENVIRONMENT", "Puts each environment across the top, a row per feature and context."],
  [
    "PIVOT BY CONTEXT",
    "Puts each context CONTEXT, FOR EACH and AT make across the top, a row per feature. Needs FROM.",
  ],
  [
    "PIVOT BY country",
    "Puts each value of an attribute FOR EACH varies across the top, or each place with PIVOT BY AT.",
  ],
  ["# A note to self", "A line that starts with # is a comment."],
];

const READS: Array<[string, React.ReactNode]> = [
  ["feature('checkout')", "Whether it is on: On, Off, or a share such as 25%."],
  [
    "feature(key)",
    "The row’s own feature, FROM features. variable(key) reads the row’s own variable.",
  ],
  ["feature('pricing').variation", "Its variation, or how everyone splits between them."],
  [
    "feature('buyButton').label",
    "One of its variables, and a path inside one as .name, [0] or ['a.b'].",
  ],
  [
    "variable('checkoutSettings').currency",
    "A global variable, and a path inside it the same way.",
  ],
  ["feature(key, 'staging')", "In an environment of its own, whatever ENVIRONMENT says."],
];

/** Each detail around the read it suits best */
const DETAIL_READS: Record<Detail, string> = {
  rollout: "rollout(feature(key))",
  rule: "rule(feature(key))",
  reason: "reason(feature(key))",
  override: "override(variable(key))",
};

const VALUES: Array<[string, React.ReactNode]> = [
  [
    "'nl'",
    "Text, in single quotes, with \\' for a quote inside. A bare word is a name, so text always takes quotes.",
  ],
  ["42, -5, 2.5", "Numbers."],
  ["true, false, null", "True, false and nothing."],
  ["['nl', 'de']", "A list."],
  ["{ account: { seats: 60 } }", "An object, its keys bare or in quotes."],
  [
    "AS 'Team name'",
    "A heading or a context’s name is text to show, so it takes single quotes too.",
  ],
  [
    "FOR EACH country ['nl', OTHER]",
    "OTHER, in a FOR EACH list, is everyone the conditions do not name.",
  ],
];

/** What a cell says, written as cells show it */
const CELLS: Array<[string, React.ReactNode]> = [
  ["On, Off", "On or off for everyone in the row, or for its one context."],
  ["25%", "On for that share of the row’s audience."],
  ["control 50% · treatment 50%", "How the audience splits, as shares of the whole row."],
  ["treatment", "The one variation everyone in the row gets."],
  ["control: Buy · treatment: Buy now", "A variable whose value differs by variation."],
  ["Next day 50%", "A variable’s value for the share a rollout turns on. The rest get it off."],
  ["support@example.com varies", "A value read at one place in a rollout it changes with."],
  ["None", "On, with no variation."],
  ['""', "Empty text, apart from no value at all."],
  ["—", "Nothing to show: no value, not in that environment, or a detail with nothing to name."],
];

/** The line above the results names how cells read */
const LENSES: Array<[string, React.ReactNode]> = [
  ["Audience", "Everyone matching each row, so rollouts read as shares."],
  ["One context", "CONTEXT has what each feature buckets by, or the query has AT."],
  ["Mixed", "Some of each, and the line under it names what CONTEXT lacks."],
  ["Exact", "Everyone matching each row gets the same value."],
];

/** What trips people up, and how FQL settles it */
const GOOD_TO_KNOW: React.ReactNode[] = [
  <>
    A context is whatever the attributes describe: a user, a device, an organization or a service.
  </>,
  <>
    <Code>WHERE feature(key)</Code> is true only when fully on. Compare{" "}
    <Code>rollout(feature(key))</Code> for partial rollouts.
  </>,
  <>
    Alone, <Code>FOR EACH country</Code> takes the values conditions compare exactly, in the rows
    WHERE keeps. Name range values, such as versions, yourself. <Code>FOR EACH *</Code> skips what
    features bucket by and stops before 48 rows.
  </>,
  <>
    Several attributes in FOR EACH cross every value with every other. A list of contexts reads only
    the combinations written.
  </>,
  <>
    FQL has no double quotes. Text and headings both take single quotes, as{" "}
    <Code>owner = 'growth-team'</Code> and <Code>AS 'Rollout share'</Code>, and WHERE and ORDER BY
    name a heading as one bare word, such as <Code>ORDER BY share</Code>.
  </>,
  <>
    Without SELECT, rows show <Code>key</Code>, <Code>description</Code>, <Code>owner</Code> and{" "}
    <Code>tags</Code>, or the row’s own read when the query evaluates. Without FROM, SELECT is
    needed and bare names are the context’s attributes.
  </>,
  <>
    <Code>GROUP BY tags</Code> counts a list once per item, a read groups by its answer, and groups
    sort by count unless ORDER BY says otherwise. <Code>SELECT count()</Code> alone counts every row
    WHERE keeps.
  </>,
  <>
    FQL's own words are capitals, <Code>ENVIRONMENT</Code>, <Code>CONTEXT</Code> and <Code>AT</Code>{" "}
    included, as in <Code>PIVOT BY ENVIRONMENT</Code> and <Code>ORDER BY ENVIRONMENT</Code>. A
    lowercase name is always a property or one of your attributes, even one called{" "}
    <Code>environment</Code>.
  </>,
  <>
    With FROM, a bare name is the rows' property. An attribute FOR EACH varies under a property’s
    name, such as <Code>owner</Code>, keeps a column of its own.
  </>,
  <>
    ORDER BY sorts a flag by its share, <Code>deadlineStatus</Code> by urgency and text naturally,
    blanks last.
  </>,
  <>A query runs up to 20,000 evaluations: rows × contexts × environments × reads.</>,
];

/** What the page does around the language */
const ON_THIS_PAGE: React.ReactNode[] = [
  <>
    Suggestions open as you type, and the query runs once you pause. An error underlines what it is
    about, clicking it selects that in the query, and the last results stay below, dimmed, until the
    query runs again.
  </>,
  <>
    Pressing a column&apos;s heading sorts by it and writes that as ORDER BY, dates and numbers from
    the highest first. Pressing it again turns the order around.
  </>,
  <>
    Examples ask questions in the project&apos;s own names. Saved lists the queries the project
    keeps in its <Mono>queries</Mono> directory, and a link opens one by key, as{" "}
    <Mono>#key=rollouts.inProgress</Mono>.
  </>,
  <>
    Open in Query beside a list&apos;s title writes its search as WHERE, and Who gets this? beside a
    feature&apos;s or global variable&apos;s name asks it of that one.
  </>,
  <>
    The query lives in the link after <Mono>#</Mono>, so Copy link shares it. Copy as Markdown
    copies the table and Download CSV saves it. A long answer shows its first 500 rows, and Show all
    adds the rest.
  </>,
  <>
    <Mono>npx featurevisor query</Mono> runs the same FQL in a terminal, and with{" "}
    <Mono>--exit-code</Mono> fails a check in CI when rows come back.
  </>,
];

/** A list of sentences, each after a dot */
function Notes(props: { items: React.ReactNode[] }) {
  return (
    <ul className="space-y-2 card p-4 text-ui leading-5 text-muted">
      {props.items.map((item, index) => (
        <li key={index} className="flex gap-2">
          <span aria-hidden="true" className="text-faint">
            ·
          </span>
          <span>{item}</span>
        </li>
      ))}
    </ul>
  );
}

/** A property's type in words */
const TYPE_WORDS: Record<PropertyType, string> = {
  text: "text",
  list: "list",
  boolean: "true or false",
  number: "number",
  date: "date",
};

const KIND_WORDS: Record<Subject, string> = {
  feature: "features",
  variable: "variables",
  segment: "segments",
  attribute: "attributes",
};

/**
 * Its type, and the kinds of row that have it unless every kind does. A no break space before
 * each dot keeps it on the line it follows, so a wrapped line never starts with one.
 */
const propertyFacts = (type: PropertyType, subjects: Subject[]) =>
  [
    TYPE_WORDS[type],
    subjects.length < Object.keys(KIND_WORDS).length
      ? subjects.map((subject) => KIND_WORDS[subject]).join(", ")
      : "",
  ]
    .filter(Boolean)
    .join("\u00a0· ");

/** Each type of property, a comparison to show it, and the words a heading calls it */
const TYPES: Array<{ type: PropertyType; label: string; example: string }> = [
  { type: "text", label: "Text", example: "WHERE owner = 'growth-team'" },
  { type: "list", label: "Lists", example: "WHERE tags includes 'web'" },
  { type: "boolean", label: "True or false", example: "WHERE deprecated and not tested" },
  { type: "number", label: "Numbers", example: "WHERE usedBy = 0" },
  { type: "date", label: "Dates", example: "WHERE deadline before '2027-01-01'" },
];

/** Questions that run in any project */
export const CHEAT_SHEET_EXAMPLES: Array<{ title: string; query: string }> = [
  {
    title: "Rollouts in progress, furthest first",
    query: [
      "FROM features",
      "WHERE share > 0 and share < 100",
      "SELECT key, owner, rollout(feature(key)) AS share",
      "ORDER BY share DESC",
    ].join("\n"),
  },
  {
    title: "Ready to clean up: fully on, no variations",
    query: [
      "FROM features",
      "WHERE variations empty and rollout(feature(key)) = 100",
      "SELECT key, owner, updated",
      "ORDER BY updated",
    ].join("\n"),
  },
  {
    title: "Features whose environments differ",
    query: [
      "FROM features",
      "WHERE differs",
      "ENVIRONMENT *",
      "SELECT feature(key)",
      "PIVOT BY ENVIRONMENT",
    ].join("\n"),
  },
  {
    title: "What one user gets",
    query: [
      "FROM features",
      "CONTEXT { userId: 'user-1' }",
      "AT 50",
      "SELECT key, feature(key), feature(key).variation",
    ].join("\n"),
  },
  {
    title: "Three users side by side",
    query: [
      "FROM features",
      "FOR EACH userId ['user-1', 'user-2', 'user-3']",
      "SELECT feature(key)",
      "PIVOT BY userId",
    ].join("\n"),
  },
  {
    title: "Every global variable, for each audience",
    query: ["FROM variables", "FOR EACH *", "SELECT variable(key)", "PIVOT BY ENVIRONMENT"].join(
      "\n",
    ),
  },
  {
    title: "How many each team owns",
    query: ["FROM features, variables", "SELECT owner, count()", "GROUP BY owner"].join("\n"),
  },
  {
    title: "Gaps to fill",
    query: [
      "FROM features, variables",
      "WHERE owner notExists or description notExists",
      "SELECT kind, key, owner, description",
    ].join("\n"),
  },
  {
    title: "Deadlines coming up, overdue first",
    query: [
      "FROM features, variables, segments",
      "WHERE deadlineStatus in ['overdue', 'today', 'upcoming']",
      "SELECT kind, key, owner, deadlineType, deadline",
      "ORDER BY deadlineStatus, deadline",
    ].join("\n"),
  },
  {
    title: "Changed lately",
    query: [
      "FROM features, variables, segments",
      "SELECT kind, key, updated, updatedBy",
      "ORDER BY updated DESC",
      "LIMIT 10",
    ].join("\n"),
  },
  {
    title: "Created lately, and by whom",
    query: [
      "FROM features, variables, segments, attributes",
      "SELECT kind, key, createdBy, created",
      "ORDER BY created DESC",
      "LIMIT 10",
    ].join("\n"),
  },
];

const sentence = (text: string) => text.charAt(0).toUpperCase() + text.slice(1) + ".";

export function QueryCheatSheet(props: { onClose: () => void; onTry: (query: string) => void }) {
  const properties = Object.entries(PROPERTIES);
  return (
    <FullViewDialog
      label="FQL cheat sheet"
      title="FQL cheat sheet"
      subtitle="How to write a query, at a glance"
      hint={`${isMac() ? "⌘" : "Ctrl"} Enter runs, Ctrl Space suggests, Esc closes`}
      closeLabel="Close the cheat sheet"
      onClose={props.onClose}
    >
      <div className="h-full overflow-auto">
        <div className="mx-auto max-w-6xl space-y-8 px-4 py-5 sm:px-6">
          <div className="grid gap-3 sm:grid-cols-2 lg:gap-x-8">
            <div className="card p-4">
              <Code block>owner, tags, bucketBy</Code>
              <p className="mt-1 text-ui leading-5 text-muted">
                A bare name is a property of the row, read from what is defined.
              </p>
            </div>
            <div className="card p-4">
              <Code block>feature('checkout'), variable('supportEmail')</Code>
              <p className="mt-1 text-ui leading-5 text-muted">
                A call reads what someone gets, as the SDK evaluates it.
              </p>
            </div>
          </div>

          {/* Writing a query on the left, comparing and reading its results on the right, so the
              long list of clauses sits beside as much as it holds and neither column runs on. The
              first heading of each column shares a row with the other's, so the two tables below
              them start level however long either introduction runs. On a phone each heading
              stays above its own table. The cards above and the examples below keep the same
              gutter, so every column edge lines up from top to bottom. */}
          <div className="grid gap-x-8 gap-y-2 lg:grid-cols-2">
            <SectionHead
              className="lg:col-start-1 lg:row-start-1"
              title="Clauses"
              about="FROM comes first, and the rest in any order, each once but FOR EACH, one a line by habit. Keywords are capitals."
            />
            <div className="min-w-0 space-y-8 lg:col-start-1 lg:row-start-2">
              <Rows rows={CLAUSES} />
              <Section title="Reads">
                <Rows rows={READS} />
              </Section>
              <Section title="Details" about="Wrap a read for what its evaluation says beside it.">
                <Rows
                  rows={(Object.keys(DETAILS) as Detail[]).map((detail) => [
                    DETAIL_READS[detail],
                    sentence(DETAILS[detail]),
                  ])}
                />
              </Section>
              <Section title="Values" about="Written as conditions write them.">
                <Rows rows={VALUES} />
              </Section>
            </div>
            <SectionHead
              className="mt-6 lg:col-start-2 lg:row-start-1 lg:mt-0"
              title="Comparing in WHERE"
              about={
                <>
                  Join comparisons with <Code>and</Code>, <Code>or</Code> and <Code>not</Code>, in
                  capitals if you prefer, and group them in brackets. A name alone means true, as{" "}
                  <Code>WHERE deprecated</Code>, and a read alone, as{" "}
                  <Code>WHERE feature(key)</Code>, means on for everyone in the row.
                </>
              }
            />
            <div className="min-w-0 space-y-8 lg:col-start-2 lg:row-start-2">
              <dl className="card divide-y divide-border overflow-hidden">
                {TYPES.map(({ type, label, example }) => (
                  <div key={type} className="space-y-1.5 px-4 py-2">
                    <dt className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
                      <span className="text-ui font-medium leading-5 text-text">{label}</span>
                      <Code>{example}</Code>
                    </dt>
                    <dd className="flex flex-wrap gap-1">
                      {OPERATORS[type].map(([operator, about]) => (
                        <span
                          key={operator}
                          data-tip={about}
                          className="rounded bg-raised px-1.5 py-0.5 font-mono text-xs text-muted"
                        >
                          {operator}
                        </span>
                      ))}
                    </dd>
                  </div>
                ))}
              </dl>
              <Section
                title="Reading results"
                about="Click any evaluated cell for its Why: the rule, the reason, the share and what it depends on."
              >
                <Rows rows={CELLS} plain />
              </Section>
              <Section title="Lenses" about="The line above the results says how its cells read.">
                <Rows rows={LENSES} plain />
              </Section>
              <Section title="Good to know">
                <Notes items={GOOD_TO_KNOW} />
              </Section>
              <Section title="On this page">
                <Notes items={ON_THIS_PAGE} />
              </Section>
            </div>
          </div>

          <Section title="Examples" about="Each runs in any project. Try one, then change it.">
            <div className="grid gap-3 lg:grid-cols-2 lg:gap-x-8">
              {CHEAT_SHEET_EXAMPLES.map((example) => (
                <div key={example.title} className="flex min-w-0 flex-col card gap-2 px-4 py-3.5">
                  <div className="flex items-center justify-between gap-3">
                    <span className="text-ui font-medium leading-5 text-text">{example.title}</span>
                    <button
                      type="button"
                      onClick={() => props.onTry(example.query)}
                      className="shrink-0 cursor-pointer rounded text-xs text-primary outline-none hover:underline focus-visible:ring-2 focus-visible:ring-accent"
                    >
                      Try it
                    </button>
                  </div>
                  <Code block>{example.query}</Code>
                </div>
              ))}
            </div>
          </Section>

          <Section
            title="Properties"
            about={
              <>
                What FROM's rows have, for SELECT, WHERE, GROUP BY and ORDER BY, with each
                one&apos;s type and the kinds of row that have it, where not all do. A row per
                context has its attributes instead, and <Code>metadata.jira</Code> reads anything in
                a definition&apos;s metadata.
              </>
            }
          >
            <dl className="grid gap-x-6 gap-y-1.5 sm:grid-cols-2 lg:grid-cols-3">
              {properties.map(([name, property]) => (
                <div key={name} className="flex min-w-0 items-baseline gap-2">
                  <dt className="shrink-0">
                    <Code>{name}</Code>
                  </dt>
                  <dd className="min-w-0 text-xs text-muted">
                    {property.about}
                    <span className="text-faint">
                      {"\u00a0· "}
                      {propertyFacts(property.type, property.subjects)}
                    </span>
                  </dd>
                </div>
              ))}
            </dl>
          </Section>
        </div>
      </div>
    </FullViewDialog>
  );
}
