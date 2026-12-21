import { describe, expect, it } from 'vitest'
import { displayEndpoint, endpointHost, endpointProblem, isSameEndpoint } from '../src/lib/endpoint.js'

describe('endpoint display', () => {
  it('names the host and port', () => {
    expect(endpointHost('ws://localhost:3000')).toBe('localhost:3000')
    expect(endpointHost('wss://node-1.example.com/ws')).toBe('node-1.example.com')
  })

  it('never shows credentials', () => {
    const url = 'wss://admin:hunter2@node-1.example.com/ws?password=hunter2#hunter2'
    expect(endpointHost(url)).toBe('node-1.example.com')
    expect(displayEndpoint(url)).toBe('wss://node-1.example.com/ws')
    expect(displayEndpoint('admin:hunter2@node-1')).not.toContain('hunter2')
    expect(endpointHost('admin:hunter2@node-1')).not.toContain('hunter2')
  })

  it('shows a plain endpoint as it was typed', () => {
    expect(displayEndpoint('ws://localhost:3000')).toBe('ws://localhost:3000')
  })

  it('says so when the URL cannot be read', () => {
    expect(endpointHost('localhost')).toBe('invalid URL')
    expect(displayEndpoint('')).toBe('invalid URL')
  })
})

describe('endpointProblem', () => {
  it('accepts ws and wss URLs', () => {
    for (const url of ['ws://localhost:3000', 'wss://node-1.example.com/ws', 'WS://localhost:3000', 'wss://node-1/ws?tenant=a'])
      expect(endpointProblem(url)).toBeUndefined()
  })

  it('asks for ws:// or wss:// when the scheme is missing or another one', () => {
    for (const url of ['http://localhost:3000', 'localhost:3000', 'localhost', '//localhost:3000', ''])
      expect(endpointProblem(url)).toMatch(/ws:\/\/ or wss:\/\//)
  })

  it('asks for a host', () => {
    expect(endpointProblem('ws://')).toMatch(/host/)
    expect(endpointProblem('ws://local host')).toMatch(/host/)
  })

  it('keeps passwords out of the URL, which is stored and shown', () => {
    for (const url of ['ws://admin:hunter2@node-1', 'ws://admin@node-1', 'ws://node-1/?password=hunter2'])
      expect(endpointProblem(url)).toMatch(/fields below/)
  })
})

describe('isSameEndpoint', () => {
  it('ignores spelling, not differences', () => {
    expect(isSameEndpoint('ws://localhost:3000', 'WS://LOCALHOST:3000/')).toBe(true)
    expect(isSameEndpoint('ws://localhost:3000', 'ws://localhost:3001')).toBe(false)
    expect(isSameEndpoint('ws://node-1/a', 'ws://node-1/b')).toBe(false)
    expect(isSameEndpoint('ws://node-1', 'wss://node-1')).toBe(false)
  })

  it('never matches a URL that cannot be read', () => {
    expect(isSameEndpoint('localhost', 'localhost')).toBe(false)
  })
})
