import type { Context } from '../../../server/context.ts'

export async function refreshIdentities(ctx: Context): Promise<string> {
  ctx.snapshots.put('ses.identities', await ctx.clients().ses.identities())
  return ''
}
