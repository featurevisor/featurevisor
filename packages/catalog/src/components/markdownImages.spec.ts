import { linkImages, type MarkdownNode } from "./markdownImages";

const image = (src: string, alt = ""): MarkdownNode => ({
  type: "element",
  tagName: "img",
  properties: { src, alt },
  children: [],
});
const text = (value: string): MarkdownNode => ({ type: "text", value });
const link = (href: string, ...children: MarkdownNode[]): MarkdownNode => ({
  type: "element",
  tagName: "a",
  properties: { href },
  children,
});
const shown = (...children: MarkdownNode[]) => {
  const paragraph: MarkdownNode = { type: "element", tagName: "p", children };
  linkImages()({ type: "root", children: [paragraph] });
  return paragraph.children;
};

describe("images in a description", () => {
  const address = "https://example.com/checkout.png";

  it("are links to them, by their own text", () => {
    expect(shown(text("See "), image(address, "The new page"))).toEqual([
      text("See "),
      link(address, text("The new page")),
    ]);
    expect(shown(image("//example.com/a.png", "A badge"))).toEqual([
      link("//example.com/a.png", text("A badge")),
    ]);
  });

  it("go by their address without a text", () => {
    expect(shown(image(address))).toEqual([link(address, text(address))]);
  });

  it("are text alone in a link, and without a full address", () => {
    expect(shown(link("https://example.com", image(address, "A badge")))).toEqual([
      link("https://example.com", text("A badge")),
    ]);
    expect(shown(image("./checkout.png", "The new page"))).toEqual([text("The new page")]);
  });
});
