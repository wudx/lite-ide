import { createServiceKey } from '@lite-ide/kernel'
import { createSignal, type Accessor } from 'solid-js'
import { isAudioExtension, isVideoExtension } from './media'

// Virtual namespace for files dropped into the workbench from outside the
// project ("external:<n>" tabs). The prefix is unreachable from real relative
// paths and must never hit the backend (statPreview/readText would fail or
// escape the project), mirroring the untitled: convention.
export const EXTERNAL_PREFIX = 'external:'

export function isExternalPath(relPath: string): boolean {
  return relPath.startsWith(EXTERNAL_PREFIX)
}

/** Text beyond this cap is decoded truncated and shown with a notice. */
export const EXTERNAL_TEXT_MAX_BYTES = 2 * 1024 * 1024

// Matches the extension set used by FileIcon so the tab icon and the viewer
// agree on what counts as an image.
const IMAGE_EXTS = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'ico', 'bmp', 'avif'])

export type ExternalFileKind = 'image' | 'audio' | 'video' | 'text' | 'binary'

export interface ExternalFileEntry {
  /** Virtual relPath ("external:<n>") used as the tab key. */
  relPath: string
  name: string
  kind: ExternalFileKind
  mime: string
  size: number
  modifiedMs: number
  /** Raw file content; media kinds stream from it, text is also decoded below. */
  blob: Blob
  /** Decoded content, only for kind === 'text'. */
  text: string | null
  encoding: string
  truncated: boolean
  lineCount: number
  /**
   * Absolute OS path captured at drop time (desktop native drag-drop events
   * only; browser drops stay anonymous and save through save-as instead).
   */
  originPath: string | null
}

/**
 * A dropped file can be edited when its whole text was decoded: media and
 * binary kinds have no text, and truncated text is only a partial copy.
 */
export function canEditExternal(entry: ExternalFileEntry | undefined): boolean {
  return !!entry && entry.kind === 'text' && !entry.truncated
}

export interface ExternalFileStore {
  readonly entries: Accessor<ReadonlyMap<string, ExternalFileEntry>>
  getEntry(relPath: string): ExternalFileEntry | undefined
  open(file: File, options?: { originPath?: string | null }): Promise<ExternalFileEntry>
  /** Drop the entry behind an external: tab once its tab is closed (no-op for other paths). */
  release(relPath: string): void
}

export const ExternalFilesKey = createServiceKey<ExternalFileStore>('workbench.externalFiles')

function extOf(name: string): string {
  const lower = name.toLowerCase()
  const dot = lower.lastIndexOf('.')
  return dot > 0 ? lower.slice(dot + 1) : ''
}

function mediaKindOf(name: string, mime: string): 'image' | 'audio' | 'video' | null {
  const m = mime.trim().toLowerCase()
  const ext = extOf(name)
  if (m.startsWith('image/') || IMAGE_EXTS.has(ext)) return 'image'
  if (m.startsWith('audio/') || isAudioExtension(ext)) return 'audio'
  if (m.startsWith('video/') || isVideoExtension(ext)) return 'video'
  return null
}

interface TextProbe {
  isText: boolean
  text: string
  encoding: string
  truncated: boolean
  lineCount: number
}

const NOT_TEXT: TextProbe = { isText: false, text: '', encoding: '', truncated: false, lineCount: 0 }

/** Reads a blob's bytes via FileReader: unlike Blob#arrayBuffer() this also
 * works under jsdom, keeping the sniffing logic unit-testable. */
function readBlobBytes(blob: Blob): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(new Uint8Array(reader.result as ArrayBuffer))
    reader.onerror = () => reject(reader.error ?? new Error('Failed to read file'))
    try {
      reader.readAsArrayBuffer(blob)
    } catch (err) {
      reject(err instanceof Error ? err : new Error(String(err)))
    }
  })
}

/**
 * Sniffs whether a blob is readable text and decodes it (UTF-8 / UTF-16 with
 * BOM, like the core editor buffers). Binary markers: NUL bytes or a high
 * ratio of UTF-8 replacement characters. Files without a BOM in a non-UTF-8
 * legacy encoding surface as mojibake text, matching core buffer behavior.
 */
async function probeText(blob: Blob): Promise<TextProbe> {
  const truncated = blob.size > EXTERNAL_TEXT_MAX_BYTES
  const head = truncated ? blob.slice(0, EXTERNAL_TEXT_MAX_BYTES) : blob

  let bytes: Uint8Array
  try {
    bytes = await readBlobBytes(head)
  } catch {
    // Unreadable source (e.g. a dropped directory): treat as binary metadata.
    return NOT_TEXT
  }

  // The reported encoding is what the backend writes back on save, so a
  // UTF-8 BOM is reported as "utf-8-bom" to survive a save round trip.
  let encoding = 'utf-8'
  let start = 0
  let utf16 = false
  if (bytes[0] === 0xff && bytes[1] === 0xfe) {
    encoding = 'utf-16le'
    utf16 = true
    start = 2
  } else if (bytes[0] === 0xfe && bytes[1] === 0xff) {
    encoding = 'utf-16be'
    utf16 = true
    start = 2
  } else if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    encoding = 'utf-8-bom'
    start = 3
  }

  // NUL bytes mark binary for UTF-8, but are legitimate in UTF-16 text
  // ("a\0b\0..."), so that case is checked on the decoded string instead.
  if (!utf16) {
    let nullBytes = 0
    for (let i = start; i < bytes.length; i++) {
      if (bytes[i] === 0) nullBytes += 1
    }
    if (nullBytes > 0) return NOT_TEXT
  }

  // "utf-8-bom" is not a TextDecoder label; its BOM is already stripped above.
  const decoded = new TextDecoder(utf16 ? encoding : 'utf-8').decode(bytes.subarray(start))
  if (utf16 && decoded.includes('\u0000')) return NOT_TEXT
  if (decoded.length === 0) {
    return { isText: true, text: '', encoding, truncated, lineCount: 0 }
  }

  let replacement = 0
  for (const ch of decoded) {
    if (ch === '\uFFFD') replacement += 1
  }
  if (replacement / decoded.length > 0.05) return NOT_TEXT

  return {
    isText: true,
    text: decoded,
    encoding,
    truncated,
    // A trailing newline does not start a new line (matches editor semantics).
    lineCount: decoded.endsWith('\n') ? decoded.split('\n').length - 1 : decoded.split('\n').length,
  }
}

export function createExternalFileStore(): ExternalFileStore {
  const [entries, setEntries] = createSignal<ReadonlyMap<string, ExternalFileEntry>>(new Map())
  let nextId = 1

  return {
    entries,
    getEntry(relPath: string): ExternalFileEntry | undefined {
      return entries().get(relPath)
    },

    async open(file: File, options?: { originPath?: string | null }): Promise<ExternalFileEntry> {
      const media = mediaKindOf(file.name, file.type)
      const probe = media ? NOT_TEXT : await probeText(file)
      const kind: ExternalFileKind = media ?? (probe.isText ? 'text' : 'binary')
      const relPath = `${EXTERNAL_PREFIX}${nextId++}`
      const entry: ExternalFileEntry = {
        relPath,
        name: file.name,
        kind,
        mime: file.type,
        size: file.size,
        modifiedMs: file.lastModified,
        blob: file,
        text: kind === 'text' ? probe.text : null,
        encoding: kind === 'text' ? probe.encoding : '',
        truncated: kind === 'text' ? probe.truncated : false,
        lineCount: kind === 'text' ? probe.lineCount : 0,
        originPath: options?.originPath ?? null,
      }
      setEntries((prev) => {
        const next = new Map(prev)
        next.set(relPath, entry)
        return next
      })
      return entry
    },

    release(relPath: string): void {
      if (!isExternalPath(relPath)) return
      setEntries((prev) => {
        if (!prev.has(relPath)) return prev
        const next = new Map(prev)
        next.delete(relPath)
        return next
      })
    },
  }
}
