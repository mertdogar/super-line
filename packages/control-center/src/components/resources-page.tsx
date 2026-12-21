import * as React from 'react'
import { BookOpen, ChevronRight, ExternalLink, Github, Package } from 'lucide-react'
import { RouteLink } from '@/components/route-link'
import { docsUrl, HELP_FIRST_LINK, helpFor, type ViewHelp } from '@/lib/help'
import type { View } from '@/lib/navigation'

const PROJECT_LINKS = [
  { icon: BookOpen, label: HELP_FIRST_LINK.label, href: docsUrl(HELP_FIRST_LINK.path) },
  { icon: Github, label: 'Source and issues on GitHub', href: 'https://github.com/mertdogar/super-line' },
  { icon: Package, label: 'Packages on npm', href: 'https://www.npmjs.com/org/super-line' },
]

function ExternalAnchor({ href, children }: { href: string; children: React.ReactNode }): React.JSX.Element {
  return (
    <a
      href={href}
      target="_blank"
      rel="noreferrer"
      className="inline-flex items-center gap-1.5 rounded underline decoration-muted-foreground/50 underline-offset-2 hover:decoration-foreground"
    >
      {children}
      <ExternalLink className="h-3 w-3 shrink-0 text-muted-foreground" aria-hidden="true" />
      <span className="sr-only">(opens in a new tab)</span>
    </a>
  )
}

function ViewSection({ help, open }: { help: ViewHelp; open: boolean }): React.JSX.Element {
  return (
    <details open={open} className="group border-b last:border-0">
      <summary className="flex cursor-pointer list-none items-baseline gap-2 px-4 py-2.5 text-sm hover:bg-accent/40 focus-visible:-outline-offset-2 [&::-webkit-details-marker]:hidden">
        <ChevronRight
          className="h-3.5 w-3.5 shrink-0 self-center text-muted-foreground transition-transform group-open:rotate-90 motion-reduce:transition-none"
          aria-hidden="true"
        />
        <span className="w-28 shrink-0 font-semibold">{help.label}</span>
        <span className="text-muted-foreground">{help.shows}</span>
      </summary>
      <div className="pb-4 pl-[9.875rem] pr-4 text-sm">
        <ul className="flex max-w-[65ch] list-disc flex-col gap-1.5 pl-4 marker:text-muted-foreground">
          {help.reading.map((sentence) => (
            <li key={sentence}>{sentence}</li>
          ))}
        </ul>
        <p className="mt-3 flex flex-wrap gap-x-5 gap-y-1">
          {help.links.map(({ label, path }) => (
            <ExternalAnchor key={path} href={docsUrl(path)}>
              {label}
            </ExternalAnchor>
          ))}
          <RouteLink to={{ view: help.view }} className="text-muted-foreground">
            Open {help.label}
          </RouteLink>
        </p>
      </div>
    </details>
  )
}

/** Help for each view, opened at the one the reader came from. */
export function ResourcesPage({ from }: { from?: View }): React.JSX.Element {
  const views = helpFor(from)
  return (
    <div className="flex max-w-4xl flex-col gap-6">
      <section>
        <h2 className="mb-2 text-sm font-semibold">How to read each view</h2>
        <div className="rounded-md border">
          {views.map((help, index) => (
            <ViewSection key={help.view} help={help} open={index === 0} />
          ))}
        </div>
      </section>
      <section>
        <h2 className="mb-2 text-sm font-semibold">Elsewhere</h2>
        <ul className="flex flex-col gap-2 text-sm">
          {PROJECT_LINKS.map(({ icon: Icon, label, href }) => (
            <li key={href} className="flex items-center gap-2">
              <Icon className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
              <ExternalAnchor href={href}>{label}</ExternalAnchor>
            </li>
          ))}
        </ul>
        <p className="mt-4 text-sm text-muted-foreground">
          Press <kbd className="rounded border bg-muted/60 px-1.5 py-0.5 font-mono text-xs">?</kbd> for the keyboard
          shortcuts.
        </p>
      </section>
    </div>
  )
}
