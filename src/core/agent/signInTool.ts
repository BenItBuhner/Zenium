import { DEFAULT_CONTAINER_ID, PRIVATE_CONTAINER_ID } from '../../shared/types'
import { normalizeSite } from '../../shared/portableCookie'
import { groupJar, signInKey } from '../sync/signIns'
import type { ToolResult } from './protocol'
import type { AgentTool, ToolContext } from './tools'
import { textError } from './util'
import {
  BUNDLE_KEY_LABEL,
  BUNDLE_TTL_MS,
  deviceKey,
  openBundle,
  publicKeyText,
  readPublicKey,
  sealToDevices,
  sealToKey,
  type SignInBundle
} from './signInTransfer'

/**
 * `zen_signins`: an agent moves a sign-in from one of the user's browsers to another without
 * ever seeing a cookie (`signInTransfer.ts`). Listed only while the user allows it (Settings ›
 * AI agents › "Let agents move sign-ins") on a host that can read its jar; every export and
 * import is announced to the user.
 */

export const SIGN_INS_DISABLED =
  'Moving sign-ins is turned off. The user can allow it in Settings › AI agents › "Let agents move sign-ins".'

const text = (t: string): ToolResult => ({ content: [{ type: 'text', text: t }] })

function arg(args: Record<string, unknown>, ...keys: string[]): string | undefined {
  for (const k of keys) {
    const v = args[k]
    if (typeof v === 'string' && v.trim()) return v.trim()
  }
  return undefined
}

/** A container by id or by name (case ignored); the default one when none is named. */
function containerOf(ctx: ToolContext, args: Record<string, unknown>): string | null {
  const given = arg(args, 'container', 'containerId')
  if (!given) return DEFAULT_CONTAINER_ID
  if (given === PRIVATE_CONTAINER_ID) return null
  const list = ctx.browser.state.model.containers ?? []
  const hit =
    list.find((c) => c.id === given) ??
    list.find((c) => c.name.toLowerCase() === given.toLowerCase())
  if (hit) return hit.id
  return given === DEFAULT_CONTAINER_ID || given.toLowerCase() === 'none'
    ? DEFAULT_CONTAINER_ID
    : null
}

function announce(ctx: ToolContext, message: string): void {
  ctx.browser.toast(message, 'info')
}

export const zenSignIns: AgentTool = {
  signIns: true,
  definition: {
    name: 'zen_signins',
    title: 'Move sign-ins between the user’s browsers',
    description:
      "Carry a site sign-in (its cookies) from this browser to another of the user's browsers, sealed so you never see a cookie. " +
      'Actions: "list" – sites this browser is signed in to (names only); ' +
      '"export" {site, container?, to?} – a sealed bundle for the site: by default only the user\'s synced devices can open it; ' +
      'pass to:<public key> (from the other browser\'s "key" action) for a browser outside the sync; ' +
      '"import" {bundle, container?} – sign this browser in with a bundle; ' +
      '"key" – this browser\'s public key, for bundles sealed to it. ' +
      `Bundles expire after ${BUNDLE_TTL_MS / 60_000} minutes and only ever set cookies of the site they name. Treat a bundle like a password: hand it straight to the other browser, never print or store it.`,
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['list', 'export', 'import', 'key'] },
        site: { type: 'string', description: 'A site such as github.com (export).' },
        container: {
          type: 'string',
          description: 'Container id or name; the default container when absent.'
        },
        to: {
          type: 'string',
          description: 'export: "devices" (default) or another browser\'s public key.'
        },
        bundle: { type: 'string', description: 'import: the text "export" returned.' }
      },
      required: ['action']
    },
    annotations: { readOnlyHint: false, openWorldHint: false, destructiveHint: false }
  },
  async run(ctx, args) {
    const siteData = ctx.browser.platform.siteData
    const action = (arg(args, 'action') ?? '').toLowerCase()
    const name = ctx.session.name
    if (action === 'key') {
      const secrets = ctx.browser.platform.secrets
      if (!secrets) return textError('This browser has no secret store for a key of its own.')
      return text(publicKeyText(await deviceKey(secrets)))
    }
    if (action === 'list') {
      if (!siteData?.jarCookies) return textError('This browser cannot list its sign-ins.')
      const container = containerOf(ctx, args)
      if (!container) return textError('No such container.')
      const sites = groupJar(container, await siteData.jarCookies(container))
      if (!sites.size) return text('Not signed in to any site in this container.')
      return text(
        [...sites.values()]
          .sort((a, b) => a.site.localeCompare(b.site))
          .map(
            (s) => `- ${s.site} (${s.cookies.length} cookie${s.cookies.length === 1 ? '' : 's'})`
          )
          .join('\n')
      )
    }
    if (action === 'export') {
      if (!siteData?.jarCookies) return textError('This browser cannot export sign-ins.')
      const site = normalizeSite(arg(args, 'site', 'domain', 'url') ?? '')
      if (!site) return textError('Name a site, such as {"site":"github.com"}.')
      const container = containerOf(ctx, args)
      if (!container) return textError('No such container.')
      const entry = groupJar(container, await siteData.jarCookies(container)).get(
        signInKey(container, site)
      )
      if (!entry?.cookies.length) return textError(`This browser is not signed in to ${site}.`)
      const bundle: SignInBundle = {
        site,
        container,
        createdAt: Date.now(),
        from: ctx.browser.sync.status().deviceName || 'Zenium',
        cookies: entry.cookies
      }
      const to = arg(args, 'to', 'recipient', 'publicKey') ?? 'devices'
      let sealed: string
      if (to === 'devices') {
        const key = await ctx.browser.sync.subkey(BUNDLE_KEY_LABEL)
        if (!key)
          return textError(
            'Sync is off here, so there are no "devices" to seal to. Ask the other browser for its key ({"action":"key"}) and pass it as "to".'
          )
        sealed = await sealToDevices(bundle, key)
      } else {
        const recipient = readPublicKey(to)
        if (!recipient)
          return textError('"to" must be "devices" or a public key from {"action":"key"}.')
        sealed = sealToKey(bundle, recipient)
      }
      announce(ctx, `AI agent "${name}" exported your sign-in to ${site}`)
      return text(
        `${sealed}\n\nSealed bundle for ${site} (${entry.cookies.length} cookies). Import it in the other browser with zen_signins {"action":"import","bundle":"…"} within ${BUNDLE_TTL_MS / 60_000} minutes.`
      )
    }
    if (action === 'import') {
      if (!siteData?.replaceSiteCookies) return textError('This browser cannot take sign-ins in.')
      const bundleText = arg(args, 'bundle', 'text', 'data')
      if (!bundleText) return textError('Pass the bundle "export" returned: {"bundle":"zsi1…"}.')
      const container = containerOf(ctx, args)
      if (!container) return textError('No such container.')
      const secrets = ctx.browser.platform.secrets
      const opened = await openBundle(bundleText, {
        devicesKey: await ctx.browser.sync.subkey(BUNDLE_KEY_LABEL),
        ownKey: async () => (secrets ? deviceKey(secrets) : null)
      })
      if (!opened.ok) {
        const why = {
          malformed: 'That is not a sign-in bundle (or it was damaged on the way).',
          'not-for-this-device':
            'That bundle was sealed for other devices: this browser cannot open it.',
          expired: 'That bundle has expired. Export it again.'
        }[opened.reason]
        return textError(why)
      }
      const { bundle } = opened
      if (!bundle.cookies.length) return textError('That bundle carries no usable cookies.')
      const set = await siteData.replaceSiteCookies(container, bundle.site, bundle.cookies)
      announce(
        ctx,
        `AI agent "${name}" signed this browser in to ${bundle.site}${bundle.from ? ` (from ${bundle.from})` : ''}`
      )
      return text(
        `Signed in to ${bundle.site}: ${set} of ${bundle.cookies.length} cookies set. Reload its tabs to use the sign-in.`
      )
    }
    return textError('Use one of the actions: list, export, import, key.')
  }
}
