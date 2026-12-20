import { useState } from 'react'
import { useSchema } from '@featurevisor/schemas-react'
import { saveField } from '../autosave'
import { clearIssues } from '../rows'
import { valueAt, withValueAt } from '../values'
import { Field } from './Field'
import { Fields } from './Fields'

export function ProfileSettings({ record, save }) {
  const profile = useSchema('profile')
  const [saved, setSaved] = useState(() => profile.startingValues(record))
  const [values, setValues] = useState(saved)
  // Fields that failed. Each is tried again when another one saves.
  const [waiting, setWaiting] = useState([])
  const [issues, setIssues] = useState([])
  const [done, setDone] = useState()

  const change = (path, value) => {
    setValues((values) => withValueAt(values, path, value))
    setIssues((issues) =>
      clearIssues(issues, [path, ...profile.dependents(path)]),
    )
    setDone(undefined)
  }

  const commit = async (path) => {
    let next = saved
    const failed = []
    const found = []

    for (const each of new Set([path, ...waiting])) {
      const value = valueAt(values, each)
      if (value === valueAt(next, each)) continue

      const result = saveField(profile, next, each, value)
      if (result.issues) {
        failed.push(each)
        found.push(...result.issues)
      } else next = result.value
    }

    setWaiting(failed)
    setIssues(found)
    if (next === saved) return

    await save(next)
    setSaved(next)
    setDone(path)
  }

  // A list's issue is at one of its items, such as `interests.1`.
  const errorOf = ({ path }) =>
    issues.find((issue) => `${issue.path.join('.')}.`.startsWith(`${path}.`))
      ?.message

  return (
    <form noValidate>
      <Fields
        fields={profile.withInput(values).fields}
        renderField={(field) => (
          <Field
            field={field}
            value={valueAt(values, field.path)}
            onChange={(value) => change(field.path, value)}
            onBlur={() => commit(field.path)}
            error={errorOf(field)}
            status={done === field.path ? 'Saved' : undefined}
          />
        )}
      />
    </form>
  )
}
