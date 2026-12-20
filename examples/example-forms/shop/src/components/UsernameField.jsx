import { useValidation } from '@featurevisor/schemas-react'
import { Field } from './Field'

export function UsernameField({ field, value, onChange, error }) {
  const live = useValidation(field, value, { debounce: 400 })
  const found = value ? live.issues?.[0]?.message : undefined

  return (
    <Field
      field={field}
      value={value}
      onChange={onChange}
      error={error ?? found}
      status={value && live.validating ? 'Checking…' : undefined}
    />
  )
}
