import { decode, encode } from '@msgpack/msgpack'
import type { Serializer } from '@super-line/core'

// MessagePack for the connections that ask for it with `?encoding=msgpack`; every other one stays on JSON.
// `ignoreUndefined` drops undefined fields as JSON does, where MessagePack would send them as null.
export const msgpack: Serializer = {
  encode: (value) => encode(value, { ignoreUndefined: true }),
  decode: (data) => decode(typeof data === 'string' ? new TextEncoder().encode(data) : data),
}
