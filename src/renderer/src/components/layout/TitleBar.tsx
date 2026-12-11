import { useEffect, useState } from 'react'
import { Search, Minus, Square, Copy, X, Settings } from 'lucide-react'
import { useApp } from '../../store/app'
import { WorkspaceSwitcher } from './WorkspaceSwitcher'
import { SessionTabStrip } from '../panel/SessionTabStrip'
import { useShortcutHint } from '../../hooks/useShortcutHint'
import { bridgeOn } from '../../lib/bridge'
import { useT } from '../../lib/i18n'
import { ACTIVITY_ITEMS } from './ActivityBar'
import { clsx } from '../../lib/format'


export function TitleBar(): React.JSX.Element {
  const t = useT()
  const togglePalette = useApp((s) => s.togglePalette)
  const activity = useApp((s) => s.activity)
  const setActivity = useApp((s) => s.setActivity)
  // Ctrl+K does not reach the app from inside a terminal — the shell owns it —
  // so the chip advertises the terminal binding whenever focus is in one.
  const paletteKeys = useShortcutHint('palette', 'palette-global')
  const [maximized, setMaximized] = useState(false)
  const [isMac, setIsMac] = useState(false)

  useEffect(() => {
    window.opsmaxx?.platform().then((p) => setIsMac(p === 'darwin'))
    window.opsmaxx?.window.isMaximized().then(setMaximized)
    const off = bridgeOn('window.onMaximizedChange', window.opsmaxx?.window?.onMaximizedChange, setMaximized)
    return off
  }, [])

  const ctrl = (a: 'minimize' | 'toggle-maximize' | 'close'): void => {
    window.opsmaxx?.window.control(a)
  }

  return (
    <div className="titlebar" data-tauri-drag-region style={isMac ? { paddingLeft: 78 } : undefined}>
      <div className="brand" data-tauri-drag-region="deep">
        <span className="brand-name">
          Ops<b>Maxx</b>
        </span>
      </div>

      <nav className="titlebar-nav" aria-label={t('layout.activity.sidebarRail')}>
        {ACTIVITY_ITEMS.map((it) => (
          <button
            key={it.id}
            className={clsx('titlebar-nav-btn', activity === it.id && 'active')}
            title={t(it.labelKey)}
            aria-label={t(it.labelKey)}
            onClick={() => setActivity(it.id)}
          >
            {it.icon}
            <span>{t(it.railKey ?? it.labelKey)}</span>
          </button>
        ))}
        <button
          className={clsx('titlebar-nav-btn', activity === 'settings' && 'active')}
          title={t('common.settings')}
          aria-label={t('common.settings')}
          onClick={() => setActivity('settings')}
        >
          <Settings size={16} />
          <span>{t('layout.activity.settingsRail')}</span>
        </button>
      </nav>

      <WorkspaceSwitcher />

      {/* Open sessions, beside the workspace switcher: every terminal you have
          is one click away from anywhere in the app. The strip owns its own
          mount condition, so a workspace with nothing open leaves no gap here
          and the search box keeps its place. */}
      <SessionTabStrip />

      <div className="titlebar-search">
        <button className="cmd-trigger" onClick={() => togglePalette(true)}>
          <Search size={13} />
          <span>{t('layout.titlebar.search')}</span>
          <span className="cmd-keys">
            {paletteKeys.map((k, i) => (
              <span className="kbd" key={i}>
                {k}
              </span>
            ))}
          </span>
        </button>
      </div>

      {!isMac && (
        <div className="win-controls">
          <button className="win-btn" onClick={() => ctrl('minimize')} aria-label={t('layout.titlebar.minimize')}>
            <Minus size={15} />
          </button>
          <button className="win-btn" onClick={() => ctrl('toggle-maximize')} aria-label={t('layout.titlebar.maximize')}>
            {maximized ? <Copy size={12} /> : <Square size={12} />}
          </button>
          <button className="win-btn close" onClick={() => ctrl('close')} aria-label={t('common.close')}>
            <X size={16} />
          </button>
        </div>
      )}
    </div>
  )
}
