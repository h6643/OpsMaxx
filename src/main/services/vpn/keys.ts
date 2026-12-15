// Minting a WireGuard keypair. Storing one was the other half, and it is gone.
//
// OpsMaxx mints key material in exactly one place, and this is it. The split
// that used to be here is still here, but for the opposite reason: `mintKeypair`
// makes a pair and touches nothing, and `storeKeypair` no longer stores anywhere
// because the store it wrote to was deleted.
//
// The reason the split was introduced was an orphan: open the profile dialog,
// press "Generate keypair", press Cancel, and an entry stayed behind that no
// profile referenced. That failure is now impossible, but so is the thing the
// split was protecting. The two names are kept rather than merged because the
// request types are still what the renderer sends, and a caller written against
// the old signature should fail loudly rather than silently.
//
// Consequence, stated once and not repeated at each call site: a WireGuard
// profile cannot be saved with a key this app holds. The user can still mint a
// pair, read the halves off the form, and paste the private key into their own
// config. They just cannot leave it here.

import type { VpnKeygenResult, VpnMintResult } from '../../../shared/vpn'
import { wireguardDriver } from './drivers/wireguard'
import { describeVpnError, toVpnResult } from './errors'

export interface StoreKeypairRequest {
  /** Kept on the request, and no longer read: there is no store to name it in. */
  profileName: string
  workspaceId: string
  /** The only field still read. Minted here a moment ago, or pasted by the user. */
  privateKey: string
  /** Kept on the request, and no longer read: nothing to release any more. */
  replaces?: string
}

/**
 * A fresh keypair, stored nowhere.
 *
 * The private key crosses IPC to the renderer, which is not new — the caller
 * has always been able to reveal and copy the key it just made — but nothing
 * persists it. If the form is cancelled the pair is garbage collected with the
 * component and no trace of it exists.
 */
export async function mintKeypair(): Promise<VpnMintResult> {
  try {
    const pair = await wireguardDriver.keygen()
    if (!pair.privateKey) {
      return { ok: false, error: 'No private key was generated.', errorCode: 'internal' }
    }
    return { ok: true, privateKey: pair.privateKey, publicKey: pair.publicKey }
  } catch (e) {
    return toVpnResult(e)
  }
}

/**
 * Refused: there is no longer anywhere to put a WireGuard private key.
 *
 * `mintKeypair` still makes a pair, so the form can show the halves and let the
 * user copy them; it is only the persisting that is gone. The refusal comes
 * before any key is minted, because the public half is what the user would go
 * and authorise on their server — returning one for a key this app cannot keep
 * means authorising a tunnel that never completes.
 *
 * The request fields are kept and marked unread rather than dropped, so a
 * caller written against the old signature still type-checks loudly instead of
 * silently.
 */
export async function storeKeypair(req: StoreKeypairRequest): Promise<VpnKeygenResult> {
  void req
  if (!req.privateKey.trim()) {
    return { ok: false, error: 'No private key was supplied.', errorCode: 'internal' }
  }
  return { ok: false, error: describeVpnError('no-secret-store'), errorCode: 'no-secret-store' }
}
