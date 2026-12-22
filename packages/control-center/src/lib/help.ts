import type { View } from './navigation'

export interface DocsLink {
  label: string
  /** A page of the published docs, with a leading slash and no extension. */
  path: string
}

export interface ViewHelp {
  view: View
  label: string
  /** What the view shows, in one sentence. */
  shows: string
  /** How to read it: what is easy to misread or miss. */
  reading: string[]
  links: DocsLink[]
}

export const docsUrl = (path: string): string => `https://super-line.dogar.biz${path}`

export const HELP_FIRST_LINK: DocsLink = { label: 'Control Center guide', path: '/how-to/control-center' }

export const VIEW_HELP: readonly ViewHelp[] = [
  {
    view: 'topology',
    label: 'Topology',
    shows: 'The nodes of the cluster and the connections each one holds.',
    reading: [
      'The adapter bus in the middle appears when there are two nodes or more. It carries messages between them.',
      'The dot on a connection is its transport. Pick a role, transport, user or room in the lens to find its connections.',
      'Topics in the lens are those of the node you are connected to, not of the whole cluster.',
    ],
    links: [
      { label: 'Transports and adapters', path: '/concepts/transports-and-adapters' },
      { label: 'Presence and topology', path: '/how-to/introspection-and-presence' },
    ],
  },
  {
    view: 'contract',
    label: 'Contract',
    shows: 'Every request, event and topic, by role and direction, with its types.',
    reading: [
      'Entries under shared belong to every role. Any other entry belongs only to the role it is listed under.',
      'A client that calls an entry of another role gets NOT_FOUND.',
      'A plugin name marks an entry that a plugin added. The rest are your own.',
    ],
    links: [
      { label: 'The contract', path: '/concepts/the-contract' },
      { label: 'Contract entry shapes', path: '/reference/cheatsheets/contract-shapes' },
    ],
  },
  {
    view: 'collections',
    label: 'Collections',
    shows: 'The rows and documents the server stores, read straight from the backend.',
    reading: [
      'Row policies do not apply here, so you can see rows that a client cannot.',
      'The created and updated times are kept by the backend. They are not fields of the row.',
    ],
    links: [
      { label: 'Collections', path: '/collections/' },
      { label: 'Row policies', path: '/collections/policies' },
    ],
  },
  {
    view: 'queues',
    label: 'Queues',
    shows: 'The jobs and schedules of the queue plugin. The view is hidden when the server does not run it.',
    reading: [
      'Attempts reads as the attempt it is on, of the most it may take.',
      'Finished jobs are deleted after a time you set per queue, so an old job can be missing.',
      'A slot is one job running at a time. When all are in use, new jobs wait.',
    ],
    links: [
      { label: 'Enqueue and observe jobs', path: '/how-to/queue-jobs' },
      { label: 'Schedule periodic jobs', path: '/how-to/queue-schedules' },
    ],
  },
  {
    view: 'connections',
    label: 'Connections',
    shows: 'Every open client connection in the cluster.',
    reading: [
      'One user can hold several connections, one for each tab or device.',
      'The ctx, data and env of a connection can be read only from the node that holds it.',
      'Values in env stay masked unless the server lists their keys in revealEnvKeys.',
    ],
    links: [
      { label: 'Presence and topology', path: '/how-to/introspection-and-presence' },
      { label: 'Connection env', path: '/how-to/connection-env' },
    ],
  },
  {
    view: 'feed',
    label: 'Live feed',
    shows: 'What the cluster does as it happens: connections, requests, events and collection changes.',
    reading: [
      'It starts when you connect and keeps the newest events. Nothing from before that is here.',
      'A request and its response are two rows. A failed response carries the error code.',
      'A row change appears once, from the node that wrote it. When every node follows a shared database, it appears once per node.',
    ],
    links: [
      { label: 'Error codes', path: '/how-to/errors#codes' },
      { label: 'Live feed in the guide', path: '/how-to/control-center#live-feed' },
    ],
  },
  {
    view: 'plugins',
    label: 'Plugins',
    shows: 'The plugins this server runs, and what each one adds to the contract.',
    reading: [
      'Runtime only is normal: the plugin adds behavior and no contract entries.',
      'Contract only is a mistake: the server half is not registered, so its requests fail with NOT_FOUND.',
    ],
    links: [
      { label: 'The plugin model', path: '/concepts/plugins' },
      { label: 'Plugin catalog', path: '/plugins/' },
    ],
  },
  {
    view: 'settings',
    label: 'Settings',
    shows: 'Which node you inspect, with which credentials, and the theme.',
    reading: [
      'One node is enough to see the whole cluster. Point at another one to read its own connections and topics.',
      'A server without an inspector password lets in anyone who can reach its port.',
    ],
    links: [{ label: 'Lock the inspector', path: '/how-to/control-center#locking-the-inspector' }],
  },
]

/** Help for every view, starting with the one the reader came from. */
export function helpFor(view: View | undefined): ViewHelp[] {
  return [...VIEW_HELP].sort((a, b) => Number(b.view === view) - Number(a.view === view))
}
