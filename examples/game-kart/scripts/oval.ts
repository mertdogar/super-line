import { writeFileSync } from 'node:fs'
import { ovalTrack } from '../src/oval.js'
import { parseTrack } from '../src/track.js'

const file = new URL('../tracks/oval.json', import.meta.url)
const bytes = new TextEncoder().encode(`${JSON.stringify(ovalTrack())}\n`)
const { hash } = parseTrack(bytes)
writeFileSync(file, bytes)
writeFileSync(new URL('../tracks/oval.json.sha256', import.meta.url), `${hash}  oval.json\n`)
console.log(`tracks/oval.json: ${bytes.byteLength} bytes, sha256 ${hash}`)
