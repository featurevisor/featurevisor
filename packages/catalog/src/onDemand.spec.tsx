import { renderToStaticMarkup } from "react-dom/server";

import { onDemand, useOnDemand, type OnDemand } from "./onDemand";

interface Code {
  Page: () => React.ReactNode;
}

function Show(props: { code: OnDemand<Code> }) {
  const code = useOnDemand(props.code);
  return code ? <code.Page /> : <p>Loading</p>;
}

describe("onDemand", () => {
  const Page = () => <h1>Ready</h1>;

  it("loads once, however often it is asked for", async () => {
    const load = jest.fn(async () => ({ Page }));
    const code = onDemand<Code>(load);
    expect(code.peek()).toBeUndefined();
    await Promise.all([code.load(), code.load()]);
    await code.load();
    expect(load).toHaveBeenCalledTimes(1);
    expect(code.peek()).toEqual({ Page });
  });

  it("shows what is already here in the same render, with no placeholder first", async () => {
    const code = onDemand<Code>(async () => ({ Page }));
    expect(renderToStaticMarkup(<Show code={code} />)).toBe("<p>Loading</p>");
    await code.load();
    expect(renderToStaticMarkup(<Show code={code} />)).toBe("<h1>Ready</h1>");
  });

  it("asks again after a failure", async () => {
    const load = jest
      .fn<Promise<Code>, []>()
      .mockRejectedValueOnce(new Error("Gone"))
      .mockResolvedValueOnce({ Page });
    const code = onDemand(load);
    await expect(code.load()).rejects.toThrow("Gone");
    expect(code.peek()).toBeUndefined();
    await expect(code.load()).resolves.toEqual({ Page });
  });
});
