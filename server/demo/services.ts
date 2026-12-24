import { Hono } from 'hono'
import type { ServiceType } from '../../shared/services.ts'
import type { Dice } from './random.ts'
import { SCALEWAY_SELECTOR, type DemoIdentity } from './zones.ts'

const HOUR = 3_600_000
const DAY = 24 * HOUR

export interface ServiceWorld {
  identities: DemoIdentity[]
  serviceKeys: { brevo: string; brevoCode: string; scaleway: string }
  resolves: (type: 'CNAME' | 'MX' | 'TXT', name: string) => boolean
  dice: Dice
  sent: (type: ServiceType) => number
  refused: (type: ServiceType) => { address: string; at: number }[]
}

interface Blocked {
  id: string
  email: string
  at: number
  complaint: boolean
}

class SuppressionList {
  readonly #learned: () => Blocked[]
  readonly #own: Blocked[]
  readonly #gone = new Set<string>()

  constructor({ dice, refused }: ServiceWorld, type: ServiceType, amount: number) {
    this.#own = Array.from({ length: amount }, (_, index) => ({
      id: `${type}-${index}`,
      email: `${dice.pick(['emi', 'emily', 'mia', 'lea'])}.${dice.hex(3)}@${dice.pick(['familie-berg', 'bergpost', 'stadtverein', 'quellort'])}.example`,
      at: Date.now() - dice.next() * 60 * DAY,
      complaint: dice.chance(0.12),
    }))
    this.#learned = () => refused(type).map(({ address, at }) => ({ id: address, email: address, at, complaint: false }))
  }

  list(): Blocked[] {
    const known = new Map([...this.#own, ...this.#learned()].map((entry) => [entry.email, entry]))
    return [...known.values()].filter(({ email }) => !this.#gone.has(email))
  }

  add(email: string, complaint = false) {
    this.#gone.delete(email)
    this.#own.push({ id: email, email, at: Date.now(), complaint })
  }

  remove(key: string) {
    for (const { id, email } of this.list()) if (id === key || email === key) this.#gone.add(email)
  }
}

function brevoApi(world: ServiceWorld) {
  const app = new Hono()
  const blocked = new SuppressionList(world, 'brevo', 14)
  const domains = ['mia-studio.example']
  app.get('/account', (c) =>
    c.json({
      email: 'mia@mia-studio.example',
      companyName: 'Mia Studio',
      plan: [{ type: 'subscription', creditsType: 'sendLimit', credits: 20_000 - world.sent('brevo') * 18 }],
      relay: { enabled: true },
    }),
  )
  app.get('/smtp/statistics/aggregatedReport', (c) => c.json({ requests: world.sent('brevo') * 18 }))
  app.get('/smtp/statistics/events', (c) => c.json({ events: [] }))
  app.get('/senders/domains', (c) =>
    c.json({
      domains: domains.map((name, index) => ({
        id: String(index + 1),
        domain_name: name,
        authenticated: world.resolves('TXT', `mail._domainkey.${name}`),
        verified: true,
      })),
    }),
  )
  app.get('/senders/domains/:name', (c) => {
    const name = c.req.param('name')
    const known = world.resolves('TXT', `mail._domainkey.${name}`)
    const { brevo, brevoCode } = world.serviceKeys
    return c.json({
      dns_records: {
        brevo_code: { type: 'TXT', host_name: '@', value: brevoCode, status: known },
        dkim_record: { type: 'TXT', host_name: 'mail._domainkey', value: brevo, status: known },
        dmarc_record: { type: 'TXT', host_name: '_dmarc', value: 'v=DMARC1; p=none; rua=mailto:rua@dmarc.brevo.com', status: true },
      },
    })
  })
  app.post('/senders/domains', async (c) => {
    domains.push(((await c.req.json()) as { name: string }).name)
    return c.json({ id: domains.length }, 201)
  })
  app.get('/smtp/blockedContacts', (c) =>
    c.json({
      contacts:
        Number(c.req.query('offset')) > 0
          ? []
          : blocked.list().map(({ email, at, complaint }) => ({
              email,
              blockedAt: new Date(at).toISOString(),
              senderEmail: 'rechnung@mia-studio.example',
              reason: { code: complaint ? 'contactFlaggedAsSpam' : 'hardBounce' },
            })),
    }),
  )
  app.delete('/smtp/blockedContacts/:email', (c) => {
    blocked.remove(c.req.param('email'))
    return c.body(null, 204)
  })
  app.get('/webhooks', (c) => c.json({ webhooks: [] }))
  app.post('/webhooks', (c) => c.json({ id: 1 }, 201))
  return app
}

function scalewayApi(world: ServiceWorld) {
  const app = new Hono()
  const blocked = new SuppressionList(world, 'scaleway', 9)
  const domains = ['emi.example']
  const record = (name: string, role: 'dkim' | 'spf' | 'dmarc' | 'mx') =>
    ({
      dkim: { name: `${SCALEWAY_SELECTOR}._domainkey.${name}`, value: world.serviceKeys.scaleway },
      spf: { name, value: 'v=spf1 include:_spf.tem.scaleway.com -all' },
      dmarc: { name: `_dmarc.${name}`, value: 'v=DMARC1; p=none' },
      mx: { name: `bounce.${name}`, value: '10 blackhole.tem.scaleway.com' },
    })[role]
  const verified = (name: string) => world.resolves('TXT', `${SCALEWAY_SELECTOR}._domainkey.${name}`)
  app.get('/project-consumption', (c) => c.json({ monthly_emails_count: world.sent('scaleway') * 21 }))
  app.get('/offer-subscriptions', (c) => c.json({ offer_subscriptions: [{ offer_name: 'essential', included_monthly_emails: 10_000 }] }))
  app.get('/domains', (c) =>
    c.json({
      domains: domains.map((name, index) => ({
        id: `domain-${index}`,
        name,
        status: verified(name) ? 'checked' : 'pending',
        records: { dkim: record(name, 'dkim'), spf: record(name, 'spf'), dmarc: record(name, 'dmarc') },
        reputation: { status: 'excellent', score: 97 },
      })),
    }),
  )
  app.get('/domains/:id/verification', (c) => {
    const name = domains[Number(c.req.param('id').split('-')[1])] ?? ''
    const status = verified(name) ? 'valid' : 'not_found'
    return c.json({ dkim_record: { status }, spf_record: { status }, dmarc_record: { status: 'valid' } })
  })
  app.post('/domains', async (c) => {
    const { domain_name: name } = (await c.req.json()) as { domain_name: string }
    domains.push(name)
    return c.json({ id: `domain-${domains.length - 1}`, name, status: 'pending' })
  })
  app.get('/blocklists', (c) =>
    c.json({
      blocklists: blocked.list().map(({ id, email, at }) => ({
        id,
        email,
        type: 'mailbox_not_found',
        reason: '550 5.1.1 User unknown',
        created_at: new Date(at).toISOString(),
        custom: false,
      })),
    }),
  )
  app.post('/blocklists', async (c) => {
    for (const email of ((await c.req.json()) as { emails: string[] }).emails) blocked.add(email)
    return c.json({ blocklists: [] })
  })
  app.delete('/blocklists/:id', (c) => {
    blocked.remove(c.req.param('id'))
    return c.body(null, 204)
  })
  app.get('/emails', (c) => c.json({ emails: [] }))
  return app
}

function sesApi(world: ServiceWorld) {
  const app = new Hono()
  const blocked = new SuppressionList(world, 'ses', 37)
  app.get('/account', (c) =>
    c.json({
      DedicatedIpAutoWarmupEnabled: false,
      EnforcementStatus: 'HEALTHY',
      ProductionAccessEnabled: true,
      SendQuota: { Max24HourSend: 50_000, MaxSendRate: 14, SentLast24Hours: world.sent('ses') },
      SendingEnabled: true,
      SuppressionAttributes: { SuppressedReasons: ['BOUNCE', 'COMPLAINT'] },
      VdmAttributes: { VdmEnabled: 'DISABLED' },
    }),
  )
  const { identities, resolves } = world
  const published = (identity: DemoIdentity) =>
    identity.tokens.length > 0 && identity.tokens.every((token) => resolves('CNAME', `${token}._domainkey.${identity.name}`))
  const listing = () => ({
    EmailIdentities: identities.map((identity) => ({
      IdentityType: identity.name.includes('@') ? 'EMAIL_ADDRESS' : 'DOMAIN',
      IdentityName: identity.name,
      SendingEnabled: published(identity),
      VerificationStatus: published(identity) ? 'SUCCESS' : 'PENDING',
    })),
  })
  const detail = (identity: DemoIdentity) => {
    const domain = !identity.name.includes('@')
    const status = published(identity) ? 'SUCCESS' : 'PENDING'
    return {
      IdentityType: domain ? 'DOMAIN' : 'EMAIL_ADDRESS',
      VerifiedForSendingStatus: status === 'SUCCESS',
      VerificationStatus: status,
      DkimAttributes: {
        SigningEnabled: domain,
        Status: domain ? status : 'NOT_STARTED',
        SigningAttributesOrigin: 'AWS_SES',
        SigningHostedZone: 'dkim.amazonses.com',
        CurrentSigningKeyLength: domain ? 'RSA_2048_BIT' : undefined,
        Tokens: identity.tokens,
      },
      MailFromAttributes: identity.mailFrom
        ? {
            MailFromDomain: identity.mailFrom,
            MailFromDomainStatus: resolves('MX', identity.mailFrom) ? 'SUCCESS' : 'PENDING',
            BehaviorOnMxFailure: 'USE_DEFAULT_VALUE',
          }
        : {},
      ConfigurationSetName: identity.set || undefined,
    }
  }
  const missing = { __type: 'NotFoundException', message: 'Email identity does not exist.' }
  app.post('/list-identities', (c) => c.json(listing()))
  app.get('/identities', (c) => c.json(listing()))
  app.post('/identities', async (c) => {
    const { EmailIdentity: name } = (await c.req.json()) as { EmailIdentity: string }
    if (identities.some((identity) => identity.name === name))
      return c.json({ __type: 'AlreadyExistsException', message: 'exists' }, 400, { 'x-amzn-errortype': 'AlreadyExistsException' })
    const created = { name, tokens: Array.from({ length: 3 }, () => world.dice.hex(32)), mailFrom: '', set: '' }
    identities.push(created)
    return c.json(detail(created))
  })
  app.put('/identities/:name/mail-from', async (c) => {
    const identity = identities.find((entry) => entry.name === c.req.param('name'))
    if (!identity) return c.json(missing, 404)
    identity.mailFrom = ((await c.req.json()) as { MailFromDomain?: string }).MailFromDomain ?? ''
    return c.json({})
  })
  app.get('/identities/:name', (c) => {
    const identity = identities.find((entry) => entry.name === c.req.param('name'))
    return identity ? c.json(detail(identity)) : c.json(missing, 404)
  })
  app.get('/configuration-sets', (c) => c.json({ ConfigurationSets: ['lea-shop'] }))
  app.post('/list-configuration-sets', (c) => c.json({ ConfigurationSets: ['lea-shop'] }))
  app.get('/configuration-sets/:name/event-destinations', (c) =>
    c.json({
      EventDestinations: [
        {
          Name: 'relais',
          Enabled: true,
          MatchingEventTypes: ['SEND', 'DELIVERY', 'BOUNCE', 'COMPLAINT', 'DELIVERY_DELAY', 'REJECT', 'OPEN', 'CLICK'],
          SnsDestination: { TopicArn: 'arn:aws:sns:eu-central-1:000000000000:relais' },
        },
      ],
    }),
  )
  app.get('/suppression/addresses', (c) =>
    c.json({
      SuppressedDestinationSummaries: blocked.list().map(({ email, at, complaint }) => ({
        EmailAddress: email,
        Reason: complaint ? 'COMPLAINT' : 'BOUNCE',
        LastUpdateTime: at / 1000,
      })),
    }),
  )
  app.put('/suppression/addresses', async (c) => {
    const { EmailAddress, Reason } = (await c.req.json()) as { EmailAddress: string; Reason: string }
    blocked.add(EmailAddress, Reason === 'COMPLAINT')
    return c.json({})
  })
  app.delete('/suppression/addresses/:address', (c) => {
    blocked.remove(c.req.param('address'))
    return c.json({})
  })
  return app
}

function statistics(world: ServiceWorld): string {
  const { dice } = world
  const points: string[] = []
  const now = Math.floor(Date.now() / (15 * 60_000)) * 15 * 60_000
  for (let at = now - 14 * DAY; at <= now; at += 15 * 60_000) {
    const hour = new Date(at).getHours()
    const attempts = dice.poisson(hour >= 8 && hour <= 20 ? 3.2 : 0.7)
    const bounces = dice.chance(attempts * 0.013) ? 1 : 0
    points.push(
      `<member><Timestamp>${new Date(at).toISOString()}</Timestamp><DeliveryAttempts>${attempts}</DeliveryAttempts><Bounces>${bounces}</Bounces><Complaints>0</Complaints><Rejects>0</Rejects></member>`,
    )
  }
  return `<GetSendStatisticsResponse xmlns="http://ses.amazonaws.com/doc/2010-12-01/"><GetSendStatisticsResult><SendDataPoints>${points.join('')}</SendDataPoints></GetSendStatisticsResult><ResponseMetadata><RequestId>demo</RequestId></ResponseMetadata></GetSendStatisticsResponse>`
}

export function serviceApis(world: ServiceWorld): Hono {
  const app = new Hono()
  app.route('/v2/email', sesApi(world))
  app.route('/brevo', brevoApi(world))
  app.route('/scaleway/transactional-email/v1alpha1/regions/fr-par', scalewayApi(world))
  app.post('/', async (c) => {
    const target = c.req.header('x-amz-target') ?? ''
    if (target.endsWith('GetMetricData')) {
      const at = Math.floor(Date.now() / HOUR) * 3600
      return c.json(
        {
          MetricDataResults: [
            { Id: 'bounce', Label: 'bounce', Timestamps: [at], Values: [0.0142], StatusCode: 'Complete' },
            { Id: 'complaint', Label: 'complaint', Timestamps: [at], Values: [0.00041], StatusCode: 'Complete' },
          ],
        },
        200,
        { 'content-type': 'application/x-amz-json-1.0' },
      )
    }
    return c.body(statistics(world), 200, { 'content-type': 'text/xml' })
  })
  return app
}
