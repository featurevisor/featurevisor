import { withValueAt } from './values.js'

export function saveField(handle, saved, path, value, options) {
  const next = withValueAt(saved, path, value)
  const about = [path, ...handle.dependents(path)]

  const { issues = [] } = handle.validate(next, options)
  const found = issues.filter((issue) => {
    const at = issue.path.join('.')
    return about.some((each) => at === each || at.startsWith(`${each}.`))
  })

  return found.length > 0
    ? { issues: found }
    : { value: handle.withInput(next, options).payload }
}
