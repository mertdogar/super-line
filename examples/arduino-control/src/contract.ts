import { defineContract } from '@super-line/core'
import * as z from 'zod'

const reading = z.object({ id: z.string().min(1).max(32), room: z.string().max(32), value: z.number() })
const text = z.object({ text: z.string().max(120) })
const delivered = z.object({ devices: z.number() })

// The e-paper picture: 800x480 one-bit pixels in eight strips of 60 rows, each 6000 bytes as base64. A whole
// picture is too large for one message to a board, and a strip is not.
const strip = z.string().length(8000).regex(/^[A-Za-z0-9+/]+$/)
const frame = z.object({ id: z.string(), rev: z.number(), data: strip })
// A scene as the designer wrote it. The server keeps it and does not look inside.
const scene = z.record(z.string(), z.unknown()).refine((value) => JSON.stringify(value).length <= 1_000_000, 'The scene is over 1 MB')

const layout = z.enum(['dashboard', 'headline', 'rows'])

const board = z.object({ id: z.string(), label: z.string(), encoding: z.string(), connectedAt: z.number() })

// What a board did, as the page's log shows it.
const activity = z.object({
  at: z.number(),
  board: z.string(),
  label: z.string(),
  kind: z.enum(['connect', 'disconnect', 'request']),
  name: z.string().optional(),
  input: z.unknown().optional(),
})

const rows = {
  setReading: { input: reading, output: z.null() },
  removeReading: { input: z.object({ id: z.string() }), output: z.null() },
}

export const contract = defineContract({
  // Boards and the page read every row; only requests write one.
  collections: { readings: { schema: reading, key: 'id' }, frame: { schema: frame, key: 'id' } },
  roles: {
    // A board with no key yet: `signIn`'s token opens a `device` connection (`line.token(...)`).
    guest: {
      clientToServer: {
        signIn: { input: z.object({ email: z.string(), password: z.string() }), output: z.object({ token: z.string() }) },
        time: { input: z.void(), output: z.object({ now: z.number() }) },
        echo: { input: z.unknown(), output: z.unknown() },
      },
    },
    // The web page.
    sender: {
      clientToServer: {
        ...rows,
        boards: { input: z.void(), output: z.object({ boards: z.array(board) }) },
        say: { input: text, output: delivered },
        led: { input: z.object({ on: z.boolean(), board: z.string().optional() }), output: delivered },
        screen: { input: z.object({ layout, board: z.string().optional() }), output: delivered },
        ticks: { input: z.object({ count: z.number().int().min(1).max(60) }), output: delivered },
        kick: { input: z.void(), output: z.object({ kicked: z.number() }) },
        // The designer page: `show` keeps the scene and puts its picture on every e-paper board, `clear` takes
        // the picture off, `scene` reads back what `show` kept.
        show: { input: z.object({ scene, strips: z.array(strip).length(8) }), output: delivered },
        clear: { input: z.void(), output: delivered },
        scene: { input: z.void(), output: z.object({ scene: scene.nullable() }) },
      },
      serverToClient: {
        activity: { payload: activity, subscribe: true },
      },
    },
    // A board.
    device: {
      clientToServer: {
        ...rows,
        echo: { input: z.unknown(), output: z.unknown() },
        time: { input: z.void(), output: z.object({ now: z.number() }) },
        me: { input: z.void(), output: z.object({ userId: z.string(), label: z.string() }) },
        notify: { input: text, output: z.null() },
        report: { input: z.record(z.string().max(24), z.number()), output: z.object({ from: z.string() }) },
        drop: { input: z.void(), output: z.null() },
        blob: { input: z.object({ bytes: z.number().int().min(0).max(16_000) }), output: z.object({ data: z.string() }) },
      },
      serverToClient: {
        headline: { payload: text, subscribe: true },
        tick: { payload: z.object({ n: z.number() }), subscribe: true },
        notice: { payload: text },
        led: { payload: z.object({ on: z.boolean() }) },
        // A board with a screen changes what it shows.
        screen: { payload: z.object({ layout }) },
      },
    },
  },
})

export type Board = z.infer<typeof board>
export type Activity = z.infer<typeof activity>
export type Layout = z.infer<typeof layout>
export type Reading = z.infer<typeof reading>
