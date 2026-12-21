import { describe, expect, it } from 'vitest'
import { displayEndpoint, endpointHost } from '../src/lib/endpoint.js'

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
