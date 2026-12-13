import '@ommaworks/super-designer/style.css'
import { Designer, type Scene } from '@ommaworks/super-designer'
import { SceneSchema, createScene } from '@ommaworks/super-designer/schema'
import { createSuperLineClient } from '@super-line/client'
import { webSocketClientTransport } from '@super-line/transport-websocket'
import { useEffect, useMemo, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { contract } from '../../src/contract'
import { displayPlugin } from './display'
import { HEIGHT, WIDTH } from './raster'

// The scene being worked on, kept in this browser until it is sent.
const DRAFT = 'arduino-control:designer:draft'

// The page's own session cookie opens the socket, as on the main page. Without one, that page has the sign-in.
const line = createSuperLineClient(contract, {
  transport: webSocketClientTransport({ url: `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws` }),
  role: 'sender',
  keepalive: 30_000,
  onDisconnect: (code) => {
    if (code === 4401) location.href = '/'
  },
})
export type Line = typeof line

const blank = () => createScene().width(WIDTH).height(HEIGHT).backgroundColor('#FFFFFF').build() as Scene

function read(value: unknown) {
  const parsed = SceneSchema.safeParse(value)
  return parsed.success ? (parsed.data as Scene) : undefined
}

// The scene the last Send kept on the server, if there is one this designer can read.
const sent = async () => read((await line.scene()).scene)

function App() {
  const [opened, setOpened] = useState<{ scene: Scene; key: number }>()
  const latest = useRef<Scene>(undefined)
  const open = (scene: Scene) => {
    latest.current = scene
    setOpened((before) => ({ scene, key: (before?.key ?? 0) + 1 }))
  }

  useEffect(() => {
    const draft = read(JSON.parse(localStorage.getItem(DRAFT) ?? 'null'))
    if (draft) return open(draft)
    void sent().then(
      (scene) => open(scene ?? blank()),
      () => open(blank()),
    )
  }, [])

  const plugins = useMemo(
    () => [
      displayPlugin({
        line,
        scene: () => latest.current!,
        revert: async () => {
          const scene = await sent()
          if (!scene) throw new Error('Nothing has been sent to the display yet.')
          localStorage.removeItem(DRAFT)
          open(scene)
        },
      }),
    ],
    [],
  )

  if (!opened) return null
  return (
    <Designer
      key={opened.key}
      initialScene={opened.scene}
      onChange={(scene) => {
        latest.current = scene
        localStorage.setItem(DRAFT, JSON.stringify(scene))
      }}
      onClose={() => void (location.href = '/')}
      closeLabel="Arduino Control"
      plugins={plugins}
    />
  )
}

createRoot(document.getElementById('root')!).render(<App />)
