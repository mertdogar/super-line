import * as z from 'zod'
import { jsonSchemaOf } from '@super-line/core'
import type { InferIn, InferOut, Schema } from '@super-line/core'

export const hostSchema = <S extends Schema>(schema: S): z.ZodType<InferOut<S>, InferIn<S>> => {
  const shape = jsonSchemaOf(schema) ?? {}
  return z
    .unknown()
    .transform((value, ctx): InferOut<S> => {
      const result = schema['~standard'].validate(value)
      if (result instanceof Promise) {
        throw new TypeError(
          'plugin-multiplayer: async Standard Schema validators are not supported (validation runs synchronously inside the envelope schema)',
        )
      }
      if (result.issues) {
        for (const issue of result.issues) {
          const path = (issue.path ?? [])
            .map((seg) => (typeof seg === 'object' && seg !== null ? seg.key : seg))
            .filter((seg): seg is string | number => typeof seg !== 'symbol')
          ctx.addIssue({ code: 'custom', message: issue.message, path })
        }
        return z.NEVER
      }
      return result.value as InferOut<S>
    })
    .meta(shape) as unknown as z.ZodType<InferOut<S>, InferIn<S>>
}

export const isJson = (value: unknown): boolean => {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return true
  if (typeof value === 'number') return Number.isFinite(value)
  if (Array.isArray(value)) return value.every(isJson)
  if (typeof value !== 'object') return false
  const proto = Object.getPrototypeOf(value)
  if (proto !== Object.prototype && proto !== null) return false
  return Object.values(value).every(isJson)
}
