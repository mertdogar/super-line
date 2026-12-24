import { useEffect, useRef, useState } from 'react'
import { exportToSvg } from '@excalidraw/excalidraw'
import { yjsToExcalidraw } from 'y-excalidraw'
import { yDocOf } from '@super-line/collections-crdt-memory'
import { useDoc } from '@super-line/react'
import { BOARD_ELEMENTS_FIELD } from '@/contract'

/** A picture of the board as it is now. It follows the drawing while it is on screen. */
export function BoardPreview({ boardId }: { boardId: string }): React.JSX.Element {
  const { native, ready } = useDoc('boardDrawings', boardId)
  const picture = useRef<HTMLDivElement>(null)
  const [empty, setEmpty] = useState(false)

  useEffect(() => {
    if (!ready || !native) return
    const shapes = yDocOf({ native: () => native }).getArray(BOARD_ELEMENTS_FIELD)
    let latest = 0
    const draw = async (): Promise<void> => {
      const mine = ++latest
      const elements = yjsToExcalidraw(shapes as Parameters<typeof yjsToExcalidraw>[0]).filter((element) => !element.isDeleted)
      setEmpty(elements.length === 0)
      const svg = await exportToSvg({ elements: elements as never, appState: { exportBackground: false }, files: null, exportPadding: 16 })
      if (mine !== latest) return
      svg.setAttribute('width', '100%')
      svg.setAttribute('height', '100%')
      picture.current?.replaceChildren(svg)
    }
    const onChange = (): void => void draw()
    onChange()
    shapes.observeDeep(onChange)
    return () => {
      latest = -1
      shapes.unobserveDeep(onChange)
    }
  }, [ready, native])

  return (
    <div className="relative h-full overflow-hidden rounded-t-md bg-white">
      <div ref={picture} aria-hidden className="h-full" />
      {empty && <span className="absolute inset-0 grid place-items-center text-xs text-muted-foreground">Nothing drawn yet</span>}
    </div>
  )
}
