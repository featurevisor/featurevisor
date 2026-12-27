import { getSearchKeys, isMac } from "./platform";

describe("the reader's keyboard", () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  const on = (platform: string) =>
    Object.defineProperty(globalThis, "navigator", { value: { platform }, configurable: true });

  afterEach(() => {
    if (original) Object.defineProperty(globalThis, "navigator", original);
    else delete (globalThis as { navigator?: unknown }).navigator;
  });

  it("names the keys it has", () => {
    on("MacIntel");
    expect(isMac()).toBe(true);
    expect(getSearchKeys()).toEqual(["⌘", "K"]);
    on("iPad");
    expect(isMac()).toBe(true);
    for (const platform of ["Win32", "Linux x86_64"]) {
      on(platform);
      expect(getSearchKeys()).toEqual(["Ctrl", "K"]);
    }
  });
});
