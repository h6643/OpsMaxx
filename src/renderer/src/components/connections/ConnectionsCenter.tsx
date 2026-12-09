import { useEffect, useState } from 'react'
import { Plus, Download, Trash2, Server as ServerIcon } from 'lucide-react'
import { useApp, useWorkspaceServers } from '../../store/app'
import { clsx } from '../../lib/format'
import { EmptyState } from '../common/EmptyState'
import { rdpSecretId } from '../../../../shared/rdp'
import { useT } from '../../lib/i18n'

/**
 * The connection center.
 *
 * A single place to see and reach every server in this workspace — the ones
 * you connected to before and the ones you have only saved — plus the doors
 * in: add one by hand, or bulk-import the hosts that already live in your
 * ~/.ssh/config.
 *
 * Unlike the no-tabs state inside the connections panel, this view is always
 * the same page: clicking "Connection Center" in the rail shows this list
 * whether or not a session is already open. Sessions are managed from the tab
 * strip; this is the directory, not the map.
 */
export function ConnectionsCenter(): React.JSX.Element {
  const t = useT()
  const setModal = useApp((s) => s.setModal)
  const openServer = useApp((s) => s.openServer)
  const setActivity = useApp((s) => s.setActivity)
  const deleteServer = useApp((s) => s.deleteServer)
  const servers = useWorkspaceServers()
  // null while the probe is outstanding: not "no config", which would make the
  // buttons jump once the answer arrives.
  const [config, setConfig] = useState<{ found: boolean; count: number } | null>(null)

  useEffect(() => {
    let live = true
    void window.opsmaxx?.sshConfig?.read().then((r) => {
      if (!live) return
      setConfig(r?.ok ? { found: true, count: r.hosts?.length ?? 0 } : { found: false, count: 0 })
    })
    return () => {
      live = false
    }
  }, [])

  // Opening a server lands in the sessions view, where the tab strip takes
  // over. Staying here would show the list over a terminal the user asked for.
  const open = (id: string): void => {
    openServer(id)
    setActivity('connections')
  }

  const remove = (s: (typeof servers)[number]): void => {
    if (
      !window.confirm(
        `${t('connections.tree.deleteTitle', { name: s.name })}\n\n${t('connections.tree.deleteBody')}`
      )
    ) {
      return
    }
    deleteServer(s.id)
    void window.opsmaxx?.secrets.delete(s.id)
    void window.opsmaxx?.secrets.delete(rdpSecretId(s.id))
  }

  if (servers.length > 0) {
    return (
      <div className="connect-chooser">
        <div className="connect-chooser-head">
          <ServerIcon size={26} />
          <h2>{t('connectionCenter.title')}</h2>
          <p>{t('connectionCenter.message')}</p>
        </div>
        <div className="connect-chooser-list">
          {servers.map((s) => (
            <div key={s.id} className="connect-choice-row">
              <button
                className="connect-choice"
                onClick={() => open(s.id)}
                title={`${s.username}@${s.host}:${s.port}`}
              >
                <span className={clsx('status-dot', s.status)} />
                <span className="connect-choice-name">{s.name}</span>
                <span className="connect-choice-host mono">{s.host}</span>
              </button>
              <button
                className="connect-choice-delete icon-btn"
                title={t('connections.tree.deleteTitle', { name: s.name })}
                aria-label={t('connections.tree.deleteTitle', { name: s.name })}
                onClick={() => remove(s)}
              >
                <Trash2 size={14} />
              </button>
            </div>
          ))}
        </div>
        <div className="connect-chooser-actions">
          <button className="btn" onClick={() => setModal('import-ssh')}>
            <Download size={15} /> {t('panel.noTabs.import')}
          </button>
          <button className="btn" onClick={() => setModal('add-server')}>
            <Plus size={15} /> {t('panel.noTabs.addServer')}
          </button>
        </div>
      </div>
    )
  }

  const importFirst = config?.found === true
  return (
    <EmptyState
      icon={<ServerIcon size={26} />}
      title={t('connectionCenter.emptyTitle')}
      message={
        importFirst
          ? t('panel.noTabs.foundHosts', { count: config.count })
          : t('connectionCenter.emptyMessage')
      }
      action={
        <div className="row" style={{ gap: 8, justifyContent: 'center' }}>
          <button
            className={clsx('btn', importFirst && 'primary')}
            onClick={() => setModal('import-ssh')}
          >
            <Download size={15} /> {t('panel.noTabs.import')}
          </button>
          <button
            className={clsx('btn', !importFirst && 'primary')}
            onClick={() => setModal('add-server')}
          >
            <Plus size={15} /> {t('panel.noTabs.addServer')}
          </button>
        </div>
      }
    />
  )
}
