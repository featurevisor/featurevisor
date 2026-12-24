/** What a Markdown renderer hands its plugins: elements with a name, and text */
export interface MarkdownNode {
  type: string;
  tagName?: string;
  value?: string;
  properties?: Record<string, unknown>;
  children?: MarkdownNode[];
}

/**
 * Shows an image in a description as a link to it, by its own text. A Catalog loads nothing but
 * what was exported with it, so that it works without the internet and tells no other server who
 * reads it. An image inside a link is its text alone, and so is one without a full address, which
 * the export has no file for.
 */
export function linkImages() {
  return (tree: MarkdownNode) => replaceImages(tree, false);
}

function replaceImages(node: MarkdownNode, inLink: boolean) {
  node.children = node.children?.map((child) => {
    if (child.tagName !== "img") {
      replaceImages(child, inLink || child.tagName === "a");
      return child;
    }

    const address = String(child.properties?.src || "");
    const text = { type: "text", value: String(child.properties?.alt || "") || address };
    return inLink || !/^(?:https?:)?\/\//i.test(address)
      ? text
      : { type: "element", tagName: "a", properties: { href: address }, children: [text] };
  });
}
