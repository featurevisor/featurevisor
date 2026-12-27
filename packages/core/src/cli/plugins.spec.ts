import { commonCommands, nonProjectCommands, projectCommands } from "./plugins";

describe("core: CLI plugins", function () {
  it.each(Object.entries({ ...nonProjectCommands, ...projectCommands, ...commonCommands }))(
    "registers %s under the name its plugin gives",
    function (name, load) {
      expect(load().command.split(" ")[0]).toEqual(name);
    },
  );
});
