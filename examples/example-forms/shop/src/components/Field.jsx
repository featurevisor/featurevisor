import { useId } from 'react'
import { useT } from '../i18n'

export function Field({ field, value = '', onChange, onBlur, error, status }) {
  const t = useT()
  const { title, help } = field.annotations
  // Unique on the page, so two forms of one schema keep their labels apart.
  const id = `${useId()}-${field.path}`
  const message = error ?? status
  const control = {
    id,
    name: field.path,
    onBlur,
    'aria-invalid': Boolean(error),
    'aria-describedby': describedBy(id, help, message),
  }

  return (
    <div>
      <label htmlFor={id}>{t(title ?? field.name)}</label>
      <Control field={field} value={value} onChange={onChange} {...control} />
      {help && <small id={`${id}-help`}>{t(help)}</small>}
      <p id={`${id}-message`} aria-live="polite">
        {message}
      </p>
    </div>
  )
}

function describedBy(id, help, message) {
  const ids = []
  if (help) ids.push(`${id}-help`)
  if (message) ids.push(`${id}-message`)
  return ids.length > 0 ? ids.join(' ') : undefined
}

function Control({ field, value, onChange, ...control }) {
  const t = useT()
  const { placeholder, input, autocomplete, readOnly } = field.annotations
  const { constraints, options, renderAs } = field

  if (renderAs === 'boolean') {
    return (
      <input
        {...control}
        type="checkbox"
        required={constraints.required}
        disabled={readOnly}
        checked={Boolean(value)}
        onChange={({ target }) => onChange(target.checked)}
      />
    )
  }

  if (options.length > 0) {
    // A choice's value can be a number, and an option element holds text.
    const choice = (text) =>
      options.find((option) => String(option.value) === text)?.value ?? ''

    return (
      <select
        {...control}
        required={constraints.required}
        multiple={constraints.multiple}
        disabled={readOnly}
        value={constraints.multiple ? value || [] : value}
        onChange={({ target }) =>
          onChange(
            constraints.multiple
              ? Array.from(target.selectedOptions, ({ value }) => choice(value))
              : choice(target.value),
          )
        }
      >
        {!constraints.multiple && <option value="">{t('form.choose')}</option>}
        {options
          .filter((option) => !option.hidden)
          .map((option) => (
            <option key={option.value} value={option.value}>
              {t(option.title ?? option.value)}
            </option>
          ))}
      </select>
    )
  }

  if (renderAs === 'number') {
    return (
      <input
        {...control}
        step="any"
        {...constraints}
        type="number"
        readOnly={readOnly}
        value={value ?? ''}
        onChange={({ target }) =>
          onChange(target.value && target.valueAsNumber)
        }
      />
    )
  }

  if (input === 'multiline') {
    return (
      <textarea
        {...control}
        {...constraints}
        readOnly={readOnly}
        value={value ?? ''}
        placeholder={placeholder && t(placeholder)}
        onChange={({ target }) => onChange(target.value)}
      />
    )
  }

  return (
    <input
      {...control}
      {...constraints}
      type={inputType(input, renderAs)}
      readOnly={readOnly}
      value={value ?? ''}
      placeholder={placeholder && t(placeholder)}
      autoComplete={autocomplete}
      onChange={({ target }) => onChange(target.value)}
    />
  )
}

function inputType(input, renderAs) {
  if (renderAs === 'date') return 'date'
  if (input === 'newPassword') return 'password'
  return ['email', 'tel', 'url', 'password', 'search'].includes(input)
    ? input
    : 'text'
}
