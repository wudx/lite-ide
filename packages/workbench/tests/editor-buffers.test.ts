import { createAppKernel, type KernelProjectHost, type ProjectScope } from '@lite-ide/kernel'
import type { DirEntry, FileMeta, FsDelta, TextPayload, WorkspaceBackend, WriteTextResult } from '@lite-ide/protocol'
import { createRoot } from 'solid-js'
import { describe, expect, it } from 'vitest'
import {
  parseSaveTarget,
  requestCloseAllTabs,
  requestCloseOtherTabs,
  requestCloseProject,
  requestCloseTab,
  requestCloseWindow,
  requestSaveFile,
  saveUntitledAs,
} from '../src/close-guards'
import { ConfirmDialogKey, createConfirmDialogService } from '../src/dialogs'
import {
  createEditorBufferService,
  DEFAULT_BUFFER_MAX_BYTES,
  EditorBufferKey,
} from '../src/editor-buffers'
import { canEditExternal, createExternalFileStore, ExternalFilesKey } from '../src/external-files'
import { createProjectSelection, createWorkbenchKernel, ProjectSelectionKey } from '../src/services'

interface TestFileRecord {
  content: string
  modifiedMs: number
  encoding?: string
  truncated?: boolean
}

/** Mirrors the workbench drop handler: seed editable text, then open the tab. */
async function dropText(scope: ProjectScope, content: string, name: string, originPath?: string | null) {
  const entry = await scope
    .get(ExternalFilesKey)
    .open(new File([content], name, { type: 'text/plain' }), { originPath })
  if (canEditExternal(entry)) scope.get(EditorBufferKey).seedExternal(entry)
  scope.get(ProjectSelectionKey).openExternalTab(entry)
  return entry
}

function createControllableBackend(initialFiles: Record<string, TestFileRecord>) {
  const files = new Map<string, TestFileRecord>(
    Object.entries(initialFiles).map(([k, v]) => [k, { ...v }]),
  )
  const dirs = new Set<string>()
  let fsListener: ((delta: FsDelta) => void) | null = null
  let clock = 1000

  function dirExists(dirPath: string): boolean {
    if (dirPath === '') return true
    if (dirs.has(dirPath)) return true
    // Mirrors the mock backend: any file under the prefix implies the folder.
    for (const filePath of files.keys()) {
      if (filePath.startsWith(`${dirPath}/`)) return true
    }
    return false
  }

  function makeMeta(projectId: string, relPath: string, rec: TestFileRecord): FileMeta {
    const name = relPath.split('/').pop() ?? relPath
    const dot = name.lastIndexOf('.')
    const ext = dot > 0 ? name.slice(dot + 1).toLowerCase() : ''
    return {
      projectId,
      relPath,
      name,
      ext,
      size: new TextEncoder().encode(rec.content).length,
      modifiedMs: rec.modifiedMs,
      mime: ext === 'md' ? 'text/markdown' : 'text/typescript',
      isBinary: false,
      encoding: rec.encoding ?? 'utf-8',
    }
  }

  const backend: WorkspaceBackend = {
    kind: 'mock',
    async openProject(path, onFsEvent) {
      fsListener = onFsEvent
      return { id: 'p1', name: 'test-proj', rootPath: path }
    },
    async closeProject() {
      fsListener = null
    },
    async listDir(): Promise<DirEntry[]> {
      return []
    },
    async statPreview(projectId, relPath) {
      const rec = files.get(relPath)
      if (!rec) throw new Error(`File not found: ${relPath}`)
      return makeMeta(projectId, relPath, rec)
    },
    async readText(_projectId, relPath, maxBytes = 2 * 1024 * 1024): Promise<TextPayload> {
      const rec = files.get(relPath)
      if (!rec) throw new Error(`File not found: ${relPath}`)
      const bytes = new TextEncoder().encode(rec.content)
      const truncated = Boolean(rec.truncated && bytes.length > maxBytes) || rec.truncated === true
      return {
        content: rec.content,
        totalBytes: bytes.length,
        loadedBytes: Math.min(bytes.length, maxBytes),
        truncated,
        lineCount: rec.content ? rec.content.split('\n').length : 0,
        encoding: rec.encoding ?? 'utf-8',
      }
    },
    async writeText(projectId, relPath, content, encoding = 'utf-8'): Promise<WriteTextResult> {
      const rec = files.get(relPath)
      if (!rec) throw new Error(`File not found: ${relPath}`)
      clock += 10
      rec.content = content
      rec.modifiedMs = clock
      rec.encoding = encoding
      rec.truncated = false
      fsListener?.({
        projectId,
        affectedDirs: [''],
        affectedPaths: [relPath],
        overflow: false,
      })
      return {
        meta: makeMeta(projectId, relPath, rec),
        lineCount: content ? content.split('\n').length : 0,
        writtenBytes: new TextEncoder().encode(content).length,
      }
    },
    async createFile(projectId, relPath): Promise<FileMeta> {
      const parent = relPath.includes('/') ? relPath.slice(0, relPath.lastIndexOf('/')) : ''
      if (!dirExists(parent)) {
        throw new Error(`Parent directory does not exist: ${parent}`)
      }
      if (files.has(relPath)) {
        throw new Error(`Path already exists: ${relPath}`)
      }
      clock += 10
      const rec: TestFileRecord = { content: '', modifiedMs: clock }
      files.set(relPath, rec)
      return makeMeta(projectId, relPath, rec)
    },
    async createDir(_projectId, relPath): Promise<DirEntry> {
      const parent = relPath.includes('/') ? relPath.slice(0, relPath.lastIndexOf('/')) : ''
      if (!dirExists(parent)) {
        throw new Error(`Parent directory does not exist: ${parent}`)
      }
      if (dirs.has(relPath) || files.has(relPath)) {
        throw new Error(`Path already exists: ${relPath}`)
      }
      dirs.add(relPath)
      return {
        name: relPath.split('/').pop() ?? relPath,
        relPath,
        isDir: true,
        size: 0,
        modifiedMs: clock,
        ignored: false,
        hidden: false,
      }
    },
    async renamePath(_projectId, oldRelPath, newRelPath): Promise<DirEntry> {
      const rec = files.get(oldRelPath)
      if (!rec) throw new Error('missing')
      files.delete(oldRelPath)
      files.set(newRelPath, rec)
      return {
        name: newRelPath.split('/').pop() ?? newRelPath,
        relPath: newRelPath,
        isDir: false,
        size: rec.content.length,
        modifiedMs: rec.modifiedMs,
        ignored: false,
        hidden: false,
      }
    },
    async deletePath(_projectId, relPath): Promise<void> {
      files.delete(relPath)
    },
    async pickFolder() {
      return null
    },
  }

  return {
    backend,
    files,
    dirs,
    externalModify(relPath: string, content: string) {
      clock += 100
      const rec = files.get(relPath)
      if (rec) {
        rec.content = content
        rec.modifiedMs = clock
      }
    },
    externalDelete(relPath: string) {
      files.delete(relPath)
    },
    emitDelta(affectedPaths: string[]): FsDelta {
      return {
        projectId: 'p1',
        affectedDirs: [''],
        affectedPaths,
        overflow: false,
      }
    },
  }
}

describe('EditorBufferService', () => {
  it('tracks dirty state accurately, clears on revert to savedContent, and saves cleanly', async () => {
    const env = createControllableBackend({
      'src/a.ts': { content: 'const a = 1', modifiedMs: 100 },
    })

    const { buffers, dispose } = createRoot((d) => ({
      buffers: createEditorBufferService('p1', env.backend),
      dispose: d,
    }))

    try {
      const loaded = await buffers.ensureLoaded('src/a.ts')
      expect(loaded.content).toBe('const a = 1')
      expect(loaded.dirty).toBe(false)

      buffers.updateContent('src/a.ts', 'const a = 2', 1)
      expect(buffers.isDirty('src/a.ts')).toBe(true)
      expect(buffers.dirtyCount()).toBe(1)

      // Simulates undo back to original disk content.
      buffers.updateContent('src/a.ts', 'const a = 1', 1)
      expect(buffers.isDirty('src/a.ts')).toBe(false)
      expect(buffers.hasDirtyFiles()).toBe(false)

      buffers.updateContent('src/a.ts', 'const a = 3\nconsole.log(a)', 2)
      expect(buffers.isDirty('src/a.ts')).toBe(true)

      const saved = await buffers.saveBuffer('src/a.ts')
      expect(saved).toBe(true)
      expect(buffers.isDirty('src/a.ts')).toBe(false)
      expect(env.files.get('src/a.ts')?.content).toBe('const a = 3\nconsole.log(a)')

      // Self-triggered FsDelta must not bump diskRevision or trigger conflict.
      const prevRev = buffers.getBuffer('src/a.ts')!.diskRevision
      await buffers.handleFsDelta(env.emitDelta(['src/a.ts']))
      expect(buffers.getBuffer('src/a.ts')!.diskRevision).toBe(prevRev)
      expect(buffers.getBuffer('src/a.ts')!.conflict).toBe('none')
    } finally {
      dispose()
    }
  })

  it('handles external clean reload, dirty modification conflict, and deletion conflict', async () => {
    const env = createControllableBackend({
      'src/clean.ts': { content: 'v1', modifiedMs: 100 },
      'src/dirty.ts': { content: 'local-base', modifiedMs: 100 },
    })

    const { buffers, dispose } = createRoot((d) => ({
      buffers: createEditorBufferService('p1', env.backend),
      dispose: d,
    }))

    try {
      await buffers.ensureLoaded('src/clean.ts')
      await buffers.ensureLoaded('src/dirty.ts')

      // Clean file externally modified -> silent reload and bump diskRevision.
      env.externalModify('src/clean.ts', 'v2-from-disk')
      await buffers.handleFsDelta(env.emitDelta(['src/clean.ts']))
      expect(buffers.getBuffer('src/clean.ts')?.content).toBe('v2-from-disk')
      expect(buffers.getBuffer('src/clean.ts')?.diskRevision).toBe(1)
      expect(buffers.getBuffer('src/clean.ts')?.dirty).toBe(false)

      // Dirty file externally modified -> mark conflict without clobbering edits.
      buffers.updateContent('src/dirty.ts', 'unsaved-edit', 1)
      env.externalModify('src/dirty.ts', 'external-edit')
      await buffers.handleFsDelta(env.emitDelta(['src/dirty.ts']))
      expect(buffers.getBuffer('src/dirty.ts')?.content).toBe('unsaved-edit')
      expect(buffers.getBuffer('src/dirty.ts')?.conflict).toBe('modified')

      // Overwrite disk resolves conflict with local content.
      expect(await buffers.overwriteConflict('src/dirty.ts')).toBe(true)
      expect(buffers.getBuffer('src/dirty.ts')?.conflict).toBe('none')
      expect(env.files.get('src/dirty.ts')?.content).toBe('unsaved-edit')

      // External delete -> mark deleted conflict, recreate & save restores file.
      buffers.updateContent('src/dirty.ts', 'recreated-content', 1)
      env.externalDelete('src/dirty.ts')
      await buffers.handleFsDelta(env.emitDelta(['src/dirty.ts']))
      expect(buffers.getBuffer('src/dirty.ts')?.conflict).toBe('deleted')

      expect(await buffers.overwriteConflict('src/dirty.ts')).toBe(true)
      expect(env.files.get('src/dirty.ts')?.content).toBe('recreated-content')
      expect(buffers.getBuffer('src/dirty.ts')?.conflict).toBe('none')
    } finally {
      dispose()
    }
  })

  it('protects truncated and unsupported-encoding files as read-only and supports rename/remove', async () => {
    const env = createControllableBackend({
      'big.txt': { content: 'partial', modifiedMs: 100, truncated: true },
      'u32.txt': { content: 'utf32', modifiedMs: 100, encoding: 'utf-32' },
      'dir/mod.ts': { content: 'export const x = 1', modifiedMs: 100 },
    })

    const { buffers, dispose } = createRoot((d) => ({
      buffers: createEditorBufferService('p1', env.backend),
      dispose: d,
    }))

    try {
      const big = await buffers.ensureLoaded('big.txt')
      expect(big.readOnly).toBe(true)
      expect(await buffers.saveBuffer('big.txt')).toBe(false)

      const u32 = await buffers.ensureLoaded('u32.txt')
      expect(u32.readOnly).toBe(true)
      expect(await buffers.saveBuffer('u32.txt')).toBe(false)

      await buffers.ensureLoaded('dir/mod.ts')
      buffers.updateContent('dir/mod.ts', 'export const x = 2', 1)
      buffers.renamePaths('dir', 'lib', true)
      expect(buffers.hasBuffer('dir/mod.ts')).toBe(false)
      expect(buffers.getBuffer('lib/mod.ts')?.content).toBe('export const x = 2')

      buffers.removePaths('lib', true)
      expect(buffers.hasBuffer('lib/mod.ts')).toBe(false)
    } finally {
      dispose()
    }
  })

  it('supports untitled buffers: unique names, sticky dirty, no direct save, rename-to-file', async () => {
    const env = createControllableBackend({})

    const { buffers, dispose } = createRoot((d) => ({
      buffers: createEditorBufferService('p1', env.backend),
      dispose: d,
    }))

    try {
      const untitled1 = buffers.createUntitled()
      expect(untitled1.relPath).toBe('untitled:1')
      expect(untitled1.untitled).toBe(true)
      expect(untitled1.dirty).toBe(true)
      expect(untitled1.content).toBe('')
      expect(untitled1.readOnly).toBe(false)

      // Names increment without reusing numbers still open in buffers.
      const untitled2 = buffers.createUntitled()
      expect(untitled2.relPath).toBe('untitled:2')

      // Emptying an untitled buffer keeps it dirty until saved to a real file.
      buffers.updateContent('untitled:1', 'draft text', 1)
      expect(buffers.isDirty('untitled:1')).toBe(true)
      buffers.updateContent('untitled:1', '', 0)
      expect(buffers.isDirty('untitled:1')).toBe(true)

      // Untitled buffers must never be written to their virtual path.
      expect(await buffers.saveBuffer('untitled:1')).toBe(false)
      expect(await buffers.saveAllDirty()).toBe(true)
      expect(env.files.size).toBe(0)

      // Overflow deltas scan all buffers; untitled paths must be excluded so
      // they are never stat'ed on the backend (which would throw).
      await buffers.handleFsDelta({
        projectId: 'p1',
        affectedDirs: [],
        affectedPaths: [],
        overflow: true,
      })
      expect(buffers.getBuffer('untitled:1')?.conflict).toBe('none')

      // Saving under a real name converts the buffer to a regular file-backed one.
      await env.backend.createFile('p1', 'notes.md')
      buffers.updateContent('untitled:1', '# Draft', 1)
      buffers.renamePaths('untitled:1', 'notes.md', false)
      expect(buffers.getBuffer('notes.md')?.untitled).toBe(false)
      expect(buffers.getBuffer('notes.md')?.content).toBe('# Draft')

      const saved = await buffers.saveBuffer('notes.md')
      expect(saved).toBe(true)
      expect(buffers.isDirty('notes.md')).toBe(false)
      expect(env.files.get('notes.md')?.content).toBe('# Draft')
      expect(buffers.hasBuffer('untitled:1')).toBe(false)

      // untitled:2 remains untouched and still dirty.
      expect(buffers.isDirty('untitled:2')).toBe(true)
    } finally {
      dispose()
    }
  })

  it('seeds dropped text as a clean editable buffer that never reaches the backend', async () => {
    const env = createControllableBackend({ 'README.md': { content: '# Hi', modifiedMs: 100 } })
    let backendReads = 0
    let backendStats = 0
    let backendCreates = 0
    const backend: WorkspaceBackend = {
      ...env.backend,
      async readText(...args) {
        backendReads += 1
        return env.backend.readText(...args)
      },
      async statPreview(...args) {
        backendStats += 1
        return env.backend.statPreview(...args)
      },
      async createFile(...args) {
        backendCreates += 1
        return env.backend.createFile(...args)
      },
      async writeText(projectId, relPath, content, encoding) {
        // Guards under test refuse virtual paths before reaching the backend;
        // this can only fire on a regression.
        if (relPath.startsWith('external:')) throw new Error('virtual path was written')
        return env.backend.writeText(projectId, relPath, content, encoding)
      },
    }

    const { buffers, dispose } = createRoot((d) => ({
      buffers: createEditorBufferService('p1', backend),
      dispose: d,
    }))

    try {
      const store = createExternalFileStore()
      const seeded = buffers.seedExternal(await store.open(new File(['dropped body'], 'notes.md')))
      expect(seeded.relPath).toBe('external:1')
      expect(seeded.content).toBe('dropped body')
      expect(seeded.dirty).toBe(false)
      expect(seeded.untitled).toBe(false)
      expect(seeded.readOnly).toBe(false)

      // Dirty only while the text differs from the dropped snapshot.
      buffers.updateContent('external:1', 'dropped body!', 1)
      expect(buffers.isDirty('external:1')).toBe(true)
      buffers.updateContent('external:1', 'dropped body', 1)
      expect(buffers.isDirty('external:1')).toBe(false)

      // No write path touches the backend for a virtual path; replace-all
      // with save falls back to an in-memory edit that stays dirty.
      buffers.updateContent('external:1', 'changed', 1)
      expect(await buffers.saveBuffer('external:1')).toBe(false)
      expect(await buffers.applyContent('external:1', 'replaced', 1, { save: true })).toBe(true)
      expect(buffers.getBuffer('external:1')?.content).toBe('replaced')
      expect(await buffers.saveAllDirty()).toBe(true)
      expect(env.files.get('README.md')?.content).toBe('# Hi')

      // Reads are refused at the single backend funnel; deltas (overflow and
      // targeted) and conflict overwrite skip the buffer instead of touching
      // the backend with its virtual path.
      await expect(
        buffers.ensureLoaded('external:1', DEFAULT_BUFFER_MAX_BYTES * 2),
      ).rejects.toThrow('no disk backing')
      await expect(buffers.reloadBuffer('external:1')).rejects.toThrow('no disk backing')
      await buffers.handleFsDelta({ projectId: 'p1', affectedDirs: [], affectedPaths: [], overflow: true })
      await buffers.handleFsDelta({ projectId: 'p1', affectedDirs: [''], affectedPaths: ['external:1'], overflow: false })
      expect(await buffers.overwriteConflict('external:1')).toBe(false)
      expect(buffers.getBuffer('external:1')?.conflict).toBe('none')
      expect(buffers.getBuffer('external:1')?.content).toBe('replaced')
      expect(backendReads).toBe(0)
      expect(backendStats).toBe(0)
      expect(backendCreates).toBe(0)

      // Only fully decoded text can be seeded.
      const binary = await store.open(new File([new Uint8Array([0, 1])], 'a.bin'))
      expect(binary.kind).toBe('binary')
      expect(() => buffers.seedExternal(binary)).toThrow('not editable text')

      // Saving under a project path turns it into a regular file-backed buffer.
      await env.backend.createFile('p1', 'notes.md')
      buffers.renamePaths('external:1', 'notes.md', false)
      expect(await buffers.saveBuffer('notes.md')).toBe(true)
      expect(env.files.get('notes.md')?.content).toBe('replaced')
      expect(buffers.hasBuffer('external:1')).toBe(false)
    } finally {
      dispose()
    }
  })

  it('direct-saves external buffers with a captured origin path back to their file', async () => {
    const env = createControllableBackend({})
    const externalWrites: Array<{ absPath: string; content: string; encoding: string }> = []
    const backend: WorkspaceBackend = {
      ...env.backend,
      async writeExternalFile(absPath, content, encoding = 'utf-8') {
        externalWrites.push({ absPath, content, encoding })
        const bytes = new TextEncoder().encode(content).length
        return {
          size: bytes,
          modifiedMs: 5000,
          encoding,
          lineCount: content ? content.split('\n').length : 0,
          writtenBytes: bytes,
        }
      },
    }

    const { buffers, dispose } = createRoot((d) => ({
      buffers: createEditorBufferService('p1', backend),
      dispose: d,
    }))

    try {
      const store = createExternalFileStore()
      // Anonymous drops keep the save-as semantics (originPath null).
      const anonymousEntry = await store.open(new File(['plain'], 'a.txt'))
      expect(anonymousEntry.originPath).toBeNull()
      buffers.seedExternal(anonymousEntry)

      const seeded = buffers.seedExternal(
        await store.open(new File(['body'], 'notes.txt'), {
          originPath: 'C:/Users/me/Desktop/notes.txt',
        }),
      )
      expect(seeded.originPath).toBe('C:/Users/me/Desktop/notes.txt')

      buffers.updateContent('external:2', 'body v2', 1)
      expect(buffers.isDirty('external:2')).toBe(true)
      expect(env.files.size).toBe(0)

      expect(await buffers.saveExternalBuffer('external:2')).toBe(true)
      expect(externalWrites).toEqual([
        { absPath: 'C:/Users/me/Desktop/notes.txt', content: 'body v2', encoding: 'utf-8' },
      ])
      expect(buffers.isDirty('external:2')).toBe(false)
      expect(buffers.getBuffer('external:2')?.savedContent).toBe('body v2')
      expect(buffers.getBuffer('external:2')?.diskModifiedMs).toBe(5000)
      expect(buffers.getBuffer('external:2')?.saveError).toBeNull()
      // 仍停留在 external: 命名空间，项目后端全程未被触碰。
      expect(buffers.hasBuffer('external:2')).toBe(true)
      expect(env.files.size).toBe(0)

      // 保存全部把带 originPath 的外部缓冲纳入；匿名外部缓冲依旧跳过。
      buffers.updateContent('external:2', 'body v3', 1)
      buffers.updateContent('external:1', 'anonymous edit', 1)
      expect(await buffers.saveExternalBuffer('external:1')).toBe(false)
      expect(await buffers.saveAllDirty()).toBe(true)
      expect(externalWrites.map((w) => w.content)).toEqual(['body v2', 'body v3'])
      expect(buffers.isDirty('external:1')).toBe(true)

      // 写回失败：saveError 落在缓冲上并保持脏状态，供上层转另存为。
      const failingBackend: WorkspaceBackend = {
        ...env.backend,
        async writeExternalFile() {
          throw new Error('disk full')
        },
      }
      const failing = createRoot((d) => ({
        buffers: createEditorBufferService('p1', failingBackend),
        dispose: d,
      }))
      try {
        const store2 = createExternalFileStore()
        const seeded2 = failing.buffers.seedExternal(
          await store2.open(new File(['x'], 'b.txt'), { originPath: 'D:/b.txt' }),
        )
        failing.buffers.updateContent(seeded2.relPath, 'y', 1)
        expect(await failing.buffers.saveExternalBuffer(seeded2.relPath)).toBe(false)
        expect(failing.buffers.getBuffer(seeded2.relPath)?.saveError).toBe('disk full')
        expect(failing.buffers.isDirty(seeded2.relPath)).toBe(true)
      } finally {
        failing.dispose()
      }

      // 后端没有写回能力：直接保存返回 false，saveAllDirty 如实报告失败。
      const noCap = createRoot((d) => ({
        buffers: createEditorBufferService('p1', { ...env.backend, writeExternalFile: undefined }),
        dispose: d,
      }))
      try {
        const store3 = createExternalFileStore()
        const seeded3 = noCap.buffers.seedExternal(
          await store3.open(new File(['x'], 'c.txt'), { originPath: 'E:/c.txt' }),
        )
        noCap.buffers.updateContent(seeded3.relPath, 'y', 1)
        expect(await noCap.buffers.saveExternalBuffer(seeded3.relPath)).toBe(false)
        expect(await noCap.buffers.saveAllDirty()).toBe(false)
        expect(noCap.buffers.isDirty(seeded3.relPath)).toBe(true)
      } finally {
        noCap.dispose()
      }
    } finally {
      dispose()
    }
  })
})

describe('ProjectSelectionService tabs & close-guards', () => {
  it('manages multiple tabs, remembers previewer mode per tab, and updates on rename/remove', async () => {
    const env = createControllableBackend({
      'README.md': { content: '# Hi', modifiedMs: 100 },
      'src/a.ts': { content: 'a', modifiedMs: 100 },
      'src/b.ts': { content: 'b', modifiedMs: 100 },
    })

    const { selection, dispose } = createRoot((d) => ({
      selection: createProjectSelection('p1', env.backend),
      dispose: d,
    }))

    try {
      await selection.selectFile('README.md')
      selection.setPreferredPreviewerId('preview-code')
      await selection.selectFile('src/a.ts')
      await selection.selectFile('src/b.ts')

      expect(selection.openTabs().map((t) => t.relPath)).toEqual([
        'README.md',
        'src/a.ts',
        'src/b.ts',
      ])

      // Switching back to README.md remembers 'preview-code'.
      await selection.selectFile('README.md')
      expect(selection.preferredPreviewerId()).toBe('preview-code')

      // Rename src -> lib migrates tabs and keeps selection intact.
      await selection.selectFile('src/a.ts')
      await selection.renamePaths('src', 'lib', true)
      expect(selection.openTabs().map((t) => t.relPath)).toEqual([
        'README.md',
        'lib/a.ts',
        'lib/b.ts',
      ])
      expect(selection.selectedPath()).toBe('lib/a.ts')

      // Closing active tab selects adjacent right tab.
      await selection.closeTab('lib/a.ts')
      expect(selection.selectedPath()).toBe('lib/b.ts')

      await selection.removePaths('lib/b.ts', false)
      expect(selection.selectedPath()).toBe('README.md')
    } finally {
      dispose()
    }
  })

  it('guards closing dirty tabs and dirty projects via ConfirmDialogService', async () => {
    const env = createControllableBackend({
      'a.ts': { content: 'a0', modifiedMs: 100 },
      'b.ts': { content: 'b0', modifiedMs: 100 },
    })
    const kernel = createWorkbenchKernel(env.backend)
    const dialogs = kernel.get(ConfirmDialogKey)
    const scope = await kernel.openProject('/test-proj')
    const selection = scope.get(ProjectSelectionKey)
    const buffers = scope.get(EditorBufferKey)

    await selection.selectFile('a.ts')
    await buffers.ensureLoaded('a.ts')
    buffers.updateContent('a.ts', 'a1', 1)

    await selection.selectFile('b.ts')
    await buffers.ensureLoaded('b.ts')
    buffers.updateContent('b.ts', 'b1', 1)

    // Cancel closing a dirty tab keeps it open.
    const cancelPromise = requestCloseTab(kernel, scope, 'a.ts')
    expect(dialogs.current()?.request.title).toBe('Unsaved Changes')
    dialogs.dismiss('cancel')
    expect(await cancelPromise).toBe(false)
    expect(selection.openTabs().some((t) => t.relPath === 'a.ts')).toBe(true)

    // Save & close writes to disk and closes tab.
    const savePromise = requestCloseTab(kernel, scope, 'a.ts')
    dialogs.dismiss('save')
    expect(await savePromise).toBe(true)
    expect(env.files.get('a.ts')?.content).toBe('a1')
    expect(selection.openTabs().map((t) => t.relPath)).toEqual(['b.ts'])

    // Window close guard prompts for remaining dirty 'b.ts'.
    const winPromise = requestCloseWindow(kernel)
    expect(dialogs.current()?.request.details).toEqual(['test-proj/b.ts'])
    dialogs.dismiss('discard')
    expect(await winPromise).toBe(true)

    // Close project with remaining dirty 'b.ts' via discard.
    const projPromise = requestCloseProject(kernel, scope)
    dialogs.dismiss('discard')
    expect(await projPromise).toBe(true)
    expect(kernel.projects().length).toBe(0)

    // Reopen and verify closeOtherTabs / closeAllTabs clean path.
    const scope2 = await kernel.openProject('/test-proj-2')
    const sel2 = scope2.get(ProjectSelectionKey)
    await sel2.selectFile('a.ts')
    await sel2.selectFile('b.ts')
    expect(await requestCloseOtherTabs(kernel, scope2, 'b.ts')).toBe(true)
    expect(sel2.openTabs().map((t) => t.relPath)).toEqual(['b.ts'])
    expect(await requestCloseAllTabs(kernel, scope2)).toBe(true)
    expect(sel2.openTabs().length).toBe(0)

    kernel.dispose()
  })

  it('routes untitled saves through the save-as popover and keeps close flows honest', async () => {
    const env = createControllableBackend({})
    const kernel = createWorkbenchKernel(env.backend)
    const dialogs = kernel.get(ConfirmDialogKey)
    const scope = await kernel.openProject('/test-untitled')
    const selection = scope.get(ProjectSelectionKey)
    const buffers = scope.get(EditorBufferKey)

    // "+" flow: untitled buffer opens a synthesized tab without touching disk.
    const untitled = buffers.createUntitled()
    selection.openUntitledTab(untitled.relPath, 'Untitled-1')
    expect(selection.selectedPath()).toBe('untitled:1')
    expect(selection.fileMeta()?.name).toBe('Untitled-1')
    expect(selection.error()).toBeNull()

    // Editing keeps it dirty; Ctrl+S opens the save-as popover, not a disk write.
    buffers.updateContent('untitled:1', 'hello world', 1)
    expect(await requestSaveFile(kernel, scope, 'untitled:1')).toBeNull()
    expect(selection.pendingSaveAs()).toBe('untitled:1')
    expect(env.files.size).toBe(0)
    selection.cancelSaveAs()

    // Closing a dirty untitled tab with "Save" opens save-as and aborts the close.
    const closePromise = requestCloseTab(kernel, scope, 'untitled:1')
    expect(dialogs.current()?.request.title).toBe('Unsaved Changes')
    dialogs.dismiss('save')
    expect(await closePromise).toBe(false)
    expect(selection.pendingSaveAs()).toBe('untitled:1')
    expect(selection.openTabs().map((t) => t.relPath)).toEqual(['untitled:1'])
    selection.cancelSaveAs()

    // "Don't Save" discards the untitled buffer and closes the tab.
    const discardPromise = requestCloseTab(kernel, scope, 'untitled:1')
    dialogs.dismiss('discard')
    expect(await discardPromise).toBe(true)
    expect(selection.openTabs().length).toBe(0)
    expect(buffers.hasBuffer('untitled:1')).toBe(false)

    // Selecting an untitled path re-activates its tab without a stat error.
    buffers.createUntitled()
    await selection.selectFile('untitled:2')
    expect(selection.selectedPath()).toBe('untitled:2')
    expect(selection.error()).toBeNull()
    expect(selection.fileMeta()?.mime).toBe('text/plain')

    kernel.dispose()
  })

  it('routes dropped files with an origin path through direct save and close flows', async () => {
    const env = createControllableBackend({})
    const externalWrites: string[] = []
    let failWrite = false
    const backend: WorkspaceBackend = {
      ...env.backend,
      async registerExternalPath() {},
      async writeExternalFile(absPath, content) {
        if (failWrite) throw new Error('origin file vanished')
        externalWrites.push(`${absPath}=${content}`)
        return {
          size: new TextEncoder().encode(content).length,
          modifiedMs: 900,
          encoding: 'utf-8',
          lineCount: 1,
          writtenBytes: new TextEncoder().encode(content).length,
        }
      },
    }
    const kernel = createWorkbenchKernel(backend)
    const dialogs = kernel.get(ConfirmDialogKey)
    const scope = await kernel.openProject('/test-external-direct')
    const selection = scope.get(ProjectSelectionKey)
    const buffers = scope.get(EditorBufferKey)

    await dropText(scope, 'dropped body', 'notes.txt', 'C:/Users/me/Desktop/notes.txt')
    buffers.updateContent('external:1', 'dropped body v2', 1)

    // Ctrl+S 直接写回原文件：不弹另存为，也不写项目文件。
    expect(await requestSaveFile(kernel, scope, 'external:1')).toBe('external:1')
    expect(externalWrites).toEqual(['C:/Users/me/Desktop/notes.txt=dropped body v2'])
    expect(selection.pendingSaveAs()).toBeNull()
    expect(env.files.size).toBe(0)

    // 写回失败：Ctrl+S 落到另存为弹层并带上错误信息。
    buffers.updateContent('external:1', 'dropped body v3', 1)
    failWrite = true
    expect(await requestSaveFile(kernel, scope, 'external:1')).toBeNull()
    expect(selection.pendingSaveAs()).toBe('external:1')
    expect(selection.pendingSaveAsError()).toBe('origin file vanished')
    selection.cancelSaveAs()
    failWrite = false

    // 关闭脏外部页签选"保存"：直接写回后页签关闭，全程无另存为弹层。
    const closePromise = requestCloseTab(kernel, scope, 'external:1')
    expect(dialogs.current()?.request.title).toBe('Unsaved Changes')
    dialogs.dismiss('save')
    expect(await closePromise).toBe(true)
    expect(externalWrites).toEqual([
      'C:/Users/me/Desktop/notes.txt=dropped body v2',
      'C:/Users/me/Desktop/notes.txt=dropped body v3',
    ])
    expect(selection.openTabs().length).toBe(0)
    expect(buffers.hasBuffer('external:1')).toBe(false)
    expect(scope.get(ExternalFilesKey).getEntry('external:1')).toBeUndefined()

    // 关项目：写回失败时中止关闭并转另存为弹层；成功时直接写回并关掉项目。
    await dropText(scope, 'project-close body', 'close.txt', 'C:/Users/me/Desktop/close.txt')
    buffers.updateContent('external:2', 'project-close v2', 1)
    failWrite = true
    const projFail = requestCloseProject(kernel, scope)
    expect(dialogs.current()).toBeTruthy()
    dialogs.dismiss('save')
    expect(await projFail).toBe(false)
    expect(selection.pendingSaveAs()).toBe('external:2')
    expect(selection.pendingSaveAsError()).toBe('origin file vanished')
    selection.cancelSaveAs()

    failWrite = false
    const projOk = requestCloseProject(kernel, scope)
    expect(dialogs.current()).toBeTruthy()
    dialogs.dismiss('save')
    expect(await projOk).toBe(true)
    expect(externalWrites).toContain('C:/Users/me/Desktop/close.txt=project-close v2')
    expect(kernel.projects().length).toBe(0)

    kernel.dispose()
  })

  it('saves untitled buffers into user-chosen folders, creating missing parents', async () => {
    const env = createControllableBackend({
      'src/exists.md': { content: 'taken', modifiedMs: 100 },
    })
    const kernel = createWorkbenchKernel(env.backend)
    const scope = await kernel.openProject('/test-save-as')
    const selection = scope.get(ProjectSelectionKey)
    const buffers = scope.get(EditorBufferKey)

    const untitled = buffers.createUntitled()
    selection.openUntitledTab(untitled.relPath, 'Untitled-1')
    buffers.updateContent('untitled:1', '# nested draft', 1)

    // Invalid targets are rejected before touching the backend.
    expect(parseSaveTarget('  ')).toBe('Name cannot be empty.')
    expect(parseSaveTarget('/abs/path.md')).toBe('Use a path relative to the project root.')
    expect(parseSaveTarget('a/../b.md')).toBe('Path cannot contain empty, "." or ".." segments.')
    expect(parseSaveTarget('a/b<c.md')).toContain('invalid characters')

    // Nested save creates missing parents and writes buffered content.
    const result = await saveUntitledAs(kernel, scope, 'untitled:1', 'deep\\nested\\notes.md')
    expect(result).toEqual({ ok: true, error: null })
    expect(env.dirs.has('deep')).toBe(true)
    expect(env.dirs.has('deep/nested')).toBe(true)
    expect(env.files.get('deep/nested/notes.md')?.content).toBe('# nested draft')
    expect(buffers.hasBuffer('untitled:1')).toBe(false)
    expect(buffers.getBuffer('deep/nested/notes.md')?.untitled).toBe(false)
    expect(buffers.isDirty('deep/nested/notes.md')).toBe(false)
    expect(selection.selectedPath()).toBe('deep/nested/notes.md')
    expect(selection.openTabs().map((t) => t.relPath)).toEqual(['deep/nested/notes.md'])
    expect(selection.pendingSaveAs()).toBeNull()

    // Saving onto an existing file fails and rolls the buffer back to untitled.
    // createUntitled reuses the freed "untitled:1" slot, so use the returned path.
    const second = buffers.createUntitled()
    selection.openUntitledTab(second.relPath, 'Untitled-1')
    buffers.updateContent(second.relPath, 'keep me', 1)

    const conflict = await saveUntitledAs(kernel, scope, second.relPath, 'src/exists.md')
    expect(conflict.ok).toBe(false)
    expect(conflict.error).toContain('already exists')
    expect(buffers.getBuffer(second.relPath)?.content).toBe('keep me')
    expect(buffers.getBuffer(second.relPath)?.untitled).toBe(true)
    expect(env.files.get('src/exists.md')?.content).toBe('taken')
    expect(selection.openTabs().map((t) => t.relPath)).toEqual([
      'deep/nested/notes.md',
      second.relPath,
    ])

    kernel.dispose()
  })

  it('saves untitled files through the native save dialog when the backend offers one', async () => {
    const env = createControllableBackend({})
    let pickedSuggestedName = ''
    const dialogBackend: WorkspaceBackend = {
      ...env.backend,
      // Desktop-like backend: requestSaveFile must prefer the dialog over the popover.
      pickSavePath: async (_projectId, suggestedName) => {
        pickedSuggestedName = suggestedName
        return 'reports/summary.md'
      },
    }
    const kernel = createWorkbenchKernel(dialogBackend)
    const scope = await kernel.openProject('/test-dialog-save')
    const selection = scope.get(ProjectSelectionKey)
    const buffers = scope.get(EditorBufferKey)

    const untitled = buffers.createUntitled()
    selection.openUntitledTab(untitled.relPath, 'Untitled-1')
    buffers.updateContent('untitled:1', 'dialog save body', 1)

    // Ctrl+S / Save routes through the dialog, completes the save and reports
    // the path the buffer landed on.
    expect(await requestSaveFile(kernel, scope, 'untitled:1')).toBe('reports/summary.md')
    expect(pickedSuggestedName).toBe('Untitled-1')
    expect(env.files.get('reports/summary.md')?.content).toBe('dialog save body')
    expect(buffers.hasBuffer('untitled:1')).toBe(false)
    expect(buffers.getBuffer('reports/summary.md')?.untitled).toBe(false)
    expect(buffers.isDirty('reports/summary.md')).toBe(false)
    expect(selection.selectedPath()).toBe('reports/summary.md')
    expect(selection.pendingSaveAs()).toBeNull()

    // Dialog cancel keeps the buffer untitled and dirty.
    const cancelBackend: WorkspaceBackend = {
      ...env.backend,
      pickSavePath: async () => null,
    }
    const kernel2 = createWorkbenchKernel(cancelBackend)
    const scope2 = await kernel2.openProject('/test-dialog-cancel')
    const selection2 = scope2.get(ProjectSelectionKey)
    const buffers2 = scope2.get(EditorBufferKey)
    const untitled2 = buffers2.createUntitled()
    selection2.openUntitledTab(untitled2.relPath, 'Untitled-1')
    buffers2.updateContent('untitled:1', 'unsaved', 1)

    expect(await requestSaveFile(kernel2, scope2, 'untitled:1')).toBeNull()
    expect(selection2.pendingSaveAs()).toBeNull()
    expect(buffers2.getBuffer('untitled:1')?.untitled).toBe(true)
    expect(buffers2.isDirty('untitled:1')).toBe(true)
    expect(env.files.size).toBe(1)

    kernel.dispose()
    kernel2.dispose()
  })

  it('routes dropped-file edits through save-as and turns the tab into a project file', async () => {
    const env = createControllableBackend({})
    const kernel = createWorkbenchKernel(env.backend)
    const dialogs = kernel.get(ConfirmDialogKey)
    const scope = await kernel.openProject('/test-drop')
    const selection = scope.get(ProjectSelectionKey)
    const buffers = scope.get(EditorBufferKey)
    const externals = scope.get(ExternalFilesKey)

    // An untouched drop is clean: closing it prompts nothing and frees the snapshot.
    const untouched = await dropText(scope, 'dropped body\n', 'hello.md')
    expect(buffers.getBuffer(untouched.relPath)?.dirty).toBe(false)
    expect(await requestCloseTab(kernel, scope, untouched.relPath)).toBe(true)
    expect(dialogs.current()).toBeNull()
    expect(buffers.hasBuffer(untouched.relPath)).toBe(false)
    expect(externals.getEntry(untouched.relPath)).toBeUndefined()

    // Ctrl+S on an edited drop opens the save-as popover instead of writing.
    const entry = await dropText(scope, 'dropped body\n', 'hello.md')
    buffers.updateContent(entry.relPath, 'dropped body\nedited', 2)
    expect(await requestSaveFile(kernel, scope, entry.relPath)).toBeNull()
    expect(selection.pendingSaveAs()).toBe(entry.relPath)
    expect(env.files.size).toBe(0)

    // Saving under a project path converts buffer and tab; the snapshot is spent.
    const result = await saveUntitledAs(kernel, scope, entry.relPath, 'notes/hello.md')
    expect(result).toEqual({ ok: true, error: null })
    expect(env.files.get('notes/hello.md')?.content).toBe('dropped body\nedited')
    expect(selection.selectedPath()).toBe('notes/hello.md')
    expect(selection.openTabs().map((t) => t.relPath)).toEqual(['notes/hello.md'])
    expect(buffers.isDirty('notes/hello.md')).toBe(false)
    expect(buffers.hasBuffer(entry.relPath)).toBe(false)
    expect(externals.getEntry(entry.relPath)).toBeUndefined()
    // A stale reference to the old virtual key must not resurrect a ghost tab.
    await selection.selectFile(entry.relPath)
    expect(selection.openTabs().map((t) => t.relPath)).toEqual(['notes/hello.md'])
    expect(selection.selectedPath()).toBe('notes/hello.md')
    // The popover (PreviewHost) closes its own pending state after a
    // successful save; mirror that here since the call bypassed the UI.
    selection.cancelSaveAs()

    // From here on it is an ordinary project file: Ctrl+S writes straight to disk.
    buffers.updateContent('notes/hello.md', 'saved again', 1)
    expect(await requestSaveFile(kernel, scope, 'notes/hello.md')).toBe('notes/hello.md')
    expect(env.files.get('notes/hello.md')?.content).toBe('saved again')
    expect(selection.pendingSaveAs()).toBeNull()

    kernel.dispose()
  })

  it('offers the dropped file name to the native save dialog', async () => {
    const env = createControllableBackend({})
    let suggestedName = ''
    const kernel = createWorkbenchKernel({
      ...env.backend,
      pickSavePath: async (_projectId, name) => {
        suggestedName = name
        return 'hello.md'
      },
    })
    const scope = await kernel.openProject('/test-drop-dialog')
    const entry = await dropText(scope, 'dialog body', 'hello.md')
    scope.get(EditorBufferKey).updateContent(entry.relPath, 'dialog body edited', 1)

    expect(await requestSaveFile(kernel, scope, entry.relPath)).toBe('hello.md')
    expect(suggestedName).toBe('hello.md')
    expect(env.files.get('hello.md')?.content).toBe('dialog body edited')
    expect(scope.get(ProjectSelectionKey).selectedPath()).toBe('hello.md')
    kernel.dispose()

    // Cancelling the dialog keeps the dropped buffer dirty with its snapshot.
    const cancelKernel = createWorkbenchKernel({ ...env.backend, pickSavePath: async () => null })
    const cancelScope = await cancelKernel.openProject('/test-drop-cancel')
    const cancelEntry = await dropText(cancelScope, 'unsaved', 'hello.md')
    const cancelBuffers = cancelScope.get(EditorBufferKey)
    cancelBuffers.updateContent(cancelEntry.relPath, 'unsaved edit', 1)

    expect(await requestSaveFile(cancelKernel, cancelScope, cancelEntry.relPath)).toBeNull()
    expect(cancelScope.get(ProjectSelectionKey).pendingSaveAs()).toBeNull()
    expect(cancelScope.get(ProjectSelectionKey).selectedPath()).toBe(cancelEntry.relPath)
    expect(cancelBuffers.isDirty(cancelEntry.relPath)).toBe(true)
    expect(cancelScope.get(ExternalFilesKey).getEntry(cancelEntry.relPath)).toBeDefined()
    expect(env.files.size).toBe(1)
    cancelKernel.dispose()
  })

  it('writes an untouched dropped file before a watcher delta can reload it', async () => {
    const env = createControllableBackend({})
    let emit: ((delta: FsDelta) => void) | null = null
    const announced = new Set<string>()
    const chatty: WorkspaceBackend = {
      ...env.backend,
      async openProject(path, onFsEvent) {
        emit = onFsEvent ?? null
        return env.backend.openProject(path, onFsEvent)
      },
      // A watcher delta for a file lands the first time anything stats it.
      async statPreview(projectId, relPath) {
        if (!announced.has(relPath)) {
          announced.add(relPath)
          emit?.({ projectId, affectedDirs: [''], affectedPaths: [relPath], overflow: false })
        }
        return env.backend.statPreview(projectId, relPath)
      },
    }
    const kernel = createWorkbenchKernel(chatty)
    const scope = await kernel.openProject('/test-drop-race')
    const buffers = scope.get(EditorBufferKey)
    // Untouched drop: its buffer is clean, so a reload from the empty file
    // createFile just made would not even be flagged as a conflict.
    const entry = await dropText(scope, 'precious body', 'hello.md')

    const result = await saveUntitledAs(kernel, scope, entry.relPath, 'notes.md')
    expect(result).toEqual({ ok: true, error: null })
    expect(env.files.get('notes.md')?.content).toBe('precious body')
    expect(buffers.getBuffer('notes.md')?.content).toBe('precious body')
    kernel.dispose()
  })

  it('rolls back to the dropped tab when the save-as write fails', async () => {
    const env = createControllableBackend({})
    let diskBroken = true
    const kernel = createWorkbenchKernel({
      ...env.backend,
      async writeText(...args) {
        if (diskBroken) throw new Error('disk full')
        return env.backend.writeText(...args)
      },
    })
    const scope = await kernel.openProject('/test-drop-rollback')
    const selection = scope.get(ProjectSelectionKey)
    const buffers = scope.get(EditorBufferKey)
    const externals = scope.get(ExternalFilesKey)
    const entry = await dropText(scope, 'keep me', 'hello.md')
    buffers.updateContent(entry.relPath, 'keep me, edited', 1)

    const failed = await saveUntitledAs(kernel, scope, entry.relPath, 'hello.md')
    expect(failed.ok).toBe(false)
    expect(failed.error).toContain('disk full')
    expect(buffers.getBuffer(entry.relPath)?.content).toBe('keep me, edited')
    expect(buffers.isDirty(entry.relPath)).toBe(true)
    // The failed write is no longer pending on the buffer: its editor banner
    // would otherwise offer a "retry" that can only fail again.
    expect(buffers.getBuffer(entry.relPath)?.saveError).toBeNull()
    // The tab is the dropped file again (not a half-renamed "external:1" one)
    // and nothing was statted for the virtual path.
    expect(selection.selectedPath()).toBe(entry.relPath)
    expect(selection.openTabs().map((t) => t.name)).toEqual(['hello.md'])
    expect(selection.fileMeta()?.name).toBe('hello.md')
    expect(selection.error()).toBeNull()
    expect(externals.getEntry(entry.relPath)).toBeDefined()
    // The empty file createFile made is removed, so the same name can be retried.
    expect(env.files.has('hello.md')).toBe(false)

    diskBroken = false
    expect(await saveUntitledAs(kernel, scope, entry.relPath, 'hello.md')).toEqual({
      ok: true,
      error: null,
    })
    expect(env.files.get('hello.md')?.content).toBe('keep me, edited')
    expect(selection.selectedPath()).toBe('hello.md')

    // A background tab is untouched by a failed save: its name, the active
    // selection and its (cleared) save state all stay as they were.
    const first = await dropText(scope, 'A', 'a.md')
    const background = await dropText(scope, 'B', 'b.md')
    buffers.updateContent(background.relPath, 'B edited', 1)
    await selection.selectFile(first.relPath)
    diskBroken = true
    expect((await saveUntitledAs(kernel, scope, background.relPath, 'b.md')).ok).toBe(false)
    expect(selection.openTabs().map((t) => t.name)).toEqual(['hello.md', 'a.md', 'b.md'])
    expect(selection.selectedPath()).toBe(first.relPath)
    expect(buffers.getBuffer(background.relPath)?.content).toBe('B edited')
    expect(buffers.getBuffer(background.relPath)?.saveError).toBeNull()
    kernel.dispose()
  })

  it('refuses to save onto the path of a tab whose file was deleted', async () => {
    const env = createControllableBackend({
      'notes.md': { content: 'old body', modifiedMs: 100 },
    })
    const kernel = createWorkbenchKernel(env.backend)
    const scope = await kernel.openProject('/test-drop-occupied')
    const selection = scope.get(ProjectSelectionKey)
    const buffers = scope.get(EditorBufferKey)

    // Open notes.md, then delete it on disk: its tab and buffer linger on.
    await selection.selectFile('notes.md')
    await buffers.ensureLoaded('notes.md')
    env.externalDelete('notes.md')

    // createFile would succeed there (the file is gone), and writing would
    // displace that tab's buffer; the save must back off instead.
    const entry = await dropText(scope, 'dropped edits', 'hello.md')
    buffers.updateContent(entry.relPath, 'dropped edits, changed', 1)
    const result = await saveUntitledAs(kernel, scope, entry.relPath, 'notes.md')
    expect(result.ok).toBe(false)
    expect(result.error).toContain('open tab')
    expect(env.files.has('notes.md')).toBe(false)
    expect(buffers.getBuffer('notes.md')?.content).toBe('old body')
    expect(buffers.getBuffer(entry.relPath)?.content).toBe('dropped edits, changed')
    expect(selection.openTabs().map((t) => t.relPath)).toEqual(['notes.md', entry.relPath])

    // Once that tab is gone the same save-as goes through.
    await requestCloseTab(kernel, scope, 'notes.md')
    expect(await saveUntitledAs(kernel, scope, entry.relPath, 'notes.md')).toEqual({
      ok: true,
      error: null,
    })
    expect(env.files.get('notes.md')?.content).toBe('dropped edits, changed')
    kernel.dispose()
  })

  it('closes the tab under its new name when a virtual buffer is saved on close', async () => {
    const env = createControllableBackend({})
    // Desktop-like: each native dialog resolves, in order, to a fresh path.
    const picks = ['saved/hello.md', 'saved/again.md', 'fresh.txt']
    const kernel = createWorkbenchKernel({
      ...env.backend,
      pickSavePath: async () => picks.shift() ?? null,
    })
    const dialogs = kernel.get(ConfirmDialogKey)
    const scope = await kernel.openProject('/test-close-after-dialog-save')
    const selection = scope.get(ProjectSelectionKey)
    const buffers = scope.get(EditorBufferKey)
    const externals = scope.get(ExternalFilesKey)

    // Single tab close: "Save" moves the buffer to the chosen project path,
    // and that tab (not the stale virtual key) is what gets closed.
    const dropped = await dropText(scope, 'body', 'hello.md')
    buffers.updateContent(dropped.relPath, 'body edited', 1)
    const closePromise = requestCloseTab(kernel, scope, dropped.relPath)
    dialogs.dismiss('save')
    expect(await closePromise).toBe(true)
    expect(env.files.get('saved/hello.md')?.content).toBe('body edited')
    expect(selection.openTabs()).toEqual([])
    expect(buffers.buffers().size).toBe(0)
    expect(externals.getEntry(dropped.relPath)).toBeUndefined()

    // Bulk close does the same for every dirty virtual buffer, untitled included.
    const again = await dropText(scope, 'more', 'hello.md')
    buffers.updateContent(again.relPath, 'more edited', 1)
    const untitled = buffers.createUntitled()
    selection.openUntitledTab(untitled.relPath, 'Untitled-1')
    buffers.updateContent(untitled.relPath, 'fresh file', 1)
    const allPromise = requestCloseAllTabs(kernel, scope)
    dialogs.dismiss('save')
    expect(await allPromise).toBe(true)
    expect(env.files.get('saved/again.md')?.content).toBe('more edited')
    expect(env.files.get('fresh.txt')?.content).toBe('fresh file')
    // The first scenario's file was not touched by the second save.
    expect(env.files.get('saved/hello.md')?.content).toBe('body edited')
    expect(selection.openTabs()).toEqual([])
    expect(buffers.buffers().size).toBe(0)

    kernel.dispose()
  })

  it('keeps close flows honest for dirty dropped files', async () => {
    const env = createControllableBackend({})
    const kernel = createWorkbenchKernel(env.backend)
    const dialogs = kernel.get(ConfirmDialogKey)
    const scope = await kernel.openProject('/test-drop-close')
    const selection = scope.get(ProjectSelectionKey)
    const buffers = scope.get(EditorBufferKey)
    const externals = scope.get(ExternalFilesKey)
    const entry = await dropText(scope, 'body', 'hello.md')
    buffers.updateContent(entry.relPath, 'body edited', 1)

    // Tab close with "Save" opens save-as; cancelling it aborts the close.
    const closePromise = requestCloseTab(kernel, scope, entry.relPath)
    expect(dialogs.current()?.request.title).toBe('Unsaved Changes')
    // The dialog names the dropped file, never its "external:<n>" key.
    expect(dialogs.current()?.request.message).toBe(
      'Do you want to save the changes you made to "hello.md"?',
    )
    expect(dialogs.current()?.request.details).toEqual(['hello.md'])
    dialogs.dismiss('save')
    expect(await closePromise).toBe(false)
    expect(selection.pendingSaveAs()).toBe(entry.relPath)
    expect(selection.openTabs().map((t) => t.relPath)).toEqual([entry.relPath])
    expect(externals.getEntry(entry.relPath)).toBeDefined()
    selection.cancelSaveAs()

    // "Don't Save" closes the tab and releases the snapshot.
    const discardPromise = requestCloseTab(kernel, scope, entry.relPath)
    dialogs.dismiss('discard')
    expect(await discardPromise).toBe(true)
    expect(selection.openTabs()).toEqual([])
    expect(buffers.hasBuffer(entry.relPath)).toBe(false)
    expect(externals.getEntry(entry.relPath)).toBeUndefined()

    // Project close with a dirty dropped file also routes "Save" through save-as.
    const second = await dropText(scope, 'body', 'hello.md')
    buffers.updateContent(second.relPath, 'body edited', 1)
    const projectPromise = requestCloseProject(kernel, scope)
    dialogs.dismiss('save')
    expect(await projectPromise).toBe(false)
    expect(selection.pendingSaveAs()).toBe(second.relPath)
    expect(kernel.projects().length).toBe(1)
    expect(env.files.size).toBe(0)
    selection.cancelSaveAs()

    const discardProject = requestCloseProject(kernel, scope)
    dialogs.dismiss('discard')
    expect(await discardProject).toBe(true)
    expect(kernel.projects().length).toBe(0)
    kernel.dispose()
  })

  it('suppresses FsDelta false deleted conflict during open-file rename', async () => {
    const env = createControllableBackend({
      'notes/todo.txt': { content: 'initial', modifiedMs: 100 },
    })

    const { buffers, dispose } = createRoot((d) => ({
      buffers: createEditorBufferService('p1', env.backend),
      dispose: d,
    }))

    try {
      await buffers.ensureLoaded('notes/todo.txt')
      buffers.updateContent('notes/todo.txt', 'buy milk', 1)

      const release = buffers.suppressPath('notes/todo.txt', false)
      try {
        await env.backend.renamePath('p1', 'notes/todo.txt', 'notes/tasks.txt')
        // Simulate FsDelta arriving before renamePaths finishes.
        await buffers.handleFsDelta(env.emitDelta(['notes/todo.txt', 'notes/tasks.txt']))
        buffers.renamePaths('notes/todo.txt', 'notes/tasks.txt', false)
      } finally {
        release()
      }

      // Subsequent FsDelta on new path within self-write window also preserves clean state.
      await buffers.handleFsDelta(env.emitDelta(['notes/tasks.txt']))

      const renamedBuf = buffers.getBuffer('notes/tasks.txt')
      expect(renamedBuf?.content).toBe('buy milk')
      expect(renamedBuf?.dirty).toBe(true)
      expect(renamedBuf?.conflict).toBe('none')
    } finally {
      dispose()
    }
  })

  it('switches selection and meta cleanly when discarding a dirty tab via requestCloseTab', async () => {
    const env = createControllableBackend({
      'a.ts': { content: 'a0', modifiedMs: 100 },
      'b.ts': { content: 'b0', modifiedMs: 100 },
    })
    const kernel = createWorkbenchKernel(env.backend)
    const dialogs = kernel.get(ConfirmDialogKey)
    const scope = await kernel.openProject('/test-discard-switch')
    const selection = scope.get(ProjectSelectionKey)
    const buffers = scope.get(EditorBufferKey)

    await selection.selectFile('a.ts')
    await buffers.ensureLoaded('a.ts')
    buffers.updateContent('a.ts', 'a-unsaved', 1)

    await selection.selectFile('b.ts')
    await buffers.ensureLoaded('b.ts')

    // Switch back to dirty a.ts and close it with Don't Save.
    await selection.selectFile('a.ts')
    const closePromise = requestCloseTab(kernel, scope, 'a.ts')
    dialogs.dismiss('discard')
    expect(await closePromise).toBe(true)

    expect(selection.selectedPath()).toBe('b.ts')
    expect(selection.fileMeta()?.relPath).toBe('b.ts')
    expect(buffers.hasBuffer('a.ts')).toBe(false)
    expect(buffers.getBuffer('b.ts')?.content).toBe('b0')

    kernel.dispose()
  })
})

// Keep createAppKernel / createConfirmDialogService referenced cleanly in case direct import checks run.
void createAppKernel
void createConfirmDialogService
void (null as unknown as KernelProjectHost)
