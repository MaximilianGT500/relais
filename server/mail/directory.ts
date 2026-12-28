import { m, type Text } from '../../shared/speech.ts'
import type { MailAlias, Mailbox, MailDomain, MailRoute, MailServerInfo } from '../../shared/types.ts'
import type { Context } from '../context.ts'
import { plural } from '../lib/format.ts'

export function serverInfo(ctx: Context): MailServerInfo {
  const { kind, title, features, configured } = ctx.clients().mail
  return { kind, title, features, configured, writable: ctx.snapshots.data<boolean>('server.writable') }
}

export function ownDomains(ctx: Context): string[] {
  const known = ctx.snapshots.data<MailDomain[]>('domains') ?? []
  const names = known.filter((domain) => domain.active).map((domain) => domain.name)
  return [...new Set([...names, ...ctx.settings.get('checks').domains.map((domain) => domain.toLowerCase())])].sort()
}

export const routesSnapshot = (ctx: Context): MailRoute[] => ctx.snapshots.data<MailRoute[]>('routes') ?? []
export const aliasesSnapshot = (ctx: Context): MailAlias[] => ctx.snapshots.data<MailAlias[]>('aliases') ?? []

export function routesOf(ctx: Context, domain: string): MailRoute[] {
  const assigned = (ctx.snapshots.data<MailDomain[]>('domains') ?? []).find((entry) => entry.name === domain)?.route
  const boxes = (ctx.snapshots.data<Mailbox[]>('mailboxes') ?? []).filter((box) => box.domain === domain).map((box) => box.route)
  const ids = new Set([assigned, ...boxes])
  const spare = new Set(ctx.fallbacks.sparesOf([...ids].filter((id) => typeof id === 'number')))
  return routesSnapshot(ctx).filter(
    (route) => ids.has(route.id) || (spare.has(route.id) && ctx.services.standing(route.host, domain)?.state !== 'missing'),
  )
}

export async function refreshDirectory(ctx: Context): Promise<Text> {
  const { mail } = ctx.clients()
  const [domains, mailboxes, aliases, routes, writable, policy] = await Promise.all([
    mail.domains(),
    mail.mailboxes(),
    mail.aliases().catch(() => null),
    mail.routes().catch(() => null),
    mail.writable().catch(() => null),
    mail.passwordPolicy().catch(() => null),
  ])
  await ctx.snapshots.put('domains', domains)
  await ctx.snapshots.put('mailboxes', mailboxes)
  if (aliases) await ctx.snapshots.put('aliases', aliases)
  if (routes) await ctx.snapshots.put('routes', routes)
  if (writable !== null) await ctx.snapshots.put('server.writable', writable)
  if (policy) await ctx.snapshots.put('server.policy', policy)
  return m`${plural(domains.length, m`Domain`, m`Domains`)}, ${plural(mailboxes.length, m`Postfach`, m`Postfächer`)}`
}
