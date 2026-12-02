import { describe, expect, it } from 'vitest'
import { createRoot } from 'solid-js'
import type { DirEntry, FsDelta, TextPayload, WorkspaceBackend } from '@lite-ide/protocol'
import { createEditorBufferService, type EditorBufferService } from '@lite-ide/workbench'
import { createProblemsStore, type ProblemsStore } from '../src/problems-store'

const BASE_TS = 1700000000000

interface FakeFile {
  content: string
  size?: number
}

/** Minimal backend: flat file tree over a map, listDir fakes one directory. */
function createFakeBackend(files: Record<string, FakeFile>): WorkspaceBackend {
  const readText = async (projectId: string, relPath: string): Promise<TextPayload> => {
    const file = files[relPath]
    if (!file) throw new Error(`missing ${relPath}`)
    return {
      content: file.content,
      totalBytes: file.content.length,
      loadedBytes: file.content.length,
      truncated: false,
      lineCount: file.content.split('\n').length,
      encoding: 'utf-8',
    }
  }
  return {
    readText,
    statPreview: async (projectId: string, relPath: string) => {
      const file = files[relPath]
      if (!file) throw new Error(`missing ${relPath}`)
      return {
        projectId,
        relPath,
        name: relPath,
        ext: '',
        size: file.size ?? file.content.length,
        modifiedMs: BASE_TS,
        mime: 'text/plain',
        isBinary: false,
        encoding: 'utf-8',
      }
    },
    listDir: async (): Promise<DirEntry[]> =>
      Object.entries(files).map(([relPath, file]) => ({
        name: relPath,
        relPath,
        isDir: false,
        size: file.size ?? file.content.length,
        modifiedMs: BASE_TS,
        ignored: false,
        hidden: false,
      })),
  } as unknown as WorkspaceBackend
}

const BROKEN_TS = `// TODO: tighten the braces
export function halfOpen(): string {
  const note = 'unclosed
}
`

const CLEAN_TS = `export function clean(): number {
  return [1, 2, 3].length
}
`

function flushEffects(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0))
}

function waitForRescan(): Promise<void> {
  // Rescan debounce is 400ms; wait beyond it plus async slack.
  return new Promise((resolve) => setTimeout(resolve, 650))
}

function withStore(
  files: Record<string, FakeFile>,
  run: (store: ProblemsStore, backend: WorkspaceBackend, buffers: EditorBufferService) => Promise<void>,
): Promise<void> {
  return new Promise((resolve, reject) => {
    createRoot((dispose) => {
      const backend = createFakeBackend(files)
      const buffers = createEditorBufferService('proj', backend)
      const store = createProblemsStore({ projectId: 'proj', backend, buffers })
      void run(store, backend, buffers)
        .then(() => {
          store.dispose()
          dispose()
          resolve()
        })
        .catch((err) => {
          store.dispose()
          dispose()
          reject(err)
        })
    })
  })
}

describe('createProblemsStore', () => {
  it('scans the tree, groups by file and counts severities', async () => {
    await withStore(
      {
        'src/broken.ts': { content: BROKEN_TS },
        'src/clean.ts': { content: CLEAN_TS },
        'README.md': { content: '# Docs\n\n// TODO: write more\n' },
      },
      async (store) => {
        await flushEffects()
        await waitForRescan()

        expect(store.hasScanned()).toBe(true)
        expect(store.scanning()).toBe(false)
        expect(store.entries().map((entry) => entry.relPath)).toEqual([
          'README.md',
          'src/broken.ts',
        ])
        expect(store.totalErrors()).toBe(1)
        expect(store.totalWarnings()).toBe(0)
        expect(store.totalInfos()).toBe(2)

        const broken = store.entries().find((entry) => entry.relPath === 'src/broken.ts')!
        expect(broken.items.map((item) => item.code)).toEqual(
          expect.arrayContaining(['unterminatedString', 'todoTag']),
        )
      },
    )
  }, 10_000)

  it('rescans changed paths from fs deltas and drops deleted files', async () => {
    const files: Record<string, FakeFile> = {
      'src/clean.ts': { content: CLEAN_TS },
    }
    await withStore(files, async (store) => {
      await flushEffects()
      await waitForRescan()
      expect(store.totalErrors()).toBe(0)

      // The file goes broken on "disk"; the delta triggers a targeted rescan.
      files['src/clean.ts'] = { content: 'const broken = [1,\n' }
      const delta: FsDelta = {
        projectId: 'proj',
        affectedDirs: [],
        affectedPaths: ['src/clean.ts'],
        overflow: false,
      }
      store.handleFsDelta(delta)
      await waitForRescan()
      expect(store.totalErrors()).toBe(1)

      // Deleted file: readText throws, its problems are dropped.
      delete files['src/clean.ts']
      store.handleFsDelta(delta)
      await waitForRescan()
      expect(store.totalErrors()).toBe(0)
      expect(store.entries()).toEqual([])
    })
  }, 10_000)

  it('follows open buffers live after content updates', async () => {
    const files: Record<string, FakeFile> = {
      'src/clean.ts': { content: CLEAN_TS },
    }
    await withStore(files, async (store, _backend, buffers) => {
      await flushEffects()
      await waitForRescan()
      expect(store.totalErrors()).toBe(0)

      await buffers.ensureLoaded('src/clean.ts')
      await flushEffects()
      await waitForRescan()

      // Keystroke introduces a stray bracket; buffer tracking rescans it.
      buffers.updateContent('src/clean.ts', 'const broken = [1,\n', 1)
      await flushEffects()
      await waitForRescan()
      expect(store.totalErrors()).toBe(1)
    })
  }, 10_000)

  it('overflow deltas fall back to a full refresh', async () => {
    const files: Record<string, FakeFile> = {
      'src/broken.ts': { content: BROKEN_TS },
    }
    await withStore(files, async (store) => {
      await flushEffects()
      await waitForRescan()
      expect(store.totalErrors()).toBe(1)

      files['src/another.ts'] = { content: 'const x = )\n' }
      store.handleFsDelta({
        projectId: 'proj',
        affectedDirs: [],
        affectedPaths: [],
        overflow: true,
      })
      await waitForRescan()
      expect(store.totalErrors()).toBe(2)
    })
  }, 10_000)
})
