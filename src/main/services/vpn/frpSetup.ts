// The one credential the guided tunnel setup collects, and where it went.
//
// The guided setup asks for three things exactly once: the frp server, the
// domain the operator pointed at it, and the server's token. Two of those are
// plain JSON and go on the profile. The third is a secret, and a secret on a
// profile is a secret in `store.ts`'s plain-JSON blob — so it took the same
// road every other piece of VPN key material took, and the profile got a ref.
//
// That road is gone now: the store it led into no longer exists. The function
// keeps its name, its signature and its result type, and answers the same
// question the form asks — "did the token land somewhere?" — with no.
//
// Deliberately not a general "write an frp secret" channel. Proxy secret keys,
// plugin passwords and OIDC client secrets are not here: each of those belongs
// to a proxy the full editor owns, and one channel that can write any of them
// is one channel that has to be reasoned about for all of them.

import type { FrpTokenResult } from '../../../shared/vpn'
import { describeVpnError } from './errors'

export interface StoreFrpTokenRequest {
  /** Kept on the request, and no longer read: there is no store to name it in. */
  profileName: string
  workspaceId: string
  /** The frp server's `auth.token`, as the operator pasted it. */
  token: string
  /** Kept on the request, and no longer read: nothing to release any more. */
  replaces?: string
}

/**
 * Refused: there is nowhere left to put an frp server token.
 *
 * Returns a result rather than throwing, because every VPN channel does — the
 * form reads `ok` and `errorCode` and has never needed a stack trace here.
 *
 * The refusal reports `no-secret-store`, not `vault-locked`. That code means
 * "a lock is holding you up and it can be lifted"; nothing can be lifted now,
 * and telling the user to retry would only be true until they retried.
 */
export async function storeFrpToken(req: StoreFrpTokenRequest): Promise<FrpTokenResult> {
  if (!req.token.trim()) {
    return { ok: false, error: 'No token was supplied.', errorCode: 'internal' }
  }
  void req.profileName
  void req.workspaceId
  void req.replaces
  return { ok: false, error: describeVpnError('no-secret-store'), errorCode: 'no-secret-store' }
}
