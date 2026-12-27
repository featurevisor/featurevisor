/**
 * Schemas written by hand for what random ones seldom hold, which
 * `scripts/generate-schemas-agreement-conformance.mjs` records beside those of
 * `randomSchemas.test-helper.ts`, for every other SDK to answer the same. Lint
 * accepts each. A test beside JavaScript's own is for JavaScript alone, so what
 * every SDK has to answer belongs here.
 */
import type { Node, Schemas, Value } from "./randomSchemas.test-helper.js";

const text = { type: "string" };
const titled = (title: string, node: Node = text) => ({ ...node, annotations: { title } });
const object = (properties: Node, more: Node = {}) => ({ type: "object", properties, ...more });
const list = (items: Node, more: Node = {}) => ({ type: "array", items, ...more });

type Path = (string | number | Node)[];
const op = (name: string, path: Path, value?: unknown) =>
  value === undefined ? { op: name, path } : { op: name, path, value };
const set = (path: Path, value: unknown) => op("set", path, value);

const input = (path: string, operator: string, value?: unknown) =>
  value === undefined ? { input: path, operator } : { input: path, operator, value };
const change = (key: string, conditions: unknown, ...operations: Node[]) => ({
  key,
  conditions,
  operations,
});

export interface WrittenCase {
  /** What it is there for. */
  about: string;
  schema: Schemas;
  values: Value[];
}

const paid = { plan: "paid" };

/** Fields of every kind an object can hold others in, which the first two cases change inside of. */
const places = (): Node => ({
  rows: list(object({ name: text, note: text, extra: text }, { required: ["name"] }), {
    annotations: { title: "Rows" },
  }),
  labels: { type: "object", additionalProperties: object({ text, lang: text }) },
  tags: list({ type: "string", enum: ["a", "b", "c"] }),
  pay: object(
    { note: text },
    {
      oneOf: [
        object({ kind: { const: "card" }, holder: text }, { required: ["kind"] }),
        object({ kind: { const: "bank" }, iban: text }, { required: ["kind", "iban"] }),
      ],
    },
  ),
  size: { oneOf: [{ const: "s" }, { const: "m" }, { const: "l" }] },
  home: { schema: "shared" },
  office: { schema: "shared" },
});

/** A group nobody has to fill, which asks for one field once it holds another. */
const pair = (): Node => object({ p: text, q: text }, { required: ["q"] });

const address = (): Node =>
  object({ zip: titled("Zip"), city: text, country: text }, { required: ["zip"] });

const insideRows: Path = ["properties", "rows", "items"];
const insideLabels: Path = ["properties", "labels", "additionalProperties"];
const card: Path = ["properties", "pay", "oneOf", 0];

const placeValues: Value[] = [
  {
    rows: [{ name: "a" }, { name: "abc", note: "b", extra: "x" }],
    labels: { nl: { text: "abcd" }, en: { lang: "en", text: "ab" } },
    tags: ["a", "c"],
    pay: { kind: "card", holder: "ab", note: "abc" },
    size: "m",
    home: { zip: "12345" },
    office: { zip: "12345", city: "abc" },
  },
  {
    rows: [{ note: "abc" }],
    labels: { nl: {} },
    tags: [],
    pay: { kind: "bank" },
    size: "xl",
    home: { city: "Paris" },
  },
];

export const WRITTEN: WrittenCase[] = [
  {
    about: "a mutation inside rows, open values, variants and references names itself in an issue",
    schema: {
      form: object(places(), {
        mutations: [
          change(
            "rowRules",
            "paying",
            set([...insideRows, "properties", "name", "minLength"], 3),
            op("append", [...insideRows, "required"], "note"),
          ),
          change("rowField", "paying", op("remove", [...insideRows, "properties", "extra"])),
          change(
            "labelRules",
            "paying",
            set([...insideLabels, "properties", "text", "maxLength"], 3),
            set([...insideLabels, "required"], ["lang"]),
          ),
          change("fewerTags", "paying", set(["properties", "tags", "items", "enum"], ["a", "b"])),
          change("holderRules", "paying", set([...card, "properties", "holder", "minLength"], 4)),
          change("holderAsked", "paying", op("append", [...card, "required"], "holder")),
          change(
            "payNote",
            "paying",
            set(["properties", "pay", "properties", "note"], { type: "string", maxLength: 2 }),
          ),
          change(
            "noMedium",
            "paying",
            op("remove", [
              "properties",
              "size",
              "oneOf",
              { select: { property: "const", values: ["m"] } },
            ]),
          ),
          change(
            "homeZip",
            "paying",
            set(["properties", "home", "properties", "zip", "maxLength"], 4),
          ),
        ],
      }),
      shared: address(),
      context: paid,
    },
    values: placeValues,
  },
  {
    about: "the same changes follow what each value holds",
    schema: {
      form: object(places(), {
        required: [],
        mutations: [
          change(
            "rowsWhole",
            [input("size", "equals", "m")],
            set([...insideRows], object({ name: { type: "string", maxLength: 2 } })),
          ),
          change(
            "labelsWhole",
            [input("tags", "includes", "c")],
            set([...insideLabels], object({ text: { type: "string", maxLength: 2 }, lang: text })),
          ),
          change(
            "fewerTags",
            [input("home", "exists")],
            set(["properties", "tags", "items", "enum"], ["a", "b"]),
          ),
          change(
            "bankLater",
            [input("pay.kind", "equals", "bank")],
            set(["properties", "pay", "oneOf", 1, "properties", "iban", "minLength"], 5),
            op("removeValue", ["properties", "pay", "oneOf", 1, "required"], "iban"),
          ),
          change(
            "officeAsked",
            [input("home.zip", "exists")],
            op("append", ["required"], "office"),
          ),
        ],
      }),
      shared: address(),
      context: {},
    },
    values: placeValues,
  },
  {
    about: "an issue at a field of a reference takes the words and the title written there",
    schema: {
      form: object(
        {
          home: {
            schema: "shared",
            messages: { city: { refine: "Move {title} elsewhere" } },
          },
          office: { schema: "shared" },
          rows: list(
            object(
              { from: text, until: titled("Until") },
              {
                issues: [
                  {
                    key: "backwards",
                    conditions: [input("from", "exists"), input("until", "notExists")],
                    path: "until",
                    message: "{title} is needed after {from}",
                    params: { from: { input: "from" } },
                  },
                  // About the whole row, which takes its list's title.
                  {
                    key: "sameDay",
                    conditions: [input("from", "equals", "b"), input("until", "equals", "b")],
                    message: "One of {title} is empty",
                  },
                ],
              },
            ),
            { annotations: { title: "Stays" } },
          ),
          // About a whole value of an open object, which names its key.
          labels: {
            type: "object",
            additionalProperties: object(
              { text },
              {
                issues: [
                  {
                    key: "taken",
                    conditions: [input("text", "equals", "a")],
                    message: "{key} is taken",
                  },
                ],
              },
            ),
          },
        },
        {
          messages: { home: { zip: { refine: "The home and the office share {title}" } } },
          issues: [
            {
              key: "sameZip",
              conditions: [input("home.zip", "equals", "1")],
              path: "home.zip",
              message: "No {title}",
            },
            {
              key: "sameCity",
              conditions: [input("home.city", "exists")],
              path: "home.city",
              message: "No {title}",
              params: { other: { input: "office.city" } },
            },
            {
              key: "officeCity",
              conditions: [input("office.city", "exists")],
              path: "office.city",
              message: "No {title}",
            },
            {
              key: "whole",
              conditions: [input("home.zip", "equals", "1")],
              message: "No {cap}",
              params: { cap: { variable: "cap" }, plan: { attribute: "plan" } },
            },
          ],
        },
      ),
      shared: {
        ...address(),
        properties: { ...address().properties, city: titled("City") },
        messages: { city: { refine: "{title} of an office" } },
      },
      context: paid,
    },
    values: [
      {
        home: { zip: "1", city: "abc" },
        office: { zip: "1", city: "abc" },
        rows: [{ from: "a" }, { from: "b", until: "b" }],
        labels: { nl: { text: "a" }, "a.b": { text: "a" } },
      },
      { home: { zip: "2" }, office: { zip: "" }, rows: [] },
    ],
  },
  {
    about: "a condition that reads a whole list, group or row has every field inside it as a cause",
    schema: {
      form: object(
        {
          tags: list({ type: "string", enum: ["a", "b", "c"] }),
          home: { schema: "shared" },
          rows: list(
            object(
              { price: { type: "integer" }, count: { type: "integer" }, note: text },
              {
                mutations: [
                  change(
                    "many",
                    [input("count", "greaterThan", 2)],
                    set(["properties", "price", "maximum"], 5),
                  ),
                ],
              },
            ),
          ),
          note: text,
          more: text,
        },
        {
          required: [],
          mutations: [
            change("tagged", [input("tags", "exists")], op("append", ["required"], "note")),
            change(
              "housed",
              [input("home", "exists")],
              set(["properties", "note", "maxLength"], 3),
            ),
            change("rowed", [input("rows", "exists")], op("append", ["required"], "more")),
          ],
        },
      ),
      shared: address(),
      context: {},
    },
    values: [
      {
        tags: ["a"],
        home: { zip: "1" },
        rows: [
          { price: 6, count: 3 },
          { price: 6, count: 1 },
        ],
        note: "abcd",
      },
      { tags: [], home: {}, rows: [], note: "" },
    ],
  },
  {
    about: "a reply holds comments itself, two levels of which are read alike",
    schema: {
      form: object({
        thread: { schema: "shared" },
        subject: text,
      }),
      shared: object(
        {
          text: { type: "string", trim: true, blank: "absent", minLength: 2 },
          pinned: { type: "boolean" },
          replies: list({ schema: "shared" }),
        },
        {
          required: ["text"],
          mutations: [
            change(
              "pinned",
              [input("pinned", "equals", true)],
              set(["properties", "text", "minLength"], 4),
            ),
          ],
        },
      ),
      context: {},
    },
    values: [
      {
        thread: {
          text: " abc ",
          replies: [
            { text: "abc", pinned: true, replies: [{ text: "a" }, { pinned: true }] },
            { text: " " },
          ],
        },
      },
      { subject: "a", thread: { text: "abc", replies: [] } },
    ],
  },
  {
    about: "the choices of a list, a reference and a nullable field follow what they read",
    schema: {
      form: object(
        {
          tags: list(
            { type: "string", enum: { variable: "words", path: ["short"] } },
            { minItems: 1, maxItems: { variable: "cap" } },
          ),
          picks: list({
            type: "string",
            enum: ["a", "b", "c"],
            mutations: [change("paidPicks", "paying", set(["enum"], ["b"]))],
          }),
          word: { schema: "shared" },
          other: {
            oneOf: [{ schema: "shared" }, { const: null }],
            annotations: { title: "Other" },
          },
          exact: { const: ["a", "b"] },
          level: { enum: [1, "a", null, ["a"], { a: 1 }] },
        },
        { required: ["tags"] },
      ),
      shared: {
        type: "string",
        enum: ["a", "b", "c"],
        annotations: {
          title: "Word",
          options: { a: { title: "The a" }, b: { title: "The b" }, c: { title: "The c" } },
        },
        mutations: [change("paidWords", "paying", set(["enum"], ["a", "dd"]))],
      },
      context: paid,
    },
    values: [
      {
        tags: ["a", "dd"],
        picks: ["a", "b"],
        word: "b",
        other: "c",
        exact: ["a", "b"],
        level: ["a"],
      },
      {
        tags: [],
        picks: ["b"],
        word: "dd",
        other: null,
        exact: ["a", "b", "c"],
        level: { a: 1, b: 2 },
      },
      { exact: { 0: "a", 1: "b" }, level: { a: 1 }, other: "" },
    ],
  },
  {
    about: "variants hold objects and references, and a mutation reaches past them",
    schema: {
      form: object(
        {
          pay: object(
            { note: text },
            {
              oneOf: [
                object(
                  {
                    kind: { const: "card" },
                    card: object({ holder: text, number: text }, { required: ["number"] }),
                    home: { schema: "shared" },
                  },
                  { required: ["kind", "card"] },
                ),
                object(
                  { kind: { const: "bank" }, iban: text, office: { schema: "shared" } },
                  { required: ["kind"], dependentRequired: { iban: ["office"] } },
                ),
              ],
            },
          ),
          size: text,
        },
        {
          mutations: [
            change(
              "cardRules",
              "paying",
              set([...card, "properties", "card", "properties", "number", "minLength"], 3),
              set([...card, "properties", "card", "required"], ["number", "holder"]),
            ),
            change(
              "cardHome",
              "paying",
              set([...card, "properties", "home", "properties", "zip", "maxLength"], 2),
            ),
            change(
              "noNote",
              [input("size", "equals", "a")],
              op("remove", ["properties", "pay", "properties", "note"]),
            ),
            change(
              "noBank",
              [input("size", "equals", "b")],
              op("remove", ["properties", "pay", "oneOf", 1]),
            ),
          ],
        },
      ),
      shared: address(),
      context: paid,
    },
    values: [
      { size: "a", pay: { kind: "card", card: { number: "1" }, home: { zip: "123" }, note: "a" } },
      { size: "b", pay: { kind: "bank", iban: "1", office: { zip: "1" } } },
      { size: "c", pay: { kind: "bank", iban: "1", card: { number: "1" } } },
      { size: "b", pay: { card: { number: "1234", holder: "a" } } },
      { pay: {} },
    ],
  },
  {
    about:
      "a schema can hold the constant that tells a variant apart, and more than one can require",
    schema: {
      form: object({
        pay: object(
          { coupon: text, note: text, memo: text },
          {
            required: ["kind"],
            dependentRequired: { coupon: ["memo"] },
            oneOf: [
              object(
                {
                  kind: { schema: "shared", messages: { enum: "Pay by card or bank" } },
                  token: text,
                  amount: { type: "integer" },
                },
                {
                  required: ["kind", "token"],
                  mutations: [
                    change(
                      "gift",
                      [input("note", "equals", "gift")],
                      set(["dependentRequired"], { note: ["amount"] }),
                      op("remove", ["required"]),
                    ),
                    change(
                      "open",
                      [input("note", "equals", "open")],
                      set(["additionalProperties"], true),
                      set(["required"], ["amount"]),
                    ),
                  ],
                },
              ),
              object({ kind: { const: "bank" }, iban: text }, { required: ["kind"] }),
            ],
          },
        ),
        // With null beside them, these are shapes to choose from, and no variants.
        last: {
          oneOf: [
            object({ kind: { const: "card" }, token: text }, { required: ["kind", "token"] }),
            object({ kind: { const: "bank" }, iban: text }, { required: ["kind", "iban"] }),
            { const: null },
          ],
        },
      }),
      shared: {
        type: "string",
        const: "card",
        messages: { required: "Choose how to pay" },
        annotations: { title: "Card" },
      },
      context: {},
    },
    values: [
      { pay: { kind: "card", token: "a", coupon: "b" }, last: { kind: "card" } },
      { pay: { kind: "bank", iban: "a", token: "b" }, last: { kind: "bank", iban: "a" } },
      { pay: { kind: "cash" }, last: null },
      { pay: { coupon: "a" }, last: { iban: "a" } },
      { pay: { kind: "card", note: "gift", coupon: "a" } },
      { pay: { kind: "card", note: "open", iban: "a", other: 1 } },
      // A saved record that names no variant keeps the fields of them all.
      { pay: { iban: "a" } },
    ],
  },
  {
    about: "an entry follows what can change the rules of its own field or one it reads",
    schema: {
      form: object(
        {
          kind: text,
          rows: list(object({ note: text }, { required: [] })),
          home: object({ zip: text }),
          office: object({ zip: text }),
          labels: object({}, { required: [], additionalProperties: text }),
          names: object({}, { required: [], additionalProperties: text }),
          pay: object(
            {},
            {
              oneOf: [
                object(
                  { kind: { const: "card" }, at: object({ zip: text }) },
                  { required: ["kind"] },
                ),
                object(
                  {
                    kind: { const: "bank" },
                    at: object({ zip: { type: "string", maxLength: 1 } }),
                  },
                  { required: ["kind"] },
                ),
              ],
            },
          ),
          size: {
            oneOf: [
              { type: "string", maxLength: 1 },
              { type: "string", minLength: 3 },
            ],
          },
          codes: list(text, { uniqueItems: true }),
          pairs: list(object({ left: text, right: text }), { uniqueItems: true }),
          first: text,
          second: text,
          third: text,
        },
        {
          required: [],
          mutations: [
            change(
              "rowNotes",
              [input("kind", "equals", "a")],
              set([...insideRows, "properties", "note", "maxLength"], 1),
            ),
            change(
              "homeWhole",
              [input("kind", "equals", "b")],
              set(["properties", "home"], object({ zip: { type: "string", maxLength: 1 } })),
            ),
            change(
              "officeAsked",
              [input("kind", "equals", "c")],
              op("append", ["required"], "office"),
            ),
            // An optional group with no value left asks for nothing, so its other keys decide this one.
            change(
              "labelAsked",
              [input("first", "equals", "a")],
              op("append", ["properties", "labels", "required"], "nl"),
            ),
            change(
              "nameBrought",
              [input("first", "equals", "a")],
              set(["properties", "names", "properties", "nl"], { type: "string", minLength: 2 }),
            ),
          ],
          dependentRequired: { office: ["third"] },
          issues: [
            {
              key: "payTold",
              conditions: [input("pay.at.zip", "exists")],
              path: "third",
              message: "D",
            },
            {
              key: "rowsTold",
              conditions: [input("second", "exists")],
              path: "rows",
              message: "A",
            },
            {
              key: "zipTold",
              conditions: [input("home.zip", "exists")],
              path: "first",
              message: "B",
            },
            {
              key: "officeTold",
              conditions: [input("office.zip", "exists")],
              path: "second",
              message: "C",
            },
          ],
        },
      ),
      shared: address(),
      context: {},
    },
    values: [
      { kind: "a", rows: [{ note: "abc" }, {}], second: "a" },
      { kind: "b", home: { zip: "123" }, office: { zip: "1" }, first: "b" },
      { kind: "c", home: { zip: "1" }, labels: { fr: "a" }, first: "a" },
      { first: "a", labels: {}, names: { fr: "a", nl: "b" } },
      { pay: { kind: "bank", at: { zip: "12" } }, size: "ab", codes: ["a", "a"] },
      {
        pay: { kind: "card", at: { zip: "12" } },
        pairs: [{ left: "a" }, { left: "a" }],
        third: "a",
      },
    ],
  },
  {
    about:
      "what a mutation adds or takes away decides about other fields as what the schema lists does",
    schema: {
      form: object(
        {
          kind: text,
          size: text,
          home: object({ city: text }),
          group: object({ one: text }, { required: [] }),
          pay: object(
            {},
            {
              oneOf: [
                object({ kind: { const: "card" } }, { required: ["kind"] }),
                object({ kind: { const: "bank" }, iban: text }, { required: ["kind"] }),
              ],
            },
          ),
          phone: {
            oneOf: [
              object({ kind: { const: "home" }, line: text }, { required: ["kind"] }),
              { const: null },
            ],
          },
          rows: list(object({ left: text, right: text }), { uniqueItems: true }),
          office: object({ zip: text, floor: text }),
          last: text,
        },
        {
          required: [],
          dependentRequired: { office: ["last"] },
          mutations: [
            // Fields of an optional group, and optional groups of their own, one inside another.
            change(
              "adds",
              [input("kind", "equals", "more")],
              set(["properties", "home", "properties", "more"], pair()),
              set(["properties", "group", "properties", "three"], text),
              set(["properties", "extra"], object({ inner: pair(), z: text }, { required: ["z"] })),
            ),
            change(
              "asks",
              [input("size", "equals", "b")],
              op("append", ["properties", "group", "required"], "one"),
            ),
            // Variants beside others and beside the one shape there was, and a field in one there is.
            change(
              "offers",
              [input("kind", "equals", "more")],
              op(
                "append",
                ["properties", "pay", "oneOf"],
                object(
                  {
                    kind: { const: "cash" },
                    own: pair(),
                    size: text,
                    worth: {
                      type: "string",
                      maxLength: { lookup: { table: { s: 1 } }, key: { input: "size" } },
                    },
                  },
                  { required: ["kind"] },
                ),
              ),
              set(["properties", "pay", "oneOf", 0, "properties", "holder"], text),
              op(
                "append",
                ["properties", "phone", "oneOf"],
                object({ kind: { const: "work" }, desk: text }, { required: ["kind", "desk"] }),
              ),
            ),
            // Rows can be alike once a field is out, and a group empty.
            change(
              "leaves",
              [input("kind", "equals", "less")],
              set(["properties", "rows", "items", "properties", "left", "excluded"], true),
              set(["properties", "office", "properties"], {
                zip: { type: "string", excluded: true },
                floor: text,
              }),
            ),
          ],
        },
      ),
      shared: address(),
      context: {},
    },
    values: [
      {
        kind: "more",
        size: "b",
        home: { more: { p: "a" } },
        group: { three: "a" },
        extra: { inner: { p: "a" } },
        pay: { kind: "cash", own: { p: "a" }, size: "s", worth: "ab" },
        phone: { kind: "work" },
      },
      { kind: "more", home: { more: {} }, pay: { kind: "card", holder: "a" }, extra: {} },
      {
        kind: "less",
        rows: [
          { left: "a", right: "a" },
          { left: "b", right: "a" },
        ],
        office: { zip: "a" },
      },
      {
        rows: [
          { left: "a", right: "a" },
          { left: "b", right: "a" },
        ],
        office: { zip: "a" },
        phone: { kind: "home" },
      },
    ],
  },
  {
    about: "a mutation can put a variant in another's place, write them all, or ask for a group",
    schema: {
      form: object(
        {
          kind: text,
          size: text,
          pay: object(
            { memo: text },
            {
              required: [],
              oneOf: [
                object(
                  { kind: { const: "card" }, holder: text, own: pair() },
                  { required: ["kind"] },
                ),
                object(
                  {
                    kind: { const: "bank" },
                    iban: text,
                    own: object({ p: text, r: text }, { required: ["r"] }),
                  },
                  { required: ["kind", "iban"] },
                ),
              ],
            },
          ),
          send: object(
            {},
            {
              oneOf: [
                object({ by: { const: "post" }, zip: text }, { required: ["by"] }),
                object({ by: { const: "mail" }, email: text }, { required: ["by"] }),
              ],
            },
          ),
          group: object({ first: text, second: text }, { required: ["first"] }),
          note: text,
        },
        {
          required: [],
          mutations: [
            change(
              "replaces",
              [input("size", "equals", "b")],
              set(
                ["properties", "pay", "oneOf", 0],
                object({ kind: { const: "cash" }, till: text }, { required: ["kind", "till"] }),
              ),
            ),
            // Told apart by another field than the ones before.
            change(
              "rewrites",
              [input("size", "equals", "c")],
              set(
                ["properties", "send", "oneOf"],
                [
                  object({ via: { const: "app" }, device: text }, { required: ["via"] }),
                  object({ via: { const: "sms" }, phone: text }, { required: ["via", "phone"] }),
                ],
              ),
            ),
            change(
              "asks",
              [input("kind", "equals", "more")],
              op("append", ["required"], "group"),
              op("append", ["properties", "pay", "required"], "own"),
            ),
          ],
          // Waits for the field the group requires, which is asked for once the group is.
          issues: [
            {
              key: "nobody",
              path: "note",
              conditions: [input("group.first", "notExists"), input("note", "equals", "a")],
            },
          ],
        },
      ),
      shared: address(),
      context: {},
    },
    values: [
      {
        size: "b",
        pay: { kind: "cash", holder: "a" },
        send: { by: "post", zip: "a", email: "b" },
        note: "a",
      },
      { size: "b", pay: { kind: "card", holder: "a", till: "b" }, group: {}, note: "a" },
      {
        size: "c",
        pay: { kind: "card", till: "b" },
        send: { via: "sms", device: "a", by: "post" },
      },
      { kind: "more", group: {}, note: "a", send: { via: "app", by: "mail", email: "a" } },
      { kind: "more", group: { second: "a" }, note: "a", pay: { kind: "bank", own: {} } },
    ],
  },
  {
    about: "a change to a whole list of required fields is one to each field the list can hold",
    schema: {
      form: object(
        {
          kind: text,
          rows: list(object({ left: text, right: text }, { required: ["left"] })),
          pay: object(
            {},
            {
              oneOf: [
                object({ kind: { const: "card" }, holder: text }, { required: ["kind"] }),
                object({ kind: { const: "bank" }, iban: text }, { required: ["kind", "iban"] }),
              ],
            },
          ),
          home: { schema: "shared" },
          note: text,
        },
        {
          mutations: [
            // It comes after what the schema's own mutations ask for, so it undoes that too.
            change(
              "frees",
              [input("kind", "equals", "less")],
              op("remove", [...insideRows, "required"]),
              set(["properties", "pay", "oneOf", 1, "required"], ["kind"]),
              op("remove", ["properties", "home", "required"]),
            ),
          ],
          issues: [
            {
              key: "nowhere",
              path: "note",
              conditions: [input("home.city", "notExists"), input("note", "equals", "a")],
            },
          ],
        },
      ),
      shared: {
        ...address(),
        mutations: [
          change("abroad", [input("country", "equals", "b")], op("append", ["required"], "city")),
        ],
      },
      context: {},
    },
    values: [
      {
        kind: "less",
        rows: [{ right: "a" }],
        pay: { kind: "bank" },
        home: { country: "b" },
        note: "a",
      },
      { rows: [{ right: "a" }], pay: { kind: "bank" }, home: { country: "b" }, note: "a" },
    ],
  },
  {
    about: "a node's order and its variant's, one after the other, say which issue comes first",
    schema: {
      form: object({
        pay: object(
          { amount: text, note: text, memo: text },
          {
            required: ["amount", "note", "memo"],
            annotations: { order: ["note", "kind"] },
            oneOf: [
              object(
                { kind: { const: "card" }, holder: text, token: text },
                {
                  required: ["kind", "holder", "token"],
                  annotations: { order: ["token", "amount"] },
                },
              ),
              object({ kind: { const: "bank" }, iban: text }, { required: ["kind", "iban"] }),
            ],
          },
        ),
      }),
      shared: address(),
      context: {},
    },
    values: [{ pay: { kind: "card" } }, { pay: { kind: "bank" } }, { pay: {} }],
  },
  {
    about: "a key somebody added stays, whatever it holds, where a listed group does not",
    schema: {
      form: object({
        cover: object({ title: { type: "string", blank: "absent" } }),
        pages: object({}, { additionalProperties: { schema: "shared" }, required: ["en"] }),
      }),
      shared: object({ title: { type: "string", blank: "absent" }, by: object({ name: text }) }),
      context: {},
    },
    values: [
      { cover: { title: "" }, pages: { en: { title: "a" }, nl: { title: " " } } },
      { cover: {}, pages: { en: {}, nl: { by: {} } } },
      { pages: { nl: {} } },
    ],
  },
  {
    about: "a group nobody filled in asks for no other, and one that is asked for does",
    schema: {
      form: object(
        {
          code: { type: "string", blank: "absent" },
          home: { schema: "shared" },
          office: { schema: "shared" },
          contact: object({ phone: text }, { required: ["phone"] }),
        },
        { dependentRequired: { code: ["office"], home: ["office"], office: ["contact"] } },
      ),
      shared: address(),
      context: {},
    },
    values: [
      { home: {}, office: {}, contact: {} },
      { code: " ", home: {}, office: { city: "a" }, contact: {} },
      { home: { zip: "1" }, office: {}, contact: {} },
      { code: "a", home: {}, office: {} },
    ],
  },
  {
    about: "conditions ask about what is read, and a limit of none is a limit",
    schema: {
      form: object(
        {
          name: { type: "string", trim: true },
          note: text,
          code: { type: "string", maxLength: { attribute: "floor" } },
          // The attribute holds a list, which is the key of no table.
          size: {
            type: "integer",
            maximum: { lookup: { table: { nl: 4 } }, key: { attribute: "word" } },
          },
          level: { enum: [1, 2, null] },
          // Nobody needs an address whose fields are all left empty.
          home: { schema: "shared" },
        },
        {
          required: [],
          mutations: [
            change(
              "named",
              [input("name", "equals", "x")],
              set(["properties", "note", "excluded"], true),
              op("append", ["required"], "level"),
            ),
          ],
        },
      ),
      shared: address(),
      context: { floor: 0, word: ["nl"] },
    },
    values: [
      { name: " x ", note: "y", code: "a", size: 1, level: 3, home: {} },
      { name: "y", note: " y ", code: "", level: null, home: { city: "a" } },
      { name: " x" },
    ],
  },
];
