import { Fragment } from 'react'

export function Fields({ fields, renderField, renderList, errorOf }) {
  return fields
    .filter((field) => !field.excluded)
    .map((field) => {
      // An object's own issue, such as `required` when it is not there.
      const error = field.renderAs === 'object' && errorOf?.(field)

      return (
        <Fragment key={field.path}>
          {field.renderAs === 'object' ? (
            <fieldset>
              <legend>{field.annotations.title ?? field.name}</legend>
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
