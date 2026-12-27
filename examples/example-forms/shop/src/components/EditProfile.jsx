import { useCallback } from 'react'
import { useSchema } from '@featurevisor/schemas-react'
import { keepDraft, readDraft } from '../drafts'
import { SchemaForm } from './SchemaForm'

export function EditProfile({ record, onSave }) {
  const { hash } = useSchema('profile')
  const key = `draft:profile:${record.id}`
  const keep = useCallback((draft) => keepDraft(key, draft), [key])

  return (
    <SchemaForm
      key={record.id}
      schemaKey="profile"
      record={record}
      draft={readDraft(key, hash)}
      onDraft={keep}
      onSubmit={(value) => onSave(record.id, value)}
    />
  )
}
