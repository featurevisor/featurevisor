import { useEffect } from 'react'

export function useDraft(view, save, delay = 800) {
  const draft = JSON.stringify({ values: view.payload, hash: view.hash })

  useEffect(() => {
    const timer = setTimeout(() => save(draft), delay)

    return () => clearTimeout(timer)
  }, [draft, save, delay])
}
