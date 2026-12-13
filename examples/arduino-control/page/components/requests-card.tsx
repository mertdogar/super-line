import { ActivityIcon } from 'lucide-react'
import { Snippet } from '@/components/snippet'
import { Badge } from '@/components/ui/badge'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty'
import { clock } from '@/lib/line'
import type { Activity } from '../../src/contract'

const CODE = `void onReported(const SuperLineResult& result) {
  if (!result.ok) return Serial.printf("report failed: %s\\n", result.error.code);
  serializeJson(result.data, Serial);
}

JsonDocument input;
input["heap"] = ESP.getFreeHeap();
input["uptime"] = millis() / 1000;
line.request("report", input, onReported);`

export function RequestsCard({ activity }: { activity: Activity[] }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>Requests</CardTitle>
        <CardDescription>Every request a board makes, as the server receives it. The answer goes back to the board's callback.</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <Snippet code={CODE} />
        {activity.length === 0 ? (
          <Empty>
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <ActivityIcon />
              </EmptyMedia>
              <EmptyTitle>Nothing yet</EmptyTitle>
              <EmptyDescription>Requests are listed here from the moment this page opened.</EmptyDescription>
            </EmptyHeader>
          </Empty>
        ) : (
          <ul className="flex flex-col divide-y">
            {activity.map((entry, index) => (
              <li key={activity.length - index} className="flex items-baseline gap-3 py-2 text-sm">
                <span className="text-muted-foreground tabular-nums">{clock(entry.at)}</span>
                <span className="shrink-0 font-medium">{entry.label}</span>
                {entry.kind === 'request' ? (
                  <>
                    <Badge variant="secondary">{entry.name}</Badge>
                    <code className="min-w-0 flex-1 truncate font-mono text-xs text-muted-foreground">{entry.input === undefined ? '' : JSON.stringify(entry.input)}</code>
                  </>
                ) : (
                  <Badge variant="outline">{entry.kind === 'connect' ? 'connected' : 'disconnected'}</Badge>
                )}
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  )
}
