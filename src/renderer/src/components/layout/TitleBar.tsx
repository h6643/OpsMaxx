import { useEffect, useState } from 'react'
import { Minus, Square, Copy, X, Settings } from 'lucide-react'
import { useApp } from '../../store/app'
import { SessionTabStrip } from '../panel/SessionTabStrip'
import { bridgeOn } from '../../lib/bridge'
import { useT } from '../../lib/i18n'
import { ACTIVITY_ITEMS } from './ActivityBar'
import { clsx } from '../../lib/format'


export function TitleBar(): React.JSX.Element {
  const t = useT()
  const activity = useApp((s) => s.activity)
  const setActivity = useApp((s) => s.setActivity)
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
    <div className="titlebar" style={isMac ? { paddingLeft: 78 } : undefined}>
      <div className="brand">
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

      {/* Open sessions, where the workspace switcher used to be: every terminal
          you have is one click away from anywhere in the app. The strip owns its
          own mount condition, so a workspace with nothing open leaves no gap. */}
      <SessionTabStrip />
      {/* Pushes the window controls to the right now that the command-palette
          trigger that used to fill this space is gone. */}
      <span className="titlebar-spacer" />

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
