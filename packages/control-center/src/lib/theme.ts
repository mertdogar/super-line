import { writeStored } from './storage'

export type ThemeChoice = 'dark' | 'light' | 'system'

/** Read by the inline script in index.html too, which applies the choice before the first paint. */
export const THEME_KEY = 'superline.cc.theme'

export const THEME_CHOICES: { value: ThemeChoice; label: string }[] = [
  { value: 'dark', label: 'Dark' },
  { value: 'light', label: 'Light' },
  { value: 'system', label: 'System' },
]

/** The page's `data-theme` is the state: index.css picks the tokens from it, and follows the OS for `system`. */
export function currentTheme(): ThemeChoice {
  const applied = document.documentElement.dataset.theme
  return THEME_CHOICES.find((choice) => choice.value === applied)?.value ?? 'dark'
}

export function chooseTheme(theme: ThemeChoice): void {
  document.documentElement.dataset.theme = theme
  writeStored(THEME_KEY, theme)
}
