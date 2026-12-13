import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitepress'
import llmstxt, { copyOrDownloadAsMarkdownButtons } from 'vitepress-plugin-llms'
import typedocSidebar from '../reference/typedoc-sidebar.json'

// How-to, Collections and Plugins pages share one sidebar, so it never swaps under the reader.
const howToSidebar = [
  {
    text: 'Contract & wire',
    collapsed: false,
    items: [
      { text: 'Implement requests', link: '/how-to/requests' },
      { text: 'Push events & broadcast to rooms', link: '/how-to/events-rooms' },
      { text: 'Subscribe to topics', link: '/how-to/topics' },
      { text: 'Use the cluster event bus', link: '/how-to/cluster-event-bus' },
      { text: 'Configure serialization', link: '/how-to/serialization' },
      { text: 'Hand a connection its credentials (env)', link: '/how-to/connection-env' },
    ],
  },
  {
    text: 'Data',
    collapsed: true,
    items: [
      { text: 'Overview: rows vs. documents', link: '/collections/' },
      { text: 'Row collections', link: '/collections/row-collections' },
      { text: 'CRDT document collections', link: '/collections/crdt-documents' },
      { text: 'Row-level security & policies', link: '/collections/policies' },
      { text: 'Query with TanStack DB', link: '/collections/tanstack-db' },
      { text: 'Backends & clustering', link: '/collections/backends' },
      { text: 'Choose a collection backend', link: '/how-to/choose-a-collection-backend' },
      { text: 'Run pg_durable beside super-line', link: '/how-to/pg-durable-beside-super-line' },
      { text: 'Serve another Durable Object’s tables', link: '/how-to/cloudflare-remote-rows' },
    ],
  },
  {
    text: 'Auth',
    collapsed: true,
    items: [
      { text: 'Choose an auth strategy', link: '/how-to/choose-an-auth-strategy' },
      { text: 'Authenticate & assign roles', link: '/how-to/roles-auth' },
      { text: 'Add authentication (plugin)', link: '/how-to/plugin-auth' },
      { text: 'Sessions, roles & API keys', link: '/how-to/auth-sessions-roles-keys' },
      { text: 'JWT & sealed tokens', link: '/how-to/auth-jwt-sealed-tokens' },
      { text: 'Server-side hooks', link: '/how-to/auth-hooks' },
      { text: 'Provision an agent identity', link: '/how-to/auth-agent-identity' },
      { text: 'Reset a password', link: '/how-to/auth-password-reset' },
    ],
  },
  {
    text: 'React',
    collapsed: true,
    items: [{ text: 'Use the React hooks', link: '/how-to/react' }],
  },
  {
    text: 'Devices',
    collapsed: true,
    items: [{ text: 'Connect an Arduino board', link: '/how-to/arduino-client' }],
  },
  {
    text: 'Plugins',
    collapsed: true,
    items: [
      { text: 'Plugin catalog', link: '/plugins/' },
      {
        text: 'Queues & workers',
        collapsed: true,
        items: [
          { text: 'Add a queue', link: '/how-to/plugin-queue' },
          { text: 'Enqueue and observe jobs', link: '/how-to/queue-jobs' },
          { text: 'Schedule periodic jobs', link: '/how-to/queue-schedules' },
          { text: 'Run queues across a cluster', link: '/how-to/queue-clusters' },
        ],
      },
      {
        text: 'Chat',
        collapsed: true,
        items: [
          { text: 'Add a chat backbone', link: '/how-to/plugin-chat' },
          { text: 'Stream an agent’s turn', link: '/how-to/chat-streaming' },
          { text: 'Run an AI chat bot', link: '/how-to/chat-bots' },
          { text: 'Attach channel resources', link: '/how-to/chat-resources' },
          { text: 'Drive a channel from scripts', link: '/how-to/chat-headless' },
        ],
      },
      { text: 'Link clients directly (peer)', link: '/how-to/plugin-peer' },
      {
        text: 'Game worlds',
        collapsed: true,
        items: [
          { text: 'Add game worlds', link: '/how-to/plugin-multiplayer' },
          { text: 'Run them on Cloudflare', link: '/how-to/multiplayer-on-cloudflare' },
          { text: 'Add a lossy fast path', link: '/how-to/multiplayer-fast-path' },
          { text: 'Measure and tune', link: '/how-to/multiplayer-measure-and-tune' },
          { text: 'Connect a Unity game', link: '/how-to/unity-client' },
        ],
      },
      { text: 'Super Harness', link: '/plugins/super-harness' },
    ],
  },
  {
    text: 'Transports & scaling',
    collapsed: true,
    items: [
      { text: 'Choose a transport', link: '/how-to/choose-a-transport' },
      { text: 'WebSocket', link: '/how-to/transport-websocket' },
      { text: 'HTTP — SSE & long-poll', link: '/how-to/transport-http' },
      { text: 'libp2p & WebRTC', link: '/how-to/transport-libp2p' },
      { text: 'Cloudflare Durable Objects', link: '/how-to/cloudflare-durable-objects' },
      { text: 'Loopback (for tests)', link: '/how-to/transport-loopback' },
      { text: 'Choose an adapter', link: '/how-to/choose-an-adapter' },
      { text: 'Redis adapter', link: '/how-to/adapter-redis' },
      { text: 'libp2p adapter', link: '/how-to/adapter-libp2p' },
      { text: 'RabbitMQ adapter', link: '/how-to/adapter-rabbitmq' },
      { text: 'ZeroMQ adapter', link: '/how-to/adapter-zeromq' },
    ],
  },
  {
    text: 'Debug & operate',
    collapsed: true,
    items: [
      { text: 'Handle errors', link: '/how-to/errors' },
      { text: 'Debug with logs', link: '/how-to/debugging-with-logs' },
      { text: 'Query presence & topology', link: '/how-to/introspection-and-presence' },
      { text: 'Hook the connection lifecycle', link: '/how-to/middleware-lifecycle' },
      { text: 'Inspect with Control Center', link: '/how-to/control-center' },
      { text: 'Debug a tab with DevTools', link: '/how-to/devtools-panel' },
      { text: 'Test your app', link: '/how-to/testing' },
      { text: 'Use with your AI agent', link: '/how-to/ai-agents' },
    ],
  },
  {
    text: 'Extend',
    collapsed: true,
    items: [
      { text: 'Build a plugin', link: '/how-to/building-plugins' },
      { text: 'Compose / embed a library', link: '/how-to/composition' },
    ],
  },
  {
    text: 'Upgrading',
    collapsed: true,
    items: [
      { text: 'Auth to 0.8 (React)', link: '/how-to/plugin-auth-0-8-migration' },
      { text: 'Chat from 0.4 to 0.5', link: '/how-to/plugin-chat-0-5-migration' },
      { text: 'To the one React binding', link: '/how-to/react-one-binding-migration' },
    ],
  },
]

export default defineConfig({
  title: 'super-line',
  description:
    'The realtime backend for TypeScript apps: live data, auth, background jobs, chat and multiplayer, declared in one typed contract and served by one server that scales out across nodes.',
  base: '/',
  cleanUrls: true,
  lastUpdated: true,
  // The briefs, ADRs and design plans are internal notes — keep the files, don't publish them.
  srcExclude: ['PRODUCT.md', 'POSITIONING.md', 'adr/**', 'plans/**', 'agents/**'],
  head: [
    ['link', { rel: 'icon', href: '/mark.svg' }],
    [
      'link',
      {
        rel: 'preload',
        href: '/fonts/IoskeleyMono-Regular.woff2',
        as: 'font',
        type: 'font/woff2',
        crossorigin: '',
      },
    ],
  ],
  markdown: {
    config(md) {
      md.use(copyOrDownloadAsMarkdownButtons)
    },
  },
  vite: {
    plugins: [llmstxt({ domain: 'https://super-line.dogar.biz' })],
    resolve: {
      // The tutorial-3 demo mounts real React islands; pnpm would otherwise hand
      // @super-line/react its own `react` instance and hooks break at runtime.
      dedupe: ['react', 'react-dom'],
      // The in-page demos run real servers; their dist imports Node's `crypto`
      // (randomUUID, and plugin-auth's scrypt/hashing). Point that at a browser shim.
      alias: {
        crypto: fileURLToPath(new URL('./shims/crypto.ts', import.meta.url)),
        'node:crypto': fileURLToPath(new URL('./shims/crypto.ts', import.meta.url)),
      },
    },
    build: {
      // The ClusterDemo runs a real super-line server in-browser. The server's
      // getContract() (inspector-only, never called here) lazily pulls the
      // optional standard-json schema converters for non-zod schema libs. Mark
      // those leaf deps external so Rollup doesn't try to resolve them — the code
      // path never executes in the demo.
      rollupOptions: {
        external: ['@valibot/to-json-schema', 'effect', 'sury', 'arktype', '@sinclair/typebox'],
      },
    },
  },
  themeConfig: {
    logo: '/mark.svg',
    nav: [
      { text: 'Start', link: '/start' },
      { text: 'Tutorials', link: '/tutorials/', activeMatch: '/tutorials/' },
      { text: 'How-to', link: '/how-to/', activeMatch: '/(how-to|collections|plugins)/' },
      { text: 'Concepts', link: '/concepts/', activeMatch: '/concepts/' },
      { text: 'Reference', link: '/reference/' },
      { text: 'Examples', link: '/examples/' },
    ],
    sidebar: {
      // ── Tutorials — the 7-step learning path (each step has a live in-page demo) ──
      '/tutorials/': [
        {
          text: 'Getting started',
          items: [
            { text: 'The learning path', link: '/tutorials/' },
            { text: '1 · Run a super-line server', link: '/tutorials/run-a-server' },
            { text: '2 · Connect a typed client', link: '/tutorials/connect-a-client' },
            { text: '3 · Make it React', link: '/tutorials/react-hooks' },
            { text: '4 · Store your data', link: '/tutorials/store-your-data' },
            { text: '5 · Add auth + chat (plugins)', link: '/tutorials/add-auth-and-chat' },
            { text: '6 · Collaborate on one document', link: '/tutorials/collaborate-with-crdt' },
            { text: '7 · Go multi-node', link: '/tutorials/go-multi-node' },
          ],
        },
        {
          text: 'Going deeper',
          items: [
            { text: 'Put a live AI agent in the chat', link: '/tutorials/ai-agent-chat' },
            { text: 'Co-edit a canvas with an agent', link: '/tutorials/collaborative-canvas-with-agent' },
            { text: 'Run your first durable job', link: '/tutorials/first-queue' },
            { text: 'Build a small multiplayer game', link: '/tutorials/build-a-multiplayer-game' },
          ],
        },
      ],
      '/how-to/': howToSidebar,
      '/collections/': howToSidebar,
      '/plugins/': howToSidebar,
      // ── Concepts — understanding-oriented (the model and the why) ────────
      '/concepts/': [
        {
          text: 'Concepts',
          items: [
            { text: 'Why super-line', link: '/concepts/why-super-line' },
            { text: 'The contract model', link: '/concepts/the-contract' },
            { text: 'Server-authoritative design', link: '/concepts/server-authoritative' },
            { text: 'Transports vs. adapters', link: '/concepts/transports-and-adapters' },
            { text: 'Reconnection & delivery', link: '/concepts/reconnection-delivery' },
            { text: 'Hibernation & resumption', link: '/concepts/hibernation' },
            { text: 'The plugin model', link: '/concepts/plugins' },
            { text: 'Queues and workers', link: '/concepts/queues-and-workers' },
            { text: 'Server-ticked worlds', link: '/concepts/server-ticked-worlds' },
            { text: 'Auth lifecycle & sealed tokens', link: '/concepts/auth-lifecycle-sealed-tokens' },
            { text: 'Comparison & FAQ', link: '/concepts/comparison-faq' },
          ],
        },
      ],
      '/reference/': [
        {
          text: 'Cheatsheets',
          items: [
            { text: 'Contract entry shapes', link: '/reference/cheatsheets/contract-shapes' },
            { text: 'Wire frames', link: '/reference/cheatsheets/wire-frames' },
            { text: 'Error codes', link: '/reference/cheatsheets/errors' },
            { text: 'Server & client options', link: '/reference/cheatsheets/options' },
          ],
        },
        { text: 'Packages', items: typedocSidebar },
      ],
      // ── Examples — the runnable-app catalog, plus its deep-dive pages ─────
      '/examples/': [
        {
          text: 'Examples',
          items: [
            { text: 'The catalog', link: '/examples/' },
            { text: 'chat-supervisor · terminal cockpit', link: '/examples/chat-supervisor-tui' },
          ],
        },
      ],
    },
    search: { provider: 'local' },
    socialLinks: [{ icon: 'github', link: 'https://github.com/mertdogar/super-line' }],
    editLink: {
      pattern: 'https://github.com/mertdogar/super-line/edit/main/docs/:path',
      text: 'Edit this page on GitHub',
    },
    footer: {
      message: 'Released under the MIT License.',
      copyright: 'Copyright © 2026 Mert',
    },
  },
})
