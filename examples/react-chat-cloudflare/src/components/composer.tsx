import { useRef, useState, type KeyboardEvent } from 'react'
import { FileText, Paperclip, Send, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { ChatInput } from '@/components/ui/chat/chat-input'
import { MAX_ATTACHMENTS } from '@/contract'
import { useChat, useOrgId } from '@/lib/chat'
import { fileProblem, sizeLabel, uploadFile } from '@/lib/files'

/** Text and files for one message. Files are uploaded on send, so a draft you abandon leaves nothing behind. */
export function Composer({ channelId, channelName }: { channelId: string; channelName: string }): React.JSX.Element {
  const chat = useChat()
  const orgId = useOrgId()
  const fileInput = useRef<HTMLInputElement>(null)
  const [text, setText] = useState('')
  const [files, setFiles] = useState<File[]>([])
  const [sending, setSending] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)

  const addFiles = (picked: File[]): void => {
    if (picked.length === 0 || sending) return
    const usable = picked.filter((file) => !fileProblem(file))
    const room = MAX_ATTACHMENTS - files.length
    setFiles([...files, ...usable.slice(0, room)])
    setProblem(
      picked.map(fileProblem).find(Boolean) ??
        (usable.length > room ? `A message can carry ${MAX_ATTACHMENTS} files` : null),
    )
  }

  const canSend = !sending && (text.trim().length > 0 || files.length > 0)

  const submit = async (): Promise<void> => {
    if (!canSend) return
    const draft = text.trim()
    setText('')
    setProblem(null)
    setSending(true)
    try {
      const attachments = await Promise.all(files.map((file) => uploadFile(orgId, channelId, file)))
      await chat.send(channelId, { text: draft, attachments })
      setFiles([])
    } catch (error) {
      // The files are still listed; put the text back too, ahead of anything typed since.
      setText((typed) => [draft, typed].filter(Boolean).join('\n'))
      setProblem(error instanceof Error ? error.message : 'The message was not sent')
    } finally {
      setSending(false)
    }
  }

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>): void => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault()
      void submit()
    }
  }

  return (
    <div
      className="px-4 pb-4"
      onDragOver={(e) => e.preventDefault()}
      onDrop={(e) => {
        e.preventDefault()
        addFiles([...e.dataTransfer.files])
      }}
    >
      {problem && (
        <p role="alert" className="mb-1 text-sm text-destructive">
          {problem}
        </p>
      )}
      <div className="rounded-lg border border-input bg-background p-1.5 shadow-sm focus-within:ring-2 focus-within:ring-ring">
        {files.length > 0 && (
          <ul className="flex flex-wrap gap-2 p-1.5" aria-label="Files to send">
            {files.map((file, index) => (
              <li key={`${index}-${file.name}`} className="flex max-w-56 items-center gap-2 rounded-md border bg-muted px-2 py-1 text-xs">
                <FileText className="h-4 w-4 shrink-0 text-muted-foreground" />
                <span className="min-w-0 truncate font-medium">{file.name}</span>
                <span className="shrink-0 text-muted-foreground">{sizeLabel(file.size)}</span>
                <button
                  type="button"
                  disabled={sending}
                  onClick={() => setFiles(files.filter((other) => other !== file))}
                  aria-label={`Remove ${file.name}`}
                  className="shrink-0 rounded text-muted-foreground hover:text-foreground disabled:opacity-50"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </li>
            ))}
          </ul>
        )}
        <div className="flex items-end gap-1">
          <input
            ref={fileInput}
            type="file"
            multiple
            hidden
            onChange={(e) => {
              addFiles([...(e.target.files ?? [])])
              e.target.value = '' // so picking the same file again is still a change
            }}
          />
          <Button size="icon" variant="ghost" disabled={sending} onClick={() => fileInput.current?.click()} aria-label="Attach files">
            <Paperclip className="h-4 w-4" />
          </Button>
          <ChatInput
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={onKeyDown}
            onPaste={(e) => {
              if (e.clipboardData.files.length === 0) return
              e.preventDefault()
              addFiles([...e.clipboardData.files])
            }}
            placeholder={sending && files.length > 0 ? 'Uploading…' : `Message #${channelName}`}
            className="h-auto max-h-40 min-h-[40px] resize-none border-0 shadow-none focus-visible:ring-0"
          />
          <Button size="icon" onClick={() => void submit()} disabled={!canSend} aria-label="Send message">
            <Send className="h-4 w-4" />
          </Button>
        </div>
      </div>
    </div>
  )
}
