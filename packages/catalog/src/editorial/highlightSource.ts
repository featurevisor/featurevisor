import { OWN_KEY_CLASS, type CodeSegment } from "../components/codeEditor";
import { colourExpression } from "../components/expressionTokens";
import { TOKEN_CLASSES } from "../components/trees";
import { highlight as highlightFql } from "../pages/queryHighlight";
import { getInner, type Grammar, type Shape } from "./grammar";
import { readOutline, toOffset, type FileFormat, type Range, type Scalar } from "./outline";
import { getAt, type Path } from "./values";

/** What the places of a file may say, each looked up once however many of its lines ask for it */
function createShapes(grammar: Grammar, value: unknown) {
  const shapes = new Map<string, Shape | undefined>();
  const shapeAt = (path: Path): Shape | undefined => {
    const id = JSON.stringify(path);
    if (shapes.has(id)) return shapes.get(id);
    const parent = path.length > 0 ? shapeAt(path.slice(0, -1)) : undefined;
    const own = path.length === 0 ? grammar : parent && getInner(parent, path[path.length - 1]);
    const found = own?.(getAt(value, path));
    const keys = found?.keys?.();
    const shape = found && { ...found, ...(keys && { keys: () => keys }) };
    shapes.set(id, shape);
    return shape;
  };
  return shapeAt;
}

type Coloured = Range & { className: string };

/** The colours of an expression or a query, where the file has each part of it */
function colourText(scalar: Scalar, segments: CodeSegment[]): Coloured[] {
  let at = 0;
  return segments.flatMap(({ text, className }) => {
    const start = at;
    at += text.length;
    return className && text.trim()
      ? [{ start: toOffset(scalar, start), end: toOffset(scalar, at), className }]
      : [];
  });
}

/** An expression as it is where it can be typed in, with its segments on a ground of their own */
export function highlightExpression(source: string): CodeSegment[] {
  return colourExpression(source).flatMap((line, index) => [
    ...(index > 0 ? [{ text: "\n" }] : []),
    ...line
      // Guides are drawn for reading, and are plain room in the text
      .map(({ type, text }) => ({
        text,
        // The ground of a name takes no room either, so that the text stays under its colours
        className:
          type === "guide"
            ? undefined
            : type === "segment"
              ? "rounded bg-slate-100 text-text shadow-[0_0_0_2px_var(--color-slate-100)]"
              : TOKEN_CLASSES[type] || undefined,
      })),
  ]);
}

/** A file in colour, by what each part of it is, with the conditions and questions in it as well */
export function highlightSource(
  source: string,
  format: FileFormat,
  grammar?: Grammar,
): CodeSegment[] {
  const { tokens, value } = readOutline(source, format);
  const shapeAt = createShapes(grammar ?? (() => ({})), value);
  const isOwn = (path: Path) => {
    const parent = shapeAt(path.slice(0, -1));
    const name = path[path.length - 1];
    return Boolean(parent && !parent.isNamed && parent.keys && name in parent.keys());
  };

  const coloured = tokens.flatMap(({ type, start, end, part }): Coloured[] => {
    if (type === "comment") return [{ start, end, className: TOKEN_CLASSES.comment }];
    if (type === "punctuation") return [{ start, end, className: TOKEN_CLASSES.punctuation }];
    if (type === "key") {
      const className = part && isOwn(part.path) ? OWN_KEY_CLASS : TOKEN_CLASSES.name;
      return [{ start, end, className }];
    }
    const { scalar } = part!;
    const { language } = shapeAt(part!.path) || {};
    if (scalar && language && typeof scalar.value === "string") {
      const quotes =
        scalar.style === "single" || scalar.style === "double"
          ? [
              { start, end: start + 1, className: TOKEN_CLASSES.punctuation },
              { start: end - 1, end, className: TOKEN_CLASSES.punctuation },
            ]
          : [];
      const segments =
        language === "fql" ? highlightFql(scalar.text) : highlightExpression(scalar.text);
      return [...quotes, ...colourText(scalar, segments)];
    }
    const isText = typeof scalar?.value === "string";
    return [{ start, end, className: isText ? TOKEN_CLASSES.string : TOKEN_CLASSES.constant }];
  });

  const segments: CodeSegment[] = [];
  let at = 0;
  for (const { start, end, className } of coloured.sort(
    (left, right) => left.start - right.start,
  )) {
    if (start < at || end <= start) continue;
    if (start > at) segments.push({ text: source.slice(at, start) });
    segments.push({ text: source.slice(start, end), className });
    at = end;
  }
  if (at < source.length) segments.push({ text: source.slice(at) });
  return segments;
}
