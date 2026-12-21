/** The browser's saved settings (`superline.cc.*`). localStorage may be unavailable (private mode). */
export function readStored(key: string): string | null {
  try {
    return localStorage.getItem(key)
  } catch {
    return null
  }
}

/** An empty value removes the key. */
export function writeStored(key: string, value: string): void {
  try {
    if (value) localStorage.setItem(key, value)
    else localStorage.removeItem(key)
  } catch {
    /* the value then lasts until the page reloads */
  }
}
