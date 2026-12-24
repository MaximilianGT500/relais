import { createHmac } from 'node:crypto'
import { CloudWatchClient, GetMetricDataCommand } from '@aws-sdk/client-cloudwatch'
import { GetSendStatisticsCommand, SESClient } from '@aws-sdk/client-ses'
import {
  CreateEmailIdentityCommand,
  DeleteSuppressedDestinationCommand,
  GetAccountCommand,
  GetConfigurationSetEventDestinationsCommand,
  GetEmailIdentityCommand,
  PutEmailIdentityMailFromAttributesCommand,
  PutSuppressedDestinationCommand,
  SESv2Client,
  paginateListConfigurationSets,
  paginateListEmailIdentities,
  paginateListSuppressedDestinations,
  type SuppressionListReason,
} from '@aws-sdk/client-sesv2'
import { DeleteMessageBatchCommand, ReceiveMessageCommand, SQSClient } from '@aws-sdk/client-sqs'
import { m } from '../../shared/speech.ts'
import type { ServiceSet } from '../../shared/types.ts'
import { Problem } from '../../shared/problem.ts'

export interface SesSettings {
  region: string
  accessKeyId: string
  secretAccessKey: string
  queueUrl: string
  endpoint: string
}

export interface SesAccount {
  production: boolean
  sending: boolean
  enforcement: string
  max24h: number
  sent24h: number
  rate: number
  insights: boolean
  bounceRate: number | null
  complaintRate: number | null
  reputationAt: number | null
}

export interface SesPoint {
  ts: number
  attempts: number
  bounces: number
  complaints: number
  rejects: number
}

export interface SesIdentity {
  name: string
  type: string
  sending: boolean
  verified: boolean
  status: string
  dkim: { enabled: boolean; status: string; origin: string; length: string | null; tokens: string[]; zone: string }
  mailFrom: { domain: string; status: string } | null
  configurationSet: string | null
}

export interface SesSuppressed {
  address: string
  reason: 'BOUNCE' | 'COMPLAINT'
  at: number
}

const SUPPRESSION_LIMIT = 10_000

const AWS_ERRORS: Record<string, string> = {
  InvalidClientTokenId: m`AWS kennt die Zugangsschlüssel-ID nicht`,
  UnrecognizedClientException: m`AWS kennt die Zugangsschlüssel-ID nicht`,
  SignatureDoesNotMatch: m`Der geheime Schlüssel passt nicht zur Zugangsschlüssel-ID`,
  InvalidSignatureException: m`Der geheime Schlüssel passt nicht zur Zugangsschlüssel-ID`,
  AccessDenied: m`Dem AWS-Benutzer fehlt eine Berechtigung`,
  AccessDeniedException: m`Dem AWS-Benutzer fehlt eine Berechtigung`,
  ExpiredToken: m`Der AWS-Zugang ist abgelaufen`,
  AlreadyExistsException: m`Diese Domain gibt es in Amazon SES schon`,
  LimitExceededException: m`Das Kontingent in deinem AWS-Konto ist ausgeschöpft`,
  NoSuchHostedZone: m`Diese Zone gibt es in Route 53 nicht mehr`,
  Throttling: m`AWS bremst gerade die Abfragen`,
  TooManyRequestsException: m`AWS bremst gerade die Abfragen`,
}

export function describeAws(error: unknown): Error {
  if (!(error instanceof Error)) return new Error(String(error))
  const known = AWS_ERRORS[error.name]
  if (!known) {
    const status = (error as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode
    return status && /^unknown/i.test(error.message || 'unknown') ? new Problem(m`AWS antwortet mit HTTP ${status}`) : error
  }
  const action = /perform: ([\w:-]+)/.exec(error.message)?.[1]
  return new Error(action ? `${known}: ${action}` : known)
}

export function smtpPassword(secret: string, region: string): string {
  const sign = (key: string | Buffer, text: string) => createHmac('sha256', key).update(text, 'utf8').digest()
  const signature = [region, 'ses', 'aws4_request', 'SendRawEmail'].reduce(sign, sign(`AWS4${secret}`, '11111111'))
  return Buffer.concat([Buffer.from([0x04]), signature]).toString('base64')
}

export class SesClients {
  readonly #settings: SesSettings
  readonly #ses: SESv2Client
  readonly #classic: SESClient
  readonly #watch: CloudWatchClient
  readonly #sqs: SQSClient

  constructor(settings: SesSettings) {
    this.#settings = settings
    const shared = {
      region: settings.region || 'eu-central-1',
      credentials: { accessKeyId: settings.accessKeyId || 'none', secretAccessKey: settings.secretAccessKey || 'none' },
      maxAttempts: 5,
      ...(settings.endpoint ? { endpoint: settings.endpoint } : {}),
    }
    this.#ses = new SESv2Client(shared)
    this.#classic = new SESClient(shared)
    this.#watch = new CloudWatchClient(shared)
    this.#sqs = new SQSClient(shared)
  }

  async #guard<T>(work: () => Promise<T>): Promise<T> {
    try {
      return await work()
    } catch (error) {
      throw describeAws(error)
    }
  }

  account(): Promise<SesAccount> {
    return this.#guard(async () => {
      const [account, reputation] = await Promise.all([this.#ses.send(new GetAccountCommand({})), this.#reputation().catch(() => null)])
      return {
        production: account.ProductionAccessEnabled ?? false,
        sending: account.SendingEnabled ?? false,
        enforcement: account.EnforcementStatus ?? 'UNKNOWN',
        max24h: account.SendQuota?.Max24HourSend ?? 0,
        sent24h: account.SendQuota?.SentLast24Hours ?? 0,
        rate: account.SendQuota?.MaxSendRate ?? 0,
        insights: account.VdmAttributes?.VdmEnabled === 'ENABLED',
        bounceRate: reputation?.bounce ?? null,
        complaintRate: reputation?.complaint ?? null,
        reputationAt: reputation?.at ?? null,
      }
    })
  }

  async #reputation() {
    const query = (id: string, name: string) => ({
      Id: id,
      MetricStat: { Metric: { Namespace: 'AWS/SES', MetricName: name }, Period: 3600, Stat: 'Average' },
    })
    const result = await this.#watch.send(
      new GetMetricDataCommand({
        StartTime: new Date(Date.now() - 48 * 3_600_000),
        EndTime: new Date(),
        ScanBy: 'TimestampDescending',
        MetricDataQueries: [query('bounce', 'Reputation.BounceRate'), query('complaint', 'Reputation.ComplaintRate')],
      }),
    )
    const find = (id: string) => result.MetricDataResults?.find((entry) => entry.Id === id)
    return {
      bounce: find('bounce')?.Values?.[0] ?? null,
      complaint: find('complaint')?.Values?.[0] ?? null,
      at: find('bounce')?.Timestamps?.[0]?.getTime() ?? null,
    }
  }

  statistics(): Promise<SesPoint[]> {
    return this.#guard(async () => {
      const result = await this.#classic.send(new GetSendStatisticsCommand({}))
      return (result.SendDataPoints ?? [])
        .map((point) => ({
          ts: point.Timestamp?.getTime() ?? 0,
          attempts: point.DeliveryAttempts ?? 0,
          bounces: point.Bounces ?? 0,
          complaints: point.Complaints ?? 0,
          rejects: point.Rejects ?? 0,
        }))
        .filter((point) => point.ts > 0)
        .sort((a, b) => a.ts - b.ts)
    })
  }

  identities(): Promise<SesIdentity[]> {
    return this.#guard(async () => {
      const found: SesIdentity[] = []
      for await (const page of paginateListEmailIdentities({ client: this.#ses, pageSize: 100 }, {})) {
        for (const entry of page.EmailIdentities ?? []) {
          if (!entry.IdentityName) continue
          const detail = await this.#ses.send(new GetEmailIdentityCommand({ EmailIdentity: entry.IdentityName }))
          found.push({
            name: entry.IdentityName,
            type: entry.IdentityType ?? 'UNKNOWN',
            sending: entry.SendingEnabled ?? false,
            verified: detail.VerifiedForSendingStatus ?? false,
            status: detail.VerificationStatus ?? entry.VerificationStatus ?? 'UNKNOWN',
            dkim: {
              enabled: detail.DkimAttributes?.SigningEnabled ?? false,
              status: detail.DkimAttributes?.Status ?? 'NOT_STARTED',
              origin: detail.DkimAttributes?.SigningAttributesOrigin ?? 'AWS_SES',
              length: detail.DkimAttributes?.CurrentSigningKeyLength ?? null,
              tokens: detail.DkimAttributes?.Tokens ?? [],
              zone: detail.DkimAttributes?.SigningHostedZone?.replace(/\.$/, '') || 'dkim.amazonses.com',
            },
            mailFrom: detail.MailFromAttributes?.MailFromDomain
              ? { domain: detail.MailFromAttributes.MailFromDomain, status: detail.MailFromAttributes.MailFromDomainStatus ?? 'UNKNOWN' }
              : null,
            configurationSet: detail.ConfigurationSetName ?? null,
          })
        }
      }
      return found.sort((a, b) => a.name.localeCompare(b.name))
    })
  }

  configurationSets(): Promise<ServiceSet[]> {
    return this.#guard(async () => {
      const found: ServiceSet[] = []
      for await (const page of paginateListConfigurationSets({ client: this.#ses, pageSize: 100 }, {})) {
        for (const name of page.ConfigurationSets ?? []) {
          const detail = await this.#ses.send(new GetConfigurationSetEventDestinationsCommand({ ConfigurationSetName: name }))
          found.push({
            name,
            destinations: (detail.EventDestinations ?? []).map((entry) => ({
              name: entry.Name ?? '',
              enabled: entry.Enabled ?? false,
              events: entry.MatchingEventTypes ?? [],
              target:
                entry.SnsDestination?.TopicArn ??
                entry.KinesisFirehoseDestination?.DeliveryStreamArn ??
                entry.EventBridgeDestination?.EventBusArn ??
                (entry.CloudWatchDestination ? 'CloudWatch' : 'Pinpoint'),
            })),
          })
        }
      }
      return found
    })
  }

  suppressed(): Promise<SesSuppressed[]> {
    return this.#guard(async () => {
      const found: SesSuppressed[] = []
      for await (const page of paginateListSuppressedDestinations({ client: this.#ses, pageSize: 1000 }, {})) {
        for (const entry of page.SuppressedDestinationSummaries ?? []) {
          found.push({
            address: entry.EmailAddress ?? '',
            reason: entry.Reason === 'COMPLAINT' ? 'COMPLAINT' : 'BOUNCE',
            at: entry.LastUpdateTime?.getTime() ?? 0,
          })
        }
        if (found.length >= SUPPRESSION_LIMIT) break
      }
      return found.sort((a, b) => b.at - a.at)
    })
  }

  addDomain(domain: string, mailFrom: string | null): Promise<void> {
    return this.#guard(async () => {
      await this.#ses.send(
        new CreateEmailIdentityCommand({ EmailIdentity: domain, DkimSigningAttributes: { NextSigningKeyLength: 'RSA_2048_BIT' } }),
      )
      if (mailFrom) await this.#putMailFrom(domain, mailFrom)
    })
  }

  setMailFrom(domain: string, mailFrom: string | null): Promise<void> {
    return this.#guard(() => this.#putMailFrom(domain, mailFrom))
  }

  async #putMailFrom(domain: string, mailFrom: string | null) {
    await this.#ses.send(
      new PutEmailIdentityMailFromAttributesCommand({
        EmailIdentity: domain,
        MailFromDomain: mailFrom ?? '',
        BehaviorOnMxFailure: 'USE_DEFAULT_VALUE',
      }),
    )
  }

  smtpLogin(region: string): { user: string; password: string } {
    return { user: this.#settings.accessKeyId, password: smtpPassword(this.#settings.secretAccessKey, region) }
  }

  suppress(address: string, reason: SuppressionListReason): Promise<void> {
    return this.#guard(async () => {
      await this.#ses.send(new PutSuppressedDestinationCommand({ EmailAddress: address, Reason: reason }))
    })
  }

  unsuppress(address: string): Promise<void> {
    return this.#guard(async () => {
      await this.#ses.send(new DeleteSuppressedDestinationCommand({ EmailAddress: address }))
    })
  }

  receive(signal: AbortSignal, wait = 20): Promise<{ body: string; done: string }[]> {
    return this.#guard(async () => {
      const result = await this.#sqs.send(
        new ReceiveMessageCommand({ QueueUrl: this.#settings.queueUrl, MaxNumberOfMessages: 10, WaitTimeSeconds: wait }),
        { abortSignal: signal },
      )
      return (result.Messages ?? []).map((message) => ({ body: message.Body ?? '', done: message.ReceiptHandle ?? '' }))
    })
  }

  acknowledge(handles: string[]): Promise<void> {
    return this.#guard(async () => {
      if (handles.length === 0) return
      await this.#sqs.send(
        new DeleteMessageBatchCommand({
          QueueUrl: this.#settings.queueUrl,
          Entries: handles.map((handle, index) => ({ Id: String(index), ReceiptHandle: handle })),
        }),
      )
    })
  }

  close() {
    for (const client of [this.#ses, this.#classic, this.#watch, this.#sqs]) client.destroy()
  }
}
