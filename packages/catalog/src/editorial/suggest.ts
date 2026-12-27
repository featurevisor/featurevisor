import type { UncommittedFile } from "../repository";
import { joinWords } from "../environmentSets";
import { readDiff } from "./diff";
import { fromPointer } from "./patch";

/** As much of a commit's first line as Git and those who host it show */
export const MOST_LETTERS = 72;

type Change = UncommittedFile["change"];

const VERBS: Array<[Change, string]> = [
  ["create", "Add"],
  ["update", "Update"],
  ["rename", "Rename"],
  ["delete", "Remove"],
];

const nounOf = ({ definition }: UncommittedFile, count = 1) => {
  const kind = definition?.kind;
  if (!kind) return "configuration";
  const noun = kind === "query" ? "saved query" : kind;
  return count === 1 ? noun : noun.replace(/y$/, "ie") + "s";
};

/** Where the only line that changed is the share of a rule, which is most of what is committed */
function tellRollout({ definition, change, diff }: UncommittedFile) {
  if (definition?.kind !== "feature" || change !== "update") return undefined;
  const hunks = readDiff(diff);
  const lines = hunks.flatMap(({ lines }) => lines.filter((line) => line[0] !== " "));
  const shares = lines.map(
    (line) => /^[-+]\s*-?\s*"?percentage"?:\s*([\d.]+),?\s*$/.exec(line)?.[1],
  );
  if (hunks.length !== 1 || lines.length !== 2 || lines[0][0] !== "-" || lines[1][0] !== "+") {
    return undefined;
  }
  const [from, to] = shares.map(Number);
  const [list, ...rest] = fromPointer(hunks[0].place);
  const rule = String(rest[rest.length - 1] ?? "").replace(/^@/, "");
  if (list !== "rules" || !(from >= 0) || !(to >= 0)) return undefined;
  const where = [rest.length > 1 && rest[0], definition.set].filter(Boolean).join(" of ");
  // A rule that is not for all of them says for whom, as far as its name does
  const whom = rule === "" || rule === "everyone" || /^\d+$/.test(rule) ? "" : `, for ${rule}`;
  const verb = to === 0 ? "Pause" : to > from ? "Roll out" : "Roll back";
  return `${verb} ${definition.key}${to === 0 ? "" : ` to ${to}%`}${where && ` in ${where}`}${whom}`;
}

/** What a definition has several of, by the list that has them */
const PARTS: Record<string, string> = {
  rules: "rule",
  force: "force entry",
  variations: "variation",
  variablesSchema: "variable",
  overrides: "override",
  properties: "property",
  mutations: "mutation",
  issues: "issue",
};
const BY_ENVIRONMENT = ["rules", "force", "overrides"];

const indentOf = (line: string) => line.search(/\S/);
const readScalar = (text: string) => text.trim().replace(/^(["'])(.*)\1$/, "$2");

/** The names of what was added to a list or taken out of it, or undefined where it is none */
function readItems(lines: string[], isKeyed: boolean) {
  const least = Math.min(...lines.map(indentOf));
  const items = lines.filter((line) => indentOf(line) === least).map((line) => line.trim());
  if (items.length === 0 || !items.every((item) => (isKeyed ? /^[^-].*:/ : /^- /).test(item))) {
    return undefined;
  }
  return items.map((item) => {
    const name = isKeyed ? item.split(":")[0] : /^- (?:key|value): (.+)$/.exec(item)?.[1];
    return name === undefined ? undefined : readScalar(name);
  });
}

/** Where only one thing about a definition changed, which its lines tell by themselves */
function tellEdit(file: UncommittedFile): string | undefined {
  const { definition, change, diff } = file;
  if (!definition || change !== "update") return undefined;
  const { key, set } = definition;
  const changed = readDiff(diff).flatMap(({ place, lines }) => {
    const path = fromPointer(place).map(String);
    return lines
      .filter((line) => line[0] !== " " && !/^.\s*(#.*)?$/.test(line))
      .map((line) => ({ sign: line[0], text: line.slice(1), path }));
  });
  if (changed.length === 0) return undefined;
  const texts = changed.map(({ text }) => text);
  const isOnly = (sign: string) => changed.every((each) => each.sign === sign);
  const told = isOnly("+") ? "Add" : isOnly("-") ? "Remove" : "Change";
  const tellWhere = (environment?: string) => {
    const where = [environment, set].filter(Boolean).join(" of ");
    return where && ` in ${where}`;
  };

  // One thing begins at the start of a line, or in what Git says that a part is in
  const lists = unique(
    changed.flatMap(({ path, text }) => path[0] ?? /^([\w$]+):/.exec(text)?.[1] ?? []),
  );
  if (lists.length !== 1) return undefined;
  const [list] = lists;
  const [first] = changed;
  let within = first.path.slice(1);
  // Without a place it is the list itself that came or went
  let inside = first.path.length === 0 ? texts.slice(1) : texts;

  const part = PARTS[list];
  if (!part) {
    const next = changed.find(({ sign, path }) => sign === "+" && path.length === 0)?.text ?? "";
    const value = readScalar(next.slice(next.indexOf(":") + 1));
    const isShort = value !== "" && value.length <= 40 && !/^[[{|>&*]/.test(value);
    const name = `${nounOf(file)} ${key}`;
    if (list === "description" && next) return `Describe ${name}${tellWhere()}`;
    if (list === "archived" || list === "deprecated") {
      const verb = list === "archived" ? "Archive" : "Deprecate";
      return value === "true" ? `${verb} ${name}${tellWhere()}` : undefined;
    }
    if (list === "tags") return `Change the tags of ${name}${tellWhere()}`;
    if (list === "conditions") return `Change who is in ${name}${tellWhere()}`;
    if (list === "bucketBy" && isShort) return `Bucket ${key} by ${value}${tellWhere()}`;
    if (list === "defaultValue" && isShort) return `Set ${key} to ${value}${tellWhere()}`;
    return undefined;
  }

  let environment: string | undefined;
  if (BY_ENVIRONMENT.includes(list)) {
    if (within.length > 0 && within[0][0] !== "@") [environment, ...within] = within;
    else if (within.length === 0 && /^\s*[\w.-]+:\s*$/.test(inside[0] ?? "")) {
      environment = inside[0].trim().slice(0, -1);
      inside = inside.slice(1);
    }
  }
  const where = tellWhere(environment);
  const isSwitch =
    list === "force" &&
    inside.length === 2 &&
    /^\s*- conditions: ["']\*["']\s*$/.test(inside[0]) &&
    /^\s*enabled: false\s*$/.test(inside[1]);
  if (isSwitch && told !== "Change") {
    return `Turn ${told === "Add" ? `off ${key}` : `${key} back on`}${where}`;
  }

  const own = [list, environment, within[0]].filter(Boolean);
  const isSame = changed.every(({ path }) => own.every((each, index) => path[index] === each));
  if (within.length > 0) {
    return isSame ? `Change ${part} ${within[0].replace(/^@/, "")} of ${key}${where}` : undefined;
  }
  const names = told === "Change" ? undefined : readItems(inside, /Schema$|^prop/.test(list));
  if (!names) return undefined;
  const isNamed = names.every(Boolean);
  const several = `${names.length} ${part.replace(/y$/, "ie")}s`;
  const what =
    names.length > 1
      ? isNamed && names.join().length <= 24
        ? `${part.replace(/y$/, "ie")}s ${joinWords(names as string[])}`
        : several
      : isNamed
        ? `${part} ${names[0]}`
        : `${/^[aeiou]/.test(part) ? "an" : "a"} ${part}`;
  return `${told} ${what} ${told === "Add" ? "to" : "from"} ${key}${where}`;
}

const unique = (names: string[]) => [...new Set(names)];

/** "features checkout and payment in staging", or how many there are of each kind */
function tellFiles(files: UncommittedFile[], isNamed: boolean) {
  const kinds = new Map<string, UncommittedFile[]>();
  for (const file of files) kinds.set(nounOf(file), [...(kinds.get(nounOf(file)) ?? []), file]);
  const told = [...kinds.values()].map((ofKind) => {
    // The same one in several sets is still one
    const names = unique(
      ofKind.map(({ change, previousKey, definition, file }) =>
        change === "rename" ? `${previousKey} to ${definition?.key}` : (definition?.key ?? file),
      ),
    );
    const noun = nounOf(ofKind[0], names.length);
    if (!ofKind[0].definition) return `the ${noun}`;
    if (isNamed) return `${noun} ${joinWords(names)}`;
    if (names.length > 1) return `${names.length} ${noun}`;
    return `${/^[aeiou]/.test(noun) ? "an" : "a"} ${noun}`;
  });
  const sets = unique(files.flatMap(({ definition }) => definition?.set ?? []));
  return `${joinWords(told)}${sets.length > 0 ? ` in ${joinWords(sets)}` : ""}`;
}

/** What a commit of these files is about, for its first line, unless somebody says it better */
export function suggestMessage(files: UncommittedFile[]): string {
  // A spec goes along with what it is for, and is only told of by itself
  const isSpec = ({ definition }: UncommittedFile) =>
    definition?.kind === "test" || definition?.kind === "scenario";
  const told = files.every(isSpec) ? files : files.filter((file) => !isSpec(file));
  if (told.length === 0) return "";
  const one = told.length === 1 && (tellRollout(told[0]) ?? tellEdit(told[0]));
  if (one && one.length <= MOST_LETTERS) return one;

  const tell = (isNamed: boolean) => {
    const parts = VERBS.flatMap(([change, verb]) => {
      const ofChange = told.filter((file) => file.change === change);
      return ofChange.length > 0 ? [`${verb} ${tellFiles(ofChange, isNamed)}`] : [];
    }).map((part, index) => (index === 0 ? part : part[0].toLowerCase() + part.slice(1)));
    // With an "and" in one of them, a comma says where the next begins
    return parts.length > 1 && parts.some((part) => part.includes(" and "))
      ? `${parts.slice(0, -1).join(", ")}, and ${parts[parts.length - 1]}`
      : joinWords(parts);
  };
  const options = [tell(true), tell(false), `Change ${told.length} definitions`];
  return options.find((option) => option.length <= MOST_LETTERS)!;
}

/** A name for a branch as Git takes it, of whatever is typed for one. Nothing where none is left. */
export function toBranchName(typed: string): string | undefined {
  const name = typed
    // What Git or a shell has a meaning for, and what cannot be seen
    .replace(/(?:@\{|[\s~^:?*[\]\\\p{Cc}(){}<>|&;$!`'"])+|\.{2,}/gu, "-")
    .split("/")
    .map((part) => part.replace(/^[-.]+|(\.lock|[-.])+$/g, ""))
    .filter(Boolean)
    .join("/");
  return name === "" || name === "@" ? undefined : name;
}

/** As long as the list of branches shows it whole */
const LONGEST_NAME = 38;
/** What a name that was cut off must not end with */
const LEADS_ON = /(-(a|an|and|as|by|for|from|in|of|on|or|the|to|with))+$/;

/** What a branch for a commit might be called: the same as the commit, said as a name */
export function suggestBranch(message: string, taken: string[]): string | undefined {
  const toName = (text: string) =>
    toBranchName(
      text
        // A word that begins a sentence is one like any other, and a key stays as it is
        .replace(/(?<![\p{L}\p{N}._-])\p{Lu}(?=\p{Ll}*(\s|$))/gu, (letter) => letter.toLowerCase())
        .replace(/[^\p{L}\p{N}._]+/gu, "-"),
    );
  let name = toName(message);
  // Of several things the first one says enough, and of a long one its first words
  if (name && name.length > LONGEST_NAME) name = toName(message.split(/, | and /)[0]);
  if (name && name.length > LONGEST_NAME) {
    const cut = name.slice(0, LONGEST_NAME + 1).replace(/-[^-]*$/, "");
    name = toBranchName(cut.slice(0, LONGEST_NAME).replace(LEADS_ON, ""));
  }
  if (!name) return undefined;
  let free = name;
  for (let count = 2; taken.includes(free); count++) free = `${name}-${count}`;
  return free;
}
