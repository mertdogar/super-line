import type { Board } from '@/contract'

// A sent message mentions a board as `[board:<id>]`, so renaming the board renames it in every message. While someone
// types, the same mention reads `@<title>`.
const TOKEN = /(\[board:[\w-]+\])/

export const boardToken = (boardId: string): string => `[board:${boardId}]`

export const splitBoardTokens = (text: string): (string | { boardId: string })[] =>
  text
    .split(TOKEN)
    .filter(Boolean)
    .map((part) => (TOKEN.test(part) ? { boardId: part.slice('[board:'.length, -1) } : part))

export const withBoardTitles = (text: string, boards: Board[]): string =>
  splitBoardTokens(text)
    .map((part) => {
      if (typeof part === 'string') return part
      const board = boards.find((candidate) => candidate.id === part.boardId)
      return board ? `@${board.title}` : boardToken(part.boardId)
    })
    .join('')

/** `@<title>` of any of these boards, the longest title first, not in the middle of a word. */
const mentionPattern = (boards: Board[]): RegExp => {
  const titles = boards.map((board) => board.title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).sort((a, b) => b.length - a.length)
  return new RegExp(`(?<![\\p{L}\\p{N}_])@(${titles.join('|')})(?![\\p{L}\\p{N}_])`, 'giu')
}

export const withBoardTokens = (text: string, boards: Board[]): string =>
  boards.length === 0
    ? text
    : text.replace(mentionPattern(boards), (mention, title: string) => {
        const board = boards.find((candidate) => candidate.title.toLowerCase() === title.toLowerCase())
        return board ? boardToken(board.id) : mention
      })

/** The mention being typed at the end of `text`, or null when there is none or it already names a board. */
export function openMention(text: string, boards: Board[]): { start: number; query: string } | null {
  const match = /(?<![\p{L}\p{N}_])@((?!\s)[^@\n]*)$/u.exec(text)
  if (!match) return null
  if (withBoardTokens(match[0], boards) !== match[0]) return null
  return { start: match.index, query: match[1]! }
}

export function freeTitle(boards: Board[]): string {
  const taken = new Set(boards.map((board) => board.title.toLowerCase()))
  for (let number = 1; ; number++) {
    const title = number === 1 ? 'Untitled board' : `Untitled board ${number}`
    if (!taken.has(title.toLowerCase())) return title
  }
}
