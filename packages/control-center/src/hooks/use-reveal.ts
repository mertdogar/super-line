import * as React from 'react'

/** Whether the secrets of the thing `id` names are shown. Starts hidden again for each new `id`. */
export function useReveal(id: string | null): { revealed: boolean; toggleRevealed: () => void } {
  const [state, setState] = React.useState({ id, revealed: false })
  if (state.id !== id) setState({ id, revealed: false })
  return {
    revealed: state.id === id && state.revealed,
    toggleRevealed: () => setState((previous) => ({ ...previous, revealed: !previous.revealed })),
  }
}
