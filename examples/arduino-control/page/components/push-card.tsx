import { LightbulbIcon, LightbulbOffIcon, SendIcon, TimerIcon } from 'lucide-react'
import { type FormEvent, useState } from 'react'
import { Snippet } from '@/components/snippet'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput, InputGroupText } from '@/components/ui/input-group'
import { type Line, delivered, failed } from '@/lib/line'
import type { Board, Layout } from '../../src/contract'

const MAX = 120
const TICKS = 10

const TOPIC = `// A topic: the board subscribes, and is subscribed again after every reconnect.
line.subscribe("headline", [](JsonVariantConst data) {
  Serial.println(data["text"].as<const char*>());
});
line.subscribe("tick", [](JsonVariantConst data) {
  Serial.printf("tick %d\\n", data["n"].as<int>());
});`

const EVENT = `// An event: the server sends it to this one connection.
line.on("led", [](JsonVariantConst data) {
  digitalWrite(LED_PIN, data["on"].as<bool>() ? HIGH : LOW);
});
// A board with a screen (the ControlEPaper example) also takes its layout from an event.
line.on("screen", [](JsonVariantConst data) {
  show(data["layout"].as<const char*>());
});`

const LAYOUTS: Layout[] = ['dashboard', 'headline', 'rows']

export function PushCard({ line, boards }: { line: Line; boards: Board[] }) {
  const [text, setText] = useState('')
  const [target, setTarget] = useState('')
  const board = boards.some((b) => b.id === target) ? target : undefined

  function say(event: FormEvent) {
    event.preventDefault()
    const message = text.trim()
    if (!message) return
    setText('')
    line.say({ text: message }).then(({ devices }) => delivered('headline', devices), failed)
  }

  return (
    <div className="flex flex-col gap-4">
      <Card>
        <CardHeader>
          <CardTitle>Topics</CardTitle>
          <CardDescription>The server publishes; every board that subscribed gets it.</CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          <form onSubmit={say}>
            <InputGroup>
              <InputGroupInput aria-label="Headline" placeholder="Headline for every board" maxLength={MAX} autoComplete="off" value={text} onChange={(event) => setText(event.target.value)} />
              <InputGroupAddon align="inline-end">
                <InputGroupText>
                  {text.length}/{MAX}
                </InputGroupText>
                <InputGroupButton type="submit" variant="default" disabled={!text.trim()}>
                  <SendIcon data-icon="inline-start" />
                  Publish
                </InputGroupButton>
              </InputGroupAddon>
            </InputGroup>
          </form>
          <div className="flex items-center gap-3">
            <Button variant="outline" onClick={() => line.ticks({ count: TICKS }).then(({ devices }) => delivered('tick burst', devices), failed)}>
              <TimerIcon data-icon="inline-start" />
              Send {TICKS} ticks
            </Button>
            <p className="text-sm text-muted-foreground">One a second on the <code>tick</code> topic, then it stops.</p>
          </div>
          <Snippet code={TOPIC} />
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>Events</CardTitle>
          <CardDescription>The server sends to one connection. Here it switches a board's LED and the layout of its e-paper panel.</CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          <div className="flex flex-wrap items-center gap-3">
            <select
              aria-label="Board"
              className="h-9 rounded-md border bg-background px-3 text-sm"
              value={board ?? ''}
              onChange={(event) => setTarget(event.target.value)}
            >
              <option value="">Every board</option>
              {boards.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.label} ({b.id.slice(0, 6)})
                </option>
              ))}
            </select>
            <Button onClick={() => line.led({ on: true, board }).then(({ devices }) => delivered('LED on', devices), failed)}>
              <LightbulbIcon data-icon="inline-start" />
              LED on
            </Button>
            <Button variant="outline" onClick={() => line.led({ on: false, board }).then(({ devices }) => delivered('LED off', devices), failed)}>
              <LightbulbOffIcon data-icon="inline-start" />
              LED off
            </Button>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <p className="text-sm text-muted-foreground">E-paper layout</p>
            {LAYOUTS.map((layout) => (
              <Button key={layout} variant="outline" className="capitalize" onClick={() => line.screen({ layout, board }).then(({ devices }) => delivered(`${layout} layout`, devices), failed)}>
                {layout}
              </Button>
            ))}
          </div>
          <Snippet code={EVENT} />
        </CardContent>
      </Card>
    </div>
  )
}
