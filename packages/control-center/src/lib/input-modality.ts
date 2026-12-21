let keyboard = false

if (typeof window !== 'undefined') {
  window.addEventListener('keydown', () => (keyboard = true), true)
  window.addEventListener('pointerdown', () => (keyboard = false), true)
}

/** Whether the latest user input came from the keyboard, so focus may be moved without surprising a mouse user. */
export const lastInputWasKeyboard = (): boolean => keyboard
