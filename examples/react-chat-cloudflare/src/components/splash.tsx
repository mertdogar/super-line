import type { ReactNode } from 'react'

/** The full-page backdrop behind everything that is not the chat itself. */
export function Splash({ children }: { children: ReactNode }): React.JSX.Element {
  return <div className="flex h-full items-center justify-center bg-sidebar p-6 text-sidebar-muted">{children}</div>
}

export function SplashCard({ title, children }: { title: string; children: ReactNode }): React.JSX.Element {
  return (
    <Splash>
      <div className="w-full max-w-sm space-y-4 rounded-xl bg-background p-8 text-sm text-foreground shadow-2xl">
        <h1 className="text-xl font-bold">{title}</h1>
        {children}
      </div>
    </Splash>
  )
}
