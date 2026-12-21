import * as React from 'react'
import { formatRoute, type RouteTarget } from '@/lib/navigation'
import { cn } from '@/lib/utils'

/** A link to another Control Center view. A plain anchor, so Back, middle-click and copy-link all work. */
export function RouteLink({
  to,
  className,
  ...props
}: { to: RouteTarget } & Omit<React.AnchorHTMLAttributes<HTMLAnchorElement>, 'href'>): React.JSX.Element {
  return (
    <a
      href={formatRoute(to)}
      className={cn('rounded underline decoration-muted-foreground/50 underline-offset-2 hover:decoration-foreground', className)}
      {...props}
    />
  )
}
