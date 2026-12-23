import { useEffect, useState } from 'react'
import type { AutoStartSettings, AutoStartState } from '../../../../shared/autostart'
import {
  Palette,
  TerminalSquare,
  KeyRound,
  Shield,
  Activity,
  Keyboard,
  DatabaseBackup } from 'lucide-react'
import { useApp } from '../../store/app'
import type { ThemeMode } from '../../store/app'
import { useNav, SETTINGS_SECTIONS, SETTINGS_SECTION_LABEL_KEYS } from '../../store/nav'
import { isLoopbackHostKeyId } from '../../../../shared/ssh'
import type { SettingsSection } from '../../store/nav'
import { clsx } from '../../lib/format'
import { ShortcutManager } from './ShortcutManager'
import { BackupPanel } from './BackupPanel'
import { AgentPanel } from '../sshAgent/AgentPanel'
import { AddySetup } from '../addy/AddySetup'
import { SshSessions } from './SshSessions'
import { WebhookAlertSettings } from './WebhookAlertSettings'
import { CredProxyPanel } from './CredProxyPanel'
import { MachineGrants } from './MachineGrants'
import { parseTerminalScheme } from '../../../../shared/terminalTheme'
import { SchemePicker } from './SchemePicker'
import { toast } from '../../store/toast'
import { Switch } from '../common/Switch'
import { useT, t as currentT } from '../../lib/i18n'
import { Trans } from '../../lib/Trans'
import {
  LOCALES,
  LOCALE_NAMES,
  PSEUDO_LOCALE,
  englishT,
  parseLanguagePref,
  type MessageKey
} from '../../../../shared/i18n'

// The OpsMaxx pair first, the classic pair after. Labelled rather than
// capitalised, because "OpsMaxx" is not what capitalising "opsmaxx" gives.
const THEME_OPTIONS: [ThemeMode, MessageKey][] = [
  ['opsmaxx', 'settingsPage.appearance.theme.opsmaxx'],
  ['opsmaxx-light', 'settingsPage.appearance.theme.opsmaxxLight'],
  ['dark', 'settingsPage.appearance.theme.classicDark'],
  ['light', 'settingsPage.appearance.theme.classicLight'],
  ['system', 'settingsPage.appearance.theme.system']
]

// Keyed by the nav store's union rather than by a list that describes itself,
// so a page added here without being added there — and therefore unreachable
// from any `openSettings(...)` button — fails the build, and a page added to
// the union without a label here fails it too.
const SECTION_ICONS: Record<SettingsSection, React.JSX.Element> = {
  appearance: <Palette size={16} />,
  terminal: <TerminalSquare size={16} />,
  ssh: <KeyRound size={16} />,
  security: <Shield size={16} />,
  monitoring: <Activity size={16} />,
  shortcuts: <Keyboard size={16} />,
  backup: <DatabaseBackup size={16} />
}

// The label comes from nav.ts, which is where the palette reads it too.
const SECTION_META = Object.fromEntries(
  SETTINGS_SECTIONS.map((id) => [id, { labelKey: SETTINGS_SECTION_LABEL_KEYS[id], icon: SECTION_ICONS[id] }])
) as Record<SettingsSection, { labelKey: MessageKey; icon: React.JSX.Element }>

const SECTIONS: SettingsSection[] = [
  // Settings opens here, so leaving it out of the list made the landing page an
  // unlisted page: its rows showed, the nav said you were nowhere, and nothing
  // could bring you back to it after visiting another section.
  'appearance',
  'terminal',
  'ssh',
  'security',
  'monitoring',
  'shortcuts',
  'backup'
]

/**
 * Every setting, by the words a person would type looking for it.
 *
 * `aliases` carries the words the visible copy does not: technical terms and
 * synonyms people actually type, kept out of sight rather than pushed into a
 * carefully written label.
 *
 * `titleKey` is the key the row's `.s-title` renders, because that text is also
 * how a result finds its row again after jumping to the section — see the jump
 * effect in `Settings`. Index and row share one key, so no translation can
 * split them; a row in a sub-panel has its own key here and must read the same.
 *
 * This is a hand-kept list because there is no registry to drive it from:
 * SECTION_META keys the sections, and the rows themselves are literal JSX. It
 * covers what Settings renders, including the rows the sub-panels own; it is
 * not required to be exhaustive to be useful, and a missing entry costs a
 * search that finds nothing rather than a broken screen.
 */
interface SettingEntry {
  section: SettingsSection
  /** The key the row's `.s-title` renders, exactly. */
  titleKey: MessageKey
  /** What the row is about, in roughly the row's own words. */
  descKey: MessageKey
  /** What people type that the visible copy does not say. English in every
   *  language: technical terms get typed in English whatever the UI is in. */
  aliases?: string
}

const SETTING_INDEX: SettingEntry[] = [
  // Appearance
  { section: 'appearance', titleKey: 'settingsPage.appearance.theme.title', descKey: 'settingsPage.appearance.theme.desc', aliases: 'opsmaxx dark light system colour color' },
  {
    section: 'appearance',
    titleKey: 'settingsPage.autoStart.title',
    descKey: 'settingsPage.index.autoStart.desc',
    aliases: 'autostart auto start login item startup boot'
  },
  {
    section: 'appearance',
    titleKey: 'settingsPage.autoStart.hidden.title',
    descKey: 'settingsPage.index.startHidden.desc',
    aliases: 'autostart hidden headless tray dock'
  },
  {
    section: 'appearance',
    titleKey: 'settings.language.title',
    descKey: 'settingsPage.index.language.desc',
    aliases: 'language locale translation chinese french spanish german 中文 français español deutsch'
  },
  { section: 'appearance', titleKey: 'settingsPage.appearance.compact.title', descKey: 'settingsPage.index.compact.desc', aliases: 'dense spacing compact size' },
  // Terminal
  {
    section: 'terminal',
    titleKey: 'settingsPage.terminal.scheme.title',
    descKey: 'settingsPage.index.colourScheme.desc',
    aliases: 'color colours palette theme solarized dracula nord gruvbox one dark iterm'
  },
  {
    section: 'terminal',
    titleKey: 'settingsPage.terminal.clickToMove.title',
    descKey: 'settingsPage.index.clickToMove.desc',
    aliases: 'mouse click cursor position move caret cmux'
  },
  { section: 'terminal', titleKey: 'settingsPage.terminal.fontFamily.title', descKey: 'settingsPage.terminal.fontFamily.desc', aliases: 'typeface monospace' },
  { section: 'terminal', titleKey: 'settingsPage.terminal.fontSize.title', descKey: 'settingsPage.index.fontSize.desc', aliases: 'zoom bigger smaller text size' },
  { section: 'terminal', titleKey: 'settingsPage.terminal.cursorBlink.title', descKey: 'settingsPage.terminal.cursorBlink.desc', aliases: 'caret' },
  {
    section: 'terminal',
    titleKey: 'settingsPage.terminal.localTarget.title',
    descKey: 'settingsPage.index.localTarget.desc',
    // What someone types when they want this off: the words they know the
    // feature by, not the words the row happens to use.
    aliases: 'local terminal this machine localhost kill switch disable local shell docker kubernetes files own computer'
  },
  // Shortcuts
  {
    section: 'shortcuts',
    titleKey: 'settingsPage.shortcuts.hiddenWorkspaces.title',
    descKey: 'settingsPage.index.hiddenWorkspaces.desc',
    aliases: 'keyboard shortcut workspace switch'
  },
  // Monitoring
  {
    section: 'monitoring',
    titleKey: 'settingsPage.monitoring.alerts.title',
    descKey: 'settingsPage.index.alerts.desc',
    aliases: 'notifications alarms warnings turn off alerts'
  },
  {
    section: 'monitoring',
    titleKey: 'settingsPage.monitoring.threshold.title',
    descKey: 'settingsPage.index.threshold.desc',
    aliases: 'percent percentage cpu memory limit'
  },
  { section: 'monitoring', titleKey: 'settings.webhooks.title', descKey: 'settingsPage.index.webhook.desc', aliases: 'slack discord http post integration' },
  { section: 'monitoring', titleKey: 'settings.webhooks.url.title', descKey: 'settingsPage.index.webhookUrl.desc', aliases: 'slack discord endpoint url' },
  { section: 'monitoring', titleKey: 'settings.webhooks.test.title', descKey: 'settingsPage.index.webhookTest.desc', aliases: 'webhook test try' },
  { section: 'monitoring', titleKey: 'settings.webhooks.resolved.title', descKey: 'settingsPage.index.webhookRecover.desc', aliases: 'webhook recovery resolved clear' },
  // SSH
  {
    section: 'ssh',
    titleKey: 'settings.sshSessions.keep.title',
    descKey: 'settingsPage.index.keepAuth.desc',
    aliases: 'reuse multiplexing idle timeout 2fa two factor re-auth'
  },
  { section: 'ssh', titleKey: 'settings.sshSessions.shared.title', descKey: 'settingsPage.index.sharedConnections.desc', aliases: 'sessions open connections multiplex' },
  {
    section: 'ssh',
    titleKey: 'settingsPage.ssh.jobsDetached.title',
    descKey: 'settingsPage.index.jobsDetached.desc',
    aliases: 'detached nohup background jobs apt dpkg'
  },
  // Security
  { section: 'security', titleKey: 'settingsPage.knownHosts.title', descKey: 'settingsPage.index.knownHosts.desc', aliases: 'known hosts fingerprint host key mismatch' },
  { section: 'security', titleKey: 'settingsPage.credProxy.heading', descKey: 'settingsPage.index.credProxy.desc', aliases: 'proxy token api key injection' },
  // Backup
  { section: 'backup', titleKey: 'settingsPage.backup.heading', descKey: 'settingsPage.backup.sub', aliases: 'export import archive restore snapshot' }
]

/**
 * Every word of the query has to appear somewhere in the entry.
 *
 * Deliberately not fuzzy. A typo-tolerant matcher is a pile of scoring nobody
 * can predict, and the failure it prevents ("threshold" typed with a typo) is
 * rarer than the one it causes: a query that quietly matches something else.
 * Token containment means "webhook recovers" finds the row whose aliases say
 * "webhook" and whose title says "recovers".
 *
 * The English title is in the haystack in every language, beside the
 * translated one, for the same reason the aliases are English.
 */
function settingMatches(entry: SettingEntry, query: string): boolean {
  const hay = [
    currentT(entry.titleKey),
    currentT(entry.descKey),
    englishT(entry.titleKey),
    entry.aliases ?? '',
    currentT(SECTION_META[entry.section].labelKey)
  ]
    .join(' ')
    .toLowerCase()
  const words = query.toLowerCase().split(/\s+/).filter(Boolean)
  return words.length > 0 && words.every((w) => hay.includes(w))
}

/** Matching entries, each with its title in the current language. */
export function searchSettings(query: string): (SettingEntry & { title: string })[] {
  if (!query.trim()) return []
  return SETTING_INDEX.filter((e) => settingMatches(e, query)).map((e) => ({
    ...e,
    title: currentT(e.titleKey)
  }))
}

/**
 * A toggle backed by real, persisted state. The only kind this panel has.
 *
 * There used to be a second one, `Toggle`, which held its value in local
 * `useState` and reached nothing — placeholder UI from the original mock that
 * five settings were still wired to years later. It looked identical to this
 * one, so the only way to discover a setting did nothing was to set it, close
 * the pane and watch it snap back. That is what issue #35 reported about the
 * terminal's font family. Every control in here now writes to the store; a new
 * one that does not is a bug, not a placeholder.
 */
function SettingSwitch({
  label,
  desc,
  checked,
  onChange
}: {
  label: string
  desc: string
  checked: boolean
  onChange: (v: boolean) => void
}): React.JSX.Element {
  return (
    <div className="setting-row">
      <div className="s-info">
        <div className="s-title">{label}</div>
        <div className="s-desc">{desc}</div>
      </div>
      <Switch checked={checked} label={label} onChange={onChange} />
    </div>
  )
}

/**
 * Starting with the machine.
 *
 * Reads its own state from the OS rather than from our settings file, because
 * the login item is the OS's record and a user can remove it from System
 * Settings without telling us. A stored boolean would then be a claim that
 * disagreed with the machine.
 */
function AutoStartSetting(): React.JSX.Element | null {
  const t = useT()
  const [state, setState] = useState<AutoStartState | null>(null)

  useEffect(() => {
    void window.opsmaxx!.autoStart.get().then(setState)
  }, [])

  if (!state) return null

  if (!state.supported) {
    return (
      <div className="setting-row">
        <div className="s-info">
          <div className="s-title">{t('settingsPage.autoStart.title')}</div>
          <div className="s-desc">{state.reason}</div>
        </div>
      </div>
    )
  }

  const set = (next: Partial<AutoStartSettings>): void => {
    void window.opsmaxx!.autoStart
      .set({ openAtLogin: state.openAtLogin, openAsHidden: state.openAsHidden, ...next })
      .then(setState)
  }

  return (
    <>
      <SettingSwitch
        label={t('settingsPage.autoStart.title')}
        desc={t('settingsPage.autoStart.desc')}
        checked={state.openAtLogin}
        onChange={(v) => set({ openAtLogin: v })}
      />
      {state.openAtLogin && state.hiddenSupported && (
        <SettingSwitch
          label={t('settingsPage.autoStart.hidden.title')}
          desc={t('settingsPage.autoStart.hidden.desc')}
          checked={state.openAsHidden}
          onChange={(v) => set({ openAsHidden: v })}
        />
      )}
    </>
  )
}

// Real data: the SSH host keys trusted on first use. Forgetting one is how a
// user recovers after a server is legitimately rebuilt with a new key.
function KnownHosts(): React.JSX.Element {
  const t = useT()
  const [hosts, setHosts] = useState<{ id: string; fingerprint: string; addedAt: string }[]>([])

  const load = (): void => {
    void window.opsmaxx?.knownHosts.list().then((h) => setHosts(h ?? []))
  }
  useEffect(load, [])

  // Listed below as well, so the button never removes anything the user cannot
  // already see and check first.
  const stale = hosts.filter((h) => isLoopbackHostKeyId(h.id))

  return (
    <div style={{ marginBottom: 18 }}>
      <div className="setting-row">
        <div className="s-info">
          <div className="s-title">{t('settingsPage.knownHosts.title')}</div>
          <div className="s-desc">
            {hosts.length
              ? t('settingsPage.knownHosts.descSome')
              : t('settingsPage.knownHosts.descNone')}
          </div>
        </div>
        <button className="btn sm" onClick={load}>
          {t('common.refresh')}
        </button>
      </div>

      {/* Wreckage from the bug fixed in 0.36.2, and the reason this control
          exists: a user who connected through a tunnel a dozen times has a
          dozen of these and, before now, no way to remove them but one at a
          time -- without knowing which ones were junk. */}
      {stale.length > 0 && (
        <div className="setting-row">
          <div className="s-info">
            <div className="s-title warn">
              {t('settingsPage.knownHosts.stale.title', { count: stale.length })}
            </div>
            <div className="s-desc">
              <Trans i18nKey="settingsPage.knownHosts.stale.desc" components={{ br: <br /> }} />
            </div>
          </div>
          <button
            className="btn sm danger"
            onClick={async () => {
              for (const h of stale) await window.opsmaxx?.knownHosts.forget(h.id)
              toast(t('settingsPage.knownHosts.stale.removedToast', { count: stale.length }), 'ok')
              load()
            }}
          >
            {t('settingsPage.knownHosts.stale.remove', { count: stale.length })}
          </button>
        </div>
      )}
      {hosts.map((h) => (
        <div className="setting-row" key={h.id}>
          <div className="s-info">
            <div className="s-title mono">{h.id}</div>
            <div className="s-desc mono" style={{ fontSize: 11 }}>
              {h.fingerprint}
            </div>
          </div>
          <button
            className="btn sm danger"
            onClick={async () => {
              await window.opsmaxx?.knownHosts.forget(h.id)
              toast(t('settingsPage.knownHosts.forgotToast', { host: h.id }), 'ok')
              load()
            }}
          >
            {t('settingsPage.knownHosts.forget')}
          </button>
        </div>
      ))}
    </div>
  )
}
export function Settings(): React.JSX.Element {
  // Held in the nav store so an error raised anywhere in the app can send the
  // user to the page that resolves it — a host-key mismatch to Security, a
  // too-old build to Advanced -- rather than to Settings in general.
  const section = useNav((s) => s.settingsSection)
  const setSection = useNav((s) => s.setSettingsSection)
  const theme = useApp((s) => s.theme)
  const setTheme = useApp((s) => s.setTheme)
  const settings = useApp((s) => s.settings)
  const setSettings = useApp((s) => s.setSettings)
  const zoomTerminal = useApp((s) => s.zoomTerminal)
  const t = useT()

  // The search box, and the row a result asked for.
  const [query, setQuery] = useState('')
  const [jumpTo, setJumpTo] = useState<MessageKey | null>(null)
  const results = searchSettings(query)

  // Landing on the section is most of the answer; landing on the row is the
  // rest of it. Found by title text rather than by threading refs through the
  // rows. The trade is that a renamed label silently stops jumping — which is
  // why SETTING_INDEX says, at its `titleKey` field, that the two are the same
  // key.
  useEffect(() => {
    if (!jumpTo) return undefined
    const wanted = t(jumpTo)
    const title = [...document.querySelectorAll('.settings-content .s-title')].find(
      (el) => el.textContent?.trim() === wanted
    )
    const row = title?.closest('.setting-row')
    if (!row) return undefined
    row.classList.add('setting-hit')
    // Absent in jsdom, and a missing scroll is not worth an exception in a
    // renderer.
    row.scrollIntoView?.({ block: 'center' })
    const timer = setTimeout(() => row.classList.remove('setting-hit'), 2600)
    return () => {
      clearTimeout(timer)
      row.classList.remove('setting-hit')
    }
  }, [jumpTo, section, t])

  return (
    <div className="main">
      <div className="settings">
        <nav className="settings-nav">
          <input
            className="input settings-search"
            type="search"
            placeholder={t('settingsPage.search.label')}
            aria-label={t('settingsPage.search.label')}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          {query.trim() !== '' && (
            <div className="settings-results" role="listbox" aria-label={t('settingsPage.search.results')}>
              {results.length === 0 ? (
                // Said, rather than an empty box that looks broken.
                <div className="field-hint" style={{ padding: 'var(--sp-2) var(--sp-3)' }}>
                  {t('settingsPage.search.noMatch')}
                </div>
              ) : (
                results.map((e) => (
                  <button
                    key={`${e.section}:${e.titleKey}`}
                    className="nav-item result"
                    role="option"
                    onClick={() => {
                      setSection(e.section)
                      setJumpTo(e.titleKey)
                      // Clearing it puts the section list back, which is where
                      // the user now is. A result list left standing over the
                      // page they just jumped to is a second thing to dismiss.
                      setQuery('')
                    }}
                  >
                    <span className="result-title">{e.title}</span>
                    <span className="result-section">{t(SECTION_META[e.section].labelKey)}</span>
                  </button>
                ))
              )}
            </div>
          )}
          {SECTIONS.map((id) => (
            <button
              key={id}
              className={clsx('nav-item', section === id && 'active')}
              onClick={() => setSection(id)}
            >
              {SECTION_META[id].icon}
              {t(SECTION_META[id].labelKey)}
            </button>
          ))}
        </nav>

        <div className="settings-content">
          {section === 'appearance' && (
            <div className="settings-section">
              <h2>{t('settingsPage.appearance.heading')}</h2>
              <div className="sub">{t('settingsPage.appearance.sub')}</div>
              <div className="setting-row">
                <div className="s-info">
                  <div className="s-title">{t('settingsPage.appearance.theme.title')}</div>
                  <div className="s-desc">{t('settingsPage.appearance.theme.desc')}</div>
                </div>
                <div className="segment">
                  {THEME_OPTIONS.map(([mode, labelKey]) => (
                    <button
                      key={mode}
                      className={clsx('seg-btn', theme === mode && 'active')}
                      onClick={() => setTheme(mode)}
                    >
                      {t(labelKey)}
                    </button>
                  ))}
                </div>
              </div>
              <div className="setting-row">
                <div className="s-info">
                  <div className="s-title">{t('settings.language.title')}</div>
                  <div className="s-desc">{t('settings.language.desc')}</div>
                </div>
                <select
                  className="select"
                  style={{ width: 220 }}
                  value={parseLanguagePref(settings.language)}
                  onChange={(e) => setSettings({ language: parseLanguagePref(e.target.value) })}
                >
                  <option value="system">{t('settings.language.system')}</option>
                  {/* Each in its own language, never translated: someone who
                      cannot read the current one is looking for theirs. */}
                  {LOCALES.map((l) => (
                    <option key={l} value={l}>
                      {LOCALE_NAMES[l]}
                    </option>
                  ))}
                  {import.meta.env.DEV && <option value={PSEUDO_LOCALE}>{LOCALE_NAMES[PSEUDO_LOCALE]}</option>}
                </select>
              </div>
              <AutoStartSetting />
              <SettingSwitch
                label={t('settingsPage.appearance.compact.title')}
                desc={t('settingsPage.appearance.compact.desc')}
                checked={settings.compactDensity}
                onChange={(v) => setSettings({ compactDensity: v })}
              />
            </div>
          )}

          {section === 'terminal' && (
            <div className="settings-section">
              <h2>{t('settingsPage.terminal.heading')}</h2>
              <div className="sub">{t('settingsPage.terminal.sub')}</div>
              <SettingSwitch
                label={t('settingsPage.terminal.closeOnExit.title')}
                desc={t('settingsPage.terminal.closeOnExit.desc')}
                checked={settings.closeTabOnShellExit !== false}
                onChange={(v) => setSettings({ closeTabOnShellExit: v })}
              />
              <div className="setting-row">
                <div className="s-info">
                  <div className="s-title">{t('settingsPage.terminal.fontFamily.title')}</div>
                  <div className="s-desc">{t('settingsPage.terminal.fontFamily.desc')}</div>
                </div>
                <select
                  className="select"
                  style={{ width: 220 }}
                  value={settings.terminalFontFamily}
                  onChange={(e) => setSettings({ terminalFontFamily: e.target.value })}
                >
                  <option value="">{t('settingsPage.terminal.fontFamily.appDefault')}</option>
                  <option value="JetBrains Mono">JetBrains Mono</option>
                  <option value="SF Mono">SF Mono</option>
                  <option value="Cascadia Code">Cascadia Code</option>
                  <option value="Menlo">Menlo</option>
                </select>
              </div>
              <div className="setting-row">
                <div className="s-info">
                  <div className="s-title">{t('settingsPage.terminal.fontSize.title')}</div>
                  <div className="s-desc">
                    <Trans i18nKey="settingsPage.terminal.fontSize.desc" components={{ b: <b /> }} />
                  </div>
                </div>
                <div className="row" style={{ gap: 6 }}>
                  <button className="btn sm" onClick={() => zoomTerminal(-1)}>
                    −
                  </button>
                  <span className="mono" style={{ width: 34, textAlign: 'center' }}>
                    {settings.terminalFontSize}
                  </span>
                  <button className="btn sm" onClick={() => zoomTerminal(1)}>
                    +
                  </button>
                  <button className="btn sm" onClick={() => zoomTerminal('reset')}>
                    {t('common.reset')}
                  </button>
                </div>
              </div>
              <div className="setting-row wrap">
                <div className="s-info">
                  <div className="s-title" id="terminal-scheme-title">
                    {t('settingsPage.terminal.scheme.title')}
                  </div>
                  <div className="s-desc">{t('settingsPage.terminal.scheme.desc')}</div>
                </div>
                <div className="row" style={{ gap: 6 }}>
                  <button
                    className="btn sm"
                    onClick={() => {
                      void (async () => {
                        const text = await window.opsmaxx?.dialog.openScheme()
                        // Cancelled, or unreadable. Neither is worth a toast:
                        // the user either chose nothing or already knows.
                        if (!text) return
                        const parsed = parseTerminalScheme(text)
                        if (!parsed.ok) {
                          toast(parsed.error, 'error')
                          return
                        }
                        // Re-importing the same file replaces rather than
                        // duplicates: the id is derived from the name, and two
                        // rows reading "Campbell" would be unusable.
                        const rest = settings.terminalCustomSchemes.filter(
                          (s) => s.id !== parsed.scheme.id
                        )
                        setSettings({
                          terminalCustomSchemes: [...rest, parsed.scheme],
                          terminalScheme: parsed.scheme.id
                        })
                        toast(t('settingsPage.terminal.scheme.added', { name: parsed.scheme.name }), 'ok')
                      })()
                    }}
                  >
                    {t('settingsPage.terminal.scheme.import')}
                  </button>
                </div>
                <SchemePicker
                  value={settings.terminalScheme}
                  custom={settings.terminalCustomSchemes}
                  onChange={(id) => setSettings({ terminalScheme: id })}
                  labelledBy="terminal-scheme-title"
                />
              </div>
              <SettingSwitch
                label={t('settingsPage.terminal.cursorBlink.title')}
                desc={t('settingsPage.terminal.cursorBlink.desc')}
                checked={settings.terminalCursorBlink !== false}
                onChange={(v) => setSettings({ terminalCursorBlink: v })}
              />
              <SettingSwitch
                label={t('settingsPage.terminal.osc52.title')}
                desc={t('settingsPage.terminal.osc52.desc')}
                checked={settings.terminalOsc52 !== false}
                onChange={(v) => setSettings({ terminalOsc52: v })}
              />
              <SettingSwitch
                label={t('settingsPage.terminal.clickToMove.title')}
                desc={t('settingsPage.terminal.clickToMove.desc')}
                checked={settings.terminalClickToMove === true}
                onChange={(v) => setSettings({ terminalClickToMove: v })}
              />
              {/* The switch main already enforced and nothing could reach.
                  services/localGate.ts kept its own copy of this flag and
                  documented a user toggle for it, but no code ever wrote the
                  setting — so the kill switch existed and could not be pulled.

                  The copy says "this machine" rather than "local terminal"
                  deliberately: it gates every local target, not only the shell.
                  Turning it off also refuses the Docker, Kubernetes, Compose,
                  cron, host-facts, Files and metrics panels' "This machine"
                  option, and ends any local Files session already open. */}
              <SettingSwitch
                label={t('settingsPage.terminal.localTarget.title')}
                desc={t('settingsPage.terminal.localTarget.desc')}
                checked={settings.localTerminalEnabled !== false}
                onChange={(v) => setSettings({ localTerminalEnabled: v })}
              />
            </div>
          )}

          {section === 'shortcuts' && (
            <div className="settings-section">
              <h2>{t('settingsPage.shortcuts.heading')}</h2>
              <div className="sub">{t('settingsPage.shortcuts.sub')}</div>
              <SettingSwitch
                label={t('settingsPage.shortcuts.hiddenWorkspaces.title')}
                desc={t('settingsPage.shortcuts.hiddenWorkspaces.desc')}
                checked={settings.switchHiddenWorkspaces}
                onChange={(v) => setSettings({ switchHiddenWorkspaces: v })}
              />
              <ShortcutManager />
            </div>
          )}

          {section === 'monitoring' && (
            <div className="settings-section">
              <h2>{t('settingsPage.monitoring.heading')}</h2>
              <div className="sub">{t('settingsPage.monitoring.sub')}</div>
              {/* The settings KEY stays `resourceAlertsEnabled` so saved settings
                  still load, but the label was only ever half true: this switch
                  gates checkUnitAlerts as well as checkResourceAlerts, and every
                  webhook is posted from inside one of the two. */}
              <SettingSwitch
                label={t('settingsPage.monitoring.alerts.title')}
                desc={t('settingsPage.monitoring.alerts.desc')}
                checked={settings.resourceAlertsEnabled}
                onChange={(v) => setSettings({ resourceAlertsEnabled: v })}
              />
              <div className="setting-row">
                <div className="s-info">
                  <div className="s-title">{t('settingsPage.monitoring.threshold.title')}</div>
                  <div className="s-desc">
                    <Trans
                      i18nKey="settingsPage.monitoring.threshold.desc"
                      components={{ strong: <strong /> }}
                    />
                  </div>
                </div>
                <div className="segment">
                  {[70, 80, 90, 95].map((pct) => (
                    <button
                      key={pct}
                      className={clsx('seg-btn', settings.resourceAlertThreshold === pct && 'active')}
                      disabled={!settings.resourceAlertsEnabled}
                      onClick={() => setSettings({ resourceAlertThreshold: pct })}
                    >
                      {pct}%
                    </button>
                  ))}
                </div>
              </div>
              <WebhookAlertSettings />
            </div>
          )}

          {section === 'ssh' && (
            <div className="settings-section">
              <h2>{t('settingsPage.ssh.heading')}</h2>
              <div className="sub">{t('settingsPage.ssh.sub')}</div>
              <SshSessions />
              {/* Spelled out rather than summarised, because it is the one
                  setting here that decides whether OpsMaxx writes anything
                  to your machines. An operator is owed the exact list, and the
                  honest description of what turning it OFF costs — which is not
                  "less is written", it is "a long command dies with the
                  connection, and apt and dpkg do not survive that". */}
              <SettingSwitch
                label={t('settingsPage.ssh.jobsDetached.title')}
                desc={t('shared.jobs.detachedSettingNote')}
                checked={settings.jobsDetached !== false}
                onChange={(v) => setSettings({ jobsDetached: v })}
              />

              <h3>{t('settingsPage.ssh.agent.heading')}</h3>
              <div className="sub">{t('settingsPage.ssh.agent.sub')}</div>
              <AgentPanel />
            </div>
          )}

          {section === 'backup' && (
            <div className="settings-section">
              <h2>{t('settingsPage.backup.heading')}</h2>
              <div className="sub">{t('settingsPage.backup.sub')}</div>
              <BackupPanel />
            </div>
          )}

          {section === 'security' && (
            <div className="settings-section">
              <h2>{t('settingsPage.machineGrants.heading')}</h2>
              <div className="sub">{t('settingsPage.machineGrants.sub')}</div>
              <MachineGrants />
            </div>
          )}

          {section === 'security' && (
            <div className="settings-section">
              <h2>{t('settingsPage.security.heading')}</h2>
              <div className="sub">{t('settingsPage.security.sub')}</div>
              <KnownHosts />
              {/* Credential storage is not a choice, so it is not a switch.
                  A switch here read as a guarantee the user could withdraw --
                  and the three rows that used to sit below this one (keychain,
                  auto-lock, confirm-destructive) were all painted: they held
                  their state in a local `useState` and persisted nothing. A
                  security control that cannot be turned off is worse than
                  absent, because the user believes they turned it off. */}
              <div className="setting-row">
                <div className="s-info">
                  <div className="s-title">{t('settingsPage.security.credentialStorage.title')}</div>
                  <div className="s-desc">{t('settingsPage.security.credentialStorage.desc')}</div>
                </div>
                <span className="pill ok">{t('settingsPage.security.credentialStorage.alwaysOn')}</span>
              </div>
            </div>
          )}

          {/* Roadmap item 7. It sits under Security rather than Connections
              because what it configures is where a stored credential is
              allowed to go, which is the same question the vault above
              answers for SSH. */}
          {section === 'security' && (
            <div className="settings-section">
              <h2>{t('settingsPage.credProxy.heading')}</h2>
              <div className="sub">{t('settingsPage.credProxy.sub')}</div>
              <CredProxyPanel />

              {/* The feature's one name. This heading said "addy" — the relay's
                  name — so the same feature was Sync on the rail, Sync &
                  devices on its page and addy here. */}
              <h3>{t('settingsPage.sync.heading')}</h3>
              <div className="sub">
                {t('settingsPage.sync.sub')}
              </div>
              {/* Guards itself now. Unguarded, this was a second door to
                  minting an account on a machine that already has one — and
                  `createAccount` overwrites the account and the enrolment
                  file, so it silently took the device off the first one. */}
              <AddySetup />
            </div>
          )}

        </div>
      </div>
    </div>
  )
}
