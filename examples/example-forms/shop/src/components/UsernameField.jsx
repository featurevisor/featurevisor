import { useEffect, useState } from 'react'
import { useValidation } from '@featurevisor/schemas-react'
import { Field } from './Field'

export function UsernameField({ field, value, onChange, error }) {
  const live = useValidation(field, value, { debounce: 400 })
  // The text once typing has paused, so no message is read out at each key.
  const [paused, setPaused] = useState(value)
  useEffect(() => {
    const timer = setTimeout(() => setPaused(value), 600)

    return () => clearTimeout(timer)
  }, [value])
  const found =
    value && value === paused ? live.issues?.[0]?.message : undefined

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
