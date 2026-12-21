import { useEffect, useState } from 'preact/hooks'
import { Sidebar } from './components/Sidebar'
import { Chat } from './components/Chat'
import { overlayMode, paneOpen, setPane, setSidebarOpen, sidebarOpen, vw } from './layout'
import { RightPane } from './components/RightPane'
import { activeId, appPage, initState, newThread, notice, searchOpen, settingsOpen } from './state'
import { connectAgent, ensureLoaded } from './agent'
import { SearchDialog } from './components/SearchDialog'
import { PluginsWorkspace, SettingsDialog } from './components/SettingsDialog'

export function App() {
  const [dark, setDark] = useState(() => matchMedia('(prefers-color-scheme: dark)').matches)

  useEffect(() => {
    document.documentElement.classList.toggle('dark', dark)
  }, [dark])

  // Narrow windows start with the sidebar tucked away; it stays whatever the user picks afterwards.
  const narrow = overlayMode()
  useEffect(() => {
    if (narrow) setSidebarOpen(false)
  }, [narrow])

  useEffect(() => {
    void initState()
    const off = connectAgent()
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || (!e.metaKey && !e.ctrlKey)) return
      if (e.key === 'k') {
        e.preventDefault()
        searchOpen.value = !searchOpen.value
        return
      }
      if (!e.shiftKey && !e.altKey && e.key.toLowerCase() === 'n') {
        e.preventDefault()
        searchOpen.value = false
        settingsOpen.value = false
        void newThread()
        return
      }
      if (!e.metaKey) return
      if (e.key === 'b') setSidebarOpen(!sidebarOpen.value)
      if (e.key === '\\') setPane(activeId.value, !paneOpen.value)
    }
    addEventListener('keydown', onKey)
    return () => {
      removeEventListener('keydown', onKey)
      off?.()
    }
  }, [])

  useEffect(() => {
    if (activeId.value) void ensureLoaded(activeId.value)
  }, [activeId.value])

  return (
    <div class="flex h-full">
      {narrow && (sidebarOpen.value || paneOpen.value) && (
        <div
          class="enter-soft fixed inset-0 z-30 bg-black/30"
          onClick={() => {
            setSidebarOpen(false)
            setPane(activeId.value, false)
          }}
        />
      )}
      <Sidebar dark={dark} open={sidebarOpen.value} onToggleTheme={() => setDark((d) => !d)} />
      {appPage.value === 'plugins' ? (
        <PluginsWorkspace />
      ) : (
        <>
          <Chat
            sidebarOpen={sidebarOpen.value && !narrow}
            paneOpen={paneOpen.value}
            onToggleSidebar={() => setSidebarOpen(!sidebarOpen.value)}
            onTogglePane={() => setPane(activeId.value, !paneOpen.value)}
          />
          <RightPane open={paneOpen.value} dark={dark} />
        </>
      )}
      <SettingsDialog />
      <SearchDialog />
      {notice.value && !settingsOpen.value && (
        <div class="enter fixed bottom-5 left-1/2 z-[60] flex max-w-md -translate-x-1/2 items-center gap-3 rounded-lg border border-danger/40 bg-popover px-4 py-2.5 text-[13px] shadow-lg">
          <span class="flex-1 select-text">{notice.value}</span>
          <button class="text-muted-foreground hover:text-foreground" onClick={() => (notice.value = null)}>Dismiss</button>
        </div>
      )}
    </div>
  )
}
