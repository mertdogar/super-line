import { type DesignerPlugin, type Scene, useDesigner } from '@ommaworks/super-designer'
import { Button } from '@ommaworks/super-designer/ui'
import { useEffect, useRef, useState } from 'react'
import type { Line } from './main'
import { HEIGHT, WIDTH, toBits, toRgba, toStrips } from './raster'

interface Host {
  line: Line
  // The whole scene as the designer last reported it.
  scene: () => Scene
  // Replaces the scene being worked on with the one on the display.
  revert: () => Promise<void>
}

function draw(canvas: HTMLCanvasElement | null, bits: Uint8Array) {
  canvas?.getContext('2d')?.putImageData(new ImageData(toRgba(bits), WIDTH, HEIGHT), 0, 0)
}

// The panel shows the picture pixel for pixel, so this is what it will look like.
function Preview({ bits, fit }: { bits: Uint8Array; fit?: boolean }) {
  const canvas = useRef<HTMLCanvasElement>(null)
  useEffect(() => draw(canvas.current, bits), [bits])
  return <canvas ref={canvas} width={WIDTH} height={HEIGHT} style={{ display: 'block', width: fit ? '100%' : WIDTH, maxWidth: fit ? undefined : 'none', border: '1px solid #8884' }} />
}

function Display({ host }: { host: Host }) {
  const designer = useDesigner()
  const current = useRef(designer)
  current.current = designer
  const [dither, setDither] = useState(true)
  const [bits, setBits] = useState<Uint8Array>()
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)

  // The scene's current frame, as the panel's bits. The picture goes to the panel unscaled, so the scene has
  // to be the panel's size.
  const capture = async () => {
    const shot = await current.current.captureCanvas({})
    if (shot.width !== WIDTH || shot.height !== HEIGHT) {
      throw new Error(`The display is ${WIDTH}×${HEIGHT} and this scene is ${shot.width}×${shot.height}. Set the scene's size to ${WIDTH}×${HEIGHT}.`)
    }
    const context = new OffscreenCanvas(WIDTH, HEIGHT).getContext('2d')!
    context.drawImage(await createImageBitmap(new Blob([shot.bytes as BlobPart], { type: 'image/png' })), 0, 0)
    return toBits(context.getImageData(0, 0, WIDTH, HEIGHT).data, dither)
  }

  useEffect(() => {
    let stale = false
    const timer = setTimeout(() => {
      capture().then(
        (next) => !stale && setBits(next),
        (error: Error) => {
          if (stale) return
          setBits(undefined)
          setNote(error.message)
        },
      )
    }, 300)
    return () => {
      stale = true
      clearTimeout(timer)
    }
  }, [designer.scene, dither])

  const run = (work: () => Promise<string>) => {
    setBusy(true)
    work()
      .then(setNote, (error: Error) => setNote(error.message))
      .finally(() => setBusy(false))
  }
  const reached = (devices: number) => (devices === 1 ? '1 board' : `${devices} boards`)

  const send = () =>
    run(async () => {
      // Text still being typed on the canvas is part of the scene only once its edit ends.
      const src = designer.commitTextEdit()
      const next = await capture()
      setBits(next)
      const { devices } = await host.line.show({ scene: { ...host.scene(), src }, strips: toStrips(next) })
      return devices === 0 ? 'Saved. No board is online: one shows it when it connects.' : `On the display of ${reached(devices)}.`
    })
  const clear = () =>
    run(async () => {
      const { devices } = await host.line.clear()
      return devices === 0 ? 'Cleared. No board is online.' : `Cleared on ${reached(devices)}, back to the dashboard.`
    })
  const revert = () =>
    run(async () => {
      await host.revert()
      return ''
    })
  const enlarge = () => bits && void designer.openDialog({ title: `On the display, ${WIDTH}×${HEIGHT}`, content: () => <Preview bits={bits} /> })

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8, padding: '4px 12px 12px' }}>
      {bits && (
        <button type="button" onClick={enlarge} title="Show at the display's size" style={{ all: 'unset', cursor: 'zoom-in' }}>
          <Preview bits={bits} fit />
        </button>
      )}
      <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12 }}>
        <input type="checkbox" checked={dither} onChange={(event) => setDither(event.target.checked)} />
        Dither greys into dots
      </label>
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
        <Button variant="solid" disabled={busy || !bits} onClick={send}>
          Send to display
        </Button>
        <Button variant="subtle" disabled={busy} onClick={clear}>
          Clear display
        </Button>
        <Button variant="subtle" disabled={busy} onClick={revert}>
          Revert to displayed
        </Button>
      </div>
      {note && <p style={{ margin: 0, fontSize: 12 }}>{note}</p>}
    </div>
  )
}

export const displayPlugin = (host: Host): DesignerPlugin => ({
  id: 'e-paper-display',
  version: '1.0.0',
  name: 'E-paper display',
  elementDesignPanelComponent: { title: 'E-paper display', position: 'top', Component: <Display host={host} /> },
})
