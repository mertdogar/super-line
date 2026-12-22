let keyboard = false

if (typeof window !== 'undefined') {
  window.addEventListener('keydown', ({ key }) => (keyboard = key === 'Enter' || key === ' '), true)
  window.addEventListener('pointerdown', () => (keyboard = false), true)
  // a link opened from the address bar reaches the open page as a new hash, with no input event of its own
  window.addEventListener('blur', () => (keyboard = false))
}

/** Whether the latest user input was a key that activates a control, so focus may follow what it opened. */
export const lastInputWasKeyboard = (): boolean => keyboard
