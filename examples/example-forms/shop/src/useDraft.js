import { useEffect } from 'react'

const textOf = ({ payload, hash }) => JSON.stringify({ values: payload, hash })

// Keeps a draft of what differs from what is saved, once typing pauses. `keep`
// gets no draft when nothing differs.
export function useDraft(view, saved, keep, delay = 800) {
  const text = textOf(view)
  const draft = text === textOf(saved) ? undefined : text

  useEffect(() => {
    const timer = setTimeout(() => keep(draft), draft ? delay : 0)

    return () => clearTimeout(timer)
  }, [draft, keep, delay])
}
