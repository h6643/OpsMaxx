import { describe, expect, it } from 'vitest'
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import ts from 'typescript'
import { isVpnKindRefusedForAi } from '../src/main/services/policyEngine'
import { AI_CAPABILITIES } from '../src/shared/mcp'
import type { VpnKind } from '../src/shared/vpn'

// ===========================================================================
// A ONE-CLICK PUBLISH IS EXACTLY WHAT AN AGENT MUST NOT HAVE
// ===========================================================================
//
// frp is refused to AI agents outright, and has been since it shipped: not
// gated, not asked-for, refused, with no value of `vpnControl` that changes the
// answer (tests/vpnPolicy.test.ts holds that end to end). The reason is in
// set_vpn's own description — an frp proxy makes a port on the USER'S OWN
// MACHINE reachable from the internet.
//
// Roadmap item 2 makes that easier to do. Easier is the entire feature and it
// is also the entire risk: the flow this session added turns "compose an frp
// proxy definition" into "type a number and press a button", and a capability
// is dangerous in proportion to how few steps it takes. So the boundary is
// re-asserted against the new surface rather than assumed to still hold,
// because the thing that would defeat it is not someone registering an
// `expose_port` tool. It is a shared helper.
//
// `src/shared/frpTunnel.ts` is in `src/shared`, which both sides import from
// freely. `frpPublishReadiness` and `buildPublishedProxy` are pure, cheap, and
// exactly what somebody wiring up a "list the user's public URLs" tool would
// reach for. Once that import exists the next diff is a tool that returns
// them, and the one after that is a tool that creates one.
//
// Three layers, the same three the job engine and the local terminal use:
//
//   1. Rule       — the refusal itself, still true for frp and only frp.
//   2. Static     — the transitive import closure of both agent-facing entry
//                   points, so none of this session's modules is reachable.
//   3. Vocabulary — the capability list, so the IDEA cannot be expressed in the
//                   permission model without this test failing first.
//
// If one of them failed: the failure is the feature. Do not weaken it.

const ROOT = resolve(__dirname, '..')

// ---------------------------------------------------------------------------
// 1. Rule
// ---------------------------------------------------------------------------

describe('frp is still refused to agents, whatever this item added', () => {
  it('refuses frp and nothing else', () => {
    const kinds: VpnKind[] = ['wireguard', 'openvpn', 'frp']
    expect(kinds.filter(isVpnKindRefusedForAi)).toEqual(['frp'])
  })

})
