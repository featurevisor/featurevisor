import { useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { useT } from '../i18n'

let last = 0
const nextId = () => ++last

export function Rows({ list, count, error, onAdd, onReorder, children }) {
  // A key per row, which stays with it when rows move.
  const t = useT()
  const [ids, setIds] = useState(() => Array.from({ length: count }, nextId))
  const { maxItems = Infinity } = list.constraints
  const { rowTitle = 'Row {n}' } = list.field('[]').annotations
  const indexes = ids.map((_, index) => index)

  const section = useRef(null)

  // A row that moves or goes takes the focus with it, so it lands on the row
  // acted on, the one after a removed row, or Add once no row is left.
  const update = (change, focused) => {
    flushSync(change)
    const rows = section.current.querySelectorAll(':scope > fieldset')
    const target = rows[Math.min(focused, rows.length - 1)]
    ;(target ?? section.current.querySelector(':scope > button')).focus()
  }
  const reorder = (order, focused) =>
    update(() => {
      setIds(order.map((index) => ids[index]))
      onReorder(order)
    }, focused)
  const swap = (a, b) =>
    reorder(
      indexes.map((index) => (index === a ? b : index === b ? a : index)),
      b,
    )

  return (
    <fieldset ref={section}>
      <legend>{t(list.annotations.title ?? list.name)}</legend>
      {indexes.map((index) => (
        <fieldset key={ids[index]} tabIndex={-1}>
          <legend>{t(rowTitle, { n: index + 1 })}</legend>
          {children(list.field(index))}
          <button
            type="button"
            disabled={index === 0}
            onClick={() => swap(index, index - 1)}
          >
            {t('form.moveUp')}
          </button>
          <button
            type="button"
            disabled={index === count - 1}
            onClick={() => swap(index, index + 1)}
          >
            {t('form.moveDown')}
          </button>
          <button
            type="button"
            onClick={() =>
              reorder(
                indexes.filter((each) => each !== index),
                index,
              )
            }
          >
            {t('form.remove')}
          </button>
        </fieldset>
      ))}
      <button
        type="button"
        disabled={count >= maxItems}
        onClick={() =>
          update(() => {
            setIds([...ids, nextId()])
            onAdd()
          }, count)
        }
      >
        {t('form.add')}
      </button>
      {maxItems < Infinity && <p>{t('form.count', { count, maxItems })}</p>}
      {error && (
        <p data-issue={list.path} tabIndex={-1}>
          {error}
        </p>
      )}
    </fieldset>
  )
}
