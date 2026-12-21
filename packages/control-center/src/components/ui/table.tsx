import * as React from 'react'
import { ArrowDown, ArrowUp } from 'lucide-react'
import { cn } from '@/lib/utils'

/** The house table in its own scroll box, which the sticky header sticks to. The parent must limit its height. */
export function Table({
  className,
  tableClassName,
  children,
}: {
  className?: string
  tableClassName?: string
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <div className={cn('max-h-full min-h-0 overflow-auto rounded-md border', className)}>
      <table className={cn('w-full border-collapse text-sm', tableClassName)}>{children}</table>
    </div>
  )
}

/** A header row that stays visible while the rows scroll. Children are {@link ColumnHeader}s. */
export function TableHeader({ children }: { children: React.ReactNode }): React.JSX.Element {
  return (
    // a collapsed border does not travel with a sticky header, so the hairline is an inset shadow
    <thead className="sticky top-0 z-10 bg-card shadow-[inset_0_-1px_0_var(--color-border)]">
      <tr className="text-left text-xs uppercase tracking-wide text-muted-foreground">{children}</tr>
    </thead>
  )
}

/** A column header. With `onSort` its label is a button, and `sort` is the direction it is sorted in now. */
export function ColumnHeader({
  sort,
  onSort,
  className,
  children,
}: {
  sort?: 'asc' | 'desc' | null
  onSort?: () => void
  className?: string
  children?: React.ReactNode
}): React.JSX.Element {
  const SortIcon = sort === 'asc' ? ArrowUp : ArrowDown
  return (
    <th
      scope="col"
      aria-sort={onSort ? (sort === 'asc' ? 'ascending' : sort === 'desc' ? 'descending' : 'none') : undefined}
      className={cn('px-3 py-2 font-medium', className)}
    >
      {onSort ? (
        <button
          type="button"
          onClick={onSort}
          className="inline-flex items-center gap-1 rounded uppercase tracking-wide hover:text-foreground"
        >
          {children}
          {sort ? <SortIcon className="h-3 w-3" aria-hidden="true" /> : null}
        </button>
      ) : (
        children
      )}
    </th>
  )
}

/**
 * Mouse half of an activatable row: spread on the `<tr>`. Clicks on a link or control inside the row, and drags
 * that select text, are left alone. Always pair it with a {@link RowButton}, which is the keyboard half.
 */
export function rowClick(onActivate: () => void): { onClick: (event: React.MouseEvent<HTMLElement>) => void } {
  return {
    onClick: (event) => {
      if ((event.target as Element).closest('a,button,input,select,textarea,label')) return
      if (window.getSelection()?.type === 'Range') return
      onActivate()
    },
  }
}

/**
 * Keyboard half of an activatable row: a real button around the content of the row's first cell. Pass
 * `aria-expanded` when it unfolds the row, or `aria-pressed` when it selects it.
 */
export function RowButton({
  className,
  ...props
}: React.ButtonHTMLAttributes<HTMLButtonElement>): React.JSX.Element {
  return <button type="button" className={cn('max-w-full rounded text-left', className)} {...props} />
}
