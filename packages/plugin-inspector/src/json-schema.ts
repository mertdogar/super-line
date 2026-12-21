import { jsonSchemaOf, type Schema } from '@super-line/core'

// `@standard-community/standard-json` and its per-vendor converters are optional: without them this is null.
async function loadJsonConverter(): Promise<((schema: Schema) => Promise<unknown>) | null> {
  try {
    const mod = await import('@standard-community/standard-json')
    return mod.toJsonSchema as unknown as (schema: Schema) => Promise<unknown>
  } catch {
    return null
  }
}

async function convert(schema: Schema): Promise<unknown> {
  const toJsonSchema = await loadJsonConverter()
  try {
    return await toJsonSchema?.(schema) // may throw sync (no per-vendor converter) or reject
  } catch {
    return undefined
  }
}

/**
 * JSON Schema has no word for `undefined`. `not: {}` is true of it (no JSON value is accepted), and `tsType`,
 * the annotation json-schema-to-typescript reads, tells it from a `never`.
 */
function describeNothing(schema: Schema): unknown {
  // Zod and Valibot schemas both name their kind in `type`; no other library's shape is guessed at
  const { type } = schema as { type?: unknown }
  return type === 'void' || type === 'undefined' ? { not: {}, tsType: type } : undefined
}

/**
 * Best-effort JSON Schema of a validator, or `undefined` when nothing can be said about it.
 *
 * The strict converter goes first, because it fails on a part it cannot express instead of describing it as
 * "anything". Only then does {@link jsonSchemaOf} describe the rest and leave that part open (`{}`).
 */
export async function describeSchema(schema: Schema): Promise<unknown> {
  const strict = (await convert(schema)) ?? describeNothing(schema)
  if (strict !== undefined) return strict
  const lenient = jsonSchemaOf(schema)
  return lenient && Object.keys(lenient).some((keyword) => keyword !== '$schema') ? lenient : undefined
}
