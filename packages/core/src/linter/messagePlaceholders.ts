/** The placeholders of a message template: `{name}`, with `{{` and `}}` for literal braces. */
export function getMessagePlaceholders(template: string): string[] {
  const names: string[] = [];
  const pattern = /\{\{|\}\}|\{([^{}]*)\}/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(template))) {
    if (match[1] !== undefined) names.push(match[1]);
  }
  return names;
}
