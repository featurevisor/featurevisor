import * as React from "react";

import type { Command } from "../components/search";
import { isMac } from "../platform";
import { getCreateCommands } from "./create";
import { isKey } from "./wanted";

/*
 * What can be done with what is on the page, which the palette has as well. Each part of the page
 * that has something to offer keeps it here, and the palette looks as it opens.
 */
const offers = {
  changes: [] as Command[],
  definition: [] as Command[],
  repository: [] as Command[],
};

/** Has the palette offer the same as a part of the page, for as long as that is there */
export function useOffer(part: keyof typeof offers, commands: Command[]) {
  React.useEffect(() => {
    offers[part] = commands;
  });
  React.useEffect(
    () => () => {
      offers[part] = [];
    },
    [part],
  );
}

/** All that can be done from here, or with a name that nothing goes by yet */
export function getCommands(setKey?: string, missing?: string): Command[] {
  if (missing === undefined) {
    return [
      ...offers.changes,
      ...offers.definition,
      ...offers.repository,
      ...getCreateCommands(setKey),
    ];
  }
  // As it is where a key is typed, a space is most likely meant as a dash
  const key = missing.trim().replace(/\s+/g, "-");
  if (!isKey(key)) return [];
  const group = `Nothing is called “${key}” yet`;
  return getCreateCommands(setKey, key).map((command) => ({ ...command, group }));
}

/** What the keys do that only editing has */
export function getShortcuts() {
  const [command, shift, alt] = isMac() ? ["⌘", "⇧", "⌥"] : ["Ctrl", "Shift", "Alt"];
  return [
    { label: "Next value", keys: ["↑", "↓", "←", "→"] },
    { label: "Copy", keys: [command, "C"] },
    { label: "Move", keys: [alt, "↑", "↓"] },
    { label: "Cut", keys: [command, "X"] },
    { label: "Duplicate", keys: [shift, alt, "↓"] },
    { label: "Paste", keys: [command, "V"] },
    { label: "Undo", keys: [command, "Z"] },
    { label: "Save", keys: [command, "S"] },
    { label: "Redo", keys: [command, shift, "Z"] },
    { label: "Delete", keys: [isMac() ? "⌫" : "Del"] },
  ];
}
