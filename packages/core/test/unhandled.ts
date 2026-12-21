import { tick } from './wait.js'

/** Run `act`, then return every rejection and exception nothing handled, as a process hosting a node would see them. */
export async function unhandledDuring(act: () => Promise<unknown>): Promise<unknown[]> {
  const unhandled: unknown[] = []
  const record = (error: unknown): number => unhandled.push(error)
  const events = ['unhandledRejection', 'uncaughtException'] as const
  const runnerListeners = events.map((event) => process.listeners(event as 'uncaughtException'))
  for (const event of events) process.removeAllListeners(event).on(event, record)
  try {
    await act()
    await tick(100)
  } finally {
    events.forEach((event, k) => {
      process.removeAllListeners(event)
      for (const listener of runnerListeners[k]!) process.on(event, listener)
    })
  }
  return unhandled
}
