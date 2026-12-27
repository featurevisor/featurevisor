import { mutationPath } from "../components/schemaNodes";
import { variantsOf } from "../components/schemaRules";
import { readRuleChange, RULE_CHOICES } from "../components/ruleWords";
import { tellNow } from "./places";
import { isReadable } from "./reads";
import { getMutatedRuleSchema, getRuleSchema, listRules, MESSAGES } from "./rules";
import { getFirstValue, resolveSchema, type Read, type Schema } from "./schemas";
import { getAt, isObject, type Path } from "./values";

/** What the mutations of a schema can change of it: which field, and what of that */
export interface Changeable {
  /** By the names on the way to it, and nothing for all that the schema is of */
  name: string;
  /** What tells it from others of that name, or what it is called */
  detail?: string;
  /** The number of the form of an object that it is of */
  form?: number;
  ways: Way[];
}

/** One change that could be made, as the sentence it will be */
export interface Way {
  path: string;
  /** What it starts as, which is what there is now wherever that is something to go on from */
  value: unknown;
  says: string;
  detail?: string;
  /** What finds it besides, though it does not say so */
  words?: string;
  /** Read as a value is checked, from somewhere that is chosen next */
  isRead?: boolean;
}

/** Where rules that are one of a few things stand for as long as a schema does not say */
const UNSAID: Record<string, unknown> = { excluded: false, uniqueItems: false };
/**
 * Those that have ways of their own, schemas themselves, which are changed in the structure, and
 * how a form reads a field, which is the same whatever matches
 */
const NOT_OFFERED = [
  ...["annotations", "messages", "oneOf", "additionalProperties", "schema", "type"],
  ...["trim", "blank"],
];
const OF_TEXT = ["minLength", "maxLength", "pattern", "format"];
const MOST_DEEP = 4;

function tellWay(path: string, value: unknown): string {
  const { choices, before, name, after } = readRuleChange(path, value);
  const said = choices?.find(({ isSaid }) => isSaid);
  return said?.label ?? [before, name, "…", after].filter(Boolean).join(" ");
}

const propertiesOf = (schema: Schema) =>
  (isObject(schema.properties) ? schema.properties : {}) as Record<string, Schema>;

/** A name of what an object holds goes into it where that is there, and makes it where not */
const inObject = (holder: unknown, at: string, name: string, value: unknown) =>
  isObject(holder) ? { path: `${at}.${name}`, value } : { path: at, value: { [name]: value } };

/** All that can be changed of a schema, a field at a time as forms have them */
export function listChangeable(schema: Schema | undefined, root: Schema, read: Read): Changeable[] {
  const whole = resolveSchema(schema, read);
  if (!whole) return [];

  /**
   * The rules of one part, which goes by these names. Of a list, those of its items come after its
   * own. A schema it refers to has said what it says, but its messages are out of reach.
   */
  const listOwn = (
    part: Schema,
    at: string,
    names: string[],
    written: Schema = part,
    isItem = false,
  ): Way[] => {
    const { has, could } = listRules(part);
    const way = (path: string, value: unknown, detail?: string): Way => ({
      path,
      value,
      says: tellWay(path, value),
      detail,
    });
    // Only a field can be left out of what it is a field of
    const isField = names.length > 0 && !isItem;
    // What is one of a few has been said what it looks like
    const isChosen = Array.isArray(part.enum);
    const others = could.filter(({ key }) => !isChosen || !OF_TEXT.includes(key));
    const rules = [...has, ...others].filter(
      ({ key }) => !NOT_OFFERED.includes(key) && (isField || key !== "excluded"),
    );
    const own = rules.flatMap((rule): Way[] => {
      const path = `${at}${rule.key}`;
      const now = part[rule.key];
      const choices = RULE_CHOICES[rule.key];
      if (choices) {
        return choices
          .filter(({ value }) => value !== (now ?? UNSAID[rule.key]))
          .map(({ value, detail }) => way(path, value, detail));
      }
      const isList = rule.key === "enum" && Array.isArray(now);
      const of = { type: (part.type as string) ?? "string" };
      return [
        way(
          path,
          now ?? rule.initial,
          now === undefined || isObject(now) ? undefined : tellNow(now, undefined),
        ),
        ...(isList
          ? [
              way(`${path}:appendUnique`, getFirstValue(of, read)),
              way(`${path}:removeValue`, (now as unknown[])[0]),
            ]
          : []),
      ];
    });
    const readable = own
      .filter(({ path, value }) => isReadable(path.slice(at.length)) && !isObject(value))
      .map((each): Way => ({ ...each, says: `${each.says} from elsewhere`, detail: undefined }))
      .map((each) => ({ ...each, isRead: true }));

    const said = isObject(part.annotations) ? part.annotations : undefined;
    const known = (getRuleSchema("annotations", part, root, read)?.properties ?? {}) as Record<
      string,
      Schema
    >;
    // What choices are called goes beside them, which those of another schema are not
    const named = Object.entries(known).filter(
      ([name]) => name !== "options" || Array.isArray(written.enum),
    );
    const annotations = named.map(([name, takes]) => {
      const now = said?.[name];
      const isSwitch = resolveSchema(takes, read)?.type === "boolean";
      const { path, value } = inObject(
        said,
        `${at}annotations`,
        name,
        isSwitch ? now !== true : (now ?? getFirstValue(takes, read)),
      );
      return {
        ...way(path, value, now === undefined ? undefined : tellNow(now, undefined)),
        says: isSwitch ? `${name} ${String(now !== true)}` : `${name} …`,
      };
    });

    // The wording around a field goes before its own
    const outer = names.length > 0 ? getAt(whole.messages, names) : undefined;
    const holder = isObject(outer)
      ? outer
      : isObject(written.messages)
        ? written.messages
        : undefined;
    const holderAt = isObject(outer) ? `messages.${names.join(".")}` : `${at}messages`;
    const codes = [...(names.length > 0 ? ["required"] : []), ...has.map(({ key }) => key)];
    const messages = isItem
      ? []
      : codes
          .filter((code) => code in MESSAGES)
          .map(
            (code): Way => ({
              ...inObject(holder, holderAt, code, holder?.[code] ?? ""),
              says: `when it fails ${code} …`,
              words: "message",
              detail: MESSAGES[code],
            }),
          );
    const items = isObject(part.items) ? resolveSchema(part.items as Schema, read) : undefined;
    return [
      ...own,
      ...(items && !isObject(items.properties)
        ? listOwn(items, `${at}items.`, names, items, true)
        : []),
      ...annotations,
      ...messages,
      ...readable,
    ];
  };

  const listFields = (
    part: Schema,
    at: string,
    names: string[],
    of?: Pick<Changeable, "form" | "detail">,
  ): Changeable[] => {
    if (names.length >= MOST_DEEP) return [];
    const required = Array.isArray(part.required) ? part.required : undefined;
    const variants = variantsOf(part);
    const forms = Array.isArray(part.oneOf) ? (part.oneOf as Schema[]) : [];
    return [
      ...Object.entries(propertiesOf(part)).flatMap(([name, property]): Changeable[] => {
        const own = resolveSchema(property, read) || property;
        const items = isObject(own.items) ? resolveSchema(own.items as Schema, read) : undefined;
        const way = [...names, name];
        const place = `${at}properties.${name}.`;
        const isRequired = required?.includes(name) ?? false;
        const asks: Way = {
          // There has to be a list for one more to be added to it
          ...(required
            ? { path: `${at}required:${isRequired ? "removeValue" : "appendUnique"}`, value: name }
            : { path: `${at}required`, value: [name] }),
          says: isRequired ? "no longer required" : "required",
        };
        const { title } = { ...(isObject(own.annotations) ? own.annotations : {}) };
        return [
          {
            name: way.join("."),
            detail: [title, of?.detail].filter(Boolean).join(", ") || undefined,
            form: of?.form,
            ways: [
              asks,
              // What only a mutation brings in is what most of them are for
              ...listOwn(own, place, way, property).sort(
                (a, b) => Number(b.path.endsWith("excluded")) - Number(a.path.endsWith("excluded")),
              ),
            ],
          },
          ...listFields(own, place, way, of),
          ...(items ? listFields(items, `${place}items.`, way, of) : []),
        ];
      }),
      ...forms.flatMap((form, index) =>
        isObject(form?.properties)
          ? listFields(form, `${at}oneOf[${index}].`, names, {
              form: index + 1,
              detail: variants
                ? `when ${variants.key} is ${String(variants.branches[index]?.[0])}`
                : `in form ${index + 1}`,
            }).filter(({ name }) => name !== [...names, variants?.key].join("."))
          : [],
      ),
    ];
  };

  return [...listFields(whole, "", []), { name: "", ways: listOwn(whole, "", []) }];
}

/** Where a rule that a change gives a value is, in all that the change can go to */
export function toRuleAt(path: string): Path {
  const place = path.replace(/:[A-Za-z]+$/, "");
  const { rest } = mutationPath(place);
  const parts = place.split(".");
  return parts.slice(0, parts.length - rest.length).flatMap((part) => {
    const [, form] = /^oneOf\[(\d+)\]$/.exec(part) || [];
    return form === undefined ? [part] : ["oneOf", Number(form)];
  });
}

/** A change to a path that was typed, for one that leads somewhere */
export function toTypedWay(
  schema: Schema | undefined,
  root: Schema,
  path: string,
  read: Read,
): Way | undefined {
  const takes = getMutatedRuleSchema(schema, path, root, read);
  return takes && { path, value: getFirstValue(takes, read), says: path };
}
