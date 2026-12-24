function getEnvironmentSortGroup(value: string) {
  const normalized = value.toLowerCase();

  if (normalized.startsWith("dev")) {
    return 0;
  }

  if (normalized.startsWith("prod")) {
    return 2;
  }

  return 1;
}

/** Development first and production last, as a change travels, and the rest by name between them */
export function sortEnvironmentKeys(left: string, right: string) {
  const leftGroup = getEnvironmentSortGroup(left);
  const rightGroup = getEnvironmentSortGroup(right);

  if (leftGroup !== rightGroup) {
    return leftGroup - rightGroup;
  }

  return left.localeCompare(right);
}
