export interface ProjectInfo {
  id: string
  name: string
  rootPath: string
}

export interface DirEntry {
  name: string
  relPath: string
  isDir: boolean
  size: number
  modifiedMs: number
  ignored: boolean
  hidden: boolean
}

export interface FileMeta {
  projectId: string
  relPath: string
  name: string
  ext: string
  size: number
  modifiedMs: number
  mime: string
  isBinary: boolean
  encoding: string
}

export interface TextPayload {
  content: string
  totalBytes: number
  loadedBytes: number
  truncated: boolean
  lineCount: number
  encoding: string
}

export interface WriteTextResult {
  meta: FileMeta
  lineCount: number
  writtenBytes: number
}

/**
 * Result of writing text back to a dropped file's original absolute path.
 * Unlike {@link WriteTextResult} it carries no project-scoped FileMeta: the
 * file lives outside any project root.
 */
export interface WriteExternalResult {
  size: number
  modifiedMs: number
  encoding: string
  lineCount: number
  writtenBytes: number
}

export interface FsDelta {
  projectId: string
  affectedDirs: string[]
  affectedPaths: string[]
  overflow: boolean
}

export interface PickFolderOptions {
  title?: string
}

/**
 * Manifest of an installable external plugin (`plugin.json` inside the plugin
 * folder). Two entry formats are supported:
 *
 * - `classic` (default): a plain script registering through the injected
 *   `liteide.plugin({...})` global at load time (samples' `main.js`).
 * - `bundle`: a CommonJS single file built from ordinary ES imports; shared
 *   modules (`solid-js`, workspace packages, the `liteide` host API) stay
 *   external and are injected by the plugin loader's require table.
 */
export interface PluginManifest {
  /**
   * Unique id: ASCII letters, digits, `-`, `_` and internal `.` (also the
   * folder name; leading/trailing dots rejected).
   */
  id: string
  name: string
  version: string
  description?: string
  author?: string
  /** Entry script filename inside the plugin folder; defaults to `main.js`. */
  main?: string
  /** Entry format; absent or `classic` = plain script, `bundle` = CJS file. */
  format?: 'classic' | 'bundle'
  /** Stylesheet asset filename; injected as a `<style>` tag while the plugin runs. */
  css?: string
  /** Lazy script chunks: logical name → asset filename, eval'd on `liteide.loadChunk(name)`. */
  chunks?: Record<string, string>
  /** Host plugin API version required by the plugin (bundle plugins set 2). */
  api?: number
}

/** A plugin installed in the backend-managed plugins directory. */
export interface InstalledPlugin {
  manifest: PluginManifest
  /** Folder name inside the managed plugins root. */
  dirName: string
  installedMs: number
  /** Set when the folder exists but its manifest failed validation. */
  error?: string | null
}

export interface PluginListResult {
  /** Absolute path of the managed plugins root; null on the browser demo backend. */
  rootPath: string | null
  plugins: InstalledPlugin[]
}

/** A catalog entry available for one-click install (built-in samples). */
export interface CatalogPlugin {
  manifest: PluginManifest
}

export interface PickSavePathOptions {
  title?: string
  outsideProjectMessage?: string
}

/** One streamed output frame of a terminal session. */
export type TerminalEvent =
  | {
      type: 'data'
      /** Base64-encoded PTY bytes (UTF-8 boundaries are never split). */
      base64: string
    }
  | {
      type: 'exit'
      /** Process exit code; -1 when unknown (e.g. killed by the host). */
      code: number
    }

export interface TerminalSpawnOptions {
  /** Initial terminal size in character cells. */
  cols: number
  rows: number
  /**
   * Receives streamed output and the exit notification. Invoked from backend
   * threads — keep the handler cheap and route into the UI through the
   * subscriber instead of touching DOM synchronously.
   */
  onEvent(event: TerminalEvent): void
}

export interface TerminalSessionHandle {
  sessionId: string
  /** Human-readable shell name reported by the backend (e.g. "pwsh"). */
  shellLabel: string
}

/**
 * Interactive terminal (PTY) operations for one opened project, optional like
 * `pickSavePath`. The session shell always starts in the project root; the
 * backend resolves the real path from the project id, never from client input.
 */
export interface TerminalCapabilities {
  /** Spawns the project's shell session and starts streaming output. */
  terminalSpawn(projectId: string, options: TerminalSpawnOptions): Promise<TerminalSessionHandle>
  /** Writes typed input bytes (UTF-8) to the session. */
  terminalWrite(sessionId: string, data: string): Promise<void>
  /** Resizes the PTY to the given character cell size. */
  terminalResize(sessionId: string, cols: number, rows: number): Promise<void>
  /** Kills the session; idempotent for unknown ids. */
  terminalKill(sessionId: string): Promise<void>
}

/** One changed path from `git status --porcelain`. Letters follow git's XY alphabet. */
export interface GitFileStatus {
  /** Index (staged) status letter: ' ', 'M', 'A', 'D', 'R', 'C', 'U' or '?'. */
  x: string
  /** Worktree (unstaged) status letter, same alphabet as `x`. */
  y: string
  relPath: string
  /** Original path for renames/copies. */
  origPath?: string | null
}

export interface GitStatus {
  /** False when the project folder is not inside a git work tree. */
  repo: boolean
  /** Current branch name; null on a detached HEAD. */
  branch: string | null
  upstream: string | null
  ahead: number
  behind: number
  entries: GitFileStatus[]
  /** True when a merge, cherry-pick, or revert is currently in progress. */
  merging?: boolean
}

export interface GitCommitResult {
  sha: string
}

/** Per-file patch text from `git diff` (unified format, no color codes). */
export interface GitDiffFile {
  relPath: string
  patch: string
}

export interface GitDiffOptions {
  /** True for staged changes (`git diff --staged`), false for worktree changes. */
  staged: boolean
  /** Optional path filter; omit for every changed file. */
  relPaths?: string[]
}

/** Diagnostic reason why `diff` returned no hunks for a modified file. */
export type GitDiffEmptyReason = 'eol' | null

/**
 * Which snapshot a blob read targets: the HEAD commit, the index (stage 0,
 * the "staged" content), the worktree file on disk, or a commit SHA (optionally
 * suffixed with `^` for its first parent).
 */
export type GitBlobRev = 'HEAD' | ':0' | 'worktree' | (string & {})

export interface GitBranchInfo {
  name: string
  /** True for the currently checked-out branch. */
  current: boolean
  /** True for remote tracking branches (e.g. `origin/main`). */
  remote: boolean
  /** Configured upstream tracking branch for local branches, if any. */
  upstream?: string | null
  /** Path of another git worktree where this local branch is currently checked out, if any. */
  worktreePath?: string | null
}

/** One configured git remote, e.g. `origin` pointing at its fetch URL. */
export interface GitRemoteInfo {
  /** Remote name, e.g. `origin`. */
  name: string
  /** Fetch URL of the remote (https:// or git@ ssh form). */
  url: string
}

/** One entry from `git stash list`; `index` 0 is the newest entry. */
export interface GitStashEntry {
  index: number
  /** Reflog selector, e.g. `stash@{0}`. */
  refName: string
  /** Stash subject line ("WIP on main: abc1234 msg" or "On main: msg"). */
  message: string
  /** Relative committer date for display, e.g. "2 hours ago". */
  date: string
}

/** One commit from `git log` on the current branch, newest first. */
export interface GitCommitInfo {
  /** Full commit SHA. */
  sha: string
  /** Abbreviated SHA for display (git picks the unambiguous length). */
  shortSha: string
  /** First paragraph (subject line) of the commit message. */
  subject: string
  /** Remaining commit message body, if any. */
  body?: string | null
  author: string
  email: string
  /** Author time in epoch milliseconds. */
  dateMs: number
}

export interface GitLogOptions {
  /** Maximum number of commits to return (default 50). */
  limit?: number
  /** Number of newer commits to skip, for pagination. */
  skip?: number
}

/**
 * Version-control operations for one opened project. Implementations must
 * scope every call to the project and only accept project-relative paths.
 */
export interface GitBackend {
  status(projectId: string): Promise<GitStatus>
  stage(projectId: string, relPaths: string[]): Promise<void>
  unstage(projectId: string, relPaths: string[]): Promise<void>
  /**
   * Reverts worktree changes: untracked paths are deleted, tracked paths are
   * restored from the index. Staged-only changes are not touched.
   */
  discard(
    projectId: string,
    untrackedPaths: string[],
    trackedPaths: string[],
  ): Promise<void>
  commit(projectId: string, message: string): Promise<GitCommitResult>
  /**
   * Pulls the current branch from its upstream. With `remote`, pulls that
   * remote's copy of the current branch instead (`git pull <remote> <branch>`).
   */
  pull(projectId: string, remote?: string): Promise<void>
  /**
   * Pushes the current branch to its upstream. With `remote`, pushes to that
   * remote (`git push -u <remote> <branch>`), setting it as upstream when the
   * branch has none.
   */
  push(projectId: string, remote?: string): Promise<void>
  /** Configured remotes (name + fetch URL); empty outside a repository. */
  listRemotes(projectId: string): Promise<GitRemoteInfo[]>
  /** Registers a new remote (`git remote add <name> <url>`). */
  addRemote(projectId: string, name: string, url: string): Promise<void>
  /** Deletes a remote (`git remote remove <name>`). */
  removeRemote(projectId: string, name: string): Promise<void>
  /** Unified per-file patches for staged or worktree changes (empty when clean). */
  diff(projectId: string, options: GitDiffOptions): Promise<GitDiffFile[]>
  /**
   * Diagnoses why `diff` returned an empty patch for a single path that
   * `status` still reports as modified (e.g. `'eol'` for line-ending /
   * `core.autocrlf` normalization).
   */
  diffEmptyReason?(
    projectId: string,
    options: { staged: boolean; relPath: string },
  ): Promise<GitDiffEmptyReason>
  /**
   * Raw file bytes (base64) from the requested snapshot. Resolves to null
   * when the path does not exist there (e.g. a file added in the worktree
   * read at HEAD). Backs binary comparisons such as spreadsheet diffs.
   */
  readBlob(projectId: string, rev: GitBlobRev, relPath: string): Promise<string | null>
  /**
   * Recent commits on the current branch, newest first. A folder outside
   * version control — or a repository without any commits yet — resolves to
   * an empty list rather than an error.
   */
  log(projectId: string, options?: GitLogOptions): Promise<GitCommitInfo[]>
  /**
   * Per-file patches introduced by one commit. Paths narrow the result;
   * merge commits resolve to an empty list (combined diffs are not shown).
   */
  show(projectId: string, sha: string, relPaths?: string[]): Promise<GitDiffFile[]>
  branches(projectId: string): Promise<GitBranchInfo[]>
  checkoutBranch(projectId: string, name: string, create?: boolean): Promise<void>
  /**
   * Moves the current branch to `sha` (git reset --mixed): the index follows
   * the target commit while every difference stays in the worktree as
   * unstaged changes — commits after `sha` leave the branch but keep their
   * content on disk.
   */
  resetMixed(projectId: string, sha: string): Promise<void>
  /** Creates a local branch pointing at `sha` without switching to it. */
  createBranchAt(projectId: string, name: string, sha: string): Promise<void>
  /** Applies commit `sha` as a new commit on top of the current branch. */
  cherryPick(projectId: string, sha: string): Promise<void>
  /** Merges `branch` into the current branch (`git merge --no-edit <branch>`). */
  mergeBranch(projectId: string, branch: string): Promise<void>
  /** Resolves a conflicted path with `--ours` or `--theirs` and stages it. */
  resolveConflict(projectId: string, relPath: string, side: 'ours' | 'theirs'): Promise<void>
  /** Aborts an in-progress merge, cherry-pick, or revert. */
  abortMerge(projectId: string): Promise<void>
  /** Stashes all tracked + untracked changes; optional stash message. */
  stashAll(projectId: string, message?: string): Promise<void>
  /** Stashes only the given paths' changes (tracked and untracked). */
  stashPaths(projectId: string, relPaths: string[]): Promise<void>
  /** The project's stash stack, newest entry first. */
  stashList(projectId: string): Promise<GitStashEntry[]>
  /** Applies the stash entry to the worktree without removing it (git stash apply). */
  stashRestore(projectId: string, index: number): Promise<void>
  /** Removes a stash entry without applying it (git stash drop). */
  stashDrop(projectId: string, index: number): Promise<void>
}

/**
 * The frontend↔backend workspace contract. Terminal operations are composed
 * in as optional capability members (see {@link TerminalCapabilities}).
 */
export interface WorkspaceBackend extends Partial<TerminalCapabilities> {
  readonly kind: 'tauri' | 'mock'
  openProject(path: string, onFsEvent: (delta: FsDelta) => void): Promise<ProjectInfo>
  closeProject(projectId: string): Promise<void>
  listDir(projectId: string, relPath: string): Promise<DirEntry[]>
  statPreview(projectId: string, relPath: string): Promise<FileMeta>
  readText(projectId: string, relPath: string, maxBytes?: number): Promise<TextPayload>
  writeText(
    projectId: string,
    relPath: string,
    content: string,
    encoding?: string,
  ): Promise<WriteTextResult>
  createFile(projectId: string, relPath: string): Promise<FileMeta>
  createDir(projectId: string, relPath: string): Promise<DirEntry>
  renamePath(projectId: string, oldRelPath: string, newRelPath: string): Promise<DirEntry>
  deletePath(projectId: string, relPath: string): Promise<void>
  pickFolder(options?: PickFolderOptions): Promise<string | null>
  /**
   * Desktop-only: opens a native save dialog rooted at the project folder and
   * resolves to the chosen location relative to the project root, or null when
   * the user cancels (or picks a path outside the project). Browser backends
   * omit this capability; callers fall back to inline path entry.
   */
  pickSavePath?(
    projectId: string,
    suggestedName: string,
    options?: PickSavePathOptions,
  ): Promise<string | null>
  resolveFileUrl?(projectId: string, relPath: string): string
  /**
   * Desktop-only: reveals the given project entry in the OS file manager —
   * files are selected inside their parent folder; directories open in place
   * (Windows/Linux) or are revealed in their parent (macOS).
   * Browser/demo backends may resolve as a no-op.
   */
  revealInFileManager?(projectId: string, relPath: string): Promise<void>

  // ---- Dropped external files (app-level, optional like pickSavePath) ----

  /**
   * Registers a drag-dropped file's absolute path for this app session so it
   * may afterwards be read ({@link readExternal}) and written back
   * ({@link writeExternalFile}). Desktop backends implement it; browser/demo
   * backends keep an in-memory set so the direct-save flow stays testable.
   */
  registerExternalPath?(absPath: string): Promise<void>
  /**
   * Desktop-only: reads a registered drop path's bytes to build the in-memory
   * File behind an external tab. The raw payload packs the file's mtime (u64
   * little-endian) ahead of the file bytes, so invoke resolves an ArrayBuffer
   * without base64 overhead.
   */
  readExternal?(absPath: string): Promise<ArrayBuffer>
  /**
   * Writes text back to a registered drop path's original file (direct save of
   * an editable external buffer). Backends without it leave external buffers on
   * the save-as flow. When `expectedModifiedMs` is provided, desktop backends
   * refuse to write once the file changed on disk since that timestamp, so an
   * external editor's changes are never silently overwritten; browser/demo
   * backends may ignore it (their files are memory snapshots).
   */
  writeExternalFile?(
    absPath: string,
    content: string,
    encoding?: string,
    expectedModifiedMs?: number,
  ): Promise<WriteExternalResult>
  /**
   * Browser/demo backends only: resolves a constructed File's fake origin path
   * (dropped OS files carry none). Desktop uses native drag-drop events for
   * real paths instead; absent here, drops stay anonymous and save-as applies.
   */
  getDroppedFilePath?(file: File): string | null
  // ---- External plugin management (app-level, optional like pickSavePath) ----

  /** Installed external plugins; absent when the backend lacks plugin support. */
  pluginList?(): Promise<PluginListResult>
  /** Installs a plugin from a local folder containing `plugin.json` (desktop). */
  pluginInstallFromPath?(sourcePath: string): Promise<InstalledPlugin>
  /** Installs a built-in catalog plugin by id (desktop & demo backends). */
  pluginInstallFromCatalog?(catalogId: string): Promise<InstalledPlugin>
  /**
   * Installs a plugin from a GitHub repository URL (`owner/repo` or
   * `https://github.com/owner/repo[/tree/<ref>[/<subdir>]]`; desktop &
   * demo backends).
   */
  pluginInstallFromGithub?(url: string): Promise<InstalledPlugin>
  /** Removes an installed plugin folder. */
  pluginUninstall?(pluginId: string): Promise<void>
  /** Entry script source of an installed plugin, ready for evaluation. */
  pluginReadEntry?(pluginId: string): Promise<string>
  /** Text asset (stylesheet or script chunk) of an installed plugin. */
  pluginReadAsset?(pluginId: string, fileName: string): Promise<string>
  /** Installable catalog; absent when the backend ships no catalog. */
  pluginCatalog?(): Promise<CatalogPlugin[]>
}
