import { inPlainWords } from "./plainWords";

const tell = (message: string, path = "/issues/0/message") =>
  inPlainWords({ code: "invalid", message, path }).message;

test("what a parser says is told as what is needed", () => {
  for (const [said, told] of [
    ["Too small: expected string to have >=1 characters", "It cannot be empty."],
    ["Too small: expected array to have >=1 items", "It cannot be empty."],
    [
      'circular dependency found: segment "dutch" conditions[1] -> segment "dutch"',
      "dutch cannot depend on itself.",
    ],
    [
      'circular dependency found: feature "shop" variable "fee" -> segment "b" conditions[0] -> feature "shop" variable "fee"',
      "This goes in a circle: shop.fee depends on b, which depends on shop.fee.",
    ],
    ["Too small: expected array to have >=2 items", "It needs at least 2 items."],
    ["Too big: expected string to have <=20 characters", "It takes at most 20 characters."],
    ["Too big: expected number to be <=100", "It can be at most 100."],
    ["Too small: expected number to be >=0", "It has to be at least 0."],
    ["Too small: expected number to be >0", "It has to be more than 0."],
    ["Invalid input: expected string, received undefined", "It takes text."],
    ["Invalid input: expected number, received string", "It takes a number, not text."],
    ['Invalid option: expected one of "all"|"any"', 'It has to be one of "all", "any".'],
  ]) {
    expect(tell(said)).toBe(told);
  }
});

test("what is missing is named, which its path does in a terminal", () => {
  expect(tell("Required")).toBe("It needs a message.");
  expect(tell("Missing required `value`. Expected string.", "/variations/0/value")).toBe(
    "It needs a value.",
  );
  expect(tell("Required", "/variations/0/attributes")).toBe("It needs attributes.");
});

test("anything else is left as it is", () => {
  const message = "Unknown segment `nowhere`. Did you mean `nowhereElse`?";
  expect(tell(message)).toBe(message);
});

test("what to do about it is told along with it", () => {
  const told = inPlainWords({
    code: "expression_unknown_operator",
    message: "`is` is not an operator.",
    hint: "Write plan == ...",
  });
  expect(told.message).toBe("`is` is not an operator. Write plan == ...");
  expect(told.hint).toBeUndefined();
});
