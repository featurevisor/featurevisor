import { useCatalog } from "../context/CatalogContext";
import type { EntityDetail } from "../types";
import { Icon } from "./icons";
import { MENU_ITEM_CLASS, POPOVER_CLASS, useMenu } from "./menu";

const providerNames: Record<string, string> = {
  github: "GitHub",
  gitlab: "GitLab",
  bitbucket: "Bitbucket",
};

/** Only a branch read from origin's HEAD is called the default branch. */
function getProposeTitle(
  provider: string | undefined,
  branch: string | undefined,
  kind: "configured" | "default" | "checkout" | undefined,
) {
  const where =
    kind === "default"
      ? `on the default branch, ${branch}`
      : kind === "checkout"
        ? `on ${branch}, the branch checked out when this Catalog was exported`
        : branch
          ? `on ${branch}`
          : "";
  return `Opens the file in ${provider || "your Git host"}'s editor ${where}, where you can propose the change for review`
    .replace(/\s+,/, ",")
    .replace(/\s+/g, " ");
}

/** Source links in the entity header: the Git host in static exports, editors in local serve mode. */
export function EditLink(props: { sourcePath?: string; editLinks?: EntityDetail["editLinks"] }) {
  const { manifest } = useCatalog();
  const menu = useMenu("More ways to open this file");

  // Encode each segment, so folders containing "#" or "?" stay part of the path.
  const encodedPath = props.sourcePath?.split("/").map(encodeURIComponent).join("/");
  const fill = (template?: string) =>
    encodedPath && template ? template.replace("{{path}}", encodedPath) : undefined;
  const viewHref = fill(manifest.links?.source);
  const proposeHref = fill(manifest.links?.edit);
  const provider = manifest.links?.provider ? providerNames[manifest.links.provider] : undefined;
  const viewLabel = provider ? `View on ${provider}` : "View source";
  const proposeTitle = getProposeTitle(
    provider,
    manifest.links?.branch,
    manifest.links?.branchKind,
  );
  const editors = (manifest.dev?.editors || []).filter((editor) => props.editLinks?.[editor.id]);

  const splitButtonClass =
    "inline-flex h-8 cursor-pointer items-center border border-border bg-elevated text-[13px] font-medium text-text outline-none transition-colors hover:border-edge hover:bg-raised focus-visible:ring-2 focus-visible:ring-accent";

  // One split button: the first action is the button, the rest sit behind the caret.
  // Local serve mode leads with the editor, static exports with the Git host's view.
  const actions = [
    ...editors.map((editor) => ({
      key: editor.id,
      href: props.editLinks?.[editor.id],
      label: `Open in ${editor.label}`,
      external: false,
      title: undefined as string | undefined,
    })),
    ...(viewHref
      ? [
          {
            key: "view",
            href: viewHref,
            label: viewLabel,
            external: true,
            title: undefined,
          },
        ]
      : []),
    ...(proposeHref
      ? [
          {
            key: "propose",
            href: proposeHref,
            label: "Propose change",
            external: true,
            title: proposeTitle,
          },
        ]
      : []),
  ];
  if (actions.length === 0) return null;
  const [primary, ...menuItems] = actions;
  const externalProps = (external: boolean) =>
    external ? { target: "_blank", rel: "noreferrer" } : {};

  return (
    <div ref={menu.containerRef} className="relative inline-flex">
      <a
        href={primary.href}
        title={primary.title}
        {...externalProps(primary.external)}
        className={`${splitButtonClass} px-3 ${menuItems.length ? "rounded-l-md" : "rounded-md"}`}
      >
        {primary.label}
      </a>
      {menuItems.length > 0 && (
        <button
          {...menu.buttonProps}
          className={`${splitButtonClass} -ml-px rounded-r-md px-2`}
          aria-label="More ways to open this file"
        >
          <Icon name="chevronDown" className="h-3.5 w-3.5 text-faint" />
        </button>
      )}
      {menu.open && (
        <div
          {...menu.menuProps}
          // At least as wide as the button and caret, so the menu reads as part of the control
          className={`absolute right-0 top-full z-40 mt-1.5 min-w-full ${POPOVER_CLASS}`}
        >
          {menuItems.map((item) => (
            <a
              key={item.key}
              role="menuitem"
              tabIndex={-1}
              href={item.href}
              title={item.title}
              {...externalProps(item.external)}
              className={MENU_ITEM_CLASS}
              onClick={() => menu.close(false)}
            >
              {item.label}
            </a>
          ))}
        </div>
      )}
    </div>
  );
}
