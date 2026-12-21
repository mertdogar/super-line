import { describe, expect, it } from 'vitest'
import * as z from 'zod'
import { defineContract } from '@super-line/core'
import { authContract } from '@super-line/plugin-auth'
import { chatContract } from '@super-line/plugin-chat'
import type { Schema } from '@super-line/core'
import { describeSchema } from '../src/json-schema.js'

const chat = defineContract({
  roles: { user: {} },
  plugins: [authContract(), chatContract()],
}).shared.clientToServer

describe('describeSchema', () => {
  it('keeps what the converter already produces', async () => {
    const schema = z.object({ id: z.string(), tags: z.array(z.string()).optional() })
    expect(await describeSchema(schema)).toEqual(z.toJSONSchema(schema))
    expect(await describeSchema(z.unknown())).toEqual(z.toJSONSchema(z.unknown()))
    expect(await describeSchema(z.never())).toEqual(z.toJSONSchema(z.never()))
  })

  it('describes the plugin-chat requests whose content is a host schema behind a transform', async () => {
    expect(await describeSchema(chat.sendMessage.input)).toMatchObject({
      type: 'object',
      properties: { channelId: { type: 'string' }, content: { type: 'string' } },
      required: ['channelId', 'content'],
    })
    expect(await describeSchema(chat.editMessage.input)).toMatchObject({ required: ['id'] })
    expect(await describeSchema(chat.sendMessage.output)).toMatchObject({
      type: 'object',
      properties: { content: { type: 'string' }, createdAt: { type: 'number' } },
    })
  })

  it('leaves only the part it cannot express open, not the whole schema', async () => {
    expect(await describeSchema(z.object({ at: z.date(), id: z.string() }))).toMatchObject({
      properties: { at: {}, id: { type: 'string' } },
    })
  })

  it('marks a schema that accepts no value', async () => {
    expect(await describeSchema(z.void())).toEqual({ not: {}, tsType: 'void' })
    expect(await describeSchema(z.undefined())).toEqual({ not: {}, tsType: 'undefined' })
  })

  it('does not take an optional value for no value', async () => {
    const optionalEmail = z.email().transform((email) => email.length).optional()
    expect(await describeSchema(optionalEmail)).toBeUndefined()
  })

  it('reports nothing for a schema it can say nothing about', async () => {
    expect(await describeSchema(z.date())).toBeUndefined()
    expect(await describeSchema(z.custom(() => true))).toBeUndefined()
    const unknownVendor = { '~standard': { version: 1, vendor: 'mystery', validate: (value: unknown) => ({ value }) } }
    expect(await describeSchema(unknownVendor as Schema)).toBeUndefined()
  })
})
