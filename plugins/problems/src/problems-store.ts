import { createServiceKey } from '@lite-ide/kernel'
import type { FsDelta, WorkspaceBackend } from '@lite-ide/protocol'
import {
  baseNameOf,
  buildFileIndex,
  parentDirOf,
  WALK_CONCURRENCY,
  type EditorBufferService,
} from '@lite-ide/workbench'
import { batch, createEffect, createSignal, type Accessor } from 'solid-js'
import {
  isScannablePath,
  PROBLEMS_MAX_FILES,
  scanProblems,
  shouldScanFileSize,
  type ProblemItem,
} from './diagnostics'

/** Coalescing window for live buffer edits and fs deltas. */
const RESCAN_DEBOUNCE_MS = 400
/** Matches the search plugin's read cap. */
const READ_MAX_BYTES = 1024 * 1024

export interface FileProblemsEntry {
  relPath: string
  name: string
  dir: string
  items: ProblemItem[]
}

export interface ProblemsStoreDeps {
  projectId: string
  backend: WorkspaceBackend
  buffers?: EditorBufferService
}

export interface ProblemsStore {
  /** Files with at least one problem, sorted by path. */
  readonly entries: Accessor<readonly FileProblemsEntry[]>
  readonly totalErrors: Accessor<number>
  readonly totalWarnings: Accessor<number>
  readonly totalInfos: Accessor<number>
  readonly scanning: Accessor<boolean>
  /** True once the first scan of this project has completed. */
  readonly hasScanned: Accessor<boolean>
  readonly collapsedFiles: Accessor<ReadonlySet<string>>
  refresh(): Promise<void>
  toggleFileCollapsed(relPath: string): void
  collapseAll(): void
  expandAll(): void
  handleFsDelta(delta: FsDelta): void
  dispose(): void
}

export const ProblemsStoreKey = createServiceKey<ProblemsStore>('plugin.problems.store')

/** `panel.view` id contributed by the problems plugin. */
export const PROBLEMS_PANEL_ID = 'problems'

export function createProblemsStore(deps: ProblemsStoreDeps): ProblemsStore {
  const [problemsMap, setProblemsMap] = createSignal<ReadonlyMap<string, ProblemItem[]>>(new Map())
  const [scanning, setScanning] = createSignal(false)
  const [hasScanned, setHasScanned] = createSignal(false)
  const [collapsedFiles, setCollapsedFiles] = createSignal<ReadonlySet<string>>(new Set())

  let disposed = false
  let scanSeq = 0
  /** Targeted rescans share the map with full refreshes but never cancel them. */
  let rescanSeq = 0
  let rescanTimer: ReturnType<typeof setTimeout> | undefined
  let pendingRescanPaths = new Set<string>()

  const entries = (): FileProblemsEntry[] => {
    const list: FileProblemsEntry[] = []
    for (const [relPath, items] of problemsMap()) {
      if (items.length === 0) continue
      list.push({ relPath, name: baseNameOf(relPath), dir: parentDirOf(relPath), items })
    }
    list.sort((a, b) => a.relPath.localeCompare(b.relPath))
    return list
  }

  const totalErrors = () => countBySeverity('error')
  const totalWarnings = () => countBySeverity('warning')
  const totalInfos = () => countBySeverity('info')

  function countBySeverity(severity: ProblemItem['severity']): number {
    let total = 0
    for (const items of problemsMap().values()) {
      for (const item of items) {
        if (item.severity === severity) total += 1
      }
    }
    return total
  }

  /** Open buffer wins: the editor shows its content, so diagnose that. */
  function diagnose(relPath: string, disk: string): ProblemItem[] {
    const open = deps.buffers?.getBuffer(relPath)
    return scanProblems(relPath, open ? open.content : disk)
  }

  async function readFile(relPath: string): Promise<string | null> {
    try {
      const payload = await deps.backend.readText(deps.projectId, relPath, READ_MAX_BYTES)
      if (payload.truncated) return null
      return payload.content
    } catch {
      return null
    }
  }

  async function refresh(): Promise<void> {
    if (disposed) return
    const seq = ++scanSeq
    setScanning(true)
    try {
      const { files } = await buildFileIndex(deps.backend, deps.projectId, {
        maxFiles: PROBLEMS_MAX_FILES,
      })
      if (disposed || seq !== scanSeq) return

      const targets = files.filter(
        (entry) => isScannablePath(entry.relPath) && shouldScanFileSize(entry.size),
      )
      const next = new Map<string, ProblemItem[]>()
      for (let i = 0; i < targets.length; i += WALK_CONCURRENCY) {
        if (disposed || seq !== scanSeq) return
        const chunk = targets.slice(i, i + WALK_CONCURRENCY)
        const contents = await Promise.all(chunk.map((entry) => readFile(entry.relPath)))
        if (disposed || seq !== scanSeq) return
        for (let j = 0; j < chunk.length; j += 1) {
          const relPath = chunk[j]!.relPath
          const disk = contents[j]
          if (disk === null) continue
          const items = diagnose(relPath, disk)
          if (items.length > 0) next.set(relPath, items)
        }
      }
      if (disposed || seq !== scanSeq) return
      batch(() => {
        setProblemsMap(next)
        setScanning(false)
        setHasScanned(true)
        setCollapsedFiles(new Set<string>())
      })
    } catch (err) {
      if (disposed || seq !== scanSeq) return
      // Keep the previous map; a failed walk must not blank real problems.
      console.warn('[problems] full scan failed:', err)
      setScanning(false)
      setHasScanned(true)
    }
  }

  async function rescanPaths(relPaths: string[]): Promise<void> {
    if (disposed) return
    const seq = ++rescanSeq
    // Collect per-file outcomes, then rebase onto the freshest map on commit —
    // a concurrent full refresh finishing mid-flight must not be overwritten
    // with this stale snapshot.
    const updates = new Map<string, ProblemItem[] | null>()
    for (let i = 0; i < relPaths.length; i += WALK_CONCURRENCY) {
      if (disposed || seq !== rescanSeq) return
      const chunk = relPaths.slice(i, i + WALK_CONCURRENCY)
      const contents = await Promise.all(chunk.map((relPath) => readFile(relPath)))
      if (disposed || seq !== rescanSeq) return
      for (let j = 0; j < chunk.length; j += 1) {
        const relPath = chunk[j]!
        const disk = contents[j]
        if (disk === null) {
          // Deleted or unreadable — drop its problems either way.
          updates.set(relPath, null)
          continue
        }
        const items = diagnose(relPath, disk)
        updates.set(relPath, items.length > 0 ? items : null)
      }
    }
    if (disposed || seq !== rescanSeq) return
    setProblemsMap((prev) => {
      const next = new Map(prev)
      for (const [relPath, items] of updates) {
        if (items === null) next.delete(relPath)
        else next.set(relPath, items)
      }
      return next
    })
  }

  function scheduleRescan(relPaths: string[]): void {
    if (disposed) return
    for (const relPath of relPaths) pendingRescanPaths.add(relPath)
    if (rescanTimer !== undefined) return
    rescanTimer = setTimeout(() => {
      rescanTimer = undefined
      if (disposed) return
      const paths = [...pendingRescanPaths]
      pendingRescanPaths = new Set()
      if (paths.length === 0) return
      void rescanPaths(paths)
    }, RESCAN_DEBOUNCE_MS)
  }

  // Live follow: keystrokes in an open editor re-diagnose that buffer after a
  // short debounce, so the panel stays current without waiting for a save.
  // The store is constructed inside the project hook (runWithOwner), so this
  // effect belongs to the scope and dies with it. `buffers()` is a replaced
  // map signal — every patch re-fires it. Changed paths accumulate across
  // debounce windows so rapid edits to different files are all rescanned.
  if (deps.buffers) {
    const buffers = deps.buffers
    let lastRescanTimer: ReturnType<typeof setTimeout> | undefined
    let pendingBufferPaths = new Set<string>()
    let lastContents = new Map(
      [...buffers.buffers()].map(([relPath, buf]) => [relPath, buf.content]),
    )
    createEffect(() => {
      if (disposed) return
      const current = buffers.buffers()
      const changed: string[] = []
      const seen = new Set<string>()
      for (const [relPath, buf] of current) {
        seen.add(relPath)
        if (lastContents.get(relPath) !== buf.content) changed.push(relPath)
      }
      for (const relPath of lastContents.keys()) {
        if (!seen.has(relPath)) changed.push(relPath)
      }
      if (changed.length === 0 && current.size === lastContents.size) {
        // First run or a content-identical patch — nothing to follow.
        return
      }
      lastContents = new Map([...current].map(([relPath, buf]) => [relPath, buf.content]))
      if (changed.length === 0) return
      for (const relPath of changed) pendingBufferPaths.add(relPath)
      if (lastRescanTimer !== undefined) return
      lastRescanTimer = setTimeout(() => {
        lastRescanTimer = undefined
        if (disposed) return
        const paths = [...pendingBufferPaths]
        pendingBufferPaths = new Set()
        if (paths.length === 0) return
        void rescanPaths(paths)
      }, RESCAN_DEBOUNCE_MS)
    })
  }

  function handleFsDelta(delta: FsDelta): void {
    if (delta.overflow) {
      void refresh()
      return
    }
    // affectedPaths covers changed AND newly created files (both the Rust
    // watcher and the mock report creations there), so a targeted rescan
    // keeps the map current for everything but wholesale tree churn.
    const paths = delta.affectedPaths.filter((relPath) => isScannablePath(relPath))
    if (paths.length > 0) scheduleRescan(paths)
  }

  function toggleFileCollapsed(relPath: string): void {
    setCollapsedFiles((prev) => {
      const next = new Set(prev)
      if (next.has(relPath)) next.delete(relPath)
      else next.add(relPath)
      return next
    })
  }

  function collapseAll(): void {
    setCollapsedFiles(new Set(problemsMap().keys()))
  }

  function expandAll(): void {
    setCollapsedFiles(new Set<string>())
  }

  function dispose(): void {
    disposed = true
    scanSeq += 1
    rescanSeq += 1
    if (rescanTimer !== undefined) clearTimeout(rescanTimer)
    pendingRescanPaths = new Set()
  }

  // Scan right away on project open so the statusbar counts light up without
  // anyone opening the panel first. The async walk yields between chunks and
  // is cancelled by dispose, so closing a project mid-scan costs nothing.
  void refresh()

  return {
    entries,
    totalErrors,
    totalWarnings,
    totalInfos,
    scanning,
    hasScanned,
    collapsedFiles,
    refresh,
    toggleFileCollapsed,
    collapseAll,
    expandAll,
    handleFsDelta,
    dispose,
  }
}
