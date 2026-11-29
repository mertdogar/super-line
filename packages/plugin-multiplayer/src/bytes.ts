/** The size of an encoded frame in bytes: a string counts as its UTF-8 encoding. */
export function encodedBytes(encoded: string | Uint8Array): number {
  if (typeof encoded !== 'string') return encoded.byteLength
  let bytes = 0
  for (let i = 0; i < encoded.length; i++) {
    const c = encoded.charCodeAt(i)
    if (c < 0x80) bytes += 1
    else if (c < 0x800) bytes += 2
    else if (c >= 0xd800 && c < 0xdc00 && i + 1 < encoded.length) {
      bytes += 4
      i++
    } else bytes += 3
  }
  return bytes
}
