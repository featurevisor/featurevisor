import { getTabOf } from "./problems";

it.each([
  ["feature", "/rules/production/@benelux/variables/hero", "/rules/production"],
  ["feature", "/rules/@everyone/percentage", "/rules"],
  ["feature", "/force/0/conditions", "/force"],
  ["feature", "/variablesSchema/hero/type", "/variables"],
  ["feature", "/tags/0", ""],
  ["variable", "/overrides/production/@benelux", "/overrides/production"],
  ["variable", "/defaultValue/limits", ""],
  ["schema", "/mutations/0/mutate", "/mutations"],
  ["segment", "/conditions/1", ""],
  ["feature", undefined, ""],
] as const)("knows which tab of a %s shows %s", (kind, pointer, tab) => {
  expect(getTabOf(kind, pointer)).toBe(tab);
});
