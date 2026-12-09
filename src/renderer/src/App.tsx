import { useEffect, useState } from 'react'
import { useApp } from './store/app'
import { RevokedScreen } from './components/addy/RevokedScreen'
import { AgentApprovalWatcher } from './components/sshAgent/AgentApprovalWatcher'
import { ConflictChooser } from './components/addy/ConflictChooser'
import type { AddyRevocation } from '../../preload'
import { startBackupRunWatch } from './store/backupRuns'
import { startAddyLinkWatch } from './store/addy'
import { clsx } from './lib/format'
import { deferredView } from './lib/deferredView'
import { initPersistence } from './store/persist'
import { applyLanguage } from './lib/i18n'
import { startVaultLockWatch } from './store/vault'
import { useHotkeys } from './hooks/useHotkeys'
import { TitleBar } from './components/layout/TitleBar'
import { Sidebar } from './components/layout/Sidebar'
import { WorkspacePanel } from './components/panel/WorkspacePanel'
import { VaultUnlockModal } from './components/vault/VaultUnlockModal'
import { OnboardingTour } from './components/onboarding/OnboardingTour'
import { SetupCard } from './components/onboarding/SetupCard'
import { FeatureTipCard } from './components/onboarding/FeatureTipCard'
import { CommandPalette } from './components/palette/CommandPalette'
import { AddServerModal } from './components/connections/AddServerModal'
import { ConnectionsCenter } from './components/connections/ConnectionsCenter'
import { RouteEditor } from './components/connections/RouteEditor'
import { SshConfigImport } from './components/connections/SshConfigImport'
import { ReportBugModal } from './components/common/ReportBugModal'
import { SshPrompt } from './components/connections/SshPrompt'
import { VpnPromptModal } from './components/vpn/VpnPromptModal'
import { WorkspaceManager } from './components/workspace/WorkspaceManager'
import { WorkspaceUnlock } from './components/workspace/WorkspaceUnlock'
import { Toasts } from './components/common/Toasts'

const vaultView = deferredView(() =>
  import('./components/vault/VaultView').then((m) => m.VaultView)
)
const settingsView = deferredView(() =>
  import('./components/settings/Settings').then((m) => m.Settings)
)
const VaultView = vaultView.View
const Settings = settingsView.View
const DEFERRED_VIEWS = [vaultView, settingsView]

// The connections panel stays mounted whatever the active view is: unmounting
// it would tear down every live terminal, so switching away and back would
// drop running processes. Other views are cheap and mount on demand.
function MainArea(): React.JSX.Element {
  const activity = useApp((s) => s.activity)
  const onConnections = activity === 'connections'

  return (
    <>
      <div className={clsx('main-host', !onConnections && 'hidden')} aria-hidden={!onConnections}>
        <WorkspacePanel />
      </div>
      {/* The connection center is the directory of servers. It replaces the
          sessions panel rather than sitting beside it — the sessions panel is
          the open tabs, and this is the list you pick the next one from. */}
      {activity === 'connection-center' && <ConnectionsCenter />}
      {activity === 'vault' && <VaultView />}
      {activity === 'settings' && <Settings />}
    </>
  )
}

export default function App(): React.JSX.Element {
  useHotkeys()
  /**
   * Resolved before anything else renders.
   *
   * `undefined` means "not asked yet" and is deliberately distinct from `null`,
   * which means "asked, and this device is fine". Rendering the app while the
   * answer is unknown would show a sidebar full of server names for however
   * many milliseconds the IPC round trip takes, on precisely the machine that
   * is not supposed to see them again.
   */
  const [revocation, setRevocation] = useState<AddyRevocation | null | undefined>(undefined)
  useEffect(() => {
    const bridge = window.opsmaxx?.addy
    // No bridge at all (a build without one, or a test harness) is not a
    // revocation. Failing towards blocked here would brick every such build.
    if (!bridge) {
      setRevocation(null)
      return
    }
    // And listen, because a device can be removed while this window is open:
    // main wipes it there and then, and without this the app carries on
    // looking normal over a deleted estate until somebody relaunches — which
    // for a machine left running on a desk is never.
    const stop = bridge.onRevoked?.((t) => setRevocation(t as never))

    void bridge.revocation().then(
      (r) => setRevocation(r?.cleared ? null : r),
      () => setRevocation(null)
    )
    return stop
  }, [])
  const theme = useApp((s) => s.theme)
  const modal = useApp((s) => s.modal)
  const paletteOpen = useApp((s) => s.paletteOpen)

  useEffect(() => {
    void initPersistence()
  }, [])

  // After the first paint, not before it: that is the whole point of keeping
  // them out of the startup bundle. See deferredView.
  useEffect(() => {
    // With a ceiling: restoring several terminals can keep the renderer busy
    // long enough that idle never comes before the first click.
    const id = requestIdleCallback(() => DEFERRED_VIEWS.forEach((v) => void v.preload()), {
      timeout: 2000
    })
    return () => cancelIdleCallback(id)
  }, [])

  // App level, not inside the Vault view. Whatever is on screen when the vault
  // secures or locks, the decrypted entries this renderer is holding have to
  // go — see startVaultLockWatch for what leaving them behind meant.
  useEffect(() => startVaultLockWatch(), [])
  // App level, not panel level: a six-hourly backup almost never lands while
  // somebody is looking at the Backup page, and a run nobody heard about leaves
  // the warning up. See startBackupRunWatch.
  useEffect(() => startBackupRunWatch(), [])
  // App level for the same reason: an `opsmaxx://` link can arrive whatever is
  // on screen, and the setup flow it fills may not be mounted. See
  // startAddyLinkWatch.
  useEffect(() => startAddyLinkWatch(), [])

  // The first frame's language came from main (bootLocale); this follows the
  // setting from then on, including the saved value arriving on load.
  const language = useApp((s) => s.settings.language)
  useEffect(() => {
    void applyLanguage(language)
  }, [language])

  // Density is a root attribute so it can tighten every surface from CSS
  // rather than threading a prop through every component.
  const compact = useApp((s) => s.settings.compactDensity)
  useEffect(() => {
    document.documentElement.toggleAttribute('data-compact', compact)
  }, [compact])

  useEffect(() => {
    const apply = (mode: string): void => {
      if (mode === 'opsmaxx' || mode === 'opsmaxx-light') {
        document.documentElement.setAttribute('data-theme', mode)
        return
      }
      const dark =
        mode === 'dark' ||
        (mode === 'system' && window.matchMedia('(prefers-color-scheme: dark)').matches)
      document.documentElement.setAttribute('data-theme', dark ? 'dark' : 'light')
    }
    apply(theme)
    // To the OS the OpsMaxx themes are plain dark and light: native menus,
    // scrollbars and the title bar follow `nativeTheme`, which only knows
    // dark, light and system.
    window.opsmaxx?.theme.set(
      theme === 'opsmaxx' ? 'dark' : theme === 'opsmaxx-light' ? 'light' : theme
    )
  }, [theme])

  // Nothing at all rather than a flash of the app. The window is already
  // showing the shell's background at this point, and this resolves in one IPC
  // round trip.
  if (revocation === undefined) return <div className="app" />

  if (revocation) {
    return (
      <RevokedScreen
        state={revocation}
        onClear={async () => {
          await window.opsmaxx?.addy.clearRevocation()
          setRevocation(null)
        }}
        onRetry={async () => {
          // Re-runs the deletion and takes back whatever it reports, so a
          // second failure shows its own reason rather than the first one's.
          const next = await window.opsmaxx?.addy.retryWipe?.()
          if (next) setRevocation(next as never)
        }}
      />
    )
  }

  return (
    <div className="app">
      <TitleBar />
      <div className="app-body">
        <Sidebar />
        <MainArea />
      </div>

      {paletteOpen && <CommandPalette />}
      {modal === 'add-server' && <AddServerModal />}
      {modal === 'route-editor' && <RouteEditor />}
      {modal === 'workspaces' && <WorkspaceManager />}
      {modal === 'import-ssh' && <SshConfigImport />}
      {modal === 'report-bug' && <ReportBugModal />}
      {/* Not a `modal` kind: the unlock prompt can appear over any view. */}
      <WorkspaceUnlock />
      {/* Can appear during any connection attempt, including SFTP and metrics. */}
      <SshPrompt />
      {/* Global, like SshPrompt: a VPN started from the Tunnels view can ask for
          an OTP long after the user has moved on to a terminal. */}
      <VpnPromptModal />
      {/* Surfaces an AI approval request no matter which tab is active. */}
      {/* And an SSH agent signature request, for a stronger reason: the thing
          asking is almost never OpsMaxx. It is `git push` in a terminal, or
          ansible, or a script, so the user is looking at something else
          entirely. */}
      <AgentApprovalWatcher />
      {/* Two devices changed the same thing. Neither copy was thrown away and
          somebody has to choose, so it appears wherever they are. */}
      <ConflictChooser />
      <VaultUnlockModal />
      <SetupCard />
      <OnboardingTour />
      <FeatureTipCard />
      <Toasts />
    </div>
  )
}
