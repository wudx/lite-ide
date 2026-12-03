import type { AppKernel, ProjectScope } from '@lite-ide/kernel'
import { ConfirmDialogKey } from './dialogs'
import {
  EditorBufferKey,
  isUntitledPath,
  isVirtualPath,
  untitledDisplayNameOf,
} from './editor-buffers'
import { ExternalFilesKey, isExternalPath } from './external-files'
import { getI18n, type TranslateFn } from './i18n'
import { ProjectSelectionKey, WorkspaceBackendKey, type ProjectSelectionService } from './services'

const MAX_DETAIL_ITEMS = 5

export interface SaveAsResult {
  ok: boolean
  error: string | null
}

/**
 * Name offered when saving a virtual buffer: its tab name (for a dropped file
 * that is the file's own name), else the "Untitled-N" default.
 */
export function virtualDisplayName(
  selection: Pick<ProjectSelectionService, 'openTabs'>,
  relPath: string,
): string {
  const tabName = selection.openTabs().find((t) => t.relPath === relPath)?.name
  if (tabName) return tabName
  return isUntitledPath(relPath) ? untitledDisplayNameOf(relPath) : relPath
}

/**
 * Parses a user-typed save target relative to the project root. Accepts a
 * plain file name ("notes.md") or a nested path ("src/components/notes.md");
 * backslashes and duplicated separators are normalized to "/". Returns the
 * { dir, name } split, or an error message when any segment is invalid.
 */
export function parseSaveTarget(
  rawName: string,
  t: TranslateFn = getI18n().t,
): { dir: string; name: string } | string {
  const cleaned = rawName.trim().replace(/\\/g, '/').replace(/\/{2,}/g, '/')
  if (!cleaned || cleaned === '/') {
    return t('saveAs.error.emptyName')
  }
  if (cleaned.startsWith('/')) {
    return t('saveAs.error.relativePath')
  }

  const idx = cleaned.lastIndexOf('/')
  const dir = idx === -1 ? '' : cleaned.slice(0, idx)
  const name = cleaned.slice(idx + 1)

  for (const seg of [...(dir ? dir.split('/') : []), name]) {
    if (!seg || seg === '.' || seg === '..') {
      return t('saveAs.error.invalidSegments')
    }
    // eslint-disable-next-line no-control-regex
    if (/[<>:"|?*\x00-\x1f]/.test(seg)) {
      return t('saveAs.error.invalidChars')
    }
  }
  return { dir, name }
}

/**
 * Saves an untitled or external buffer under a user-chosen path inside the
 * project. Missing parent directories are created best-effort; the backend
 * createFile remains the source of truth and surfaces real failures. On save
 * failure the buffer and tab roll back to the virtual path so the popover
 * stays usable.
 */
export async function saveUntitledAs(
  kernel: AppKernel,
  scope: ProjectScope,
  untitledRelPath: string,
  rawName: string,
): Promise<SaveAsResult> {
  const i18n = getI18n(kernel)
  const buffers = scope.tryGet(EditorBufferKey)
  if (!buffers || !isVirtualPath(untitledRelPath)) {
    return { ok: false, error: i18n.t('saveAs.error.notUntitled') }
  }
  if (!buffers.getBuffer(untitledRelPath)) {
    return { ok: false, error: i18n.t('saveAs.error.missingUntitled') }
  }

  const parsed = parseSaveTarget(rawName, i18n.t)
  if (typeof parsed === 'string') {
    return { ok: false, error: parsed }
  }
  const targetRel = parsed.dir ? `${parsed.dir}/${parsed.name}` : parsed.name
  return saveUntitledToRelPath(kernel, scope, untitledRelPath, targetRel)
}

/** Core save routine for an already-validated project-relative target path. */
async function saveUntitledToRelPath(
  kernel: AppKernel,
  scope: ProjectScope,
  untitledRelPath: string,
  targetRel: string,
): Promise<SaveAsResult> {
  const i18n = getI18n(kernel)
  const buffers = scope.tryGet(EditorBufferKey)
  const selection = scope.get(ProjectSelectionKey)
  if (!buffers || !isVirtualPath(untitledRelPath)) {
    return { ok: false, error: i18n.t('saveAs.error.notUntitled') }
  }
  if (!buffers.getBuffer(untitledRelPath)) {
    return { ok: false, error: i18n.t('saveAs.error.missingUntitled') }
  }

  const backend = kernel.get(WorkspaceBackendKey)
  try {
    const dir = targetRel.includes('/') ? targetRel.slice(0, targetRel.lastIndexOf('/')) : ''
    if (dir) {
      // Create missing parents one level at a time; both backends only
      // create a single level. AlreadyExists-style failures are fine here —
      // createFile below is the authoritative check.
      let cursor = ''
      for (const seg of dir.split('/')) {
        cursor = cursor ? `${cursor}/${seg}` : seg
        await backend.createDir(scope.id, cursor).catch(() => {})
      }
    }
    await backend.createFile(scope.id, targetRel)
    if (selection.openTabs().some((t) => t.relPath === targetRel)) {
      // createFile succeeded, so the file did not exist, yet a tab holds its
      // path: that is a tab for a file deleted from disk. Writing there would
      // silently displace its buffer, so back off and leave the path to it.
      await backend.deletePath(scope.id, targetRel).catch(() => {})
      return { ok: false, error: i18n.t('saveAs.error.alreadyOpen') }
    }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }

  // Write before moving the tab. The buffer turns file-backed and enters its
  // saving state in the same synchronous step, so no watcher delta can reload
  // it from the empty file createFile just made; and if the write fails the
  // selection is untouched (only the buffer rolls back to its virtual path).
  buffers.renamePaths(untitledRelPath, targetRel, false)
  if (!(await buffers.saveBuffer(targetRel))) {
    const saveError = buffers.getBuffer(targetRel)?.saveError
    buffers.renamePaths(targetRel, untitledRelPath, false)
    // createFile already made the (still empty) target: remove it so the
    // user can retry with the same name instead of hitting "already exists".
    await backend.deletePath(scope.id, targetRel).catch(() => {})
    return { ok: false, error: saveError ?? i18n.t('saveAs.error.saveFailed') }
  }

  await selection.renamePaths(untitledRelPath, targetRel, false)
  // File-backed now: the dropped snapshot behind an external buffer is spent.
  if (isExternalPath(untitledRelPath)) {
    scope.tryGet(ExternalFilesKey)?.release(untitledRelPath)
  }
  return { ok: true, error: null }
}

/**
 * Entry point for saving an untitled or external buffer. On desktop (where the
 * backend offers a native save dialog) the OS file picker opens rooted at the
 * project folder and the chosen location is saved to. In the browser (mock
 * backend) it falls back to the inline save-as popover. Resolves to the
 * project path the buffer was saved under, or null when it was not saved.
 */
export async function requestUntitledSave(
  kernel: AppKernel,
  scope: ProjectScope,
  untitledRelPath: string,
): Promise<string | null> {
  const backend = kernel.get(WorkspaceBackendKey)
  const selection = scope.get(ProjectSelectionKey)

  if (backend.pickSavePath) {
    const i18n = getI18n(kernel)
    const picked = await backend.pickSavePath(
      scope.id,
      virtualDisplayName(selection, untitledRelPath),
      {
        title: i18n.t(
          isExternalPath(untitledRelPath) ? 'dialog.saveExternalTitle' : 'dialog.saveUntitledTitle',
        ),
        outsideProjectMessage: i18n.t('dialog.saveOutsideProject'),
      },
    )
    if (!picked) return null
    const result = await saveUntitledToRelPath(kernel, scope, untitledRelPath, picked)
    if (result.ok) return picked
    // Surface the failure in the inline popover so the user can retry.
    selection.requestSaveAs(untitledRelPath, result.error)
    return null
  }

  selection.requestSaveAs(untitledRelPath)
  return null
}

function baseNameOf(relPath: string): string {
  const normalized = relPath.replace(/\\/g, '/')
  const idx = normalized.lastIndexOf('/')
  return idx === -1 ? normalized : normalized.slice(idx + 1)
}

/**
 * File name in an unsaved-changes prompt: real files by their name, virtual
 * buffers by their tab name ("hello.txt"), so the "untitled:<n>" /
 * "external:<n>" keys never reach the user.
 */
function displayNameOf(
  selection: Pick<ProjectSelectionService, 'openTabs'>,
  relPath: string,
): string {
  return isVirtualPath(relPath) ? virtualDisplayName(selection, relPath) : baseNameOf(relPath)
}

/** Entry in an unsaved-changes details list: same rule, real files by path. */
function displayPathOf(
  selection: Pick<ProjectSelectionService, 'openTabs'>,
  relPath: string,
): string {
  return isVirtualPath(relPath) ? virtualDisplayName(selection, relPath) : relPath
}

function formatDetails(paths: string[], t: TranslateFn): string[] {
  if (paths.length <= MAX_DETAIL_ITEMS) return paths
  const head = paths.slice(0, MAX_DETAIL_ITEMS)
  head.push(t('confirm.andMore', { count: paths.length - MAX_DETAIL_ITEMS }))
  return head
}

async function confirmAndCloseTabs(
  kernel: AppKernel,
  scope: ProjectScope,
  targetPaths: string[],
  keepRelPath?: string,
): Promise<boolean> {
  if (targetPaths.length === 0) return true

  const i18n = getI18n(kernel)
  const selection = scope.get(ProjectSelectionKey)
  const buffers = scope.tryGet(EditorBufferKey)
  const dialogs = kernel.tryGet(ConfirmDialogKey)
  const dirtyTargets = buffers ? targetPaths.filter((p) => buffers.isDirty(p)) : []
  // Saving may move a buffer: a virtual path lands on the chosen project path.
  const savedPaths = new Map<string, string>()

  if (dirtyTargets.length > 0) {
    if (!dialogs) return false
    const single = dirtyTargets.length === 1
    const choice = await dialogs.confirm({
      title: i18n.t('confirm.unsavedTitle'),
      message: single
        ? i18n.t('confirm.closeTabs.messageOne', {
            name: displayNameOf(selection, dirtyTargets[0]),
          })
        : i18n.t('confirm.closeTabs.messageMany', { count: dirtyTargets.length }),
      details: formatDetails(
        dirtyTargets.map((p) => displayPathOf(selection, p)),
        i18n.t,
      ),
      actions: [
        {
          id: 'save',
          label: single ? i18n.t('confirm.closeTabs.saveOne') : i18n.t('confirm.closeTabs.saveMany'),
          variant: 'primary',
        },
        {
          id: 'discard',
          label: single
            ? i18n.t('confirm.closeTabs.dontSave')
            : i18n.t('confirm.closeTabs.discardClose'),
          variant: 'danger',
        },
        { id: 'cancel', label: i18n.t('common.cancel'), variant: 'secondary' },
      ],
      cancelId: 'cancel',
    })

    if (choice === 'cancel') return false
    if (choice === 'save' && buffers) {
      for (const path of dirtyTargets) {
        const savedPath = await requestSaveFile(kernel, scope, path)
        if (!savedPath) {
          await selection.selectFile(path)
          return false
        }
        savedPaths.set(path, savedPath)
      }
    }
  }

  if (keepRelPath !== undefined) {
    await selection.closeOtherTabs(keepRelPath)
  } else {
    selection.closeAllTabs()
  }

  const externals = scope.tryGet(ExternalFilesKey)
  for (const path of targetPaths) {
    buffers?.discardBuffer(savedPaths.get(path) ?? path)
    externals?.release(path)
  }
  return true
}

/**
 * Saves one open buffer: regular files write in place, external buffers with
 * a captured origin path write straight back to their dropped file (a failed
 * write falls back to the save-as popover so the content stays rescuable),
 * and untitled / anonymous external buffers go through save-as (native
 * dialog on desktop, inline popover in the browser). Resolves to the project
 * path the buffer lives at afterwards — the chosen path after a save-as — or
 * null when nothing was saved, so close flows abort cleanly.
 */
export async function requestSaveFile(
  kernel: AppKernel,
  scope: ProjectScope,
  relPath: string,
): Promise<string | null> {
  const i18n = getI18n(kernel)
  const buffers = scope.tryGet(EditorBufferKey)
  const dialogs = kernel.tryGet(ConfirmDialogKey)
  const buf = buffers?.getBuffer(relPath)
  if (!buf || !buffers || buf.readOnly || buf.saving) {
    return null
  }

  if (isExternalPath(relPath) && buf.originPath && kernel.get(WorkspaceBackendKey).writeExternalFile) {
    if (await buffers.saveExternalBuffer(relPath)) {
      return relPath
    }
    // 写回失败（原文件被删/移动等）：连同错误一起转另存为弹层，
    // 用户可以换一个项目内路径把内容救回来。
    scope
      .get(ProjectSelectionKey)
      .requestSaveAs(relPath, buffers.getBuffer(relPath)?.saveError ?? undefined)
    return null
  }

  if (isVirtualPath(relPath)) {
    return requestUntitledSave(kernel, scope, relPath)
  }

  if (buf.conflict === 'none') {
    return (await buffers.saveBuffer(relPath)) ? relPath : null
  }

  if (dialogs) {
    const choice = await dialogs.confirm({
      title:
        buf.conflict === 'deleted'
          ? i18n.t('confirm.conflict.deletedTitle')
          : i18n.t('confirm.conflict.modifiedTitle'),
      message:
        buf.conflict === 'deleted'
          ? i18n.t('confirm.conflict.deletedMessage', { path: buf.relPath })
          : i18n.t('confirm.conflict.modifiedMessage', { path: buf.relPath }),
      actions: [
        {
          id: 'overwrite',
          label:
            buf.conflict === 'deleted'
              ? i18n.t('confirm.conflict.recreateSave')
              : i18n.t('confirm.conflict.overwriteDisk'),
          variant: 'primary',
        },
        { id: 'cancel', label: i18n.t('common.cancel'), variant: 'secondary' },
      ],
      cancelId: 'cancel',
    })
    if (choice !== 'overwrite') return null
  }

  return (await buffers.overwriteConflict(relPath)) ? relPath : null
}

export async function requestRevertFile(
  kernel: AppKernel,
  scope: ProjectScope,
  relPath: string,
): Promise<boolean> {
  const i18n = getI18n(kernel)
  const buffers = scope.tryGet(EditorBufferKey)
  const dialogs = kernel.tryGet(ConfirmDialogKey)
  const buf = buffers?.getBuffer(relPath)
  // Revert reloads from disk, which virtual buffers do not have.
  if (!buf || !buffers || !buf.dirty || isVirtualPath(relPath)) {
    return false
  }

  if (dialogs) {
    const choice = await dialogs.confirm({
      title: i18n.t('confirm.revert.title'),
      message: i18n.t('confirm.revert.message', { path: buf.relPath }),
      actions: [
        { id: 'revert', label: i18n.t('confirm.revert.action'), variant: 'danger' },
        { id: 'cancel', label: i18n.t('common.cancel'), variant: 'secondary' },
      ],
      cancelId: 'cancel',
    })
    if (choice !== 'revert') return false
  }

  await buffers.reloadBuffer(relPath)
  return true
}

export async function requestCloseTab(
  kernel: AppKernel,
  scope: ProjectScope,
  relPath: string,
): Promise<boolean> {
  const i18n = getI18n(kernel)
  const selection = scope.get(ProjectSelectionKey)
  const buffers = scope.tryGet(EditorBufferKey)
  const dialogs = kernel.tryGet(ConfirmDialogKey)

  if (buffers?.isDirty(relPath)) {
    if (!dialogs) return false
    const choice = await dialogs.confirm({
      title: i18n.t('confirm.unsavedTitle'),
      message: i18n.t('confirm.closeTab.message', { name: displayNameOf(selection, relPath) }),
      details: [displayPathOf(selection, relPath)],
      actions: [
        { id: 'save', label: i18n.t('confirm.closeTab.save'), variant: 'primary' },
        { id: 'discard', label: i18n.t('confirm.closeTab.dontSave'), variant: 'danger' },
        { id: 'cancel', label: i18n.t('common.cancel'), variant: 'secondary' },
      ],
      cancelId: 'cancel',
    })

    if (choice === 'cancel') return false
    if (choice === 'save') {
      // A save-as moves the tab to its new project path: close that one.
      // A direct write-back (external buffer with an origin path) keeps the
      // external tab: close it and drop the spent dropped-file snapshot.
      const savedPath = await requestSaveFile(kernel, scope, relPath)
      if (!savedPath) return false
      await selection.closeTab(savedPath)
      buffers?.discardBuffer(savedPath)
      scope.tryGet(ExternalFilesKey)?.release(savedPath)
      return true
    }
  }

  await selection.closeTab(relPath)
  buffers?.discardBuffer(relPath)
  scope.tryGet(ExternalFilesKey)?.release(relPath)
  return true
}

export async function requestCloseOtherTabs(
  kernel: AppKernel,
  scope: ProjectScope,
  keepRelPath: string,
): Promise<boolean> {
  const selection = scope.get(ProjectSelectionKey)
  const targets = selection
    .openTabs()
    .map((t) => t.relPath)
    .filter((p) => p !== keepRelPath)
  return confirmAndCloseTabs(kernel, scope, targets, keepRelPath)
}

export async function requestCloseAllTabs(
  kernel: AppKernel,
  scope: ProjectScope,
): Promise<boolean> {
  const selection = scope.get(ProjectSelectionKey)
  const targets = selection.openTabs().map((t) => t.relPath)
  return confirmAndCloseTabs(kernel, scope, targets)
}

export async function requestCloseProject(
  kernel: AppKernel,
  scope: ProjectScope,
): Promise<boolean> {
  const i18n = getI18n(kernel)
  const buffers = scope.tryGet(EditorBufferKey)
  const dialogs = kernel.tryGet(ConfirmDialogKey)
  const dirtyPaths = buffers ? [...buffers.dirtyPaths()] : []

  if (dirtyPaths.length > 0) {
    if (!dialogs) return false
    const choice = await dialogs.confirm({
      title: i18n.t('confirm.closeProject.title', { name: scope.name }),
      message:
        dirtyPaths.length === 1
          ? i18n.t('confirm.closeProject.messageOne')
          : i18n.t('confirm.closeProject.messageMany', { count: dirtyPaths.length }),
      details: formatDetails(
        dirtyPaths.map((p) => displayPathOf(scope.get(ProjectSelectionKey), p)),
        i18n.t,
      ),
      actions: [
        { id: 'save', label: i18n.t('confirm.closeProject.saveAll'), variant: 'primary' },
        { id: 'discard', label: i18n.t('confirm.closeProject.discardClose'), variant: 'danger' },
        { id: 'cancel', label: i18n.t('common.cancel'), variant: 'secondary' },
      ],
      cancelId: 'cancel',
    })

    if (choice === 'cancel') return false
    if (choice === 'save' && buffers) {
      // Virtual buffers go through requestSaveFile: external ones with a
      // captured origin path write straight back to their file, untitled ones
      // (and anonymous external ones) open the native save dialog (or inline
      // popover) for each and abort the close instead of dropping changes.
      for (;;) {
        const virtualDirty = [...buffers.dirtyPaths()].find((p) => isVirtualPath(p))
        if (!virtualDirty) break
        const saved = await requestSaveFile(kernel, scope, virtualDirty)
        if (!saved) return false
      }
      const ok = await buffers.saveAllDirty()
      if (!ok) return false
    }
  }

  await kernel.closeProject(scope.id)
  return true
}

export async function requestCloseWindow(kernel: AppKernel): Promise<boolean> {
  const i18n = getI18n(kernel)
  const dialogs = kernel.tryGet(ConfirmDialogKey)
  const dirtyEntries: Array<{ scope: ProjectScope; label: string }> = []

  for (const scope of kernel.projects()) {
    const buffers = scope.tryGet(EditorBufferKey)
    if (!buffers) continue
    for (const relPath of buffers.dirtyPaths()) {
      dirtyEntries.push({
        scope,
        label: `${scope.name}/${displayPathOf(scope.get(ProjectSelectionKey), relPath)}`,
      })
    }
  }

  if (dirtyEntries.length === 0) return true
  if (!dialogs) return false

  const choice = await dialogs.confirm({
    title: i18n.t('confirm.closeWindow.title'),
    message:
      dirtyEntries.length === 1
        ? i18n.t('confirm.closeWindow.messageOne')
        : i18n.t('confirm.closeWindow.messageMany', { count: dirtyEntries.length }),
    details: formatDetails(
      dirtyEntries.map((d) => d.label),
      i18n.t,
    ),
    actions: [
      { id: 'save', label: i18n.t('confirm.closeWindow.saveAllExit'), variant: 'primary' },
      { id: 'discard', label: i18n.t('confirm.closeWindow.discardExit'), variant: 'danger' },
      { id: 'cancel', label: i18n.t('common.cancel'), variant: 'secondary' },
    ],
    cancelId: 'cancel',
  })

  if (choice === 'cancel') return false
  if (choice === 'save') {
    for (const scope of kernel.projects()) {
      const buffers = scope.tryGet(EditorBufferKey)
      if (!buffers || !buffers.hasDirtyFiles()) continue
      // Same routing as requestCloseProject: external buffers with an origin
      // path save in place, the rest via save-as (aborting the close on cancel).
      for (;;) {
        const virtualDirty = [...buffers.dirtyPaths()].find((p) => isVirtualPath(p))
        if (!virtualDirty) break
        const saved = await requestSaveFile(kernel, scope, virtualDirty)
        if (!saved) return false
      }
      const ok = await buffers.saveAllDirty()
      if (!ok) return false
    }
  }

  return true
}
