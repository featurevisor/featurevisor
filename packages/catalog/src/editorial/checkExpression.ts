import { compile } from "@featurevisor/expressions";

import { colourExpression, expressionParts } from "../components/expressionTokens";
import type { CatalogEntityType } from "../types";
import type { Names } from "./completeExpression";

/** What keeps an expression from meaning something, and where it does */
export interface Finding {
  start: number;
  end: number;
  message: string;
  /** What to write instead, where it cannot be read */
  hint?: string;
  /** What was likely meant, to stand there instead */
  fix?: { name: string; text: string };
  /** What could be made for it to mean something, where nothing is called anything like it */
  missing?: { type: CatalogEntityType; key: string };
}

/** What is wrong, and what to write instead where that is known */
export const tellFinding = (finding?: Pick<Finding, "message" | "hint">) =>
  finding && [finding.message, finding.hint].filter(Boolean).join(" ");

/** The first thing wrong with how an expression is written, or else each name that nothing has */
export function checkExpression(
  source: string,
  names: Pick<Names, "index" | "inputs">,
  options: { namespaceCharacter?: string; input?: boolean },
): Finding[] {
  if (!source.trim() || source === "*") return [];
  const { errors } = compile(source, options);
  if (errors.length > 0) {
    return errors.map(({ start, end, message, hint }) => ({
      start: start.offset,
      end: end.offset,
      message,
      ...(hint ? { hint } : {}),
    }));
  }
  return findUnknown(source, names);
}

function findUnknown(source: string, { index }: Pick<Names, "index">): Finding[] {
  if (!index) return [];
  const { entities } = index;
  const findings: Finding[] = [];
  let at = 0;
  for (const line of colourExpression(source)) {
    for (const { tokens, reference } of expressionParts(line)) {
      const start = at;
      at += tokens.reduce((length, { text }) => length + text.length, 0);
      if (!reference) continue;
      const { type, key, variable } = reference;
      const end = at;
      const say = (message: string, names?: string[], missing?: Finding["missing"]) => {
        const name = names && findNearest(variable ?? key, names);
        const text = source.slice(start, end);
        findings.push({
          start,
          end,
          message,
          ...(name
            ? { fix: { name, text: text.replace(variable ?? key, name) } }
            : missing && { missing }),
        });
      };
      const has = (kind: typeof type, name = key) =>
        entities[kind].some((entity) => entity.key === name);

      if (variable !== undefined) {
        const keys = entities.feature.find((feature) => feature.key === key)?.variableKeys;
        if (keys && !keys.includes(variable)) {
          say(`${key} has no variable ${variable}.`, keys);
        }
      } else if (type === "segment" && !has("segment") && has("attribute", key.split(".")[0])) {
        say(`${key} is an attribute, so say what it is compared with.`);
      } else if (!has(type) && !(type === "attribute" && isWithin(entities.attribute, tokens))) {
        // A name alone can be of either
        const keys = [...entities[type], ...(type === "segment" ? entities.attribute : [])];
        say(
          `There is no ${type} ${key}.`,
          keys.map((entity) => entity.key),
          { type, key },
        );
      }
    }
    // The end of the line
    at += 1;
  }
  return findings;
}

/** Whether a name leads into an attribute whose own key has parts, as with a namespace */
const isWithin = (attributes: Array<{ key: string }>, tokens: Array<{ text: string }>) => {
  const name = tokens.map(({ text }) => text).join("");
  return attributes.some(({ key }) => name === key || name.startsWith(`${key}.`));
};

/** The name that was likely meant, which is a letter or two away from what was typed */
function findNearest(typed: string, names: string[]): string | undefined {
  let nearest: string | undefined;
  let least = Math.min(3, Math.ceil(typed.length / 3) + 1);
  for (const name of names) {
    const distance = getDistance(typed.toLowerCase(), name.toLowerCase(), least);
    if (distance >= least) continue;
    least = distance;
    nearest = name;
  }
  return nearest;
}

/** How many letters have to be added, left out or changed to get from one word to another */
function getDistance(from: string, to: string, most: number): number {
  if (Math.abs(from.length - to.length) >= most) return most;
  let row = Array.from({ length: to.length + 1 }, (_, index) => index);
  for (let i = 1; i <= from.length; i++) {
    const next = [i];
    for (let j = 1; j <= to.length; j++) {
      next[j] = Math.min(
        row[j] + 1,
        next[j - 1] + 1,
        row[j - 1] + (from[i - 1] === to[j - 1] ? 0 : 1),
      );
    }
    row = next;
  }
  return row[to.length];
}
