import { useId } from 'react'
import { useSchema, useSearch } from '@featurevisor/schemas-react'
import { useT } from '../i18n'
import { cities } from '../optionSources'

const sources = { optionSources: [cities] }

export function CityField({ values, value = '', onChange, error }) {
  const t = useT()
  const field = useSchema('checkout', sources)
    .withInput(values)
    .field('deliveryAddress.city')
  const {
    options,
    searching,
    error: failed,
  } = useSearch(field, value, {
    debounce: 300,
    minLength: 2,
  })
  const id = useId()
  const message =
    error ?? (searching ? 'Searching…' : failed && 'Could not load cities')

  return (
    <div>
      <label htmlFor={id}>{t(field.annotations.title)}</label>
      <input
        {...field.constraints}
        id={id}
        name={field.path}
        list={`${id}-suggestions`}
        value={value}
        autoComplete="off"
        aria-invalid={Boolean(error)}
        aria-describedby={`${id}-message`}
        onChange={(event) => onChange(event.target.value)}
      />
      <datalist id={`${id}-suggestions`}>
        {options.map((option) => (
          <option key={option.value} value={option.value} />
        ))}
      </datalist>
      <p id={`${id}-message`} aria-live="polite">
        {message}
      </p>
    </div>
  )
}
