import { DisposableStore, toDisposable, type AppKernel } from '@lite-ide/kernel'
import { isTauriEnvironment } from '@lite-ide/protocol'
import { getCurrentWebview } from '@tauri-apps/api/webview'
import { getCurrentWindow } from '@tauri-apps/api/window'
import FileUp from 'lucide-solid/icons/file-up'
import { createSignal, For, onCleanup, onMount, Show } from 'solid-js'
import {
  requestCloseProject,
  requestCloseTab,
  requestCloseWindow,
  requestSaveFile,
} from '../close-guards'
import { EditorBufferKey } from '../editor-buffers'
import { ExternalFilesKey, canEditExternal, type ExternalFileEntry } from '../external-files'
import { getI18n } from '../i18n'
import { SettingsDialogKey } from '../dialogs'
import { CodeNavigationKey } from '../navigation'
import { LayoutStateKey, ProjectSelectionKey, ThemeStateKey, WorkspaceBackendKey } from '../services'
import { QuickOpenKey } from '../quick-open'
import { AppearanceSettings } from './AppearanceSettings'
import { ConfirmDialog } from './ConfirmDialog'
import { GeneralSettings } from './GeneralSettings'
import { ModelSettings } from './ModelSettings'
import { NavigationPanel } from './NavigationPanel'
import { ProjectWorkspace } from './ProjectWorkspace'
import { QuickOpenDialog } from './QuickOpenDialog'
import { PluginSettings } from './PluginSettings'
import { SettingsDialog } from './SettingsDialog'
import { StatusBar } from './StatusBar'
import { TitleBar } from './TitleBar'
import { WelcomeEmpty } from './WelcomeEmpty'

export interface WorkbenchShellProps {
  kernel: AppKernel
}

export function WorkbenchShell(props: WorkbenchShellProps) {
  const disposables = new DisposableStore()
  const i18n = getI18n(props.kernel)
  const [dropActive, setDropActive] = createSignal(false)
  let dragDepth = 0

  onMount(() => {
    const layout = props.kernel.get(LayoutStateKey)

    /**
     * Opens dropped files as external tabs in the active project. Editable
     * text is seeded as an editor buffer first so the code view finds it
     * instead of reading the virtual path through the backend; other kinds
     * stay read-only. Unreadable sources are skipped (with a console note)
     * instead of failing the whole drop.
     */
    const openExternalFiles = async (
      inputs: Array<{ file: File; originPath: string | null }>,
    ) => {
      const projects = props.kernel.projects()
      if (projects.length === 0) return
      const activeId = props.kernel.activeProjectId()
      const scope = projects.find((p) => p.id === activeId) ?? projects[0]
      const externals = scope.tryGet(ExternalFilesKey)
      const selection = scope.tryGet(ProjectSelectionKey)
      const buffers = scope.tryGet(EditorBufferKey)
      if (!externals || !selection) return
      for (const { file, originPath } of inputs) {
        try {
          const entry: ExternalFileEntry = await externals.open(file, { originPath })
          if (canEditExternal(entry)) buffers?.seedExternal(entry)
          selection.openExternalTab(entry)
        } catch (err) {
          console.warn('[lite-ide] skipped dropped file:', file.name, err)
        }
      }
    }

    /**
     * Browser/mock drops (HTML5): the files carry no OS path, so they stay
     * anonymous and save through save-as — unless a demo/test backend
     * injects one via getDroppedFilePath (kept registered like the desktop).
     */
    const openDroppedFiles = async (files: File[]) => {
      const backend = props.kernel.get(WorkspaceBackendKey)
      const inputs: Array<{ file: File; originPath: string | null }> = []
      for (const file of files) {
        let originPath: string | null = null
        const captured = backend.getDroppedFilePath?.(file) ?? null
        if (captured && backend.registerExternalPath) {
          try {
            await backend.registerExternalPath(captured)
            originPath = captured
          } catch {
            // 注册失败（路径已失效等）：保持匿名，继续走另存为回退。
          }
        }
        inputs.push({ file, originPath })
      }
      await openExternalFiles(inputs)
    }

    /**
     * Desktop drops (native drag-drop events): the event payload carries the
     * absolute paths. Each path is registered for session-scoped read/write
     * back access, its bytes are read through the backend to build the same
     * in-memory File the HTML5 path would produce, and the rest of the
     * pipeline (open/seed/preview) is shared with the browser flow.
     */
    const openDroppedPaths = async (paths: string[]) => {
      const backend = props.kernel.get(WorkspaceBackendKey)
      const inputs: Array<{ file: File; originPath: string | null }> = []
      for (const absPath of paths) {
        try {
          await backend.registerExternalPath?.(absPath)
          const payload = await backend.readExternal?.(absPath)
          if (!payload) throw new Error('backend cannot read dropped files')
          // 前 8 字节（LE u64）为文件 mtime，其后为文件字节，见 readExternal 契约。
          const modifiedMs = Number(new DataView(payload).getBigUint64(0, true))
          const name =
            absPath.replace(/\\/g, '/').split('/').filter(Boolean).pop() ?? absPath
          const file = new File([payload.slice(8)], name, { lastModified: modifiedMs })
          inputs.push({ file, originPath: absPath })
        } catch (err) {
          console.warn('[lite-ide] skipped dropped file:', absPath, err)
        }
      }
      await openExternalFiles(inputs)
    }

    const dragHasFiles = (e: DragEvent): boolean => {
      const types = e.dataTransfer?.types
      return !!types && Array.from(types).includes('Files')
    }

    const handleDragEnter = (e: DragEvent) => {
      if (!dragHasFiles(e)) return
      e.preventDefault()
      dragDepth += 1
      if (props.kernel.projects().length > 0) {
        setDropActive(true)
      }
    }

    const handleDragOver = (e: DragEvent) => {
      // preventDefault is what marks the webview as a valid drop target:
      // without it the drop event never fires and the webview may instead
      // navigate to the dropped file.
      if (!dragHasFiles(e)) return
      e.preventDefault()
    }

    const handleDragLeave = (e: DragEvent) => {
      // Not gated on Files: some engines fire dragleave with empty
      // dataTransfer, which would otherwise leave the depth counter stuck.
      dragDepth = Math.max(0, dragDepth - 1)
      if (dragDepth === 0) setDropActive(false)
    }

    const handleDrop = (e: DragEvent) => {
      if (!dragHasFiles(e)) return
      e.preventDefault()
      dragDepth = 0
      setDropActive(false)
      const files: File[] = []
      for (const item of Array.from(e.dataTransfer?.items ?? [])) {
        if (item.kind !== 'file') continue
        // Directories surface as zero-byte File objects; skip them.
        if (item.webkitGetAsEntry?.()?.isDirectory) continue
        const file = item.getAsFile()
        if (file) files.push(file)
      }
      if (files.length === 0) return
      void openDroppedFiles(files)
    }

    if (isTauriEnvironment()) {
      // 桌面端窗口配置 dragDropEnabled: true，由 Tauri 拦截原生拖放：事件直接
      // 给出绝对路径（直接保存回原文件的来源），浏览器 HTML5 拖放不会触发。
      void getCurrentWebview()
        .onDragDropEvent((event) => {
          const payload = event.payload
          if (payload.type === 'enter') {
            if (props.kernel.projects().length > 0) setDropActive(true)
          } else if (payload.type === 'leave') {
            setDropActive(false)
          } else if (payload.type === 'drop') {
            setDropActive(false)
            if (payload.paths.length > 0) void openDroppedPaths(payload.paths)
          }
        })
        .then((unlisten) => {
          disposables.add(toDisposable(unlisten))
        })
        .catch((err) => {
          console.warn('[lite-ide] native drag-drop events unavailable:', err)
        })
    } else {
      window.addEventListener('dragenter', handleDragEnter)
      window.addEventListener('dragover', handleDragOver)
      window.addEventListener('dragleave', handleDragLeave)
      window.addEventListener('drop', handleDrop)
      onCleanup(() => {
        window.removeEventListener('dragenter', handleDragEnter)
        window.removeEventListener('dragover', handleDragOver)
        window.removeEventListener('dragleave', handleDragLeave)
        window.removeEventListener('drop', handleDrop)
      })
    }

    disposables.add(
      props.kernel.contribute('command', {
        id: 'workbench.openProject',
        title: 'Open Project Folder',
        titleKey: 'command.openProject',
        shortcut: 'Mod+O',
        run: async ({ kernel }) => {
          const i18n = getI18n(kernel)
          await kernel.openProjectWithDialog({ title: i18n.t('command.openProject') })
        },
      }),
    )

    disposables.add(
      props.kernel.contribute('command', {
        id: 'workbench.saveFile',
        title: 'Save Active File',
        titleKey: 'command.saveFile',
        shortcut: 'Mod+S',
        run: async ({ kernel, activeProject }) => {
          if (!activeProject) return
          const selection = activeProject.tryGet(ProjectSelectionKey)
          const path = selection?.selectedPath()
          if (!path) return
          await requestSaveFile(kernel, activeProject, path)
        },
      }),
    )

    disposables.add(
      props.kernel.contribute('command', {
        id: 'workbench.saveAllFiles',
        title: 'Save All Dirty Files',
        titleKey: 'command.saveAllFiles',
        shortcut: 'Mod+Shift+S',
        run: async ({ activeProject }) => {
          if (!activeProject) return
          const buffers = activeProject.tryGet(EditorBufferKey)
          await buffers?.saveAllDirty()
        },
      }),
    )

    disposables.add(
      props.kernel.contribute('command', {
        id: 'workbench.closeTab',
        title: 'Close Active Editor Tab',
        titleKey: 'command.closeTab',
        shortcut: 'Mod+W',
        run: async ({ kernel, activeProject }) => {
          if (!activeProject) return
          const selection = activeProject.tryGet(ProjectSelectionKey)
          const targetTab = selection?.selectedPath() ?? selection?.openTabs()[0]?.relPath
          if (targetTab) {
            await requestCloseTab(kernel, activeProject, targetTab)
            return
          }
          await requestCloseProject(kernel, activeProject)
        },
      }),
    )

    disposables.add(
      props.kernel.contribute('command', {
        id: 'workbench.closeProject',
        title: 'Close Active Project',
        titleKey: 'command.closeProject',
        shortcut: 'Mod+Shift+W',
        run: async ({ kernel, activeProject }) => {
          if (activeProject) {
            await requestCloseProject(kernel, activeProject)
          }
        },
      }),
    )

    disposables.add(
      props.kernel.contribute('command', {
        id: 'workbench.quickOpen',
        title: 'Quick Open File by Name',
        titleKey: 'command.quickOpen',
        shortcut: 'Mod+P',
        run: ({ kernel }) => {
          kernel.tryGet(QuickOpenKey)?.open()
        },
      }),
    )

    // Code navigation: definition / references / implementations of the word
    // under the editor cursor (F12 family). The actions run against the
    // active project's symbol index.
    disposables.add(
      props.kernel.contribute('command', {
        id: 'workbench.gotoDefinition',
        title: 'Go to Definition',
        titleKey: 'command.gotoDefinition',
        shortcut: 'F12',
        run: ({ activeProject }) => activeProject?.tryGet(CodeNavigationKey)?.gotoDefinition(),
      }),
    )

    disposables.add(
      props.kernel.contribute('command', {
        id: 'workbench.findReferences',
        title: 'Find References',
        titleKey: 'command.findReferences',
        shortcut: 'Shift+F12',
        run: ({ activeProject }) => activeProject?.tryGet(CodeNavigationKey)?.findReferences(),
      }),
    )

    disposables.add(
      props.kernel.contribute('command', {
        id: 'workbench.gotoImplementation',
        title: 'Go to Implementation',
        titleKey: 'command.gotoImplementation',
        shortcut: 'Ctrl+F12',
        run: ({ activeProject }) => activeProject?.tryGet(CodeNavigationKey)?.gotoImplementation(),
      }),
    )

    disposables.add(
      props.kernel.contribute('command', {
        id: 'workbench.toggleSidebar',
        title: 'Toggle Sidebar',
        titleKey: 'command.toggleSidebar',
        shortcut: 'Mod+B',
        run: () => {
          layout.toggleSidebar()
        },
      }),
    )

    // No built-in entry point (the settings dialog covers theme picking);
    // kept as public command surface for plugins and automation.
    disposables.add(
      props.kernel.contribute('command', {
        id: 'workbench.toggleTheme',
        title: 'Cycle Color Theme',
        titleKey: 'command.toggleTheme',
        run: ({ kernel }) => {
          kernel.tryGet(ThemeStateKey)?.toggleTheme()
        },
      }),
    )

    disposables.add(
      props.kernel.contribute('command', {
        id: 'workbench.openSettings',
        title: 'Open Settings',
        titleKey: 'command.openSettings',
        shortcut: 'Mod+,',
        run: ({ kernel }) => {
          kernel.tryGet(SettingsDialogKey)?.open()
        },
      }),
    )

    // Built-in appearance section: the workbench ships its own theme picker.
    disposables.add(
      props.kernel.contribute('settings.section', {
        id: 'workbench.appearance',
        title: '外观',
        titleKey: 'settings.section.appearance',
        order: 0,
        component: AppearanceSettings,
      }),
    )

    // Built-in general section: display language selector.
    disposables.add(
      props.kernel.contribute('settings.section', {
        id: 'workbench.general',
        title: '通用',
        titleKey: 'settings.section.general',
        order: 5,
        component: GeneralSettings,
      }),
    )

    // Built-in models section: AI provider configuration (built-in presets
    // plus user-added custom providers).
    disposables.add(
      props.kernel.contribute('settings.section', {
        id: 'workbench.models',
        title: '模型',
        titleKey: 'settings.section.models',
        order: 10,
        component: ModelSettings,
      }),
    )

    // Built-in plugins section: external plugin install / uninstall manager.
    disposables.add(
      props.kernel.contribute('settings.section', {
        id: 'workbench.plugins',
        title: '插件',
        titleKey: 'settings.section.plugins',
        order: 15,
        component: PluginSettings,
      }),
    )

    const cycleProject = (delta: 1 | -1) => {
      const list = props.kernel.projects()
      if (list.length <= 1) return
      const currentId = props.kernel.activeProjectId()
      const idx = list.findIndex((p) => p.id === currentId)
      const nextIdx = (idx + delta + list.length) % list.length
      props.kernel.activateProject(list[nextIdx].id)
    }

    disposables.add(
      props.kernel.contribute('command', {
        id: 'workbench.nextProject',
        title: 'Next Project Tab',
        titleKey: 'command.nextProject',
        shortcut: 'Ctrl+Tab',
        run: () => cycleProject(1),
      }),
    )

    disposables.add(
      props.kernel.contribute('command', {
        id: 'workbench.prevProject',
        title: 'Previous Project Tab',
        titleKey: 'command.prevProject',
        shortcut: 'Ctrl+Shift+Tab',
        run: () => cycleProject(-1),
      }),
    )

    disposables.add(
      props.kernel.contribute('command', {
        id: 'workbench.nextTab',
        title: 'Next File Tab',
        titleKey: 'command.nextTab',
        shortcut: 'Ctrl+PageDown',
        run: async ({ activeProject }) => {
          const selection = activeProject?.tryGet(ProjectSelectionKey)
          await selection?.activateAdjacentTab(1)
        },
      }),
    )

    disposables.add(
      props.kernel.contribute('command', {
        id: 'workbench.prevTab',
        title: 'Previous File Tab',
        titleKey: 'command.prevTab',
        shortcut: 'Ctrl+PageUp',
        run: async ({ activeProject }) => {
          const selection = activeProject?.tryGet(ProjectSelectionKey)
          await selection?.activateAdjacentTab(-1)
        },
      }),
    )

    const handleKeyDown = (e: KeyboardEvent) => {
      const mod = e.ctrlKey || e.metaKey
      if (mod && !e.altKey) {
        const key = e.key.toLowerCase()
        if (key === 's') {
          e.preventDefault()
          void props.kernel.executeCommand(
            e.shiftKey ? 'workbench.saveAllFiles' : 'workbench.saveFile',
          )
          return
        }
        if (key === 'o' && !e.shiftKey) {
          e.preventDefault()
          void props.kernel.executeCommand('workbench.openProject')
          return
        }
        if (key === 'p' && !e.shiftKey) {
          e.preventDefault()
          void props.kernel.executeCommand('workbench.quickOpen')
          return
        }
        if (key === 'w') {
          e.preventDefault()
          void props.kernel.executeCommand(
            e.shiftKey ? 'workbench.closeProject' : 'workbench.closeTab',
          )
          return
        }
        if (key === 'b' && !e.shiftKey) {
          e.preventDefault()
          void props.kernel.executeCommand('workbench.toggleSidebar')
          return
        }
        if (key === ',' && !e.shiftKey) {
          e.preventDefault()
          void props.kernel.executeCommand('workbench.openSettings')
          return
        }
      }
      if (e.key === 'F12' && !e.altKey) {
        e.preventDefault()
        void props.kernel.executeCommand(
          e.ctrlKey || e.metaKey
            ? 'workbench.gotoImplementation'
            : e.shiftKey
              ? 'workbench.findReferences'
              : 'workbench.gotoDefinition',
        )
        return
      }
      if (e.ctrlKey && !e.altKey && e.key === 'Tab') {
        e.preventDefault()
        void props.kernel.executeCommand(
          e.shiftKey ? 'workbench.prevProject' : 'workbench.nextProject',
        )
        return
      }
      if (e.ctrlKey && !e.altKey && (e.key === 'PageDown' || e.key === 'PageUp')) {
        e.preventDefault()
        void props.kernel.executeCommand(
          e.key === 'PageDown' ? 'workbench.nextTab' : 'workbench.prevTab',
        )
      }
    }

    const handleBeforeUnload = (e: BeforeUnloadEvent) => {
      const hasDirty = props.kernel
        .projects()
        .some((scope) => scope.tryGet(EditorBufferKey)?.hasDirtyFiles())
      if (hasDirty) {
        e.preventDefault()
        e.returnValue = ''
      }
    }

    let allowWindowClose = false
    if (isTauriEnvironment()) {
      const win = getCurrentWindow()
      void win
        .onCloseRequested((event) => {
          if (allowWindowClose) return
          const hasDirty = props.kernel
            .projects()
            .some((scope) => scope.tryGet(EditorBufferKey)?.hasDirtyFiles())
          if (!hasDirty) return

          event.preventDefault()
          void requestCloseWindow(props.kernel).then((canClose) => {
            if (canClose) {
              allowWindowClose = true
              void win.close()
            }
          })
        })
        .then((unlisten) => {
          disposables.add(toDisposable(unlisten))
        })
        .catch(() => {})
    }

    const handleContextMenu = (e: MouseEvent) => {
      if (e.defaultPrevented) return
      e.preventDefault()
    }

    // 浏览器原生查找键兜底压制（Ctrl+F/F3）。必须挂在冒泡阶段：CodeMirror 对
    // defaultPrevented 的 keydown 直接忽略，若在 capture 阶段吞掉会连带废掉
    // 编辑器自己的搜索面板；冒泡时机晚于编辑器（searchKeymap）、终端等组件
    // 自身的处理，这里只拦截没人认领后剩下的浏览器默认行为（焦点在空白工作
    // 区、文件树等场景时弹出的原生查找条）。
    const suppressBrowserFind = (e: KeyboardEvent) => {
      if (e.altKey) return
      const mod = e.ctrlKey || e.metaKey
      if ((mod && !e.shiftKey && e.key.toLowerCase() === 'f') || e.key === 'F3') {
        e.preventDefault()
      }
    }

    window.addEventListener('keydown', handleKeyDown, true)
    window.addEventListener('keydown', suppressBrowserFind)
    // 在冒泡阶段全局屏蔽浏览器/WebView 原生右键菜单，让组件和插件的自定义
    // onContextMenu 优先执行，其余未处理区域冒泡到此处后统一兜底拦截。
    window.addEventListener('contextmenu', handleContextMenu)
    // beforeunload 拦截仅用于浏览器 mock 模式的刷新保护；Tauri 下 preventDefault
    // 会阻塞 webview 卸载，使已确认的 close()/destroy()（如"不保存退出"路径，此时
    // 脏缓冲仍在）静默失败，窗口无法关闭。
    if (!isTauriEnvironment()) {
      window.addEventListener('beforeunload', handleBeforeUnload)
    }
    onCleanup(() => {
      window.removeEventListener('keydown', handleKeyDown, true)
      window.removeEventListener('keydown', suppressBrowserFind)
      window.removeEventListener('contextmenu', handleContextMenu)
      if (!isTauriEnvironment()) {
        window.removeEventListener('beforeunload', handleBeforeUnload)
      }
      disposables.dispose()
    })
  })

  return (
    <div class="h-screen w-screen overflow-hidden flex flex-col workbench-shell-bg text-[var(--text-primary)]">
      <TitleBar kernel={props.kernel} />

      <main class="flex-1 min-h-0 flex relative px-2 pb-1.5 pt-0.5">
        <Show
          when={props.kernel.projects().length > 0}
          fallback={<WelcomeEmpty kernel={props.kernel} />}
        >
          <For each={props.kernel.projects()}>
            {(scope) => (
              <Show when={props.kernel.isWarm(scope.id)}>
                <ProjectWorkspace
                  kernel={props.kernel}
                  scope={scope}
                  active={props.kernel.activeProjectId() === scope.id}
                />
              </Show>
            )}
          </For>
        </Show>
      </main>

      <StatusBar kernel={props.kernel} />
      <ConfirmDialog kernel={props.kernel} />
      <SettingsDialog kernel={props.kernel} />
      <QuickOpenDialog kernel={props.kernel} />
      <NavigationPanel kernel={props.kernel} />

      {/* Full-window drop overlay shown while external files hover over the app */}
      <Show when={dropActive()}>
        <div class="pointer-events-none fixed inset-0 z-50 flex items-center justify-center bg-[var(--bg-backdrop)] animate-backdrop-in">
          <div class="px-10 py-8 rounded-2xl border-2 border-dashed border-[var(--accent-border)] bg-[var(--bg-editor)] shadow-[var(--shadow-panel)] flex flex-col items-center gap-2.5 pointer-events-none">
            <div class="w-12 h-12 rounded-2xl bg-[var(--bg-surface)] border border-[var(--border-panel)] flex items-center justify-center">
              <FileUp class="w-5 h-5 text-[var(--accent)]" />
            </div>
            <p class="text-[13px] font-medium text-[var(--text-primary)] leading-normal">
              {i18n.t('external.dropTitle')}
            </p>
            <p class="text-xs text-[var(--text-secondary)] leading-normal">
              {i18n.t('external.dropSubtitle')}
            </p>
          </div>
        </div>
      </Show>
    </div>
  )
}
