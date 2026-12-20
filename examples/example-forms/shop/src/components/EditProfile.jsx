import { useCallback } from 'react'
import { useSchema } from '@featurevisor/schemas-react'
import { readDraft } from '../drafts'
import { SchemaForm } from './SchemaForm'

export function EditProfile({ record, onSave }) {
  const { hash } = useSchema('profile')
  const key = `draft:profile:${record.id}`
  const keep = useCallback((draft) => localStorage.setItem(key, draft), [key])

  return (
    <SchemaForm
      key={record.id}
      schemaKey="profile"
      record={readDraft(key, hash) ?? record}
      onDraft={keep}
      onSubmit={async (value) => {
        const issues = await onSave(record.id, value)
        if (!issues) localStorage.removeItem(key)

        return issues
      }}
    />
  )
}
