import { describe, expect, it } from 'vitest'
import * as z from 'zod'
import { schemaToType, typeText } from '../src/lib/schema-type'

const render = (schema: unknown): string => typeText(schemaToType(schema))
const object = (properties: Record<string, unknown>, required: string[] = Object.keys(properties)) => ({
  type: 'object',
  properties,
  required,
  additionalProperties: false,
})

describe('schemaToType: values', () => {
  it('renders primitives, and integer as number with a note', () => {
    expect(render({ type: 'string' })).toBe('string')
    expect(render({ type: 'boolean' })).toBe('boolean')
    expect(render({ type: 'null' })).toBe('null')
    expect(render({ type: 'integer' })).toBe('number // integer')
  })

  it('renders const and enum as literals', () => {
    expect(render({ const: 'a' })).toBe('"a"')
    expect(render({ type: 'string', enum: ['public', 'private'] })).toBe('"public" | "private"')
    expect(render({ enum: ['a', 1, null] })).toBe('"a" | 1 | null')
    expect(render({ const: { a: [1, 'x'] } })).toBe('{ a: [1, "x"] }')
  })

  it('notes constraints and formats, and leaves out the safe-integer bounds and the pattern behind a format', () => {
    expect(render({ type: 'string', minLength: 1, maxLength: 80 })).toBe('string // 1 to 80 characters')
    expect(render({ type: 'string', minLength: 1 })).toBe('string // at least 1 character')
    expect(render({ type: 'number', exclusiveMinimum: 0 })).toBe('number // more than 0')
    expect(render({ type: 'number', minimum: 0, maximum: 1 })).toBe('number // 0 to 1')
    expect(render({ type: 'string', format: 'email', pattern: '^x$' })).toBe('string // email')
    expect(render({ type: 'string', pattern: '^x$' })).toBe('string // matches /^x$/')
    expect(render({ type: 'integer', minimum: Number.MIN_SAFE_INTEGER, maximum: Number.MAX_SAFE_INTEGER })).toBe(
      'number // integer',
    )
  })
})

describe('schemaToType: objects', () => {
  it('puts a short object on one line and marks optional fields', () => {
    expect(render(object({ name: { type: 'string' }, visibility: { enum: ['public', 'private'] } }, ['name']))).toBe(
      '{ name: string; visibility?: "public" | "private" }',
    )
  })

  it('breaks an object with notes or descriptions over lines', () => {
    expect(
      render({
        ...object({ email: { type: 'string', format: 'email', description: 'Where to reach them' }, age: { type: 'number' } }),
        description: 'A person',
      }),
    ).toBe(
      ['// A person', '{', '  // Where to reach them', '  email: string // email', '  age: number', '}'].join('\n'),
    )
  })

  it('breaks an object that is too long, and indents what is nested in it', () => {
    const text = render(
      object({
        firstLongPropertyName: { type: 'string' },
        inner: object({ secondLongPropertyName: { type: 'string' }, thirdLongPropertyName: { type: 'string' } }),
      }),
    )
    expect(text).toBe(
      [
        '{',
        '  firstLongPropertyName: string',
        '  inner: { secondLongPropertyName: string; thirdLongPropertyName: string }',
        '}',
      ].join('\n'),
    )
  })

  it('quotes names that are not identifiers', () => {
    expect(render(object({ 'content-type': { type: 'string' }, ok: { type: 'boolean' } }))).toBe(
      '{ "content-type": string; ok: boolean }',
    )
  })

  it('keeps a required name that has no schema', () => {
    expect(render({ type: 'object', required: ['id'] })).toBe('{ id: unknown }')
  })

  it('renders records', () => {
    expect(render({ type: 'object', propertyNames: { type: 'string' }, additionalProperties: {} })).toBe(
      'Record<string, unknown>',
    )
    expect(render({ type: 'object', additionalProperties: { type: 'number' } })).toBe('Record<string, number>')
    expect(render({ type: 'object' })).toBe('Record<string, unknown>')
    expect(render({ type: 'object', properties: {}, additionalProperties: false })).toBe('Record<string, never>')
    const keys = { type: 'string', enum: ['a', 'b'] }
    const values = { type: 'number' }
    expect(render({ type: 'object', propertyNames: keys, additionalProperties: values, required: ['a', 'b'] })).toBe(
      'Record<"a" | "b", number>',
    )
    expect(render({ type: 'object', propertyNames: keys, additionalProperties: values })).toBe(
      'Partial<Record<"a" | "b", number>>',
    )
  })

  it('shows extra keys beside declared ones', () => {
    expect(render({ ...object({ a: { type: 'string' } }), additionalProperties: {} })).toBe(
      '{ a: string; [key: string]: unknown }',
    )
    expect(render({ ...object({ a: { type: 'string' } }), additionalProperties: { type: 'number' } })).toBe(
      ['{', '  a: string', '  [key: string]: number // every other key', '}'].join('\n'),
    )
  })
})

describe('schemaToType: arrays and tuples', () => {
  it('renders arrays, with parentheses where they are needed', () => {
    expect(render({ type: 'array', items: { type: 'string' } })).toBe('string[]')
    expect(render({ type: 'array' })).toBe('unknown[]')
    expect(render({ type: 'array', items: { enum: ['a', 'b'] } })).toBe('("a" | "b")[]')
    expect(render({ type: 'array', items: { type: 'string', format: 'uuid' }, minItems: 1, maxItems: 64 })).toBe(
      'string[] // 1 to 64 items, each: uuid',
    )
  })

  it('renders tuples', () => {
    const prefixItems = [{ type: 'string' }, { type: 'number' }]
    expect(render({ type: 'array', prefixItems, items: false, minItems: 2, maxItems: 2 })).toBe('[string, number]')
    expect(render({ type: 'array', prefixItems, items: false, minItems: 1 })).toBe('[string, number?]')
    expect(render({ type: 'array', prefixItems, items: { type: 'boolean' }, minItems: 2 })).toBe(
      '[string, number, ...boolean[]]',
    )
    expect(render({ type: 'array', prefixItems, minItems: 2 })).toBe('[string, number, ...unknown[]]')
    expect(render({ type: 'array', prefixItems })).toBe('[string, number] // length not stated in the schema')
    expect(render({ type: 'array', items: prefixItems, additionalItems: false, minItems: 2 })).toBe('[string, number]')
  })
})

describe('schemaToType: combinations', () => {
  it('renders nullable in each of its spellings', () => {
    expect(render({ type: ['string', 'null'] })).toBe('string | null')
    expect(render({ type: 'string', nullable: true })).toBe('string | null')
    expect(render({ anyOf: [{ type: 'string', format: 'uuid' }, { type: 'null' }] })).toBe('string | null // uuid')
  })

  it('renders unions, without repeats, over lines when they are long', () => {
    expect(render({ anyOf: [{ type: 'string' }, { type: 'number' }, { type: 'string' }] })).toBe('string | number')
    const long = (tag: string) => object({ tag: { const: tag }, someLongPropertyName: { type: 'string' } })
    expect(render({ oneOf: [long('first'), long('second')] })).toBe(
      [
        '| { tag: "first"; someLongPropertyName: string }',
        '| { tag: "second"; someLongPropertyName: string }',
      ].join('\n'),
    )
  })

  it('names the member a note belongs to when a union has several', () => {
    expect(render({ anyOf: [{ type: 'string', format: 'uuid' }, { type: 'integer' }] })).toBe(
      'string | number // string: uuid, number: integer',
    )
  })

  it('renders intersections, including keywords beside anyOf', () => {
    const a = object({ a: { type: 'string' } })
    const b = object({ b: { type: 'string' } })
    expect(render({ allOf: [a, b] })).toBe('{ a: string } & { b: string }')
    expect(render({ ...a, anyOf: [b, { type: 'null' }] })).toBe('{ a: string } & ({ b: string } | null)')
    expect(render({ type: 'string', anyOf: [{ format: 'uuid' }, { format: 'email' }] })).toBe('string // uuid or email')
  })
})

describe('schemaToType: references', () => {
  it('declares what a $ref points at once, after the type', () => {
    const schema = {
      ...object({ a: { $ref: '#/$defs/User' }, b: { type: 'array', items: { $ref: '#/$defs/User' } } }),
      $defs: { User: object({ id: { type: 'string' } }) },
    }
    expect(render(schema)).toBe(['{ a: User; b: User[] }', '', 'type User = { id: string }'].join('\n'))
  })

  it('renders recursive schemas, including a reference to the root', () => {
    expect(render(object({ name: { type: 'string' }, children: { type: 'array', items: { $ref: '#' } } }))).toBe(
      ['Root', '', 'type Root = { name: string; children: Root[] }'].join('\n'),
    )
  })

  it('gives different targets different names', () => {
    const schema = {
      ...object({ a: { $ref: '#/$defs/Item' }, b: { $ref: '#/definitions/Item' } }),
      $defs: { Item: { type: 'string' } },
      definitions: { Item: { type: 'number' } },
    }
    expect(render(schema)).toBe(
      ['{ a: Item; b: Item2 }', '', 'type Item = string', '', 'type Item2 = number'].join('\n'),
    )
  })

  it('says so when a $ref cannot be resolved', () => {
    expect(render({ $ref: 'https://example.com/user.json' })).toBe(
      'unknown // $ref "https://example.com/user.json" is not in this schema',
    )
    expect(render({ $ref: '#/$defs/Missing' })).toBe('unknown // $ref "#/$defs/Missing" is not in this schema')
  })
})

describe('schemaToType: what it cannot express', () => {
  it('renders an open schema as unknown and a closed one as never', () => {
    expect(render({})).toBe('unknown')
    expect(render(true)).toBe('unknown')
    expect(render(false)).toBe('never')
  })

  it('tells an entry that takes or returns nothing from one that allows no value', () => {
    expect(render({ not: {}, tsType: 'void' })).toBe('void')
    expect(render({ not: {}, tsType: 'undefined' })).toBe('undefined')
    expect(render(z.toJSONSchema(z.never()))).toBe('never')
  })

  it('says so instead of guessing', () => {
    expect(render({ type: 'date' })).toBe('unknown // type "date" is not JSON Schema')
    expect(render('nonsense')).toBe('unknown // not a JSON Schema')
    expect(render({ type: 'string', not: { const: '' } })).toBe('string // also limited by not, see JSON')
    expect(render({ ...object({ a: { type: 'string' } }), if: {}, else: {} })).toBe(
      '{ a: string } // also limited by if and else, see JSON',
    )
    expect(render({ type: 'object', patternProperties: { '^x-': { type: 'string' } }, additionalProperties: false })).toBe(
      'Record<string, unknown> // also limited by patternProperties, see JSON',
    )
  })

  it('reads the shape when the type keyword is missing', () => {
    expect(render({ properties: { a: { type: 'string' } } })).toBe('{ a?: string }')
    expect(render({ items: { type: 'string' } })).toBe('string[]')
    expect(render({ minLength: 2 })).toBe('unknown // at least 2 characters')
  })
})

describe('schemaToType: what Zod really emits', () => {
  it('renders a realistic request', () => {
    const Category = z.object({
      name: z.string(),
      get subcategories() {
        return z.array(Category)
      },
    })
    const schema = z.object({
      root: Category,
      tag: z.string().default('x'),
      by: z.record(z.enum(['a', 'b']), z.int()),
      event: z.discriminatedUnion('t', [z.object({ t: z.literal('a') }), z.object({ t: z.literal('b'), n: z.number() })]),
    })
    expect(render(z.toJSONSchema(schema))).toBe(
      [
        '{',
        '  root: __schema0',
        '  tag: string // default "x"',
        '  by: Record<"a" | "b", number> // values: integer',
        '  event: { t: "a" } | { t: "b"; n: number }',
        '}',
        '',
        'type __schema0 = { name: string; subcategories: __schema0[] }',
      ].join('\n'),
    )
  })
})
