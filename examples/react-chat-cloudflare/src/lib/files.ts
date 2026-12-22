import { MAX_FILE_BYTES, type Attachment } from '@/contract'

const MB = 1024 * 1024

export const isImage = (type: string): boolean => ['image/png', 'image/jpeg', 'image/gif', 'image/webp'].includes(type)

export const fileUrl = (orgId: string, fileId: string): string => `/api/files/${fileId}?${new URLSearchParams({ org: orgId })}`

export const sizeLabel = (bytes: number): string =>
  bytes < 1024 ? `${bytes} B` : bytes < MB ? `${Math.round(bytes / 1024)} KB` : `${(bytes / MB).toFixed(1)} MB`

/** Why a picked file cannot be sent, or null when it can. The server checks the size again. */
export const fileProblem = (file: File): string | null =>
  file.size > MAX_FILE_BYTES ? `${file.name} is larger than ${sizeLabel(MAX_FILE_BYTES)}` : null

/** Puts one file in the org's storage and returns the attachment for the message that will carry it. */
export async function uploadFile(orgId: string, channelId: string, file: File): Promise<Attachment> {
  const query = new URLSearchParams({ org: orgId, channel: channelId, name: file.name })
  const response = await fetch(`/api/files?${query}`, { method: 'POST', body: file })
  if (!response.ok) throw new Error(`${file.name}: ${await response.text()}`)
  return (await response.json()) as Attachment
}
