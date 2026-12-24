import { m, type Text } from '../../shared/speech.ts'
import type { Context } from '../context.ts'
import { plural } from '../lib/format.ts'
import { applyReturned, storeReport } from '../ingest/reports.ts'
import { Problem } from '../../shared/problem.ts'
import { openImap, readIntake } from './imap.ts'

const MINUTE = 60_000
const BATCH = 200

interface MailboxCursor {
  validity: string
  uid: number
}

export async function readReportMailbox(ctx: Context): Promise<Text> {
  const settings = ctx.settings.get('reports')
  const client = openImap(settings)
  let reports = 0
  let returned = 0
  await client.connect()
  try {
    const lock = await client.getMailboxLock(settings.folder || 'INBOX')
    try {
      const mailbox = client.mailbox
      if (!mailbox) throw new Problem(m`Ordner lässt sich nicht öffnen`)
      const key = `reports.${settings.user}@${settings.host}/${settings.folder}`
      const validity = String(mailbox.uidValidity)
      const stored = ctx.cursors.get<MailboxCursor>(key)
      const since = stored?.validity === validity ? stored.uid : 0
      const found = (await client.search({ uid: `${since + 1}:*` }, { uid: true })) || []
      const uids = found.filter((uid) => uid > since).slice(0, BATCH)
      const handled: number[] = []
      for (const uid of uids) {
        const message = await client.fetchOne(String(uid), { source: true }, { uid: true })
        if (message && message.source) {
          const intake = await readIntake(message.source).catch(() => ({ reports: [], returned: [] }))
          for (const report of intake.reports) if (await storeReport(ctx, report)) reports++
          for (const mail of intake.returned) if (await applyReturned(ctx, mail)) returned++
          if (intake.reports.length > 0 || intake.returned.length > 0) handled.push(uid)
        }
        await ctx.cursors.set(key, { validity, uid } satisfies MailboxCursor)
      }
      if (settings.archive && handled.length > 0) {
        await client.mailboxCreate(settings.archive).catch(() => null)
        const moved = await client.messageMove(handled, settings.archive, { uid: true }).catch(() => false)
        if (!moved) throw new Problem(m`Gelesene Berichte lassen sich nicht nach „${settings.archive}“ verschieben`)
      }
    } finally {
      lock.release()
    }
  } finally {
    await client.logout().catch(() => client.close())
  }
  return m`${plural(reports, m`Bericht`, m`Berichte`)} und ${plural(returned, m`Rückmeldung`, m`Rückmeldungen|mehrere`)} übernommen`
}

export function registerReports(ctx: Context) {
  ctx.scheduler.add({
    id: 'reports.mailbox',
    title: m`DMARC-Postfach`,
    group: 'reports',
    every: () => {
      const { enabled, host, user, password } = ctx.settings.get('reports')
      return enabled && host && user && password ? 5 * MINUTE : null
    },
    timeout: 5 * MINUTE,
    run: () => readReportMailbox(ctx),
  })
}
