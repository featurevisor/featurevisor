import { isSchemaNode, withEveryField, type SchemaNode } from "../schemaNodes";
import { getMessagePlaceholders } from "./messagePlaceholders";
import { hasTitle, UNTITLED_MESSAGE, type Around } from "./messageWarnings";
import {
  checkConditions,
  checkKey,
  fieldAt,
  fieldNames,
  forEachEntry,
  namesField,
  readsInput,
  type EntryContext,
} from "./schemaEntries";

// Issues an object reports when their conditions match, after its own rules, nested at any depth.

/** Whether a node can take issues, which compare an object's fields, reporting it once when not. */
export function takesIssues(
  node: SchemaNode,
  path: (string | number)[],
  { schemasByKey, findings }: EntryContext,
): boolean {
  const own = withEveryField(node, schemasByKey);
  if (own && (own.type === "object" || isSchemaNode(own.properties))) return true;
  findings.push({
    path: [...path, "issues"],
    message: "`issues` goes on object nodes only, since its entries compare an object's fields.",
  });
  return false;
}

/** One list of an object's issues, at a path, nested at any depth, which read the fields of `whole`. */
export function checkIssues(
  node: SchemaNode,
  whole: SchemaNode,
  nodePath: (string | number)[],
  list: unknown[],
  at: (string | number)[],
  context: EntryContext,
  around: Around,
) {
  const { schemasByKey, findings } = context;
  // Keys are unique across the whole tree, since each is an issue's `params.refine`.
  const keys = new Set<string>();
  const visitEntries = (list: unknown, at: (string | number)[], readsAbove: boolean) => {
    forEachEntry(list, at, (entry, here) => {
      checkKey(keys, entry, here, "Issue", findings);
      const valid = checkConditions(
        entry.conditions,
        whole,
        nodePath,
        [...here, "conditions"],
        context,
      );
      // An entry nested under others matches only when they do, so their inputs count too.
      const reads = readsAbove || (valid && readsInput(entry.conditions));
      const nested = Array.isArray(entry.issues) ? entry.issues : undefined;
      if (entry.message === undefined) {
        if (!nested) {
          findings.push({
            path: [...here, "message"],
            message:
              "An issue needs a `message`, or `issues` nested under it, which it groups under its conditions.",
          });
        } else if (entry.path !== undefined) {
          findings.push({
            path: [...here, "path"],
            message:
              "An issue's `path` says where its `message` goes, so an entry that only groups others takes none.",
          });
        }
      } else if (valid && !reads) {
        findings.push({
          path: [...here, "conditions"],
          message:
            "An issue's conditions read at least one `input`, or it would fail every value for everyone they match. They say when a value fails, such as `input('confirmPassword') != input('password')`.",
        });
      }
      // One field, or each of a list, relative to the node.
      const paths = typeof entry.path === "string" ? [entry.path] : entry.path;
      if (Array.isArray(paths)) {
        paths.forEach((fieldPath, index) => {
          if (typeof fieldPath !== "string" || namesField(whole, fieldPath, schemasByKey)) return;
          findings.push({
            path: Array.isArray(entry.path) ? [...here, "path", index] : [...here, "path"],
            message: `\`${fieldPath}\` names no field of this node, whose fields are ${fieldNames(whole, schemasByKey)}. An issue's path is relative to the node it sits on.`,
          });
        });
      }
      const params = isSchemaNode(entry.params) ? entry.params : undefined;
      if (params && entry.message === undefined) {
        findings.push({
          path: [...here, "params"],
          message:
            "An issue's `params` fill its `message`, so an entry that only groups others takes none. Set them on the entries it groups.",
        });
      }
      for (const [name, param] of Object.entries(params || {})) {
        if (!isSchemaNode(param) || typeof param.input !== "string") continue;
        if (namesField(whole, param.input, schemasByKey)) continue;
        findings.push({
          path: [...here, "params", name, "input"],
          message: `\`${param.input}\` names no field of this node, whose fields are ${fieldNames(whole, schemasByKey)}. A param reads a field relative to the node the issue sits on.`,
        });
      }
      if (typeof entry.message === "string") {
        // Every issue carries `refine` and `title`, one about an open object's value its key, and an
        // entry's issue its own params too.
        const own = around.keyed && paths === undefined ? ["key"] : [];
        const names = ["refine", "title", ...own, ...Object.keys(params || {})];
        const placeholders = getMessagePlaceholders(entry.message);
        for (const placeholder of placeholders) {
          if (names.includes(placeholder)) continue;
          findings.push({
            path: [...here, "message"],
            message: `Placeholder "{${placeholder}}" is neither a param of this issue nor one every issue carries. Use ${names.map((name) => `{${name}}`).join(", ")}, add it to \`params\`, or write {{ and }} for literal braces.`,
          });
        }
        // `{title}` is the title of the field the issue sits at, or of the node without a path.
        const targets = Array.isArray(paths)
          ? paths.map((fieldPath) =>
              typeof fieldPath === "string" ? fieldAt(whole, fieldPath, schemasByKey) : undefined,
            )
          : [around.titled ? undefined : node];
        if (
          placeholders.includes("title") &&
          targets.some((target) => target && !hasTitle(target, schemasByKey))
        )
          findings.push({
            path: [...here, "message"],
            message: UNTITLED_MESSAGE,
            code: "message_without_title",
            warning: true,
          });
      }
      visitEntries(nested, [...here, "issues"], reads);
    });
  };
  visitEntries(list, at, false);
}
