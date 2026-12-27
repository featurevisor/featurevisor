import { useCatalog } from "../context/CatalogContext";
import { useIsEditorial } from "../editable";
import type { EntityDetail } from "../types";
import { Icon } from "./icons";
import { MENU_ITEM_CLASS, Popover, useMenu } from "./menu";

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
  return `Opens the file in ${provider || "your Git host"}’s editor ${where}, where you can propose the change for review`
    .replace(/\s+,/, ",")
    .replace(/\s+/g, " ");
}

/**
 * Source links in the entity header: the Git host in static exports, editors in local serve mode.
 * Where each environment has a file of its own, the menu leads to the others too, since what the
 * page shows side by side, such as rules, is written in each.
 */
export function EditLink(props: {
  sourcePath?: string;
  editLinks?: EntityDetail["editLinks"];
  perEnvironment?: EntityDetail["perEnvironment"];
}) {
  const { manifest } = useCatalog();
  const menu = useMenu("More ways to open this file");

  // Encode each segment, so folders containing "#" or "?" stay part of the path.
  const fill = (template?: string, sourcePath = props.sourcePath) =>
    sourcePath && template
      ? template.replace("{{path}}", sourcePath.split("/").map(encodeURIComponent).join("/"))
      : undefined;
  const viewHref = fill(manifest.links?.source);
  // Where the page itself can change it, there is no need for the one of the Git host
  const isEditorial = useIsEditorial();
  const proposeHref = isEditorial ? undefined : fill(manifest.links?.edit);
  const provider = manifest.links?.provider ? providerNames[manifest.links.provider] : undefined;
  const viewLabel = provider ? `View on ${provider}` : "View source";
  const proposeTitle = getProposeTitle(
    provider,
    manifest.links?.branch,
    manifest.links?.branchKind,
  );
  const editors = (manifest.dev?.editors || []).filter((editor) => props.editLinks?.[editor.id]);

  const splitButtonClass =
    "inline-flex h-8 cursor-pointer items-center border border-border bg-elevated text-ui font-medium text-text outline-none transition-colors hover:border-edge hover:bg-raised focus-visible:ring-2 focus-visible:ring-accent";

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
  // The same way to open it as the button's own, for each of the other environments' files
  const otherFiles = (manifest.projectConfig.environments || []).flatMap((environment) => {
    const file = props.perEnvironment?.others[environment];
    const href =
      file &&
      (editors.length
        ? file.editLinks?.[editors[0].id]
        : fill(manifest.links?.source || manifest.links?.edit, file.sourcePath));
    return href ? [{ key: environment, href }] : [];
  });
  const hasMenu = menuItems.length > 0 || otherFiles.length > 0;
  const externalProps = (external: boolean) =>
    external ? { target: "_blank", rel: "noreferrer" } : {};

  return (
    <div ref={menu.containerRef} className="relative inline-flex">
      <a
        href={primary.href}
        data-tip={primary.title}
        {...externalProps(primary.external)}
        className={`${splitButtonClass} px-3 ${hasMenu ? "rounded-l-md" : "rounded-md"}`}
      >
        {primary.label}
      </a>
      {hasMenu && (
        <button
          {...menu.buttonProps}
          className={`${splitButtonClass} -ml-px rounded-r-md px-2`}
          aria-label="More ways to open this file"
        >
          <Icon name="chevronDown" className="h-3.5 w-3.5 text-faint" />
        </button>
      )}
      <Popover
        {...menu.menuProps}
        align="right"
        // At least as wide as the button and caret, so the menu reads as part of the control
        className="min-w-full p-1"
      >
        <>
          {menuItems.map((item) => (
            <a
              key={item.key}
              role="menuitem"
              tabIndex={-1}
              href={item.href}
              data-tip={item.title}
              {...externalProps(item.external)}
              className={MENU_ITEM_CLASS}
              onClick={() => menu.close(false)}
            >
              {item.label}
            </a>
          ))}
          {otherFiles.length > 0 && (
            <>
              <p
                role="presentation"
                className={`caption px-2 pb-1 ${menuItems.length ? "mt-1 border-t border-border pt-2.5" : "pt-1.5"}`}
              >
                Its file in
              </p>
              {otherFiles.map((file) => (
                <a
                  key={file.key}
                  role="menuitem"
                  tabIndex={-1}
                  href={file.href}
                  translate="no"
                  {...externalProps(primary.external)}
                  className={MENU_ITEM_CLASS}
                  onClick={() => menu.close(false)}
                >
                  {file.key}
                </a>
              ))}
            </>
          )}
        </>
      </Popover>
    </div>
  );
}
