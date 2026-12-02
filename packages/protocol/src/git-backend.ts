import { invoke } from '@tauri-apps/api/core'
import type {
  GitBackend,
  GitBlobRev,
  GitBranchInfo,
  GitCommitInfo,
  GitCommitResult,
  GitDiffEmptyReason,
  GitDiffFile,
  GitDiffOptions,
  GitLogOptions,
  GitRemoteInfo,
  GitStatus,
  GitStashEntry,
} from './types'
/**
 * Desktop implementation backed by the system `git` executable. Every call is
 * scoped to the opened project's canonical root on the Rust side.
 */
export function createTauriGitBackend(): GitBackend {
  return {
    async status(projectId: string): Promise<GitStatus> {
      return invoke<GitStatus>('git_status', { projectId })
    },

    async stage(projectId: string, relPaths: string[]): Promise<void> {
      await invoke<void>('git_stage', { projectId, paths: relPaths })
    },

    async unstage(projectId: string, relPaths: string[]): Promise<void> {
      await invoke<void>('git_unstage', { projectId, paths: relPaths })
    },

    async discard(
      projectId: string,
      untrackedPaths: string[],
      trackedPaths: string[],
    ): Promise<void> {
      await invoke<void>('git_discard', {
        projectId,
        untrackedPaths,
        trackedPaths,
      })
    },

    async commit(projectId: string, message: string): Promise<GitCommitResult> {
      return invoke<GitCommitResult>('git_commit', { projectId, message })
    },

    async pull(projectId: string, remote?: string): Promise<void> {
      await invoke<void>('git_pull', { projectId, remote: remote ?? null })
    },

    async push(projectId: string, remote?: string): Promise<void> {
      await invoke<void>('git_push', { projectId, remote: remote ?? null })
    },

    async listRemotes(projectId: string): Promise<GitRemoteInfo[]> {
      return invoke<GitRemoteInfo[]>('git_remotes', { projectId })
    },

    async addRemote(projectId: string, name: string, url: string): Promise<void> {
      await invoke<void>('git_remote_add', { projectId, name, url })
    },

    async removeRemote(projectId: string, name: string): Promise<void> {
      await invoke<void>('git_remote_remove', { projectId, name })
    },

    async diff(projectId: string, options: GitDiffOptions): Promise<GitDiffFile[]> {
      return invoke<GitDiffFile[]>('git_diff', {
        projectId,
        staged: options.staged,
        paths: options.relPaths ?? [],
      })
    },

    async diffEmptyReason(
      projectId: string,
      options: { staged: boolean; relPath: string },
    ): Promise<GitDiffEmptyReason> {
      return invoke<GitDiffEmptyReason>('git_diff_empty_reason', {
        projectId,
        staged: options.staged,
        relPath: options.relPath,
      })
    },

    async readBlob(projectId: string, rev: GitBlobRev, relPath: string): Promise<string | null> {
      return invoke<string | null>('git_blob', { projectId, rev, relPath })
    },

    async log(projectId: string, options?: GitLogOptions): Promise<GitCommitInfo[]> {
      return invoke<GitCommitInfo[]>('git_log', {
        projectId,
        limit: options?.limit,
        skip: options?.skip,
      })
    },

    async show(projectId: string, sha: string, relPaths?: string[]): Promise<GitDiffFile[]> {
      return invoke<GitDiffFile[]>('git_show', {
        projectId,
        sha,
        paths: relPaths ?? [],
      })
    },

    async branches(projectId: string): Promise<GitBranchInfo[]> {
      return invoke<GitBranchInfo[]>('git_branches', { projectId })
    },

    async checkoutBranch(
      projectId: string,
      name: string,
      create = false,
    ): Promise<void> {
      await invoke<void>('git_checkout_branch', { projectId, name, create })
    },

    async resetMixed(projectId: string, sha: string): Promise<void> {
      await invoke<void>('git_reset_mixed', { projectId, sha })
    },

    async createBranchAt(projectId: string, name: string, sha: string): Promise<void> {
      await invoke<void>('git_create_branch_at', { projectId, name, sha })
    },

    async cherryPick(projectId: string, sha: string): Promise<void> {
      await invoke<void>('git_cherry_pick', { projectId, sha })
    },

    async mergeBranch(projectId: string, branch: string): Promise<void> {
      await invoke<void>('git_merge_branch', { projectId, branch })
    },

    async resolveConflict(
      projectId: string,
      relPath: string,
      side: 'ours' | 'theirs',
    ): Promise<void> {
      await invoke<void>('git_resolve_conflict', { projectId, relPath, side })
    },

    async abortMerge(projectId: string): Promise<void> {
      await invoke<void>('git_abort_merge', { projectId })
    },

    async stashAll(projectId: string, message?: string): Promise<void> {
      await invoke<void>('git_stash_all', { projectId, message: message ?? null })
    },

    async stashPaths(projectId: string, relPaths: string[]): Promise<void> {
      await invoke<void>('git_stash_paths', { projectId, paths: relPaths })
    },

    async stashList(projectId: string): Promise<GitStashEntry[]> {
      return invoke<GitStashEntry[]>('git_stash_list', { projectId })
    },

    async stashRestore(projectId: string, index: number): Promise<void> {
      await invoke<void>('git_stash_restore', { projectId, index })
    },

    async stashDrop(projectId: string, index: number): Promise<void> {
      await invoke<void>('git_stash_drop', { projectId, index })
    },
  }
}

interface MockGitCommit {
  sha: string
  shortSha: string
  subject: string
  body: string | null
  author: string
  email: string
  dateMs: number
  /** Per-file patches introduced by this commit. */
  files: Array<{ relPath: string; patch: string }>
}

interface MockGitRepoState {
  repo: boolean
  branch: string
  upstream: string
  /** Remote name -> fetch URL, mirroring `git remote -v` fetch entries. */
  remotes: Map<string, string>
  branches: GitBranchInfo[]
  /** Staged entries: relPath -> status letter in the index column. */
  staged: Map<string, string>
  /** Unstaged tracked entries: relPath -> worktree status letter. */
  unstaged: Map<string, string>
  untracked: Set<string>
  /** Preset unified diffs shown for staged entries (HEAD ↔ index). */
  stagedDiffs: Map<string, string>
  /** Preset unified diffs shown for unstaged entries (index ↔ worktree). */
  unstagedDiffs: Map<string, string>
  /** Stash stack, newest entry first; each entry snapshots what it holds. */
  stashes: MockStash[]
  commitCount: number
  behindCount: number
  /** Commit history on the current branch, newest first. */
  log: MockGitCommit[]
}

/** Worktree state captured by a stash entry so pop can restore it. */
interface MockStashSnapshot {
  staged: Array<[string, string]>
  stagedDiffs: Array<[string, string]>
  unstaged: Array<[string, string]>
  unstagedDiffs: Array<[string, string]>
  untracked: string[]
}

interface MockStash {
  message: string
  date: string
  snapshot: MockStashSnapshot
}

const MOCK_STASH_DATE = '刚刚'

const README_STAGED_DIFF = `diff --git a/README.md b/README.md
index 3d2f4a1..b8c9e02 100644
--- a/README.md
+++ b/README.md
@@ -7,3 +7,3 @@
 - **Top Project Tabs**: One tab per project with isolated \`ProjectScope\` and LRU DOM keep-alive.
 - **Virtual File Tree**: Lazy directory loading + \`@tanstack/solid-virtual\`.
-- **Lazy Previewers**: CodeMirror 6, Markdown, Image/SVG, and Binary fallback loaded on demand.
+- **Lazy Previewers**: CodeMirror 6, Markdown, Image/SVG, Audio waveform, and Binary fallback loaded on demand.
`

const APP_TSX_UNSTAGED_DIFF = `diff --git a/src/App.tsx b/src/App.tsx
index 91c3e77..4e7f2a9 100644
--- a/src/App.tsx
+++ b/src/App.tsx
@@ -1,10 +1,10 @@
 import { createSignal } from 'solid-js'

 export function Counter() {
   const [count, setCount] = createSignal(0)
   return (
-    <button onClick={() => setCount((c) => c + 1)}>
-      Active Count: {count()}
+    <button class="counter-btn" onClick={() => setCount((c) => c + 1)}>
+      Clicked {count()} times
     </button>
   )
 }
`

/**
 * Seeded commit history for the demo repo. Timestamps are offset from the
 * session start so relative dates in the history view stay plausible; e2e
 * assertions target subjects and SHAs, not dates.
 */
const MOCK_DEMO_LOG: MockGitCommit[] = [
  {
    sha: '3f9d2c1a8b7e4f60a1b2c3d4e5f60718293a4b5c',
    shortSha: '3f9d2c1',
    subject: 'feat: 示例面板支持提交与推送流程',
    body: null,
    author: 'Demo User',
    email: 'demo@lite-ide.dev',
    dateMs: Date.now() - 26 * 60 * 60 * 1000,
    files: [
      {
        relPath: 'src/App.tsx',
        patch: [
          'diff --git a/src/App.tsx b/src/App.tsx',
          'index 11aa22b..33cc44d 100644',
          '--- a/src/App.tsx',
          '+++ b/src/App.tsx',
          '@@ -1,3 +1,4 @@',
          " import { createSignal } from 'solid-js'",
          '',
          ' export function Counter() {',
          '+  // push flow demo',
          '   const [count, setCount] = createSignal(0)',
        ].join('\n'),
      },
    ],
  },
  {
    sha: '8c1d4e2f0a9b3c6d5e7f8091a2b3c4d5e6f70819',
    shortSha: '8c1d4e2',
    subject: 'docs: 完善预览器与主题插件说明',
    body: null,
    author: 'Demo User',
    email: 'demo@lite-ide.dev',
    dateMs: Date.now() - 3 * 24 * 60 * 60 * 1000,
    files: [
      {
        relPath: 'README.md',
        patch: [
          'diff --git a/README.md b/README.md',
          'index 55ee66f..77aa88b 100644',
          '--- a/README.md',
          '+++ b/README.md',
          '@@ -1,3 +1,4 @@',
          ' # LiteIDE Demo',
          '',
          '-轻量桌面 IDE 示例。',
          '+轻量桌面 IDE 示例，内置代码、Markdown、图片预览。',
          '+支持 Nord 主题插件。',
        ].join('\n'),
      },
    ],
  },
  {
    sha: '1a2b3c4d5e6f708192a3b4c5d6e7f8091a2b3c4d',
    shortSha: '1a2b3c4',
    subject: 'init: 初始化示例项目',
    body: '搭建项目骨架：README 与示例计数器组件。',
    author: 'Demo User',
    email: 'demo@lite-ide.dev',
    dateMs: Date.now() - 7 * 24 * 60 * 60 * 1000,
    files: [
      {
        relPath: 'README.md',
        patch: [
          'diff --git a/README.md b/README.md',
          'new file mode 100644',
          'index 0000000..55ee66f',
          '--- /dev/null',
          '+++ b/README.md',
          '@@ -0,0 +1,3 @@',
          '+# LiteIDE Demo',
          '+',
          '+轻量桌面 IDE 示例。',
        ].join('\n'),
      },
      {
        relPath: 'src/App.tsx',
        patch: [
          'diff --git a/src/App.tsx b/src/App.tsx',
          'new file mode 100644',
          'index 0000000..11aa22b',
          '--- /dev/null',
          '+++ b/src/App.tsx',
          '@@ -0,0 +1,4 @@',
          "+import { createSignal } from 'solid-js'",
          '+',
          '+export function Counter() {',
          '+  const [count, setCount] = createSignal(0)',
        ].join('\n'),
      },
    ],
  },
]

// Tabular demo diff (CSV) exercising the diff preview's table view: one
// changed cell inside the uptime row plus one added throughput row.
const METRICS_CSV_UNSTAGED_DIFF = `diff --git a/data/metrics.csv b/data/metrics.csv
index 4c1f9a2..7d8e5b3 100644
--- a/data/metrics.csv
+++ b/data/metrics.csv
@@ -1,5 +1,6 @@
 metric,week1,week2,week3
-uptime,99.95,99.97,99.99
+uptime,99.95,99.97,99.98
 error_rate,0.4,0.3,0.2
 coverage,71,74,79
+throughput,1200,1350,1480
 build_time,42,39,31
`

// Spreadsheet demo state: same story as the CSV diff — the uptime week3 cell
// changes and the throughput row is added, plus a date column. Blob bytes are
// built lazily on the first readBlob call so the heavy parser never loads
// until the spreadsheet's diff preview actually opens in mock mode; the real
// desktop backend streams bytes from git instead. The mock-FS template only
// registers the path so the explorer can open it; the bytes always come from
// the lazy builder below.
const METRICS_XLSX_PATH = 'data/metrics.xlsx'
const METRICS_XLSX_OLD_ROWS: (string | number)[][] = [
  ['metric', 'week1', 'week2', 'week3', 'updated'],
  ['uptime', 99.95, 99.97, 99.99, '2025-11-14'],
  ['error_rate', 0.4, 0.3, 0.2, '2025-11-14'],
  ['coverage', 71, 74, 79, '2025-11-14'],
  ['build_time', 42, 39, 31, '2025-11-14'],
]
const METRICS_XLSX_NEW_ROWS: (string | number)[][] = [
  ['metric', 'week1', 'week2', 'week3', 'updated'],
  ['uptime', 99.95, 99.97, 99.98, '2025-11-21'],
  ['error_rate', 0.4, 0.3, 0.2, '2025-11-14'],
  ['coverage', 71, 74, 79, '2025-11-14'],
  ['throughput', 1200, 1350, 1480, '2025-11-21'],
  ['build_time', 42, 39, 31, '2025-11-14'],
]
let metricsXlsxBlobs: { index: string; worktree: string } | null = null

async function getMetricsXlsxBlobs(): Promise<{ index: string; worktree: string }> {
  if (metricsXlsxBlobs) return metricsXlsxBlobs
  const XLSX = await import('xlsx')
  const build = (rows: (string | number)[][]): string => {
    const wb = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(rows), 'metrics')
    return XLSX.write(wb, { type: 'base64', bookType: 'xlsx' })
  }
  metricsXlsxBlobs = {
    index: build(METRICS_XLSX_OLD_ROWS),
    worktree: build(METRICS_XLSX_NEW_ROWS),
  }
  return metricsXlsxBlobs
}

const MOCK_REPO_INITIAL: Record<string, Partial<MockGitRepoState>> = {
  // The demo repo starts with one staged and two unstaged modifications so
  // the panel (and its e2e coverage) has meaningful state in browser mock mode.
  'mock-lite-ide': {
    repo: true,
    branch: 'main',
    upstream: 'origin/main',
    remotes: new Map([['origin', 'https://github.com/lite-ide/demo.git']]),
    branches: [
      { name: 'main', current: true, remote: false, upstream: 'origin/main' },
      { name: 'feat/demo', current: false, remote: false, upstream: null },
      { name: 'fix/scroll', current: false, remote: false, upstream: null },
      { name: 'origin/main', current: false, remote: true, upstream: null },
      { name: 'origin/release', current: false, remote: true, upstream: null },
    ],
    staged: new Map([['README.md', 'M']]),
    unstaged: new Map([
      ['src/App.tsx', 'M'],
      ['data/metrics.csv', 'M'],
      [METRICS_XLSX_PATH, 'M'],
    ]),
    untracked: new Set(),
    stagedDiffs: new Map([['README.md', README_STAGED_DIFF]]),
    unstagedDiffs: new Map([
      ['src/App.tsx', APP_TSX_UNSTAGED_DIFF],
      ['data/metrics.csv', METRICS_CSV_UNSTAGED_DIFF],
    ]),
    stashes: [
      {
        message: 'WIP on main: 3d2f4a1 feat: settings dialog',
        date: '10 分钟前',
        snapshot: {
          staged: [['src/legacy-feature.ts', 'M']],
          stagedDiffs: [
            ['src/legacy-feature.ts', buildMockPatch('src/legacy-feature.ts', 'M')],
          ],
          unstaged: [],
          unstagedDiffs: [],
          untracked: ['docs/scratch-notes.md'],
        },
      },
      {
        message: 'On main: tidy styles',
        date: '2 小时前',
        snapshot: {
          staged: [],
          stagedDiffs: [],
          unstaged: [],
          unstagedDiffs: [],
          untracked: [],
        },
      },
    ],
    log: MOCK_DEMO_LOG,
  },
}


function defaultMockState(): MockGitRepoState {
  return {
    repo: false,
    branch: 'main',
    upstream: '',
    remotes: new Map(),
    branches: [],
    staged: new Map(),
    unstaged: new Map(),
    untracked: new Set(),
    stagedDiffs: new Map(),
    unstagedDiffs: new Map(),
    stashes: [],
    commitCount: 0,
    behindCount: 0,
    log: [],
  }
}

/**
 * Deterministic pseudo-patch so consumers (AI commit-message generation and
 * its e2e coverage) always see a plausible unified diff in mock mode.
 */
function buildMockPatch(relPath: string, letter: string): string {
  const name = relPath.split('/').pop() ?? relPath
  if (letter === 'A') {
    return [
      `diff --git a/${relPath} b/${relPath}`,
      'new file mode 100644',
      'index 0000000..1a2b3c4',
      '--- /dev/null',
      `+++ b/${relPath}`,
      '@@ -0,0 +1,1 @@',
      `+// added ${name}`,
    ].join('\n')
  }
  if (letter === 'D') {
    return [
      `diff --git a/${relPath} b/${relPath}`,
      'deleted file mode 100644',
      'index 1a2b3c4..0000000',
      `--- a/${relPath}`,
      '+++ /dev/null',
      '@@ -1,1 +0,0 @@',
      `-// removed ${name}`,
    ].join('\n')
  }
  return [
    `diff --git a/${relPath} b/${relPath}`,
    'index 1a2b3c4..5d6e7f8 100644',
    `--- a/${relPath}`,
    `+++ b/${relPath}`,
    '@@ -1,1 +1,1 @@',
    `-// original ${name}`,
    `+// modified ${name}`,
  ].join('\n')
}

/**
 * In-memory simulation used by the pure-browser mock mode: state is created
 * per repository on first touch and lives for the page session. Repos without
 * a preset report `repo: false`, mirroring folders outside version control.
 */
export function createMockGitBackend(): GitBackend {
  const repoStates = new Map<string, MockGitRepoState>()

  function getState(projectId: string): MockGitRepoState {
    let state = repoStates.get(projectId)
    if (!state) {
      state = { ...defaultMockState(), ...(MOCK_REPO_INITIAL[projectId] ?? {}) }
      state.staged = new Map(MOCK_REPO_INITIAL[projectId]?.staged ?? [])
      state.unstaged = new Map(MOCK_REPO_INITIAL[projectId]?.unstaged ?? [])
      state.untracked = new Set(MOCK_REPO_INITIAL[projectId]?.untracked ?? [])
      state.stagedDiffs = new Map(MOCK_REPO_INITIAL[projectId]?.stagedDiffs ?? [])
      state.unstagedDiffs = new Map(MOCK_REPO_INITIAL[projectId]?.unstagedDiffs ?? [])
      state.branches = (MOCK_REPO_INITIAL[projectId]?.branches ?? []).map((b) => ({ ...b }))
      state.remotes = new Map(MOCK_REPO_INITIAL[projectId]?.remotes ?? [])
      state.stashes = (MOCK_REPO_INITIAL[projectId]?.stashes ?? []).map((stash) => ({
        message: stash.message,
        date: stash.date,
        snapshot: {
          staged: [...stash.snapshot.staged],
          stagedDiffs: [...stash.snapshot.stagedDiffs],
          unstaged: [...stash.snapshot.unstaged],
          unstagedDiffs: [...stash.snapshot.unstagedDiffs],
          untracked: [...stash.snapshot.untracked],
        },
      }))
      // Clone seeded history: instances must not share (and mutate) one array.
      state.log = (MOCK_REPO_INITIAL[projectId]?.log ?? []).map((c) => ({
        ...c,
        files: c.files.map((f) => ({ ...f })),
      }))
      repoStates.set(projectId, state)
    }
    return state
  }

  function buildStatus(state: MockGitRepoState): GitStatus {
    // Merge per-path state into single XY entries, mirroring the real
    // porcelain shape (one row can carry both staged and unstaged letters).
    const byPath = new Map<string, { x: string; y: string }>()
    for (const [relPath, y] of state.unstaged) {
      byPath.set(relPath, { x: ' ', y })
    }
    for (const [relPath, x] of state.staged) {
      const existing = byPath.get(relPath)
      byPath.set(relPath, { x, y: existing?.y ?? ' ' })
    }
    for (const relPath of state.untracked) {
      byPath.set(relPath, { x: '?', y: '?' })
    }
    const entries = [...byPath].map(([relPath, xy]) => ({ ...xy, relPath }))
    return {
      repo: state.repo,
      branch: state.repo ? state.branch : null,
      upstream: state.repo && state.upstream ? state.upstream : null,
      ahead: state.commitCount,
      behind: state.behindCount,
      entries,
    }
  }

  function captureSnapshot(state: MockGitRepoState): MockStashSnapshot {
    return {
      staged: [...state.staged],
      stagedDiffs: [...state.stagedDiffs],
      unstaged: [...state.unstaged],
      unstagedDiffs: [...state.unstagedDiffs],
      untracked: [...state.untracked],
    }
  }

  function restoreSnapshot(state: MockGitRepoState, snapshot: MockStashSnapshot): void {
    for (const [relPath, letter] of snapshot.staged) {
      state.staged.set(relPath, letter)
    }
    for (const [relPath, patch] of snapshot.stagedDiffs) {
      state.stagedDiffs.set(relPath, patch)
    }
    for (const [relPath, letter] of snapshot.unstaged) {
      state.unstaged.set(relPath, letter)
    }
    for (const [relPath, patch] of snapshot.unstagedDiffs) {
      state.unstagedDiffs.set(relPath, patch)
    }
    for (const relPath of snapshot.untracked) {
      state.untracked.add(relPath)
    }
  }

  function removeSnapshotFromWorktree(state: MockGitRepoState, snapshot: MockStashSnapshot): void {
    for (const [relPath] of snapshot.staged) state.staged.delete(relPath)
    for (const [relPath] of snapshot.stagedDiffs) state.stagedDiffs.delete(relPath)
    for (const [relPath] of snapshot.unstaged) state.unstaged.delete(relPath)
    for (const [relPath] of snapshot.unstagedDiffs) state.unstagedDiffs.delete(relPath)
    for (const relPath of snapshot.untracked) state.untracked.delete(relPath)
  }

  function getStash(state: MockGitRepoState, index: number): MockStash {
    const stash = state.stashes[index]
    if (!stash) {
      throw new Error(`stash@{${index}} is not a valid reference`)
    }
    return stash
  }

  return {
    async status(projectId: string): Promise<GitStatus> {
      return buildStatus(getState(projectId))
    },

    async stage(projectId: string, relPaths: string[]): Promise<void> {
      const state = getState(projectId)
      if (!state.repo) throw new Error('not a git repository')
      for (const relPath of relPaths) {
        const unstaged = state.unstaged.get(relPath)
        if (unstaged !== undefined) {
          if (state.staged.get(relPath) !== 'A') {
            state.staged.set(relPath, unstaged)
          }
          state.unstaged.delete(relPath)
          // The diff payload travels with the change so the diff preview keeps
          // showing it under the section it now lives in.
          const diffPayload = state.unstagedDiffs.get(relPath)
          if (diffPayload !== undefined) {
            state.stagedDiffs.set(relPath, diffPayload)
            state.unstagedDiffs.delete(relPath)
          }
        } else if (state.untracked.has(relPath)) {
          state.untracked.delete(relPath)
          state.staged.set(relPath, 'A')
        }
      }
    },

    async unstage(projectId: string, relPaths: string[]): Promise<void> {
      const state = getState(projectId)
      if (!state.repo) throw new Error('not a git repository')
      for (const relPath of relPaths) {
        const staged = state.staged.get(relPath)
        if (staged === undefined) continue
        state.staged.delete(relPath)
        const diffPayload = state.stagedDiffs.get(relPath)
        state.stagedDiffs.delete(relPath)
        if (staged === 'A') {
          state.untracked.add(relPath)
          state.unstaged.delete(relPath)
        } else {
          state.unstaged.set(relPath, staged)
          if (diffPayload !== undefined) {
            state.unstagedDiffs.set(relPath, diffPayload)
          }
        }
      }
    },

    async discard(
      projectId: string,
      untrackedPaths: string[],
      trackedPaths: string[],
    ): Promise<void> {
      const state = getState(projectId)
      if (!state.repo) throw new Error('not a git repository')
      for (const relPath of untrackedPaths) {
        state.untracked.delete(relPath)
      }
      for (const relPath of trackedPaths) {
        state.unstaged.delete(relPath)
        state.unstagedDiffs.delete(relPath)
      }
    },

    async commit(projectId: string, message: string): Promise<GitCommitResult> {
      const state = getState(projectId)
      if (!state.repo) throw new Error('not a git repository')
      if (!message.trim()) throw new Error('commit message must not be empty')
      if (state.staged.size === 0) {
        throw new Error('nothing to commit, working tree clean')
      }
      // Capture the committed patches for the history view, mirroring what
      // `diff()` would have rendered for these staged entries.
      const files = [...state.staged].map(([relPath, letter]) => ({
        relPath,
        patch: state.stagedDiffs.get(relPath) ?? buildMockPatch(relPath, letter),
      }))
      state.staged.clear()
      // Committed changes no longer differ from HEAD.
      state.stagedDiffs.clear()
      state.commitCount += 1
      // Deterministic pseudo-sha so assertions stay stable across runs.
      const sha = (0x1000000 + state.commitCount * 0x9e3779)
        .toString(16)
        .padStart(7, '0')
      state.log.unshift({
        sha: sha.padEnd(40, '0'),
        shortSha: sha,
        subject: message,
        body: null,
        author: 'Demo User',
        email: 'demo@lite-ide.dev',
        dateMs: Date.now(),
        files,
      })
      return { sha }
    },

    async pull(projectId: string, remote?: string): Promise<void> {
      const state = getState(projectId)
      if (!state.repo) throw new Error('not a git repository')
      if (!state.branch) throw new Error('HEAD is detached')
      if (remote !== undefined) {
        // Mirrors `git pull <remote> <branch>`: works without tracking config
        // but, unlike push -u, does not set the upstream.
        if (!state.remotes.has(remote)) {
          throw new Error(`remote '${remote}' does not exist`)
        }
      } else if (!state.upstream) {
        throw new Error('There is no tracking information for the current branch.')
      }
      state.behindCount = 0
    },

    async push(projectId: string, remote?: string): Promise<void> {
      const state = getState(projectId)
      if (!state.repo) throw new Error('not a git repository')
      if (!state.branch) throw new Error('HEAD is detached')
      if (remote !== undefined && !state.remotes.has(remote)) {
        throw new Error(`remote '${remote}' does not exist`)
      }
      if (remote !== undefined) {
        // Mirrors `git push -u <remote> <branch>`: always re-points upstream
        // at the named remote, even when the branch tracked another one.
        const remoteName = `${remote}/${state.branch}`
        state.upstream = remoteName
        const localBranch = state.branches.find((b) => !b.remote && b.name === state.branch)
        if (localBranch) {
          localBranch.upstream = remoteName
        }
        if (!state.branches.some((b) => b.remote && b.name === remoteName)) {
          state.branches.push({
            name: remoteName,
            current: false,
            remote: true,
            upstream: null,
          })
        }
        state.commitCount = 0
        return
      }
      if (!state.upstream) {
        const remoteName = `origin/${state.branch}`
        state.upstream = remoteName
        const localBranch = state.branches.find((b) => !b.remote && b.name === state.branch)
        if (localBranch) {
          localBranch.upstream = remoteName
        }
        if (!state.branches.some((b) => b.remote && b.name === remoteName)) {
          state.branches.push({
            name: remoteName,
            current: false,
            remote: true,
            upstream: null,
          })
        }
      }
      state.commitCount = 0
    },

    async listRemotes(projectId: string): Promise<GitRemoteInfo[]> {
      const state = getState(projectId)
      if (!state.repo) return []
      return [...state.remotes].map(([name, url]) => ({ name, url }))
    },

    async addRemote(projectId: string, name: string, url: string): Promise<void> {
      const state = getState(projectId)
      if (!state.repo) throw new Error('not a git repository')
      const trimmedName = name.trim()
      const trimmedUrl = url.trim()
      if (!trimmedName || /\s/.test(trimmedName)) {
        throw new Error('remote name must be non-empty without whitespace')
      }
      if (!trimmedUrl) throw new Error('remote URL must not be empty')
      if (state.remotes.has(trimmedName)) {
        throw new Error(`remote ${trimmedName} already exists`)
      }
      state.remotes.set(trimmedName, trimmedUrl)
    },

    async removeRemote(projectId: string, name: string): Promise<void> {
      const state = getState(projectId)
      if (!state.repo) throw new Error('not a git repository')
      if (!state.remotes.delete(name)) {
        throw new Error(`remote '${name}' does not exist`)
      }
    },

    async diff(projectId: string, options: GitDiffOptions): Promise<GitDiffFile[]> {
      const state = getState(projectId)
      if (!state.repo) throw new Error('not a git repository')
      const wanted = options.relPaths
      const files: GitDiffFile[] = []
      // Untracked files have no diff content (mirrors real `git diff`).
      const source = options.staged ? state.staged : state.unstaged
      const payloads = options.staged ? state.stagedDiffs : state.unstagedDiffs
      for (const [relPath, letter] of source) {
        if (wanted && !wanted.includes(relPath)) continue
        // Preset payloads give the demo files realistic patches; everything
        // else falls back to the generic pseudo-patch.
        files.push({
          relPath,
          patch: payloads.get(relPath) ?? buildMockPatch(relPath, letter),
        })
      }
      return files
    },

    async diffEmptyReason(): Promise<GitDiffEmptyReason> {
      return null
    },

    async readBlob(projectId: string, rev: GitBlobRev, relPath: string): Promise<string | null> {
      const state = getState(projectId)
      if (!state.repo) throw new Error('not a git repository')
      if (relPath === METRICS_XLSX_PATH) {
        const blobs = await getMetricsXlsxBlobs()
        if (rev === 'worktree') return blobs.worktree
        if (rev === 'HEAD' || rev === ':0') return blobs.index
      }
      if (relPath === 'assets/architecture.svg') {
        const oldSvg =
          '<svg xmlns="http://www.w3.org/2000/svg" width="360" height="220" viewBox="0 0 360 220">' +
          '<rect width="360" height="220" rx="16" fill="#0f172a"/>' +
          '<rect x="28" y="34" width="120" height="60" rx="10" fill="#1e293b" stroke="#64748b"/>' +
          '<text x="88" y="69" fill="#e2e8f0" font-size="13" text-anchor="middle">Kernel</text>' +
          '<rect x="212" y="34" width="120" height="60" rx="10" fill="#1e293b" stroke="#64748b"/>' +
          '<text x="272" y="69" fill="#e2e8f0" font-size="13" text-anchor="middle">Plugins</text>' +
          '</svg>'
        const newSvg =
          '<svg xmlns="http://www.w3.org/2000/svg" width="360" height="220" viewBox="0 0 360 220">' +
          '<rect width="360" height="220" rx="16" fill="#0f172a"/>' +
          '<rect x="28" y="34" width="120" height="60" rx="10" fill="#1e293b" stroke="#38bdf8" stroke-width="2"/>' +
          '<text x="88" y="69" fill="#f8fafc" font-size="13" text-anchor="middle">Kernel v2</text>' +
          '<rect x="212" y="34" width="120" height="60" rx="10" fill="#1e293b" stroke="#34d399" stroke-width="2"/>' +
          '<text x="272" y="69" fill="#f8fafc" font-size="13" text-anchor="middle">Plugins</text>' +
          '<rect x="120" y="130" width="120" height="52" rx="10" fill="#172554" stroke="#60a5fa"/>' +
          '<text x="180" y="160" fill="#bfdbfe" font-size="12" text-anchor="middle">Image Diff</text>' +
          '</svg>'
        if (rev === 'worktree') return btoa(newSvg)
        if (rev === 'HEAD' || rev === ':0') return btoa(oldSvg)
      }
      return null
    },

    async log(projectId: string, options?: GitLogOptions): Promise<GitCommitInfo[]> {
      const state = getState(projectId)
      if (!state.repo) throw new Error('not a git repository')
      const limit = options?.limit ?? 50
      const skip = options?.skip ?? 0
      return state.log
        .slice(skip, skip + limit)
        .map((c) => ({
          sha: c.sha,
          shortSha: c.shortSha,
          subject: c.subject,
          body: c.body,
          author: c.author,
          email: c.email,
          dateMs: c.dateMs,
        }))
    },

    async show(projectId: string, sha: string, relPaths?: string[]): Promise<GitDiffFile[]> {
      const state = getState(projectId)
      if (!state.repo) throw new Error('not a git repository')
      const commit = state.log.find((c) => c.sha === sha)
      if (!commit) throw new Error(`fatal: bad revision '${sha}'`)
      const wanted = relPaths && relPaths.length > 0 ? new Set(relPaths) : null
      return commit.files
        .filter((f) => !wanted || wanted.has(f.relPath))
        .map((f) => ({ relPath: f.relPath, patch: f.patch }))
    },

    async branches(projectId: string): Promise<GitBranchInfo[]> {
      const state = getState(projectId)
      if (!state.repo) throw new Error('not a git repository')
      return state.branches
        .map((b) => ({ ...b }))
        .sort((a, b) => {
          if (a.current !== b.current) return a.current ? -1 : 1
          if (a.remote !== b.remote) return a.remote ? 1 : -1
          return a.name.localeCompare(b.name)
        })
    },

    async checkoutBranch(
      projectId: string,
      name: string,
      create = false,
    ): Promise<void> {
      const state = getState(projectId)
      if (!state.repo) throw new Error('not a git repository')
      if (!name || name.startsWith('-') || /\s/.test(name)) {
        throw new Error(`invalid branch name '${name}'`)
      }

      if (create) {
        if (state.branches.some((b) => !b.remote && b.name === name)) {
          throw new Error(`fatal: a branch named '${name}' already exists`)
        }
        for (const b of state.branches) b.current = false
        state.branches.push({
          name,
          current: true,
          remote: false,
          upstream: null,
        })
        state.branch = name
        state.upstream = ''
        return
      }

      const localTarget = state.branches.find((b) => !b.remote && b.name === name)
      if (localTarget) {
        for (const b of state.branches) b.current = false
        localTarget.current = true
        state.branch = localTarget.name
        state.upstream = localTarget.upstream ?? ''
        return
      }

      const remoteTarget = state.branches.find((b) => b.remote && b.name === name)
      if (remoteTarget) {
        const slashIdx = name.indexOf('/')
        const localName = slashIdx === -1 ? name : name.slice(slashIdx + 1)
        const existingLocal = state.branches.find((b) => !b.remote && b.name === localName)
        for (const b of state.branches) b.current = false
        if (existingLocal) {
          existingLocal.current = true
          state.branch = existingLocal.name
          state.upstream = existingLocal.upstream ?? ''
        } else {
          state.branches.push({
            name: localName,
            current: true,
            remote: false,
            upstream: remoteTarget.name,
          })
          state.branch = localName
          state.upstream = remoteTarget.name
        }
        return
      }

      throw new Error(`error: pathspec '${name}' did not match any file(s) known to git`)
    },

    async resetMixed(projectId: string, sha: string): Promise<void> {
      const state = getState(projectId)
      if (!state.repo) throw new Error('not a git repository')
      const idx = state.log.findIndex((c) => c.sha === sha)
      if (idx === -1) throw new Error(`fatal: bad revision '${sha}'`)
      // Commits leaving the branch keep their content on disk: surface each
      // touched path as an unstaged modification unless it already carries a
      // worktree state (which mixed reset never overwrites).
      for (const removed of state.log.slice(0, idx)) {
        for (const file of removed.files) {
          const known =
            state.staged.has(file.relPath) ||
            state.unstaged.has(file.relPath) ||
            state.untracked.has(file.relPath)
          if (!known) {
            state.unstaged.set(file.relPath, 'M')
            state.unstagedDiffs.set(file.relPath, file.patch)
          }
        }
      }
      // The index is reset to the target: staged entries fall back into the
      // unstaged section ('A' entries lose their index identity entirely).
      for (const [relPath, letter] of state.staged) {
        if (letter === 'A') {
          state.untracked.add(relPath)
        } else {
          state.unstaged.set(relPath, letter)
          const diffPayload = state.stagedDiffs.get(relPath)
          if (diffPayload !== undefined) state.unstagedDiffs.set(relPath, diffPayload)
        }
      }
      state.staged.clear()
      state.stagedDiffs.clear()
      state.commitCount = Math.max(0, state.commitCount - idx)
      state.log = state.log.slice(idx)
    },

    async createBranchAt(projectId: string, name: string, sha: string): Promise<void> {
      const state = getState(projectId)
      if (!state.repo) throw new Error('not a git repository')
      if (!name || name.startsWith('-') || /\s/.test(name)) {
        throw new Error(`fatal: '${name}' is not a valid branch name`)
      }
      if (!state.log.some((c) => c.sha === sha)) {
        throw new Error(`fatal: bad revision '${sha}'`)
      }
      if (state.branches.some((b) => !b.remote && b.name === name)) {
        throw new Error(`fatal: a branch named '${name}' already exists`)
      }
      state.branches.push({ name, current: false, remote: false, upstream: null })
    },

    async cherryPick(projectId: string, sha: string): Promise<void> {
      const state = getState(projectId)
      if (!state.repo) throw new Error('not a git repository')
      const source = state.log.find((c) => c.sha === sha)
      if (!source) throw new Error(`fatal: bad revision '${sha}'`)
      // A picked commit lands as a fresh commit with identical content; the
      // pseudo-sha stays deterministic like the commit() simulation.
      const sha16 = (0x3000000 + (state.commitCount * 31 + state.log.length) * 0x9e3779)
        .toString(16)
        .padStart(7, '0')
      state.log.unshift({
        ...source,
        sha: sha16.padEnd(40, '0'),
        shortSha: sha16,
        dateMs: Date.now(),
        files: source.files.map((f) => ({ ...f })),
      })
      state.commitCount += 1
    },

    async mergeBranch(projectId: string, branch: string): Promise<void> {
      const state = getState(projectId)
      if (!state.repo) throw new Error('not a git repository')
      const trimmed = branch.trim()
      if (!trimmed || trimmed.startsWith('-') || /\s/.test(trimmed)) {
        throw new Error(`fatal: '${branch}' is not a valid branch name`)
      }
      const target = state.branches.find((b) => b.name === trimmed)
      if (!target) {
        throw new Error(`merge: ${trimmed} - not something we can merge`)
      }
      if (target.current) return
      const sha16 = (0x4000000 + (state.commitCount * 31 + state.log.length) * 0x9e3779)
        .toString(16)
        .padStart(7, '0')
      state.log.unshift({
        sha: sha16.padEnd(40, '0'),
        shortSha: sha16,
        subject: `Merge branch '${trimmed}' into ${state.branch}`,
        body: null,
        author: 'Demo User',
        email: 'demo@example.com',
        dateMs: Date.now(),
        files: [],
      })
      state.commitCount += 1
    },

    async resolveConflict(
      projectId: string,
      relPath: string,
      _side: 'ours' | 'theirs',
    ): Promise<void> {
      const state = getState(projectId)
      if (!state.repo) throw new Error('not a git repository')
      state.unstaged.delete(relPath)
      state.staged.set(relPath, 'M')
    },

    async abortMerge(projectId: string): Promise<void> {
      const state = getState(projectId)
      if (!state.repo) throw new Error('not a git repository')
    },

    async stashAll(projectId: string, message?: string): Promise<void> {
      const state = getState(projectId)
      if (!state.repo) throw new Error('not a git repository')
      const snapshot = captureSnapshot(state)
      if (
        snapshot.staged.length === 0 &&
        snapshot.unstaged.length === 0 &&
        snapshot.untracked.length === 0
      ) {
        // Nothing to save: real git prints "No local changes to save" and
        // exits with code 0, so this is a silent no-op.
        return
      }
      const trimmed = message?.trim()
      const subject = trimmed
        ? `On ${state.branch}: ${trimmed}`
        : `WIP on ${state.branch}: mock stash snapshot`
      state.stashes.unshift({ message: subject, date: MOCK_STASH_DATE, snapshot })
      removeSnapshotFromWorktree(state, snapshot)
    },

    async stashPaths(projectId: string, relPaths: string[]): Promise<void> {
      const state = getState(projectId)
      if (!state.repo) throw new Error('not a git repository')
      const wanted = new Set(relPaths)
      const snapshot: MockStashSnapshot = {
        staged: [...state.staged].filter(([relPath]) => wanted.has(relPath)),
        stagedDiffs: [...state.stagedDiffs].filter(([relPath]) => wanted.has(relPath)),
        unstaged: [...state.unstaged].filter(([relPath]) => wanted.has(relPath)),
        unstagedDiffs: [...state.unstagedDiffs].filter(([relPath]) => wanted.has(relPath)),
        untracked: [...state.untracked].filter((relPath) => wanted.has(relPath)),
      }
      if (
        snapshot.staged.length === 0 &&
        snapshot.unstaged.length === 0 &&
        snapshot.untracked.length === 0
      ) {
        // Nothing matched: real git prints "No local changes to save" and
        // succeeds without creating a stash entry.
        return
      }
      state.stashes.unshift({
        message: `WIP on ${state.branch}: stashed ${snapshot.staged.length + snapshot.unstaged.length + snapshot.untracked.length} path(s)`,
        date: MOCK_STASH_DATE,
        snapshot,
      })
      removeSnapshotFromWorktree(state, snapshot)
    },

    async stashList(projectId: string): Promise<GitStashEntry[]> {
      const state = getState(projectId)
      // Mirrors the Rust backend: folders outside version control resolve to
      // an empty stack instead of an error.
      if (!state.repo) return []
      return state.stashes.map((stash, index) => ({
        index,
        refName: `stash@{${index}}`,
        message: stash.message,
        date: stash.date,
      }))
    },

    async stashRestore(projectId: string, index: number): Promise<void> {
      const state = getState(projectId)
      if (!state.repo) throw new Error('not a git repository')
      // Apply-only: the entry stays in the stack so it can be re-applied or
      // dropped explicitly (mirrors real `git stash apply`).
      const stash = getStash(state, index)
      restoreSnapshot(state, stash.snapshot)
    },

    async stashDrop(projectId: string, index: number): Promise<void> {
      const state = getState(projectId)
      if (!state.repo) throw new Error('not a git repository')
      getStash(state, index)
      state.stashes.splice(index, 1)
    },
  }
}
