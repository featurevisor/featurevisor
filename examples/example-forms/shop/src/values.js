export const valueAt = (values, path) =>
  path.split('.').reduce((value, key) => value?.[key], values)

export function withValueAt(values, path, value) {
  const [key, ...rest] = path.split('.')
  const copy = Array.isArray(values) ? [...values] : { ...values }
  const next =
    rest.length > 0 ? withValueAt(copy[key], rest.join('.'), value) : value

  if (next === undefined) delete copy[key]
  else copy[key] = next

  return copy
}
