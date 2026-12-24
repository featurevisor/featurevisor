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

/** Development before the environments between, and those before production */
export function compareEnvironmentGroups(left: string, right: string) {
  return getEnvironmentSortGroup(left) - getEnvironmentSortGroup(right);
}

/** Development first and production last, as a change travels, and the rest by name between them */
export function sortEnvironmentKeys(left: string, right: string) {
  return compareEnvironmentGroups(left, right) || left.localeCompare(right);
}

/** The order promotions lead through environments that are sets, which no name changes */
let promotionOrder: string[] | undefined;

/** Has every list of the project's environments follow promotions, or names again without any */
export function setPromotionOrder(environments: string[] | undefined) {
  promotionOrder = environments;
}

/**
 * The project's environments as a change travels through them, which ends at production. Those
 * between development and production keep the order the project lists them in.
 */
export function orderEnvironments(environments: string[] | undefined) {
  const order = promotionOrder;
  return [...(environments || [])].sort((left, right) =>
    order?.includes(left) && order.includes(right)
      ? order.indexOf(left) - order.indexOf(right)
      : compareEnvironmentGroups(left, right),
  );
}

/**
 * Compares environments by the project's order, and by name where the project does not list them,
 * such as a key left in a definition after its environment was removed.
 */
export function compareEnvironments(environments: string[] | undefined) {
  const order = orderEnvironments(environments);
  return (left = "", right = "") => {
    const [from, to] = [order.indexOf(left), order.indexOf(right)];
    return from !== -1 && to !== -1 ? from - to : sortEnvironmentKeys(left, right);
  };
}
