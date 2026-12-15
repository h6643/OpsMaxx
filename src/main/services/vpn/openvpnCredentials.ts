// The OpenVPN secrets a person types: username, password, and the passphrase of
// an encrypted private key. Storing them was the point of this file, and it is
// gone.
//
// An `.ovpn` that needs any of them used to have nowhere to put them: the form
// had no fields, so every connect asked again — username and password in two
// prompts, then the passphrase — and asked again after every cancelled or
// timed-out attempt. Reported as "the tool keeps asking". The profile form and
// the connect prompt's "Save" box wrote them here by the same road every other
// piece of VPN key material took, and the profile carried refs rather than the
// secret itself.
//
// That road ended with the store it led into. What remains of this trade is
// worth naming, because it is the difference between the three VPN engines:
// OpenVPN can still connect, because `openvpnManagement.ts` falls back from the
// stored value to asking for it at connect time. WireGuard has no prompt that
// takes a private key, and an frp token has no prompt at all.

import type { OpenVpnCredentialsRequest, OpenVpnCredentialsResult } from '../../../shared/vpn'
import { describeVpnError } from './errors'

export async function storeOpenVpnCredentials(
  req: OpenVpnCredentialsRequest
): Promise<OpenVpnCredentialsResult> {
  if (!req.username && !req.password && !req.keyPassphrase) {
    return { ok: false, error: 'Nothing was supplied to save.', errorCode: 'internal' }
  }
  void req
  return {
    ok: false,
    error: describeVpnError('no-secret-store', 'They can still be entered when the tunnel connects.'),
    errorCode: 'no-secret-store'
  }
}
