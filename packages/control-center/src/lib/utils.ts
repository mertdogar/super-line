import { clsx, type ClassValue } from 'clsx'
import { twMerge } from 'tailwind-merge'

export function cn(...inputs: ClassValue[]): string {
  return twMerge(clsx(inputs))
}

/** `n` with a naively pluralized unit: `plural(1, 'node') → '1 node'`, `plural(3, 'node') → '3 nodes'`. */
export function plural(n: number, unit: string): string {
  return `${n} ${unit}${n === 1 ? '' : 's'}`
}

export const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error))
