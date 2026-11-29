# Build a small multiplayer game

<p class="sl-qs-crumb"><a href="/tutorials/">Tutorials</a> → <strong>Going deeper · Build a small multiplayer game</strong></p>

In this tutorial you build a game where every player is a coloured dot. You will open it in two browser windows, move a dot with the arrow keys in one, and watch it move in the other. The server runs the game: it owns the positions, moves everyone on a fixed clock, and sends the result to both windows.

You need the setup from [Run a server](/tutorials/run-a-server) and [Connect a typed client](/tutorials/connect-a-client): Node, TypeScript and `tsx`. This lesson adds [Vite](https://vite.dev) to serve the browser page.

## 1. Create the project

```bash
mkdir dots && cd dots
npm init -y
mkdir src
```

```
dots/
├─ package.json
├─ tsconfig.json
├─ index.html      # the page with the canvas
└─ src/
   ├─ world.ts     # the game, used by the server and the browser
   ├─ contract.ts
   ├─ server.ts
   └─ main.ts      # the browser code
```

## 2. Install

::: code-group

```bash [pnpm]
pnpm add @super-line/core @super-line/server @super-line/client @super-line/transport-websocket @super-line/collections-memory @super-line/plugin-multiplayer zod
pnpm add -D tsx typescript vite @types/node
```

```bash [npm]
npm install @super-line/core @super-line/server @super-line/client @super-line/transport-websocket @super-line/collections-memory @super-line/plugin-multiplayer zod
npm install -D tsx typescript vite @types/node
```

```bash [yarn]
yarn add @super-line/core @super-line/server @super-line/client @super-line/transport-websocket @super-line/collections-memory @super-line/plugin-multiplayer zod
yarn add -D tsx typescript vite @types/node
```

:::

Set `"type"` and `"scripts"` in `package.json`, leaving the dependencies the install wrote, and add `tsconfig.json`. The `DOM` library is there because `main.ts` runs in the browser.

::: code-group

```json [package.json]
{
  "name": "dots",
  "type": "module",
  "scripts": {
    "server": "tsx src/server.ts",
    "dev": "vite"
  }
}
```

```json [tsconfig.json]
{
  "compilerOptions": {
    "target": "ES2022",
    "module": "ESNext",
    "moduleResolution": "Bundler",
    "lib": ["ES2022", "DOM"],
    "strict": true,
    "skipLibCheck": true,
    "types": ["node"]
  },
  "include": ["src"]
}
```

:::

## 3. Write the game

A world is one JSON state and the functions that change it. Each player has a position, the direction they are steering in (`ix`, `iy`, each from -1 to 1), and a colour.

```ts [src/world.ts]
import * as z from 'zod'
import { defineWorld } from '@super-line/plugin-multiplayer'

export const WIDTH = 800
export const HEIGHT = 500
const SPEED = 200 // pixels a second

const player = z.object({ x: z.number(), y: z.number(), ix: z.number(), iy: z.number(), hue: z.number() })

export const dots = defineWorld({
  state: z.object({ players: z.record(z.string(), player) }),
  command: z.object({ x: z.number().min(-1).max(1), y: z.number().min(-1).max(1) }),
  tickRate: 30, // the server runs onTick 30 times a second
  sendRate: 10, // and sends the state to every player 10 times a second
  maxPlayers: 8,

  initialState: () => ({ players: {} }),
  onJoin(s, { player: id }) {
    s.players[id] = {
      x: Math.random() * WIDTH,
      y: Math.random() * HEIGHT,
      ix: 0,
      iy: 0,
      hue: Math.floor(Math.random() * 360),
    }
  },
  onLeave(s, { player: id }) {
    delete s.players[id]
  },
  onCommand(s, input, { player: id }) {
    const me = s.players[id]
    if (me) {
      me.ix = input.x
      me.iy = input.y
    }
  },
  onTick(s, { dt }) {
    for (const p of Object.values(s.players)) {
      p.x = Math.min(WIDTH, Math.max(0, p.x + p.ix * SPEED * dt))
      p.y = Math.min(HEIGHT, Math.max(0, p.y + p.iy * SPEED * dt))
    }
  },

  // What the browser draws for each id, and how to blend two of them.
  entity: (s, id): { x: number; y: number } | undefined => {
    const p = s.players[id]
    return p && { x: p.x, y: p.y }
  },
  lerp: (a, b, t) => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t }),
})
```

The functions change the state in place. A command does not move the dot; it only sets the direction, and `onTick` does the moving. The browser runs `onCommand` and `onTick` too, to predict its own dot, so they must not use anything only the server knows.

## 4. Add it to a contract

`multiplayerContract` turns the world into a contract fragment: the requests and events that carry joins, commands and state.

```ts [src/contract.ts]
import { defineContract } from '@super-line/core'
import { multiplayerContract } from '@super-line/plugin-multiplayer'
import { dots } from './world'

export const dotsContract = multiplayerContract(dots)

export const game = defineContract({
  roles: { player: {} },
  plugins: [dotsContract],
})
```

## 5. Write the server

```ts [src/server.ts]
import http from 'node:http'
import { createSuperLineServer } from '@super-line/server'
import { webSocketServerTransport } from '@super-line/transport-websocket'
import { memoryCollections } from '@super-line/collections-memory'
import { multiplayer } from '@super-line/plugin-multiplayer/server'
import { game } from './contract'
import { dots } from './world'

const mp = multiplayer({
  world: dots,
  onlyWorld: null, // host any world id
  authorize: () => true, // anyone may take a seat
})

const server = http.createServer()

createSuperLineServer(game, {
  transports: [webSocketServerTransport({ server })],
  collections: memoryCollections(), // each world is saved as a row
  authenticate: () => ({ role: 'player' as const, ctx: {} }),
  plugins: [mp.plugin],
})

server.listen(3000, () => console.log('game server on ws://localhost:3000'))
```

With no `identify`, every connection is its own player, so each browser window gets its own seat. A real game should sign players in with `@super-line/plugin-auth` and decide in `authorize` who may join; see [Run a game world](/how-to/plugin-multiplayer).

Start it:

```bash
npm run server
```

```ansi
game server on ws://localhost:3000
```

## 6. Write the page

The page is one `<canvas>`:

```html [index.html]
<!doctype html>
<html>
  <body style="margin: 0; background: #111; display: grid; place-items: center; height: 100vh">
    <canvas id="game" width="800" height="500" style="background: #222"></canvas>
    <script type="module" src="/src/main.ts"></script>
  </body>
</html>
```

The browser code connects, joins the world `lobby`, sends a command when the arrow keys change, and draws every player on each animation frame:

```ts [src/main.ts]
import { createSuperLineClient } from '@super-line/client'
import { webSocketClientTransport } from '@super-line/transport-websocket'
import { multiplayerClient } from '@super-line/plugin-multiplayer/client'
import { game, dotsContract } from './contract'

const client = createSuperLineClient(game, {
  transport: webSocketClientTransport({ url: 'ws://localhost:3000' }),
  role: 'player',
})
const mp = multiplayerClient(client, dotsContract)
const world = await mp.join('lobby')

const held = new Set<string>()
let sent = { x: 0, y: 0 }

function steer() {
  const x = (held.has('ArrowRight') ? 1 : 0) - (held.has('ArrowLeft') ? 1 : 0)
  const y = (held.has('ArrowDown') ? 1 : 0) - (held.has('ArrowUp') ? 1 : 0)
  if (x === sent.x && y === sent.y) return
  sent = { x, y }
  void world.send(sent)
}

addEventListener('keydown', (e) => {
  held.add(e.key)
  steer()
})
addEventListener('keyup', (e) => {
  held.delete(e.key)
  steer()
})
addEventListener('blur', () => {
  held.clear()
  steer()
})

const canvas = document.querySelector<HTMLCanvasElement>('#game')!
const draw = canvas.getContext('2d')!

function frame() {
  draw.clearRect(0, 0, canvas.width, canvas.height)
  for (const [id, player] of Object.entries(world.state.players)) {
    const at = world.at(id)
    if (!at) continue
    draw.fillStyle = `hsl(${player.hue} 80% 60%)`
    draw.beginPath()
    draw.arc(at.x, at.y, id === world.seat ? 14 : 10, 0, Math.PI * 2)
    draw.fill()
  }
  requestAnimationFrame(frame)
}
requestAnimationFrame(frame)
```

`world.state` is the latest state from the server; here it gives the list of players and their colours. `world.at(id)` is where to draw each one now. For your own dot (`world.seat`, drawn larger) it reads `world.predicted`, the server state with your unconfirmed commands already applied, so your dot moves the moment you press a key. Other dots are drawn a little in the past, blended between two server states with your `lerp`, so they move smoothly between the 10 updates a second.

## 7. Play

In a second terminal, start the page:

```bash
npm run dev
```

Open the address Vite prints (`http://localhost:5173`) in two browser windows side by side. Each window shows two dots: its own, larger, and the other window's.

Click one window and hold an arrow key. Your dot moves at once, and the same dot moves in the other window a moment later. Release the key and it stops in both.

If you reload a window, its old dot stays for 30 seconds before it disappears. The server holds a dropped player's seat that long in case the same player reconnects.

<div class="sl-result">
  <p class="sl-result__h">You have a server-run multiplayer game.</p>
  <p>Both windows draw the same world. Neither of them moves a dot directly: they send a direction, the server moves every dot 30 times a second, and sends the result to both.</p>
</div>

## What you built

| What you wrote | What it does |
| --- | --- |
| `defineWorld({ … })` | The game: a state schema, a command schema, and the functions that change the state. |
| `multiplayerContract(dots)` | The contract fragment for joining, sending commands and receiving state. |
| `multiplayer({ world, onlyWorld, authorize })` | The server half. It runs `onTick` on a fixed clock and sends the state to every seated player. |
| `memoryCollections()` | Where each world's state is saved. A server with no collections backend refuses to start. |
| `multiplayerClient(client, dotsContract).join('lobby')` | Takes a seat in the world `lobby` and returns a handle. |
| `world.send(command)` | Sends a command; the server runs `onCommand` with it. |
| `world.at(id)` | Where to draw an entity now: predicted for your own, smoothed for everyone else. |

## Next steps

- [Run a game world](/how-to/plugin-multiplayer): sign players in, refuse commands, send messages, and manage worlds from the server.
- [Measure and tune a game world](/how-to/multiplayer-measure-and-tune): read the client and server stats, and choose tick and send rates.
- [Run game worlds on Cloudflare Durable Objects](/how-to/multiplayer-on-cloudflare): one Durable Object per world.
- [Server-ticked worlds](/concepts/server-ticked-worlds): why the server runs the game and how prediction and interpolation fit around it.
- [`examples/game-arena`](https://github.com/mertdogar/super-line/tree/main/examples/game-arena): a larger game with sign-in, a 3D scene, a profiling card and a bot runner.
