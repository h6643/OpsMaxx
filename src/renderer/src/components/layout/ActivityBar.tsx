import { Server, KeyRound, Settings, Bug } from 'lucide-react'
import { useApp } from '../../store/app'
import { clsx } from '../../lib/format'
import { reportBug } from '../../lib/reportBug'
import { useT } from '../../lib/i18n'
import type { MessageKey } from '../../../../shared/i18n'
import type { ActivityView } from '../../types'

/**
 * The app's top-level destinations.
 *
 * Exported because the command palette lists them too, and a palette built from
 * its own private copy is how six of these ended up unreachable from Ctrl+K
 * while the walkthrough claimed it reached every action in the app.
 */
export const ACTIVITY_ITEMS: {
  id: ActivityView
  icon: React.ReactNode
  labelKey: MessageKey
  /**
   * What the rail prints under the icon, when that is not the full label.
   *
   * The rail is a fixed-width column and the palette is a full-width list, so
   * the same string cannot serve both: "Tunnels & VPN" is the honest name of
   * the destination and does not fit under a 20px icon. The long one stays the
   * tooltip and the accessible name, which is what a person reads when they
   * are unsure; this is the one they read when they already know.
   */
  railKey?: MessageKey
}[] = [
  { id: 'connection-center', icon: <Server size={20} />, labelKey: 'layout.activity.connectionCenter', railKey: 'layout.activity.connectionsRail' },
  { id: 'vault', icon: <KeyRound size={20} />, labelKey: 'layout.activity.vault' },
]

/**
 * The visible label under an icon.
 *
 * `aria-hidden`, and every button carries an `aria-label` with its full
 * sentence, so adding this text changed no accessible name. It matters most on
 * the two buttons whose tooltip explains a red dot: a screen reader gets
 * "Settings — backup out of date: …" rather than the word "Settings" beside an
 * unnamed decoration.
 */
function RailLabel({ children }: { children: string }): React.JSX.Element {
  return (
    <span className="activity-label" aria-hidden>
      {children}
    </span>
  )
}

const items = ACTIVITY_ITEMS

export function ActivityBar(): React.JSX.Element {
  const t = useT()
  const activity = useApp((s) => s.activity)
  const setActivity = useApp((s) => s.setActivity)
  const backupDirty = useApp((s) => s.settings.backupDirty)
  // Same source the Settings toggle writes, so the rail cannot claim a capture
  // that is not running or stay quiet about one that is.
  const recording = useApp((s) => s.settings.debugLogEnabled === true)

  return (
    <div className="activitybar">
      <div className="activity-scroll">
      {items.map((it) => (
        <button
          key={it.id}
          className={clsx('activity-btn', activity === it.id && 'active')}
          title={t(it.labelKey)}
          aria-label={t(it.labelKey)}
          onClick={() => setActivity(it.id)}
        >
          {it.icon}
          <RailLabel>{t(it.railKey ?? it.labelKey)}</RailLabel>
        </button>
      ))}
      </div>
      {/* Directly above the gear, because that is where a person looks for help
          — and because this rail is the only chrome that is on screen on every
          view, whatever is open. The status bar was the other candidate and it
          is the wrong shape for this: every chip there reports a state, three of
          them appear only when something is wrong, and they compete for one row
          of horizontal space that already holds the workspace, the session
          count, the approval countdown, the alert count, the backup warning, the
          update indicator and the local metric. A permanent action chip in that
          row either pushes a warning off a narrow window or teaches that a chip
          may or may not be a status — and this control has to be found by
          someone who has never gone looking for it.

          It does not take an `active` class: it opens a browser, so there is no
          view here for the rail to be showing. */}
      <button
        className="activity-btn"
        // The dot's meaning lives on the button, the way the gear's does below:
        // a bare red dot reads equally as "recording" and as "something is
        // broken", and the sentence is what separates them — for a hover and for
        // a screen reader, which gets this as the button's name.
        //
        // It is on THIS button rather than in the status bar because it has to
        // be true wherever the user is when they notice, and because the control
        // that turns it off is the one it is attached to.
        title={t(recording ? 'layout.activity.reportBugRecording' : 'layout.activity.reportBug')}
        aria-label={t(recording ? 'layout.activity.reportBugRecording' : 'layout.activity.reportBug')}
        onClick={() => reportBug()}
      >
        <Bug size={20} />
        {recording && <span className="activity-badge" aria-hidden />}
        <RailLabel>{t('layout.activity.reportBugRail')}</RailLabel>
      </button>
      <button
        className={clsx('activity-btn', activity === 'settings' && 'active')}
        // The dot's meaning lives on the button, not on the dot. Every control
        // in this rail says what it is through `title` and nothing else, and a
        // `title` covers its descendants — so hovering the dot answers "what is
        // this red thing" without the dot needing a tooltip of its own, and a
        // screen reader gets the same sentence as the button's name rather than
        // an unnamed decoration next to a button called "Settings". A bare dot
        // reads equally as "update available" or "something is broken"; naming
        // the export is the whole fix. It does NOT promise to open Backup &
        // Restore — this button opens Settings where it left off, and the
        // status-bar chip is the one that lands on the page.
        title={t(backupDirty ? 'layout.activity.settingsBackupDirty' : 'common.settings')}
        aria-label={t(backupDirty ? 'layout.activity.settingsBackupDirty' : 'common.settings')}
        onClick={() => setActivity('settings')}
      >
        <Settings size={20} />
        {backupDirty && <span className="activity-badge" aria-hidden />}
        <RailLabel>{t('layout.activity.settingsRail')}</RailLabel>
      </button>
    </div>
  )
}
