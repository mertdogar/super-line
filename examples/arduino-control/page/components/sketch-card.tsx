import { Snippet } from '@/components/snippet'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import sketch from '../../../../arduino/SuperLine/examples/Control/Control.ino?raw'

const local = location.protocol !== 'https:'

const DEFINES = `#define WIFI_SSID "your-network"
#define WIFI_PASS "your-password"
#define SUPERLINE_HOST "${location.hostname}"
#define SUPERLINE_PORT ${location.port || (local ? 80 : 443)}
#define SUPERLINE_API_KEY "ard_..."  // from the Boards tab${local ? '\n#define SUPERLINE_PLAIN  // this page is served without TLS' : ''}`

export function SketchCard() {
  return (
    <Card>
      <CardHeader>
        <CardTitle>Sketch</CardTitle>
        <CardDescription>
          The <code>Control</code> example of the SuperLine library does everything this page shows; <code>ControlEPaper</code> is the same board with a 7.5" e-paper panel that draws it. Put these lines above it, with a key from the Boards tab.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <Snippet title="Settings" code={DEFINES} />
        <Snippet title="Control.ino" code={sketch} />
      </CardContent>
    </Card>
  )
}
