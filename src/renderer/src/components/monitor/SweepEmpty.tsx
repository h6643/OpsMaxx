import { RefreshCw, Settings2 } from 'lucide-react'
import { useApp } from '../../store/app'
import { useFleetStatus, sweepBlock } from '../../store/fleetStatus'
import { openSettings } from '../../store/nav'
import { useT } from '../../lib/i18n'
import { SweepProgress } from './SweepProgress'

/**
 * The empty state for a panel that shows what the background sweep collected.
 *
 * One component for all of them, because they were all wrong in the same way.
 * Each carried its own paragraph covering every reason the panel might be
 * empty — the sweep is hourly, the server might be new, the module might be
 * off, background checking might be off — and ended by telling the reader to
 * press Check now. Four maybes and an instruction, none of which is the answer
 * on any particular day, and on the day this was found none of which was even
 * true: a credential was unavailable, the sweep was collecting nothing, and
 * Check now ran the same sweep that was already failing.
 *
 * So this states ONE reason and offers ONE control, chosen by sweepBlock from
 * the sampler's own idleReason. The reassurance the old copy carried — nothing
 * is enabled, nothing is written — moved to the panel's `about` popover, which
 * is where a standing property of the probe belongs; it is not news every time
 * a table happens to be empty.
 */
export function SweepEmpty({
  subject,
  note,
  busy = false,
  onCheckNow
}: {
  /** What this panel collects, as a sentence: "No security posture has been collected yet." */
  subject: string
  /**
   * A panel-specific FACT to add, if it has one — "3 servers refused the
   * probe". Not reassurance and not a second instruction: those are what this
   * component exists to remove.
   */
  note?: React.ReactNode
  busy?: boolean
  /** Only called for the 'check-now' action; the other kinds cannot be fixed by sweeping. */
  onCheckNow: () => void
}): React.JSX.Element {
  const t = useT()
  const status = useFleetStatus((s) => s.status)
  const enabled = useApp((s) => s.settings.fleetSamplingEnabled)
  const block = sweepBlock(status, enabled)

  return (
    <div className="panel-empty">
      <p className="panel-empty-title">{subject}</p>
      <p className="panel-empty-body">
        {block.reason} {block.fix}
      </p>
      {note !== undefined && note !== null && note !== false && (
        <p className="panel-empty-body">{note}</p>
      )}
      <div className="panel-empty-actions">
        {block.action === 'open-settings' && (
          <button className="btn primary sm" onClick={() => openSettings('monitoring')}>
            <Settings2 size={13} /> {t('monitor.common.openMonitoringSettings')}
          </button>
        )}
        {block.action === 'check-now' && (
          <>
            <button className="btn primary sm" disabled={busy} onClick={onCheckNow}>
              <RefreshCw size={13} className={busy ? 'spin' : undefined} />
              {busy ? t('monitor.common.checking') : t('monitor.common.checkNow')}
            </button>
            {/* The empty state is where waiting is hardest to read: there is no
                table to watch for a change, so a spinning icon alone leaves the
                reader with a blank panel and no idea anything is happening. */}
            <SweepProgress active={busy} label={subject} />
          </>
        )}
      </div>
    </div>
  )
}
