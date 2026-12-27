import { renderToStaticMarkup } from "react-dom/server";

import { Message, toPlainMessage } from "./ui";

const render = (message: string) => renderToStaticMarkup(<Message>{message}</Message>);

test("what is code in a message is set as code", () => {
  expect(render("Expected a condition after `and`.")).toBe(
    "Expected a condition after <code>and</code>.",
  );
  expect(render("It needs a key.")).toBe("It needs a key.");
  expect(toPlainMessage("Use `is null`, not `== null`.")).toBe("Use is null, not == null.");
});

test("a tick that somebody typed stays", () => {
  expect(render("Unexpected ` here.")).toBe("Unexpected ` here.");
  expect(toPlainMessage("Unexpected ` here.")).toBe("Unexpected ` here.");
});
