/** One line of a rendered type. `comment` carries what a TypeScript type cannot say, `//` included. */
export interface TypeLine {
  code: string
  comment?: string
}

type JsonObject = Record<string, unknown>

interface Printed {
  lines: TypeLine[]
  /** What the type leaves out. It moves up to the nearest line that can carry a comment. */
  notes: string[]
  operator?: '|' | '&'
}

const LINE_WIDTH = 72

/** Keywords that limit a value in ways the rendered type does not show, so the reader is told. */
const UNSHOWN_KEYWORDS = [
  'not',
  'if',
  'then',
  'else',
  'patternProperties',
  'contains',
  'dependentRequired',
  'dependentSchemas',
  'dependencies',
  'unevaluatedProperties',
  'unevaluatedItems',
  '$dynamicRef',
  '$recursiveRef',
]
const OBJECT_KEYWORDS = ['properties', 'required', 'additionalProperties', 'patternProperties', 'propertyNames']
const ARRAY_KEYWORDS = ['items', 'prefixItems', 'additionalItems']

const isObject = (value: unknown): value is JsonObject =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/** How the inspector sends a schema whose only value is `undefined`, which JSON Schema has no word for. */
export const marksNoValue = (schema: unknown): schema is { tsType: 'void' | 'undefined' } =>
  isObject(schema) && (schema.tsType === 'void' || schema.tsType === 'undefined')

const atom = (code: string, notes: string[] = []): Printed => ({ lines: [{ code }], notes })
const isInline = ({ lines }: Printed): boolean => lines.length === 1 && lines[0]!.comment === undefined
const codeOf = ({ lines }: Printed): string => lines.map((line) => line.code).join('\n')
const isUnknown = (printed: Printed): boolean => codeOf(printed) === 'unknown'
const indent = (lines: TypeLine[]): TypeLine[] => lines.map((line) => ({ ...line, code: `  ${line.code}` }))
const withPrefix = (prefix: string, notes: string[]): string[] => notes.map((note) => `${prefix}: ${note}`)

/** Put `before` and `after` around a type. A type that starts with an operator hangs under `before`. */
function surround(before: string, { lines, operator }: Printed, after = ''): TypeLine[] {
  const hanging = operator && lines.length > 1
  const result = hanging ? [{ code: before.trimEnd() }, ...indent(lines)] : lines.map((line) => ({ ...line }))
  if (!hanging) result[0]!.code = before + result[0]!.code
  result.at(-1)!.code += after
  return result
}

function parenthesize(printed: Printed): Printed {
  if (!printed.operator) return printed
  if (isInline(printed)) return { ...printed, lines: [{ code: `(${codeOf(printed)})` }], operator: undefined }
  return { lines: [{ code: '(' }, ...indent(printed.lines), { code: ')' }], notes: printed.notes }
}

function combine(operator: '|' | '&', members: Printed[], notes: string[]): Printed {
  const inline = members.map(codeOf).join(` ${operator} `)
  if (members.every(isInline) && inline.length <= LINE_WIDTH) return { lines: [{ code: inline }], notes, operator }
  const lines = members.flatMap((member) => {
    const [first, ...rest] = member.lines
    return [{ ...first!, code: `${operator} ${first!.code}` }, ...indent(rest)]
  })
  return { lines, notes, operator }
}

function union(members: Printed[]): Printed {
  const possible = members.filter((member) => codeOf(member) !== 'never')
  const distinct = [...new Map(possible.map((member) => [codeOf(member), member])).values()]
  if (distinct.length === 0) return atom('never')
  const described = distinct.filter((member) => codeOf(member) !== 'null')
  const notes = described.flatMap((type) => {
    const same = possible.filter((member) => codeOf(member) === codeOf(type))
    if (same.some((member) => member.notes.length === 0)) return []
    const alternatives = [...new Set(same.map((member) => member.notes.join(', ')))].join(' or ')
    return described.length > 1 && isInline(type) ? [`${codeOf(type)}: ${alternatives}`] : [alternatives]
  })
  if (distinct.some(isUnknown)) return atom('unknown', notes)
  return distinct.length === 1 ? { ...distinct[0]!, notes } : combine('|', distinct, notes)
}

function intersection(members: Printed[]): Printed {
  const notes = members.flatMap((member) => member.notes)
  const known = members.filter((member) => !isUnknown(member))
  if (known.length === 0) return atom('unknown', notes)
  if (known.some((member) => codeOf(member) === 'never')) return atom('never', notes)
  if (known.length === 1) return { ...known[0]!, notes }
  return combine('&', known.map(parenthesize), notes)
}

const propertyName = (name: string): string => (/^[A-Za-z_$][\w$]*$/.test(name) ? name : JSON.stringify(name))

function literal(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(literal).join(', ')}]`
  if (!isObject(value)) return JSON.stringify(value)
  const fields = Object.entries(value).map(([name, field]) => `${propertyName(name)}: ${literal(field)}`)
  return fields.length > 0 ? `{ ${fields.join('; ')} }` : 'Record<string, never>'
}

function rangeNote(minimum: unknown, maximum: unknown, unit?: string): string[] {
  const measured = (count: number): string => (unit ? `${count} ${unit}${count === 1 ? '' : 's'}` : String(count))
  const min = typeof minimum === 'number' && minimum !== Number.MIN_SAFE_INTEGER ? minimum : undefined
  const max = typeof maximum === 'number' && maximum !== Number.MAX_SAFE_INTEGER ? maximum : undefined
  if (min !== undefined && min === max) return [`exactly ${measured(min)}`]
  if (min !== undefined && max !== undefined) return [`${min} to ${measured(max)}`]
  if (min !== undefined) return [`at least ${measured(min)}`]
  return max !== undefined ? [`at most ${measured(max)}`] : []
}

function constraintNotes(schema: JsonObject): string[] {
  const { format, pattern, contentEncoding, multipleOf, exclusiveMinimum, exclusiveMaximum } = schema
  const isTuple = Array.isArray(schema.prefixItems) || Array.isArray(schema.items)
  const unshown = UNSHOWN_KEYWORDS.filter((keyword) => schema[keyword] !== undefined && schema[keyword] !== false)
  return [
    ...([schema.type].flat().includes('integer') ? ['integer'] : []),
    ...(typeof format === 'string' ? [format] : typeof pattern === 'string' ? [`matches /${pattern}/`] : []),
    ...(typeof contentEncoding === 'string' && contentEncoding !== format ? [contentEncoding] : []),
    ...rangeNote(schema.minLength, schema.maxLength, 'character'),
    ...rangeNote(schema.minimum, schema.maximum),
    ...(exclusiveMinimum !== undefined && exclusiveMinimum !== false
      ? [`more than ${exclusiveMinimum === true ? schema.minimum : exclusiveMinimum}`]
      : []),
    ...(exclusiveMaximum !== undefined && exclusiveMaximum !== false
      ? [`less than ${exclusiveMaximum === true ? schema.maximum : exclusiveMaximum}`]
      : []),
    ...(typeof multipleOf === 'number' ? [`multiple of ${multipleOf}`] : []),
    ...(isTuple ? [] : rangeNote(schema.minItems, schema.maxItems, 'item')),
    ...(schema.uniqueItems === true ? ['no repeats'] : []),
    ...rangeNote(schema.minProperties, schema.maxProperties, 'key'),
    ...(schema.default !== undefined ? [`default ${JSON.stringify(schema.default)}`] : []),
    ...(unshown.length > 0 ? [`also limited by ${unshown.join(' and ')}, see JSON`] : []),
  ]
}

function descriptionLines(schema: unknown): TypeLine[] {
  const description = isObject(schema) && typeof schema.description === 'string' ? schema.description.trim() : ''
  return description ? description.split('\n').map((line) => ({ code: '', comment: `// ${line.trim()}`.trimEnd() })) : []
}

function withNotes(lines: TypeLine[], notes: string[]): TypeLine[] {
  if (notes.length === 0) return lines
  const [first, ...rest] = lines
  return [{ ...first!, comment: `// ${notes.join(', ')}` }, ...rest]
}

function resolvePointer(root: unknown, ref: string): { target: unknown; name: string } | undefined {
  if (ref === '#') return { target: root, name: 'Root' }
  if (!ref.startsWith('#/')) return undefined
  let segments: string[]
  try {
    segments = decodeURIComponent(ref.slice(2))
      .split('/')
      .map((segment) => segment.replaceAll('~1', '/').replaceAll('~0', '~'))
  } catch {
    return undefined
  }
  let target = root
  for (const segment of segments) {
    if (typeof target !== 'object' || target === null || !Object.hasOwn(target, segment)) return undefined
    target = (target as JsonObject)[segment]
  }
  return { target, name: segments.at(-1)!.replace(/[^\w$]/g, '_').replace(/^(?=\d|$)/, '_') }
}

/**
 * Render a JSON Schema as a TypeScript-style type, for reading. A `$ref` becomes a named type declared after
 * the main one. What a type cannot say (formats, ranges, unsupported keywords) is a comment, so the result is
 * never narrower than the schema without saying so.
 */
export function schemaToType(root: unknown): TypeLine[] {
  const declarations = new Map<unknown, string>()

  function printReference(ref: string): Printed {
    const resolved = resolvePointer(root, ref)
    if (!resolved) return atom('unknown', [`$ref ${JSON.stringify(ref)} is not in this schema`])
    const declared = declarations.get(resolved.target)
    if (declared) return atom(declared)
    const taken = new Set(declarations.values())
    let name = resolved.name
    for (let suffix = 2; taken.has(name); suffix++) name = `${resolved.name}${suffix}`
    declarations.set(resolved.target, name)
    return atom(name)
  }

  function printRecord(schema: JsonObject): Printed {
    const { additionalProperties, propertyNames, required } = schema
    if (schema.patternProperties) return atom('Record<string, unknown>')
    if (additionalProperties === false) return atom('Record<string, never>')
    const value = print(additionalProperties ?? {})
    const key = propertyNames === undefined ? atom('string') : print(propertyNames)
    const names = isObject(propertyNames) ? propertyNames.enum : undefined
    const isPartial =
      Array.isArray(names) && !names.every((name) => Array.isArray(required) && required.includes(name))
    const keyCode = isInline(key) && !isUnknown(key) ? codeOf(key) : 'string'
    const record: Printed = {
      lines: surround(`Record<${keyCode}, `, value, '>'),
      notes: [...withPrefix('keys', key.notes), ...withPrefix('values', value.notes)],
    }
    return isPartial ? { ...record, lines: surround('Partial<', record, '>') } : record
  }

  function printObject(schema: JsonObject): Printed {
    const properties = isObject(schema.properties) ? schema.properties : {}
    const required = Array.isArray(schema.required) ? (schema.required as string[]) : []
    const { additionalProperties } = schema
    const hasListedKeys = isObject(schema.propertyNames) && Array.isArray(schema.propertyNames.enum)
    const undeclared = hasListedKeys ? [] : required.filter((name) => !Object.hasOwn(properties, name))
    if (Object.keys(properties).length + undeclared.length === 0) return printRecord(schema)

    const rest = isObject(additionalProperties) || additionalProperties === true ? print(additionalProperties) : null
    const fields = [
      ...Object.entries(properties).map(([name, property]) => ({
        key: `${propertyName(name)}${required.includes(name) ? '' : '?'}`,
        description: descriptionLines(property),
        value: print(property),
      })),
      ...undeclared.map((name) => ({ key: propertyName(name), description: [], value: rest ?? atom('unknown') })),
    ]
    if (rest) {
      const notes = isUnknown(rest) ? rest.notes : ['every other key', ...rest.notes]
      fields.push({ key: '[key: string]', description: [], value: { ...rest, notes } })
    }
    const inline = `{ ${fields.map(({ key, value }) => `${key}: ${codeOf(value)}`).join('; ')} }`
    const fitsOnOneLine =
      inline.length <= LINE_WIDTH &&
      fields.every(({ description, value }) => isInline(value) && value.notes.length + description.length === 0)
    if (fitsOnOneLine) return atom(inline)
    const body = fields.flatMap(({ key, description, value }) => [
      ...description,
      ...withNotes(surround(`${key}: `, value), value.notes),
    ])
    return { lines: [{ code: '{' }, ...indent(body), { code: '}' }], notes: [] }
  }

  function printTuple(elements: unknown[], restSchema: unknown, schema: JsonObject): Printed {
    // some Zod versions send a tuple with no length at all, which read literally would be `[A?, B?, ...unknown[]]`
    const isLengthStated = [schema.minItems, schema.maxItems, restSchema].some((keyword) => keyword !== undefined)
    const minimum = !isLengthStated ? elements.length : typeof schema.minItems === 'number' ? schema.minItems : 0
    const members = elements.map((element, index) => {
      const printed = print(element)
      return index < minimum ? printed : { ...printed, lines: surround('', parenthesize(printed), '?') }
    })
    const notes = members.flatMap((member, index) => withPrefix(`item ${index + 1}`, member.notes))
    if (!isLengthStated) notes.push('length not stated in the schema')
    const isClosed =
      !isLengthStated || restSchema === false || (restSchema === undefined && schema.maxItems === elements.length)
    if (!isClosed) {
      const rest = print(restSchema ?? {})
      members.push({ lines: surround('...', parenthesize(rest), '[]'), notes: [] })
      notes.push(...withPrefix('other items', rest.notes))
    }
    const inline = `[${members.map(codeOf).join(', ')}]`
    if (members.every(isInline) && inline.length <= LINE_WIDTH) return atom(inline, notes)
    const body = members.flatMap((member) => surround('', member, ','))
    return { lines: [{ code: '[' }, ...indent(body), { code: ']' }], notes }
  }

  function printArray(schema: JsonObject): Printed {
    if (Array.isArray(schema.prefixItems)) return printTuple(schema.prefixItems, schema.items, schema)
    if (Array.isArray(schema.items)) return printTuple(schema.items, schema.additionalItems, schema)
    const item = print(schema.items ?? {})
    return { lines: surround('', parenthesize(item), '[]'), notes: withPrefix('each', item.notes) }
  }

  function printNamedType(type: unknown, schema: JsonObject): Printed {
    switch (type) {
      case 'string':
      case 'number':
      case 'boolean':
      case 'null':
        return atom(type)
      case 'integer':
        return atom('number')
      case 'object':
        return printObject(schema)
      case 'array':
        return printArray(schema)
      default:
        return atom('unknown', [`type ${JSON.stringify(type)} is not JSON Schema`])
    }
  }

  function printOwnType(schema: JsonObject): Printed | undefined {
    if ('const' in schema) return atom(literal(schema.const))
    if (Array.isArray(schema.enum)) return union(schema.enum.map((value) => atom(literal(value))))
    if (schema.type !== undefined) return union([schema.type].flat().map((type) => printNamedType(type, schema)))
    if (OBJECT_KEYWORDS.some((keyword) => keyword in schema)) return printObject(schema)
    if (ARRAY_KEYWORDS.some((keyword) => keyword in schema)) return printArray(schema)
    return undefined
  }

  function print(schema: unknown): Printed {
    if (schema === true) return atom('unknown')
    if (schema === false) return atom('never')
    if (!isObject(schema)) return atom('unknown', ['not a JSON Schema'])
    if (marksNoValue(schema)) return atom(schema.tsType)
    if (isObject(schema.not) && Object.keys(schema.not).length === 0) return atom('never')
    const own = printOwnType(schema)
    const parts = [
      ...(typeof schema.$ref === 'string' ? [printReference(schema.$ref)] : []),
      ...(own ? [own] : []),
      ...(Array.isArray(schema.allOf) ? schema.allOf.map(print) : []),
      ...(Array.isArray(schema.anyOf) ? [union(schema.anyOf.map(print))] : []),
      ...(Array.isArray(schema.oneOf) ? [union(schema.oneOf.map(print))] : []),
    ]
    const printed = intersection(parts)
    const result = schema.nullable === true ? union([printed, atom('null')]) : printed
    return { ...result, notes: [...constraintNotes(schema), ...result.notes] }
  }

  const statement = (schema: unknown, before = ''): TypeLine[] => {
    const printed = print(schema)
    const lines = before ? surround(before, printed) : printed.lines
    return [...descriptionLines(schema), ...withNotes(lines, printed.notes)]
  }

  const main = statement(root)
  // a Map visits entries added while it is iterated, so types found inside a declaration are declared too
  const declared: TypeLine[] = []
  for (const [target, name] of declarations) declared.push({ code: '' }, ...statement(target, `type ${name} = `))
  const rootName = declarations.get(root)
  return [...(rootName ? [{ code: rootName }] : main), ...declared]
}

export function typeText(lines: TypeLine[]): string {
  return lines.map(({ code, comment }) => (comment ? `${code}${code.trim() ? ' ' : ''}${comment}` : code)).join('\n')
}
