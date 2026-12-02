import type { Plugin } from '@lite-ide/kernel'
import {
  EditorBufferKey,
  PanelStateKey,
  ProjectFsEventsKey,
  WorkspaceBackendKey,
} from '@lite-ide/workbench'
import CircleX from 'lucide-solid/icons/circle-x'
import { PROBLEMS_EN_US, PROBLEMS_ZH_CN } from './i18n'
import './plugin.css'
import { ProblemsStatusBarItem } from './ProblemsStatusBarItem'
import { ProblemsView } from './ProblemsView'
import { createProblemsStore, ProblemsStoreKey, PROBLEMS_PANEL_ID } from './problems-store'

export {
  createProblemsStore,
  ProblemsStoreKey,
  PROBLEMS_PANEL_ID,
  type FileProblemsEntry,
  type ProblemsStore,
} from './problems-store'
export {
  isScannablePath,
  profileOf,
  PROBLEMS_MAX_FILE_BYTES,
  PROBLEMS_MAX_FILES,
  PROBLEMS_MAX_PER_FILE,
  PROBLEMS_MAX_TODOS_PER_FILE,
  scanProblems,
  shouldScanFileSize,
  type LanguageProfile,
  type ProblemCode,
  type ProblemItem,
  type ProblemSeverity,
} from './diagnostics'
export { ProblemsView } from './ProblemsView'
export { ProblemsStatusBarItem } from './ProblemsStatusBarItem'
export { PROBLEMS_EN_US, PROBLEMS_ZH_CN } from './i18n'

export const problemsPlugin: Plugin = {
  id: 'builtin.problems',
  name: 'Problems',
  activate(ctx) {
    const backend = ctx.get(WorkspaceBackendKey)

    ctx.contribute('i18n', { locale: 'zh-CN', messages: PROBLEMS_ZH_CN })
    ctx.contribute('i18n', { locale: 'en-US', messages: PROBLEMS_EN_US })

    // One store per project scope: an idle-delayed background scan collects
    // heuristic problems for the whole project; the store dies with the scope.
    ctx.onProjectOpen((scope) => {
      const store = createProblemsStore({
        projectId: scope.id,
        backend,
        buffers: scope.tryGet(EditorBufferKey),
      })
      const storeReg = scope.provide(ProblemsStoreKey, store)

      const fsEvents = scope.tryGet(ProjectFsEventsKey)
      const fsSubscription = fsEvents?.on('delta', (delta) => {
        store.handleFsDelta(delta)
      })
      return {
        dispose() {
          fsSubscription?.dispose()
          storeReg.dispose()
          store.dispose()
        },
      }
    })

    ctx.contribute('panel.view', {
      id: PROBLEMS_PANEL_ID,
      title: 'Problems',
      titleKey: 'problems.panel.title',
      order: 5,
      icon: CircleX,
      component: ProblemsView,
    })

    ctx.contribute('statusbar.item', {
      id: 'problems.statusbar',
      align: 'right',
      order: 35,
      component: ProblemsStatusBarItem,
    })

    ctx.contribute('command', {
      id: 'problems.toggle',
      title: 'Toggle Problems Panel',
      titleKey: 'problems.command.toggle',
      shortcut: 'Mod+Shift+M',
      run: ({ kernel }) => {
        const panelState = kernel.get(PanelStateKey)
        const active = panelState.visible() && panelState.activePanelId() === PROBLEMS_PANEL_ID
        if (active) {
          panelState.setVisible(false)
          return
        }
        panelState.setVisible(true)
        panelState.setActivePanelId(PROBLEMS_PANEL_ID)
      },
    })

    // Ctrl+Shift+M（VSCode 惯例）：capture 阶段监听，插件停用/卸载时随上下文清理。
    const handleKeyDown = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || !e.shiftKey || e.altKey) return
      if (e.key.toLowerCase() !== 'm') return
      e.preventDefault()
      void ctx.kernel.executeCommand('problems.toggle')
    }
    window.addEventListener('keydown', handleKeyDown, true)
    ctx.onDispose(() => window.removeEventListener('keydown', handleKeyDown, true))
  },
}

export default problemsPlugin
