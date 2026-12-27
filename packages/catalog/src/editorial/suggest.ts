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
  const rollout = told.length === 1 && tellRollout(told[0]);
  if (rollout && rollout.length <= MOST_LETTERS) return rollout;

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
