import { Hono } from 'hono'
import { serveFake } from './dns.ts'

export const SENT = Date.now() - 20 * 60_000
export const at = (seconds: number) => SENT + seconds * 1000
const iso = (seconds: number) => new Date(at(seconds)).toISOString()
const unix = (seconds: number) => at(seconds) / 1000

export interface Call {
  method: string
  path: string
  query: Record<string, string>
  headers: Record<string, string>
  body: unknown
}

type Reply = (call: Call) => unknown
type Routes = Record<string, Reply | object>

export async function fakeService(routes: Routes) {
  const calls: Call[] = []
  const app = new Hono()
  app.all('*', async (c) => {
    const text = await c.req.text()
    const type = c.req.header('content-type') ?? ''
    const call: Call = {
      method: c.req.method,
      path: decodeURIComponent(c.req.path),
      query: c.req.query() as Record<string, string>,
      headers: Object.fromEntries([...c.req.raw.headers]),
      body: type.includes('json') ? JSON.parse(text) : type.includes('form') ? Object.fromEntries(new URLSearchParams(text)) : text,
    }
    calls.push(call)
    const route = routes[`${call.method} ${call.path}`]
    if (route === undefined) return c.json({ message: `Unbekannt: ${call.method} ${call.path}` }, 404)
    const answer = typeof route === 'function' ? (route as Reply)(call) : route
    return answer instanceof Response ? answer : c.json(answer as object)
  })
  const { url, close } = await serveFake(app)
  return { url, close, calls }
}

const once = (items: object[]) => (call: Call) => (Number(call.query.offset ?? 0) === 0 && Number(call.query.page ?? 1) === 1 ? items : [])

export const brevoRoutes: Routes = {
  'GET /account': {
    companyName: 'Lea Shop',
    email: 'lea@example.com',
    plan: [{ type: 'free', credits: 260, creditsType: 'sendLimit' }],
    relay: { enabled: true },
  },
  'GET /smtp/statistics/aggregatedReport': { requests: 40 },
  'GET /senders/domains': { domains: [{ id: '7', domain_name: 'example.com', authenticated: true, verified: true }], count: 1 },
  'GET /senders/domains/example.com': {
    dns_records: {
      dkim_record: { type: 'TXT', host_name: 'mail._domainkey', value: 'k=rsa;p=MIGf', status: true },
      brevo_code: { type: 'TXT', host_name: '', value: 'brevo-code:abc', status: true },
      dmarc_record: { type: 'TXT', host_name: '_dmarc', value: 'v=DMARC1; p=none', status: true },
    },
  },
  'GET /smtp/blockedContacts': (call: Call) => ({
    contacts: once([{ email: 'weg@example.net', blockedAt: iso(5), senderEmail: 'emi@example.com', reason: { code: 'hardBounce' } }])(call),
    count: 1,
  }),
  'DELETE /smtp/blockedContacts/weg@example.net': {},
  'GET /smtp/statistics/events': (call: Call) => ({
    events: once([
      {
        date: iso(3),
        email: 'mia@gmail.com',
        event: 'delivered',
        from: 'emi@example.com',
        messageId: '<a1@example.com>',
        subject: 'Hallo',
      },
      {
        date: iso(4),
        email: 'weg@example.net',
        event: 'hardBounces',
        from: 'emi@example.com',
        messageId: '<a2@example.com>',
        subject: 'Hallo',
        reason: '550 5.1.1 <weg@example.net>: user unknown',
      },
      { date: iso(1), email: 'mia@gmail.com', event: 'requests', from: 'emi@example.com', messageId: '<a1@example.com>', subject: 'Hallo' },
      {
        date: iso(1),
        email: 'weg@example.net',
        event: 'requests',
        from: 'emi@example.com',
        messageId: '<a2@example.com>',
        subject: 'Hallo',
      },
    ])(call),
  }),
  'GET /webhooks': { webhooks: [] },
  'POST /webhooks': { id: 1 },
}

const SCW = '/transactional-email/v1alpha1/regions/fr-par'
const scalewayMail = (id: string, rcpt: string, rest: object) => ({
  id,
  message_id: `<${id}@example.com>`,
  mail_from: 'emi@example.com',
  mail_rcpt: rcpt,
  subject: 'Hallo',
  created_at: iso(1),
  updated_at: iso(9),
  status_details: null,
  flags: [],
  ...rest,
})

export const scalewayRoutes: Routes = {
  [`GET ${SCW}/project-consumption`]: { monthly_emails_count: 1200 },
  [`GET ${SCW}/offer-subscriptions`]: { offer_subscriptions: [{ offer_name: 'essential', included_monthly_emails: 10_000 }] },
  [`GET ${SCW}/domains`]: {
    domains: [
      {
        id: 'd1',
        name: 'example.com',
        status: 'checked',
        records: {
          dkim: { name: '1111._domainkey', value: 'v=DKIM1; h=sha256; k=rsa; p=MIIB' },
          spf: { name: '', value: 'v=spf1 include:_spf.tem.scaleway.com -all' },
          mx: { name: '', value: 'blackhole.tem.scaleway.com.' },
        },
        reputation: { status: 'excellent', score: 97 },
      },
    ],
  },
  [`GET ${SCW}/domains/d1/verification`]: { dkim_record: { status: 'valid' }, spf_record: { status: 'not_found' } },
  [`GET ${SCW}/blocklists`]: {
    blocklists: [{ id: 'b1', email: 'weg@example.net', type: 'mailbox_not_found', reason: '550 5.1.1', created_at: iso(5), custom: false }],
  },
  [`DELETE ${SCW}/blocklists/b1`]: {},
  [`GET ${SCW}/emails`]: {
    emails: [
      scalewayMail('11111111-0000-4000-8000-000000000001', 'mia@gmail.com', {
        status: 'sent',
        try_count: 2,
        last_tries: [
          { rank: 1, tried_at: iso(2), code: 451, message: '4.7.1 Greylisted, please try again' },
          { rank: 2, tried_at: iso(9), code: 250, message: '2.0.0 OK gsmtp' },
        ],
      }),
      scalewayMail('11111111-0000-4000-8000-000000000002', 'weg@example.net', {
        status: 'failed',
        try_count: 1,
        flags: ['hard_bounce', 'mailbox_not_found'],
        last_tries: [{ rank: 1, tried_at: iso(4), code: 550, message: '5.1.1 user unknown' }],
      }),
    ],
    total_count: 2,
  },
}

const mailgunEvent = (id: string, name: string, rcpt: string, seconds: number, rest: object = {}) => ({
  id,
  event: name,
  timestamp: unix(seconds),
  recipient: rcpt,
  message: { headers: { 'message-id': `${rcpt.split('@')[0]}@example.com`, from: 'Emi <emi@example.com>', subject: 'Hallo' } },
  envelope: { sender: 'emi@example.com', 'sending-ip': '198.51.100.9' },
  ...rest,
})

export const mailgunRoutes: Routes = {
  'GET /v4/domains': { items: [{ name: 'example.com', state: 'active' }], total_count: 1 },
  'GET /v5/accounts/limit/custom/monthly': { limit: 50_000, current: 1200 },
  'GET /v4/domains/example.com': {
    sending_dns_records: [
      { record_type: 'TXT', name: 'example.com', value: 'v=spf1 include:mailgun.org ~all', valid: 'valid' },
      { record_type: 'TXT', name: 'mta._domainkey.example.com', value: 'k=rsa; p=MIGf', valid: 'unknown' },
      { record_type: 'CNAME', name: 'email.example.com', value: 'eu.mailgun.org', valid: 'invalid' },
    ],
  },
  'GET /v3/example.com/bounces': {
    items: [{ address: 'weg@example.net', code: '550', error: 'user unknown', created_at: 'Wed, 23 Dec 2026 10:00:00 UTC' }],
  },
  'GET /v3/example.com/complaints': { items: [] },
  'GET /v3/example.com/unsubscribes': { items: [] },
  'DELETE /v3/example.com/bounces/weg@example.net': {},
  'GET /v3/example.com/events': (call: Call) => ({
    items:
      call.query.begin === undefined
        ? []
        : [
            mailgunEvent('e1', 'accepted', 'mia@gmail.com', 1),
            mailgunEvent('e2', 'failed', 'mia@gmail.com', 2, {
              severity: 'temporary',
              'delivery-status': { code: 451, message: '4.7.1 try later', 'mx-host': 'gmail-smtp-in.l.google.com' },
            }),
            mailgunEvent('e3', 'delivered', 'mia@gmail.com', 9, {
              'delivery-status': { code: 250, message: 'OK', 'mx-host': 'gmail-smtp-in.l.google.com' },
            }),
            mailgunEvent('e4', 'failed', 'weg@example.net', 4, {
              severity: 'permanent',
              reason: 'bounce',
              'delivery-status': { code: 550, message: '5.1.1 user unknown' },
            }),
          ],
    paging: {},
  }),
}

export const postmarkRoutes: Routes = {
  'GET /server': { Name: 'Lea Shop', DeliveryType: 'Live' },
  'GET /stats/outbound': { Sent: 1000, BounceRate: 1.5, SpamComplaintsRate: 0.02 },
  'GET /domains': { Domains: [{ ID: 5, Name: 'example.com' }], TotalCount: 1 },
  'GET /domains/5': {
    DKIMVerified: true,
    DKIMHost: '2026pm._domainkey.example.com',
    DKIMTextValue: 'k=rsa; p=MIGf',
    ReturnPathDomain: 'pm-bounces.example.com',
    ReturnPathDomainCNAMEValue: 'pm.mtasv.net',
    ReturnPathDomainVerified: false,
  },
  'GET /message-streams': {
    MessageStreams: [
      { ID: 'outbound', MessageStreamType: 'Transactional' },
      { ID: 'inbound', MessageStreamType: 'Inbound' },
    ],
  },
  'GET /message-streams/outbound/suppressions/dump': {
    Suppressions: [{ EmailAddress: 'weg@example.net', SuppressionReason: 'HardBounce', Origin: 'Recipient', CreatedAt: iso(5) }],
  },
  'POST /message-streams/outbound/suppressions/delete': { Suppressions: [{ Status: 'Deleted' }] },
  'GET /messages/outbound': {
    TotalCount: 2,
    Messages: [
      {
        MessageID: '22222222-0000-4000-8000-000000000001',
        From: 'emi@example.com',
        Subject: 'Hallo',
        ReceivedAt: iso(1),
        Recipients: ['mia@gmail.com'],
        MessageStream: 'outbound',
      },
      {
        MessageID: '22222222-0000-4000-8000-000000000002',
        From: 'emi@example.com',
        Subject: 'Hallo',
        ReceivedAt: iso(1),
        Recipients: ['weg@example.net'],
        MessageStream: 'outbound',
      },
    ],
  },
  'GET /messages/outbound/22222222-0000-4000-8000-000000000001/details': {
    MessageID: '22222222-0000-4000-8000-000000000001',
    From: 'emi@example.com',
    Subject: 'Hallo',
    ReceivedAt: iso(1),
    Recipients: ['mia@gmail.com'],
    MessageEvents: [
      {
        Recipient: 'mia@gmail.com',
        Type: 'Delivered',
        ReceivedAt: iso(9),
        Details: {
          DeliveryMessage: 'smtp;250 2.0.0 OK gsmtp',
          DestinationServer: 'gmail-smtp-in.l.google.com',
          DestinationIP: '142.250.1.1',
        },
      },
    ],
  },
  'GET /messages/outbound/22222222-0000-4000-8000-000000000002/details': {
    MessageID: '22222222-0000-4000-8000-000000000002',
    From: 'emi@example.com',
    Subject: 'Hallo',
    ReceivedAt: iso(1),
    Recipients: ['weg@example.net'],
    MessageEvents: [{ Recipient: 'weg@example.net', Type: 'Bounced', ReceivedAt: iso(4), Details: { Summary: 'smtp;550 5.1.1' } }],
  },
  'GET /bounces': {
    TotalCount: 1,
    Bounces: [
      {
        ID: 9,
        Type: 'HardBounce',
        MessageID: '22222222-0000-4000-8000-000000000002',
        Description: 'The server was unable to deliver your message',
        Details: 'smtp;550 5.1.1 The email account does not exist',
        Email: 'weg@example.net',
        From: 'emi@example.com',
        BouncedAt: iso(4),
        Subject: 'Hallo',
        MessageStream: 'outbound',
      },
    ],
  },
}

const resendMail = (id: string, rcpt: string, last: string) => ({
  id,
  message_id: `<${id}@eu-west-1.amazonses.com>`,
  to: [rcpt],
  from: 'Emi <emi@example.com>',
  created_at: iso(1).replace('T', ' ').replace('Z', '+00'),
  subject: 'Hallo',
  last_event: last,
})

export const resendRoutes: Routes = {
  'GET /domains': { data: [{ id: 'r1', name: 'example.com', status: 'pending', region: 'eu-west-1' }] },
  'GET /domains/r1': {
    records: [
      { record: 'SPF', name: 'send', type: 'MX', status: 'verified', value: 'feedback-smtp.eu-west-1.amazonses.com', priority: 10 },
      { record: 'SPF', name: 'send', type: 'TXT', status: 'verified', value: 'v=spf1 include:amazonses.com ~all' },
      { record: 'DKIM', name: 'resend._domainkey', type: 'TXT', status: 'pending', value: 'p=MIGf' },
      { record: 'Receiving', name: '', type: 'MX', status: 'not_started', value: 'inbound-smtp.eu-west-1.amazonaws.com' },
    ],
  },
  'GET /suppressions': { has_more: false, data: [{ id: 's1', email: 'weg@example.net', origin: 'bounce', created_at: iso(5) }] },
  'DELETE /suppressions/s1': { deleted: true },
  'GET /emails': {
    has_more: false,
    data: [
      resendMail('33333333-0000-4000-8000-000000000001', 'mia@gmail.com', 'opened'),
      resendMail('33333333-0000-4000-8000-000000000002', 'weg@example.net', 'bounced'),
    ],
  },
  'GET /webhooks': { data: [] },
  'POST /webhooks': { id: 'w1', signing_secret: 'whsec_Z2VoZWltZXMtc2lnbmllcndvcnQ=' },
}

const smtp2goEvent = (id: string, name: string, rcpt: string, seconds: number, rest: object = {}) => ({
  email_id: id,
  date: iso(seconds),
  event: name,
  recipient: rcpt,
  sender: 'emi@example.com',
  from: 'Emi <emi@example.com>',
  subject: 'Hallo',
  ...rest,
})

export const smtp2goRoutes: Routes = {
  'POST /stats/email_cycle': {
    data: { cycle_start: iso(-86_400), cycle_end: iso(86_400), cycle_used: 420, cycle_remaining: 580, cycle_max: 1000 },
  },
  'POST /stats/email_bounces': { data: { emails: 420, bounce_percent: '1.20' } },
  'POST /stats/email_spam': { data: { emails: 420, spam_percent: '0.05' } },
  'POST /domain/view': {
    data: {
      domains: [
        {
          domain: {
            fulldomain: 'example.com',
            dkim_selector: 's2608',
            dkim_value: 'dkim.smtp2go.net',
            dkim_verified: true,
            rpath_selector: 'em2608',
            rpath_value: 'return.smtp2go.net',
            rpath_verified: true,
          },
          trackers: [],
        },
      ],
    },
  },
  'POST /suppression/view': { data: { suppressions: [{ email_address: 'weg@example.net', reason: 'bounce', timestamp: iso(5) }] } },
  'POST /suppression/remove': { data: { suppressions: [{ email_address: 'weg@example.net', reason: 'bounce', removed: true }] } },
  'POST /activity/search': (call: Call) =>
    (call.body as { continue_token?: string }).continue_token
      ? {
          data: {
            events: [
              smtp2goEvent('1u0SwL-B9zBpi9ffUq-0002', 'hard-bounced', 'weg@example.net', 4, { smtp_response: '550 5.1.1 user unknown' }),
            ],
            continue_token: null,
          },
        }
      : {
          data: {
            events: [
              smtp2goEvent('1u0SwL-B9zBpi9ffUq-0001', 'processed', 'mia@gmail.com', 1),
              smtp2goEvent('1u0SwL-B9zBpi9ffUq-0001', 'delivered', 'mia@gmail.com', 9, {
                smtp_response: '250 2.0.0 OK gsmtp',
                host: '142.250.1.1',
              }),
              smtp2goEvent('1u0SwL-B9zBpi9ffUq-0002', 'processed', 'weg@example.net', 1),
            ],
            continue_token: 'weiter',
          },
        },
}

const mailersendEvent = (id: string, name: string, mail: string, rcpt: string, seconds: number, rest: object = {}) => ({
  id,
  created_at: iso(seconds),
  type: name,
  email: { id: mail, from: 'emi@example.com', subject: 'Hallo', created_at: iso(0), recipient: { email: rcpt } },
  ...rest,
})

export const mailersendRoutes: Routes = {
  'GET /domains': { data: [{ id: 'm1', name: 'example.com', is_verified: true }] },
  'GET /analytics/date': { data: { stats: [{ sent: 1000, hard_bounced: 12, spam_complaints: 1 }] } },
  'GET /domains/m1/dns-records': {
    data: {
      id: 'm1',
      spf: { hostname: 'example.com', type: 'TXT', value: 'v=spf1 include:_spf.mailersend.net ~all' },
      dkim: { hostname: 'mlsend2._domainkey.example.com', type: 'CNAME', value: 'mlsend2._domainkey.mailersend.net' },
      return_path: { hostname: 'mta.example.com', type: 'CNAME', value: 'mailersend.net' },
    },
  },
  'GET /suppressions/hard-bounces': {
    data: [
      { id: 'h1', reason: 'Unknown user', created_at: iso(5), recipient: { email: 'weg@example.net' }, domain: { name: 'example.com' } },
    ],
  },
  'GET /suppressions/spam-complaints': { data: [] },
  'GET /suppressions/unsubscribes': { data: [] },
  'GET /suppressions/blocklist': { data: [] },
  'DELETE /suppressions/hard-bounces': {},
  'GET /activity/m1': {
    data: [
      mailersendEvent('x1', 'sent', 'mail1', 'mia@gmail.com', 1),
      mailersendEvent('x2', 'delivered', 'mail1', 'mia@gmail.com', 9),
      mailersendEvent('x3', 'hard_bounced', 'mail2', 'weg@example.net', 4, { morph: { reason: '550 5.1.1 user unknown' } }),
    ],
  },
}

const sparkpostEvent = (type: string, id: string, rcpt: string, seconds: number, rest: object = {}) => ({
  type,
  event_id: `${id}-${type}`,
  message_id: id,
  rcpt_to: rcpt,
  friendly_from: 'emi@example.com',
  subject: 'Hallo',
  timestamp: iso(seconds),
  ...rest,
})

export const sparkpostRoutes: Routes = {
  'GET /api/v1/account': {
    results: {
      company_name: 'Lea Shop',
      status: 'active',
      subscription: { name: '50K' },
      usage: { month: { used: 1200, limit: 50_000, end: iso(86_400) } },
    },
  },
  'GET /api/v1/sending-domains': {
    results: [{ domain: 'example.com', status: { ownership_verified: true, dkim_status: 'valid', compliance_status: 'valid' } }],
  },
  'GET /api/v1/sending-domains/example.com': { results: { dkim: { public: 'MIGf', selector: 'scph2608' } } },
  'GET /api/v1/suppression-list': {
    results: [{ recipient: 'weg@example.net', type: 'transactional', source: 'Bounce Rule', updated: iso(5) }],
    links: {},
  },
  'DELETE /api/v1/suppression-list/weg@example.net': new Response(null, { status: 204 }),
  'GET /api/v1/events/message': (call: Call) =>
    call.query.cursor === 'zwei'
      ? {
          results: [sparkpostEvent('bounce', 'm2', 'weg@example.net', 4, { raw_reason: '550 5.1.1 user unknown', bounce_class: '10' })],
          links: {},
        }
      : {
          results: [
            sparkpostEvent('injection', 'm1', 'mia@gmail.com', 1),
            sparkpostEvent('delivery', 'm1', 'mia@gmail.com', 9),
            sparkpostEvent('injection', 'm2', 'weg@example.net', 1),
          ],
          links: { next: '/api/v1/events/message?cursor=zwei' },
        },
}

export const sendgridRoutes: Routes = {
  'GET /user/account': { type: 'paid', reputation: 98.5 },
  'GET /user/credits': { remain: 98_800, total: 100_000, used: 1200, next_reset: '2027-01-01', reset_frequency: 'monthly' },
  'GET /stats': [
    { date: '2026-12-01', stats: [{ metrics: { requests: 1000, bounces: 12, spam_reports: 1, blocks: 2, invalid_emails: 0 } }] },
  ],
  'GET /whitelabel/domains': [
    {
      id: 11,
      domain: 'example.com',
      subdomain: 'em1',
      valid: false,
      dns: {
        mail_cname: { valid: true, type: 'cname', host: 'em1.example.com', data: 'u1.wl.sendgrid.net' },
        dkim1: { valid: false, type: 'cname', host: 's1._domainkey.example.com', data: 's1.domainkey.u1.wl.sendgrid.net' },
      },
    },
  ],
  'GET /suppression/bounces': [{ email: 'weg@example.net', created: unix(5), reason: '550 5.1.1', status: '5.1.1' }],
  'GET /suppression/blocks': [],
  'GET /suppression/invalid_emails': [],
  'GET /suppression/spam_reports': [],
  'DELETE /suppression/bounces/weg@example.net': new Response(null, { status: 204 }),
  'GET /user/webhooks/event/settings/all': { max_allowed: 1, webhooks: [] },
  'POST /user/webhooks/event/settings': { id: 'hook1', enabled: true },
}

export const mailjetRoutes: Routes = {
  'GET /myprofile': { Data: [{ CompanyName: 'Lea Shop', Email: 'lea@example.com' }] },
  'GET /statcounters': {
    Data: [
      {
        Total: 1000,
        Timeslice: '2026-12-20T00:00:00Z',
        MessageSentCount: 980,
        MessageHardBouncedCount: 12,
        MessageSoftBouncedCount: 3,
        MessageSpamCount: 1,
        MessageBlockedCount: 2,
      },
    ],
  },
  'GET /dns': {
    Data: [
      {
        ID: 3,
        Domain: 'example.com',
        DKIMRecordName: 'mailjet._domainkey.example.com.',
        DKIMRecordValue: 'k=rsa; p=MIGf',
        DKIMStatus: 'OK',
        SPFRecordValue: 'v=spf1 include:spf.mailjet.com ?all',
        SPFStatus: 'Not found',
      },
    ],
  },
  'GET /message/576460752303423488': { Data: [{ ArrivedAt: iso(1), Subject: 'Hallo', SenderID: 4 }] },
  'GET /message/576460752303423489': { Data: [{ ArrivedAt: iso(1), Subject: 'Hallo', SenderID: 4 }] },
  'GET /sender/4': { Data: [{ Email: 'emi@example.com' }] },
  'GET /eventcallbackurl': { Data: [{ ID: 1, EventType: 'open', Url: 'https://alt.example.com' }] },
  'POST /eventcallbackurl': { Data: [{}] },
  'PUT /eventcallbackurl/1': { Data: [{}] },
}
