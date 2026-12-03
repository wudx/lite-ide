import { describe, expect, it } from 'vitest'
import type { DirEntry, FileMeta, FsDelta, ProjectInfo, TextPayload, WorkspaceBackend, WriteTextResult } from '@lite-ide/protocol'
import {
  canEditExternal,
  createExternalFileStore,
  EXTERNAL_PREFIX,
  EXTERNAL_TEXT_MAX_BYTES,
  isExternalPath,
} from '../src/external-files'
import { isVirtualPath } from '../src/editor-buffers'
import { createProjectSelection } from '../src/services'

function unreachable(name: string): never {
  throw new Error(`${name} should not be called in this test`)
}

// The selection paths in these tests must never reach the backend: external
// files live entirely in memory.
function backendThatMustNotBeHit(): WorkspaceBackend {
  return {
    kind: 'mock',
    openProject(path): Promise<ProjectInfo> {
      return Promise.resolve({ id: 'p1', name: 'p', rootPath: path })
    },
    closeProject(): Promise<void> {
      return Promise.resolve()
    },
    listDir(): Promise<DirEntry[]> {
      return unreachable('listDir')
    },
    statPreview(): Promise<FileMeta> {
      return unreachable('statPreview')
    },
    readText(): Promise<TextPayload> {
      return unreachable('readText')
    },
    writeText(): Promise<WriteTextResult> {
      return unreachable('writeText')
    },
    createFile(): Promise<FileMeta> {
      return unreachable('createFile')
    },
    createDir(): Promise<DirEntry> {
      return unreachable('createDir')
    },
    renamePath(): Promise<DirEntry> {
      return unreachable('renamePath')
    },
    deletePath(): Promise<void> {
      return unreachable('deletePath')
    },
    pickFolder(): Promise<string | null> {
      return Promise.resolve(null)
    },
  }
}

function textFile(content: string, name = 'notes.txt'): File {
  return new File([content], name, { type: 'text/plain' })
}

function bytesFile(bytes: number[], name: string, mime = ''): File {
  return new File([new Uint8Array(bytes)], name, { type: mime })
}

describe('isExternalPath', () => {
  it('recognizes the virtual namespace and rejects real paths', () => {
    expect(isExternalPath(`${EXTERNAL_PREFIX}1`)).toBe(true)
    expect(isExternalPath('src/main.ts')).toBe(false)
    expect(isExternalPath('')).toBe(false)
    expect(isExternalPath('untitled:1')).toBe(false)
  })
})

describe('external file store', () => {
  it('decodes plain utf-8 text and counts lines', async () => {
    const store = createExternalFileStore()
    const entry = await store.open(textFile('alpha\nbeta\ngamma', 'notes.txt'))
    expect(entry.kind).toBe('text')
    expect(entry.text).toBe('alpha\nbeta\ngamma')
    expect(entry.encoding).toBe('utf-8')
    expect(entry.lineCount).toBe(3)
    expect(entry.truncated).toBe(false)
    expect(entry.size).toBe(16)
    // 浏览器拖放拿不到路径：默认匿名，保存走另存为。
    expect(entry.originPath).toBeNull()
  })

  it('keeps the origin path captured from a desktop drop', async () => {
    const store = createExternalFileStore()
    const entry = await store.open(textFile('body', 'notes.txt'), {
      originPath: 'C:/Users/me/Desktop/notes.txt',
    })
    expect(entry.originPath).toBe('C:/Users/me/Desktop/notes.txt')
  })

  it('does not count a trailing newline as an extra line', async () => {
    const store = createExternalFileStore()
    const entry = await store.open(textFile('alpha\nbeta\n', 'notes.txt'))
    expect(entry.lineCount).toBe(2)
  })

  it('decodes utf-16le BOM text', async () => {
    const store = createExternalFileStore()
    const entry = await store.open(bytesFile([0xff, 0xfe, 0x61, 0x00, 0x62, 0x00], 'b.txt', ''))
    expect(entry.kind).toBe('text')
    expect(entry.text).toBe('ab')
    expect(entry.encoding).toBe('utf-16le')
  })

  it('classifies nul-containing content as binary', async () => {
    const store = createExternalFileStore()
    const entry = await store.open(bytesFile([0x4d, 0x5a, 0x00, 0x90, 0x00], 'app.exe'))
    expect(entry.kind).toBe('binary')
    expect(entry.text).toBeNull()
  })

  it('classifies replacement-char garbage as binary', async () => {
    const store = createExternalFileStore()
    // Non-UTF-8 byte soup without a BOM decodes mostly to U+FFFD.
    const bytes: number[] = []
    for (let i = 0; i < 200; i++) bytes.push(0xff, 0xfe ^ 0x30, 0xfa, 0x8f, 0xd1)
    const entry = await store.open(bytesFile(bytes, 'junk.dat'))
    expect(entry.kind).toBe('binary')
  })

  it('treats empty files as empty text', async () => {
    const store = createExternalFileStore()
    const entry = await store.open(textFile('', 'empty.txt'))
    expect(entry.kind).toBe('text')
    expect(entry.text).toBe('')
    expect(entry.lineCount).toBe(0)
  })

  it('classifies media kinds by extension without decoding', async () => {
    const store = createExternalFileStore()
    const png = await store.open(new File([new Uint8Array([0x89, 0x50])], 'shot.png', { type: '' }))
    const mp3 = await store.open(new File([new Uint8Array([0x01])], 'song.mp3', { type: '' }))
    const mp4 = await store.open(new File([new Uint8Array([0x01])], 'clip.mp4', { type: '' }))
    expect(png.kind).toBe('image')
    expect(mp3.kind).toBe('audio')
    expect(mp4.kind).toBe('video')
    expect(png.text).toBeNull()
    expect(png.encoding).toBe('')
  })

  it('trusts mime over a missing extension', async () => {
    const store = createExternalFileStore()
    const entry = await store.open(new File([new Uint8Array([0x01])], 'blob', { type: 'image/webp' }))
    expect(entry.kind).toBe('image')
  })

  it('truncates oversized text at the byte cap', async () => {
    const store = createExternalFileStore()
    const big = 'x'.repeat(EXTERNAL_TEXT_MAX_BYTES + 42)
    const entry = await store.open(textFile(big, 'big.txt'))
    expect(entry.kind).toBe('text')
    expect(entry.truncated).toBe(true)
    expect(entry.text?.length).toBe(EXTERNAL_TEXT_MAX_BYTES)
  })

  it('assigns unique relPaths and releases entries on close', async () => {
    const store = createExternalFileStore()
    const first = await store.open(textFile('a'))
    const second = await store.open(textFile('b'))
    expect(first.relPath).not.toBe(second.relPath)
    expect(first.relPath.startsWith(EXTERNAL_PREFIX)).toBe(true)
    expect(store.getEntry(second.relPath)).toBe(second)

    store.release('src/main.ts')
    expect(store.getEntry(second.relPath)).toBe(second)
    store.release(second.relPath)
    expect(store.getEntry(second.relPath)).toBeUndefined()
  })

  it('swallows unreadable sources as binary metadata', async () => {
    const store = createExternalFileStore()
    const fake = {
      name: 'dir',
      type: '',
      size: 0,
      lastModified: 0,
      slice() {
        throw new Error('not a readable file')
      },
      arrayBuffer() {
        return Promise.reject(new Error('not a readable file'))
      },
    } as unknown as File
    const entry = await store.open(fake)
    expect(entry.kind).toBe('binary')
    expect(entry.relPath.startsWith(EXTERNAL_PREFIX)).toBe(true)
  })
})

describe('project selection with external files', () => {
  it('opens an external tab from the entry without touching the backend', async () => {
    const selection = createProjectSelection('p1', backendThatMustNotBeHit())
    const store = createExternalFileStore()
    const entry = await store.open(textFile('hello', 'dropped.md'))
    selection.openExternalTab(entry)

    expect(selection.selectedPath()).toBe(entry.relPath)
    expect(selection.openTabs().map((t) => t.name)).toEqual(['dropped.md'])
    const meta = selection.fileMeta()
    expect(meta?.relPath).toBe(entry.relPath)
    expect(meta?.name).toBe('dropped.md')
    expect(meta?.ext).toBe('md')
    expect(meta?.isBinary).toBe(false)
    expect(selection.error()).toBeNull()
  })

  it('reactivates an existing external tab via selectFile', async () => {
    const selection = createProjectSelection('p1', backendThatMustNotBeHit())
    const store = createExternalFileStore()
    const entry = await store.open(textFile('hello', 'dropped.md'))
    selection.openExternalTab(entry)
    // Regular paths go through the (throwing) backend stat and end in the
    // error state; the external path must re-activate from its cached meta.
    await selection.selectFile('other.txt')
    await selection.selectFile(entry.relPath)
    expect(selection.selectedPath()).toBe(entry.relPath)
    expect(selection.error()).toBeNull()
    expect(selection.fileMeta()?.name).toBe('dropped.md')
  })

  it('keeps stale selectFile a no-op after the store entry is gone', async () => {
    // Production release paths run together with selection.closeTab (which
    // forgets the meta); a bare store.release leaves the tab's cached meta,
    // so selectFile re-activates from that cache instead of erroring out.
    const selection = createProjectSelection('p1', backendThatMustNotBeHit())
    const store = createExternalFileStore()
    const entry = await store.open(textFile('hello', 'dropped.md'))
    selection.openExternalTab(entry)
    store.release(entry.relPath)
    await selection.selectFile(entry.relPath)
    expect(selection.selectedPath()).toBe(entry.relPath)
    expect(selection.fileMeta()?.name).toBe('dropped.md')
  })

  it('forgets external metadata when tabs close', async () => {
    const selection = createProjectSelection('p1', backendThatMustNotBeHit())
    const store = createExternalFileStore()
    const entry = await store.open(textFile('hello', 'dropped.md'))
    selection.openExternalTab(entry)

    await selection.closeTab(entry.relPath)
    await selection.selectFile(entry.relPath)
    expect(selection.selectedPath()).toBeNull()
    expect(selection.openTabs()).toEqual([])
  })

  it('activates an adjacent external tab without touching the backend', async () => {
    // The backend throws on any call, so reaching statPreview from adjacent
    // activation would fail this test immediately.
    const selection = createProjectSelection('p1', backendThatMustNotBeHit())
    const store = createExternalFileStore()
    const first = await store.open(textFile('a', 'one.md'))
    const second = await store.open(textFile('b', 'two.md'))
    selection.openExternalTab(first)
    selection.openExternalTab(second)
    expect(selection.selectedPath()).toBe(second.relPath)

    await selection.activateAdjacentTab(-1)
    expect(selection.selectedPath()).toBe(first.relPath)
    expect(selection.fileMeta()?.name).toBe('one.md')
    expect(selection.error()).toBeNull()
  })

  it('falls back to an adjacent external tab on close without backend', async () => {
    const selection = createProjectSelection('p1', backendThatMustNotBeHit())
    const store = createExternalFileStore()
    const first = await store.open(textFile('a', 'one.md'))
    const second = await store.open(textFile('b', 'two.md'))
    selection.openExternalTab(first)
    selection.openExternalTab(second)

    await selection.closeTab(second.relPath)
    expect(selection.selectedPath()).toBe(first.relPath)
    expect(selection.fileMeta()?.name).toBe('one.md')
    expect(selection.error()).toBeNull()
  })
})

describe('canEditExternal / isVirtualPath', () => {
  it('edits only fully decoded text', async () => {
    const store = createExternalFileStore()
    const text = await store.open(textFile('hello'))
    const binary = await store.open(bytesFile([0x4d, 0x5a, 0x00], 'app.exe'))
    const image = await store.open(new File([new Uint8Array([0x89])], 'a.png'))
    const truncated = await store.open(textFile('x'.repeat(EXTERNAL_TEXT_MAX_BYTES + 1)))

    expect(canEditExternal(text)).toBe(true)
    expect(canEditExternal(binary)).toBe(false)
    expect(canEditExternal(image)).toBe(false)
    expect(canEditExternal(truncated)).toBe(false)
    expect(canEditExternal(undefined)).toBe(false)
  })

  it('reports a UTF-8 BOM as "utf-8-bom" so a save restores it', async () => {
    const store = createExternalFileStore()
    const entry = await store.open(bytesFile([0xef, 0xbb, 0xbf, 0x68, 0x69], 'bom.txt'))
    expect(entry.kind).toBe('text')
    expect(entry.encoding).toBe('utf-8-bom')
    expect(entry.text).toBe('hi')
  })

  it('treats both in-memory namespaces as virtual', () => {
    expect(isVirtualPath(`${EXTERNAL_PREFIX}1`)).toBe(true)
    expect(isVirtualPath('untitled:1')).toBe(true)
    expect(isVirtualPath('src/external:1.ts')).toBe(false)
    expect(isVirtualPath('README.md')).toBe(false)
  })
})
