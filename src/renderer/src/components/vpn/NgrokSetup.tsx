import { useState } from 'react'
import { ChevronRight, ExternalLink, Plus, Trash2 } from 'lucide-react'
import { Modal } from '../common/Modal'
import { useApp } from '../../store/app'
import { toast } from '../../store/toast'
import type { NgrokSpec, NgrokTunnel, VpnProfile } from '../../types'
import { useT } from '../../lib/i18n'
import { Trans } from '../../lib/Trans'

/**
 * Creating an ngrok profile.
 *
 * ngrok is configured here rather than imported. It does have a config file
 * format, but that is not the unit of exchange: what a user has is an account
 * and a port they want published, and both are chosen here. The file this app
 * writes is generated from these fields at start, and carries no secret.
 *
 * The authtoken is handed to main and stored in the operating system's
 * credential store; the profile carries only a reference.
 */

/** A blank tunnel. `acknowledgedExposure` starts FALSE, deliberately. */
function blankTunnel(n: number): NgrokTunnel {
  return {
    name: n === 0 ? 'web' : `endpoint-${n + 1}`,
    proto: 'http',
    localPort: 3000,
    acknowledgedExposure: false
  }
}

/** Where an ngrok authtoken is minted. */
const NGROK_TOKEN_URL = 'https://dashboard.ngrok.com/get-started/your-authtoken'

export function NgrokSetup({
  existing,
  onClose,
  onDone
}: {
  /**
   * The profile being edited, or absent when creating one.
   *
   * Editing goes through this form rather than the generic profile form,
   * because the generic one branches on kind and has no ngrok branch — so
   * without this an ngrok profile could be created and then never changed, and
   * rotating an authtoken would mean deleting the profile and building it
   * again.
   */
  existing?: VpnProfile & { spec: NgrokSpec }
  onClose: () => void
  onDone: (p: VpnProfile) => void
}): React.JSX.Element {
  const t = useT()
  const upsertVpnProfile = useApp((s) => s.upsertVpnProfile)
  const activeId = useApp((s) => s.activeId)

  const [name, setName] = useState(existing?.name ?? 'ngrok')
  // A blank box on an existing profile means "keep the stored token".
  const [token, setToken] = useState('')
  const existingRef = existing?.spec.authtokenRef
  // None to start with. Somebody opening this often wants only the agent and
  // its authtoken saved, and a pre-filled `web -> 3000` row with an unticked
  // exposure box made that impossible: Save stayed disabled until they either
  // published a port they did not mean to or worked out to delete the row.
  const [tunnels, setTunnels] = useState<NgrokTunnel[]>(existing?.spec.tunnels ?? [])
  // Folded unless the profile being edited already publishes something. Read
  // once, so it is the initial state of the <details> and never fights the
  // user's own toggle.
  const [endpointsOpen] = useState(() => (existing?.spec.tunnels.length ?? 0) > 0)

  const [saving, setSaving] = useState(false)

  const patch = (i: number, next: Partial<NgrokTunnel>): void =>
    setTunnels((ts) => ts.map((tn, j) => (j === i ? { ...tn, ...next } : tn)))

  const ready =
    name.trim() !== '' &&
    (token.trim() !== '' || !!existingRef?.secretId) &&
    // Zero endpoints is a valid profile: an agent with its authtoken, ready
    // for a port to be added later. Every endpoint that IS here still needs
    // its exposure box ticked.
    tunnels.every(
      (tn) =>
        /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(tn.name) &&
        Number.isInteger(tn.localPort) &&
        tn.localPort > 0 &&
        tn.localPort < 65536 &&
        tn.acknowledgedExposure
    ) &&
    new Set(tunnels.map((tn) => tn.name)).size === tunnels.length

  const save = async (): Promise<void> => {
    if (!ready || saving) return
    setSaving(true)
    let authtokenRef = existingRef
    if (token.trim()) {
      const stored = await window.opsmaxx?.vpn.ngrokToken({
        profileName: name.trim(),
        workspaceId: existing?.workspaceId ?? activeId(),
        token: token.trim(),
        ...(existingRef?.secretId ? { replaces: existingRef.secretId } : {})
      })
      if (!stored?.ok || !stored.tokenRef) {
        toast(stored?.error ?? t('vpn.ngrok.storeRefused'), 'error')
        setSaving(false)
        return
      }
      authtokenRef = stored.tokenRef
    }
    if (!authtokenRef) {
      setSaving(false)
      return
    }
    const spec: NgrokSpec = {
      kind: 'ngrok',
      authtokenRef,
      tunnels
    }
    const profile: VpnProfile = {
      id: existing?.id ?? `vpn-${crypto.randomUUID()}`,
      workspaceId: existing?.workspaceId ?? activeId(),
      name: name.trim(),
      // Never on by default for a NEW profile. Starting this publishes a port
      // to the internet, which is not a thing that should happen because the
      // app launched — but an existing profile keeps whatever the user chose.
      autoStart: existing?.autoStart ?? false,
      spec
    }
    upsertVpnProfile(profile)
    toast(t('vpn.ngrok.saved', { name: profile.name }), 'ok')
    setSaving(false)
    onDone(profile)
  }

  return (
    <Modal
      title={existing ? t('vpn.ngrok.titleEdit') : t('vpn.ngrok.titleAdd')}
      subtitle={t('vpn.ngrok.subtitle')}
      size="lg"
      onClose={onClose}
      // `confirm` and the modal's own Cancel, rather than a hand-rolled pair
      // inside `footer` — which is for EXTRA controls and sits beside the
      // Cancel the modal already draws. This dialog shipped with two of them.
      confirm={{ label: saving ? t('common.saving') : t('common.save'), onClick: () => void save(), disabled: !ready || saving }}
    >
      <div className="field">
        <label className="field-label">{t('vpn.ngrok.name')}</label>
        <input className="input" value={name} onChange={(e) => setName(e.target.value)} />
      </div>

      <div className="field">
        <label className="field-label">{t('vpn.ngrok.authtoken')}</label>
        <input
          className="input mono"
          type="password"
          placeholder={
            existingRef?.secretId
              ? t('vpn.ngrok.keepStoredToken')
              : t('vpn.ngrok.tokenPlaceholder')
          }
          value={token}
          onChange={(e) => setToken(e.target.value)}
        />
        <button
          className="btn ghost sm"
          style={{ alignSelf: 'flex-start' }}
          onClick={() =>
            window.open(NGROK_TOKEN_URL, '_blank', 'noopener,noreferrer')
          }
        >
          <ExternalLink size={13} /> {t('vpn.ngrok.getToken')}
        </button>
        <span className="field-hint">
          {t('vpn.ngrok.tokenHint')}
        </span>
      </div>

      {/* flex: none, or the modal body's column squeezes it to its border. */}
      <details className="disclosure" style={{ flex: 'none' }} open={endpointsOpen}>
        <summary className="disclosure-head">
          <ChevronRight size={14} className="chev" />
          {t('vpn.ngrok.endpoints')}
          <span className="field-hint" style={{ fontWeight: 400 }}>
            {tunnels.length === 0
              ? t('vpn.ngrok.endpointsNone')
              : t('vpn.ngrok.endpointsSome', { count: tunnels.length })}
          </span>
        </summary>
        <div className="disclosure-body">
          {tunnels.length === 0 && (
            <span className="field-hint">{t('vpn.ngrok.endpointsLater')}</span>
          )}
          {tunnels.map((tn, i) => (
            <div key={i} className="col" style={{ gap: 6 }}>
              <div className="row" style={{ gap: 6 }}>
                <input
                  className="input"
                  style={{ maxWidth: 140 }}
                  placeholder={t('vpn.ngrok.endpointNamePlaceholder')}
                  value={tn.name}
                  onChange={(e) => patch(i, { name: e.target.value })}
                />
                <select
                  className="input"
                  style={{ maxWidth: 90 }}
                  value={tn.proto}
                  onChange={(e) => patch(i, { proto: e.target.value as NgrokTunnel['proto'] })}
                >
                  <option value="http">http</option>
                  <option value="tcp">tcp</option>
                  <option value="tls">tls</option>
                </select>
                <input
                  className="input"
                  style={{ maxWidth: 110 }}
                  placeholder={t('vpn.ngrok.localPortPlaceholder')}
                  value={String(tn.localPort)}
                  onChange={(e) => patch(i, { localPort: Number(e.target.value) || 0 })}
                />
                <input
                  className="input"
                  placeholder={
                    tn.proto === 'tcp'
                      ? t('vpn.ngrok.reservedAddressPlaceholder')
                      : t('vpn.ngrok.domainPlaceholder')
                  }
                  value={tn.domain ?? ''}
                  onChange={(e) => patch(i, { domain: e.target.value.trim() || undefined })}
                />
                <button
                  className="btn sm"
                  title={t('common.remove')}
                  onClick={() => setTunnels((ts) => ts.filter((_, j) => j !== i))}
                >
                  <Trash2 size={13} />
                </button>
              </div>
              {/* The gate. Per endpoint, and unticked by default, because this
                  is the one control that decides whether a port on this machine
                  becomes reachable from the whole internet. The driver refuses
                  to start without it as well — this box is not the only thing
                  standing between a click and a public URL. */}
              <label className="row" style={{ gap: 6, alignItems: 'flex-start' }}>
                <input
                  type="checkbox"
                  checked={tn.acknowledgedExposure}
                  onChange={(e) => patch(i, { acknowledgedExposure: e.target.checked })}
                />
                <span className="field-hint">
                  <Trans
                    i18nKey={tn.domain ? 'vpn.ngrok.ack' : 'vpn.ngrok.ackChangingUrl'}
                    values={{ port: tn.localPort || '?' }}
                    components={{ b: <b /> }}
                  />
                </span>
              </label>
            </div>
          ))}
          <button
            className="btn sm"
            style={{ alignSelf: 'flex-start' }}
            onClick={() => setTunnels((ts) => [...ts, blankTunnel(ts.length)])}
          >
            <Plus size={13} /> {t(tunnels.length === 0 ? 'vpn.ngrok.addFirstEndpoint' : 'vpn.ngrok.addEndpoint')}
          </button>
          {tunnels.length > 0 && <span className="field-hint">{t('vpn.ngrok.planNote')}</span>}
        </div>
      </details>
    </Modal>
  )
}
