/** What a page starts with, before anyone chose either */
test("trees are shown first, and expressions where conditions are changed", async () => {
  const view = await import("./conditionView");
  expect(view.hasConditionViews(false)).toBe(false);
  expect(view.hasConditionViews(true)).toBe(true);
  expect(view.namesEveryone()).toBe(false);

  view.preferExpressions();
  // Whatever the project writes, as its files stay the way they are
  expect(view.hasConditionViews(false)).toBe(true);
  expect(view.namesEveryone()).toBe(true);
});
