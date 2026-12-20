import { useEffect, useRef } from 'react'

export function useDraft(view, save, delay = 800) {
  const draft = JSON.stringify({ values: view.payload, hash: view.hash })
  // What the form started with is nobody's edit, so it is not kept.
  const started = useRef(draft)

  useEffect(() => {
    if (draft === started.current) return
    started.current = undefined
    const timer = setTimeout(() => save(draft), delay)

    return () => clearTimeout(timer)
  }, [draft, save, delay])
}
