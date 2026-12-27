import { Fragment } from 'react'
import { useT } from '../i18n'

export function Fields({ fields, renderField, renderList, errorOf }) {
  const t = useT()

  return fields
    .filter((field) => !field.excluded)
    .map((field) => {
      // An object's own issue, such as `required` when it is not there.
      const error = field.renderAs === 'object' && errorOf?.(field)

      return (
        <Fragment key={field.name}>
          {field.renderAs === 'object' ? (
            <fieldset>
              <legend>{t(field.annotations.title ?? field.name)}</legend>
              <Fields
                fields={field.fields}
                renderField={renderField}
                renderList={renderList}
                errorOf={errorOf}
              />
              {error && (
                <p data-issue={field.path} tabIndex={-1}>
                  {error}
                </p>
              )}
            </fieldset>
          ) : field.renderAs === 'list' ? (
            renderList(field)
          ) : (
            renderField(field)
          )}
        </Fragment>
      )
    })
}
