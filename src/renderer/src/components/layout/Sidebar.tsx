import { useCallback, useRef } from 'react'
import { Plus } from 'lucide-react'
import { useApp } from '../../store/app'
import { clsx } from '../../lib/format'
import { VaultSidebar } from '../vault/VaultSidebar'
import { useVault } from '../../store/vault'
import { useT } from '../../lib/i18n'
import type { MessageKey } from '../../../../shared/i18n'

const titles: Record<string, MessageKey> = {
  connections: 'layout.activity.connections',
  vault: 'layout.activity.vault'
}

export function Sidebar(): React.JSX.Element | null {
  const t = useT()
  const activity = useApp((s) => s.activity)
  const collapsed = useApp((s) => s.sidebarCollapsed)
  const width = useApp((s) => s.sidebarWidth)
  const setWidth = useApp((s) => s.setSidebarWidth)
  const vaultUnlocked = useVault((s) => s.unlocked)
  const addVaultEntry = useVault((s) => s.addEntry)
  const dragging = useRef(false)

  const onMouseDown = useCallback(
    (e: React.MouseEvent) => {
      e.preventDefault()
      dragging.current = true
      const startX = e.clientX
      const startW = width
      const move = (ev: MouseEvent): void => {
        if (dragging.current) setWidth(startW + (ev.clientX - startX))
      }
      const up = (): void => {
        dragging.current = false
        document.removeEventListener('mousemove', move)
        document.removeEventListener('mouseup', up)
      }
      document.addEventListener('mousemove', move)
      document.addEventListener('mouseup', up)
    },
    [width, setWidth]
  )

  if (activity !== 'vault' || collapsed) return null

  const title = titles[activity] ? t(titles[activity]) : ''

  return (
    <aside className="sidebar" style={{ width }}>
      <div className="sidebar-header">
        <span className="sidebar-title">
          {title}
        </span>
        <div className="sidebar-actions">
          {activity === 'vault' && vaultUnlocked && (
            <button className="icon-btn" title={t('layout.sidebar.newEntry')} onClick={() => void addVaultEntry()}>
              <Plus size={16} />
            </button>
          )}
        </div>
      </div>

      <div className="sidebar-scroll">
        {activity === 'vault' && <VaultSidebar />}
      </div>

      <div
        className={clsx('resizer', dragging.current && 'dragging')}
        onMouseDown={onMouseDown}
      />
    </aside>
  )
}
