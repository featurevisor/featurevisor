import { getCommands } from "./commands";
import { openCreate } from "./create";

jest.mock("./create", () => {
  const openCreate = jest.fn();
  return {
    openCreate,
    getCreateCommands: (setKey?: string, name?: string) => [
      { label: "New feature", icon: "plus", run: () => openCreate({ setKey, name }) },
    ],
  };
});

test("what was looked for and is not there can be made by that name", () => {
  const [command] = getCommands("web", " gift wrap ");
  expect(command).toMatchObject({
    label: "New feature",
    group: "Nothing is called “gift-wrap” yet",
  });
  command.run();
  expect(openCreate).toHaveBeenCalledWith({ setKey: "web", name: "gift-wrap" });
  // Unless nothing could be called that
  expect(getCommands("web", "rollout > 50%")).toEqual([]);
});

test("nothing is offered for a page that has nothing on it to change", () => {
  expect(getCommands("web").map(({ label }) => label)).toEqual(["New feature"]);
});
