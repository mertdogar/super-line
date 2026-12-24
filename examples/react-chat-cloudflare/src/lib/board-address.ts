import { useCallback, useEffect, useState } from 'react'

const read = (): string | null => new URLSearchParams(location.search).get('board')

/** The open board, kept in the address bar as `?board=<id>`. */
export function useBoardAddress(): [string | null, (id: string | null) => void] {
  const [boardId, setBoardId] = useState(read)
  useEffect(() => {
    const onPopState = (): void => setBoardId(read())
    addEventListener('popstate', onPopState)
    return () => removeEventListener('popstate', onPopState)
  }, [])
  const open = useCallback((id: string | null): void => {
    if (id === read()) return
    history.pushState(null, '', id ? `?board=${encodeURIComponent(id)}` : location.pathname)
    setBoardId(id)
  }, [])
  return [boardId, open]
}
