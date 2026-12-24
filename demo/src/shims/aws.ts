import type { ServiceSet } from '@shared/types.ts'
import { Problem } from '@shared/problem.ts'
import { m } from '@shared/speech.ts'
import type { SesAccount, SesIdentity, SesPoint, SesSettings, SesSuppressed } from '../../../server/services/aws.ts'
import { http, type HttpOptions } from './http.ts'

type Json = Record<string, any>

export class SesClients {
  readonly #settings: SesSettings

  constructor(settings: SesSettings) {
    this.#settings = settings
  }

  async #ask(path: string, method: HttpOptions['method'] = 'GET', body?: Json): Promise<Json> {
    const { status, text } = await http(`${this.#settings.endpoint}/v2/email${path}`, {
      method,
      headers: { 'content-type': 'application/json' },
      ...(body ? { body: JSON.stringify(body) } : {}),
    })
    const answer = JSON.parse(text) as Json
    if (status < 400) return answer
    throw new Problem(answer.__type === 'AlreadyExistsException' ? m`Diese Domain gibt es in Amazon SES schon` : String(answer.message))
  }

  async account(): Promise<SesAccount> {
    const { SendQuota: quota, ...account } = await this.#ask('/account')
    return {
      production: account.ProductionAccessEnabled,
      sending: account.SendingEnabled,
      enforcement: account.EnforcementStatus,
      max24h: quota.Max24HourSend,
      sent24h: quota.SentLast24Hours,
      rate: quota.MaxSendRate,
      insights: false,
      bounceRate: 0.0142,
      complaintRate: 0.00041,
      reputationAt: Math.floor(Date.now() / 3_600_000) * 3_600_000,
    }
  }

  statistics = async (): Promise<SesPoint[]> => []

  async identities(): Promise<SesIdentity[]> {
    const { EmailIdentities: listed } = await this.#ask('/identities')
    return Promise.all(
      (listed as Json[]).map(async (entry): Promise<SesIdentity> => {
        const detail = await this.#ask(`/identities/${encodeURIComponent(entry.IdentityName)}`)
        const { DkimAttributes: dkim, MailFromAttributes: from } = detail
        return {
          name: entry.IdentityName,
          type: entry.IdentityType,
          sending: entry.SendingEnabled,
          verified: detail.VerifiedForSendingStatus,
          status: detail.VerificationStatus,
          dkim: {
            enabled: dkim.SigningEnabled,
            status: dkim.Status,
            origin: dkim.SigningAttributesOrigin,
            length: dkim.CurrentSigningKeyLength ?? null,
            tokens: dkim.Tokens,
            zone: dkim.SigningHostedZone,
          },
          mailFrom: from.MailFromDomain ? { domain: from.MailFromDomain, status: from.MailFromDomainStatus } : null,
          configurationSet: detail.ConfigurationSetName ?? null,
        }
      }),
    )
  }

  async configurationSets(): Promise<ServiceSet[]> {
    const { ConfigurationSets: names } = await this.#ask('/configuration-sets')
    return Promise.all(
      (names as string[]).map(async (name) => ({
        name,
        destinations: ((await this.#ask(`/configuration-sets/${name}/event-destinations`)).EventDestinations as Json[]).map((entry) => ({
          name: entry.Name,
          enabled: entry.Enabled,
          events: entry.MatchingEventTypes,
          target: entry.SnsDestination.TopicArn,
        })),
      })),
    )
  }

  async suppressed(): Promise<SesSuppressed[]> {
    const { SuppressedDestinationSummaries: listed } = await this.#ask('/suppression/addresses')
    return (listed as Json[]).map((entry) => ({ address: entry.EmailAddress, reason: entry.Reason, at: entry.LastUpdateTime * 1000 }))
  }

  async addDomain(domain: string, mailFrom: string | null) {
    await this.#ask('/identities', 'POST', { EmailIdentity: domain })
    if (mailFrom) await this.setMailFrom(domain, mailFrom)
  }

  async setMailFrom(domain: string, mailFrom: string | null) {
    await this.#ask(`/identities/${encodeURIComponent(domain)}/mail-from`, 'PUT', { MailFromDomain: mailFrom ?? '' })
  }

  smtpLogin = () => ({ user: 'AKIADEMO7EXAMPLE', password: 'demo-smtp-passwort' })

  async suppress(address: string, reason: 'BOUNCE' | 'COMPLAINT') {
    await this.#ask('/suppression/addresses', 'PUT', { EmailAddress: address, Reason: reason })
  }

  async unsuppress(address: string) {
    await this.#ask(`/suppression/addresses/${encodeURIComponent(address)}`, 'DELETE')
  }

  receive = async (): Promise<{ body: string; done: string }[]> => []
  acknowledge = async () => {}
  close = () => {}
}
