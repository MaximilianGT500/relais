import { m, type Text } from './speech.ts'

export type ServiceType =
  'ses' | 'brevo' | 'scaleway' | 'mailgun' | 'mailjet' | 'postmark' | 'sendgrid' | 'resend' | 'smtp2go' | 'mailersend' | 'sparkpost'

export interface ServiceField {
  key: string
  label: Text
  secret: boolean
  optional: boolean
  placeholder: string
  hint: Text
  options: [value: string, label: Text][] | null
}

export interface ServiceInfo {
  title: string
  fields: ServiceField[]
  steps: Text[]
  url: string
  pull: boolean
  push: boolean
  suppress: boolean
  unsuppress: boolean
  addDomain: boolean
}

const field = (key: string, label: Text, extra: Partial<ServiceField> = {}): ServiceField => ({
  key,
  label,
  secret: false,
  optional: false,
  placeholder: '',
  hint: '',
  options: null,
  ...extra,
})
const secret = (key: string, label: Text, extra: Partial<ServiceField> = {}) => field(key, label, { secret: true, ...extra })
const place = (options: [string, Text][]) =>
  field('region', m`Standort`, { options, hint: m`Der Standort, den du beim Anlegen des Kontos gewählt hast.` })

const EUROPE_USA: [string, Text][] = [
  ['eu', m`Europa`],
  ['us', 'USA'],
]

const base = { pull: true, push: false, suppress: true, unsuppress: true, addDomain: false }

export const SES_REGIONS: [string, Text][] = [
  ['eu-central-1', 'Frankfurt'],
  ['eu-central-2', m`Zürich`],
  ['eu-west-1', m`Irland`],
  ['eu-west-2', 'London'],
  ['eu-west-3', 'Paris'],
  ['eu-north-1', 'Stockholm'],
  ['eu-south-1', m`Mailand`],
  ['us-east-1', m`Nord-Virginia`],
  ['us-east-2', 'Ohio'],
  ['us-west-1', m`Nordkalifornien`],
  ['us-west-2', 'Oregon'],
  ['ca-central-1', m`Kanada`],
  ['sa-east-1', 'São Paulo'],
  ['ap-south-1', 'Mumbai'],
  ['ap-southeast-1', m`Singapur`],
  ['ap-southeast-2', 'Sydney'],
  ['ap-northeast-1', m`Tokio`],
  ['ap-northeast-2', m`Seoul`],
]

export const SERVICES: Record<ServiceType, ServiceInfo> = {
  ses: {
    ...base,
    title: 'Amazon SES',
    fields: [
      field('region', m`Region`, { options: SES_REGIONS, placeholder: 'eu-central-1' }),
      field('accessKeyId', m`Zugangsschlüssel-ID`, { placeholder: 'AKIA…' }),
      secret('secretAccessKey', m`Geheimer Schlüssel`),
      field('events', m`Ereignisse`, {
        options: [
          ['none', m`Keine`],
          ['webhook', m`Über Amazon SNS`],
          ['queue', m`Über eine SQS-Warteschlange`],
        ],
        hint: m`Ohne Ereignisse siehst du Kontingent, Ruf und Sperrliste, aber nicht das Ergebnis einzelner Nachrichten.`,
      }),
      field('queueUrl', m`Adresse der SQS-Warteschlange`, { optional: true, placeholder: 'https://sqs.eu-central-1.amazonaws.com/…' }),
    ],
    steps: [m`Lege in AWS einen IAM-Benutzer an und gib ihm die Rechte aus der Anleitung.`, m`Erstelle für ihn einen Zugangsschlüssel.`],
    url: 'https://console.aws.amazon.com/iam/home#/users',
    pull: false,
    addDomain: true,
  },
  brevo: {
    ...base,
    title: 'Brevo',
    fields: [secret('apiKey', m`API-Schlüssel`, { placeholder: 'xkeysib-…' })],
    steps: [m`Erstelle in Brevo unter „SMTP & API“ einen API-Schlüssel. Der SMTP-Schlüssel passt hier nicht.`],
    url: 'https://app.brevo.com/settings/keys/api',
    push: true,
    suppress: false,
    addDomain: true,
  },
  scaleway: {
    ...base,
    title: 'Scaleway TEM',
    fields: [
      field('projectId', m`Projekt-ID`, { placeholder: '11111111-1111-1111-1111-111111111111' }),
      secret('secretKey', m`Geheimer Schlüssel`, { hint: m`Der API-Schlüssel braucht Zugriff auf Transactional Email in diesem Projekt.` }),
      field('scope', m`Nachrichten holen aus`, {
        options: [
          ['project', m`Nur diesem Projekt`],
          ['all', m`Allen Projekten, die der Schlüssel sieht`],
        ],
        hint: m`Nimm alle Projekte, wenn deine Anwendungen über ein anderes Projekt senden als dein Mailserver.`,
      }),
    ],
    steps: [
      m`Erstelle in Scaleway unter „IAM“ einen API-Schlüssel, dessen Regel „TransactionalEmailFullAccess“ enthält.`,
      m`Die Projekt-ID steht in den Einstellungen des Projekts.`,
    ],
    url: 'https://console.scaleway.com/iam/api-keys',
    addDomain: true,
  },
  mailgun: {
    ...base,
    title: 'Mailgun',
    fields: [place(EUROPE_USA), secret('apiKey', m`API-Schlüssel`)],
    steps: [m`Erstelle in Mailgun in den Einstellungen unter „API Security“ einen Schlüssel.`],
    url: 'https://app.mailgun.com/settings/api_security',
    push: true,
    addDomain: true,
  },
  mailjet: {
    ...base,
    title: 'Mailjet',
    fields: [field('apiKey', m`API-Schlüssel`), secret('secretKey', m`Geheimer Schlüssel`)],
    steps: [m`Beide Schlüssel stehen in Mailjet in den Kontoeinstellungen unter „API Key Management“.`],
    url: 'https://app.mailjet.com/account/apikeys',
    pull: false,
    push: true,
    suppress: false,
    unsuppress: false,
  },
  postmark: {
    ...base,
    title: 'Postmark',
    fields: [
      secret('serverToken', m`Server-Token`),
      secret('accountToken', m`Konto-Token`, {
        optional: true,
        hint: m`Nur nötig, damit Relais deine Domains und ihre DNS-Einträge sieht.`,
      }),
    ],
    steps: [m`Den Server-Token zeigt dir Postmark beim jeweiligen Server unter „API Tokens“.`],
    url: 'https://account.postmarkapp.com/servers',
    push: true,
  },
  sendgrid: {
    ...base,
    title: 'SendGrid',
    fields: [place([...EUROPE_USA].reverse() as [string, string][]), secret('apiKey', m`API-Schlüssel`, { placeholder: 'SG.…' })],
    steps: [m`Erstelle in SendGrid in den Einstellungen unter „API Keys“ einen Schlüssel mit vollem Zugriff.`],
    url: 'https://app.sendgrid.com/settings/api_keys',
    pull: false,
    push: true,
    suppress: false,
  },
  resend: {
    ...base,
    title: 'Resend',
    fields: [secret('apiKey', m`API-Schlüssel`, { placeholder: 're_…', hint: m`Der Schlüssel braucht „Full access“.` })],
    steps: [m`Erstelle in Resend unter „API Keys“ einen Schlüssel mit „Full access“.`],
    url: 'https://resend.com/api-keys',
    push: true,
    addDomain: true,
  },
  smtp2go: {
    ...base,
    title: 'SMTP2GO',
    fields: [
      field('region', m`Standort`, {
        options: [
          ['global', m`Automatisch`],
          ['eu', m`Europa`],
          ['us', 'USA'],
          ['au', m`Australien`],
        ],
      }),
      secret('apiKey', m`API-Schlüssel`, { placeholder: 'api-…' }),
    ],
    steps: [m`Erstelle in SMTP2GO unter „Sending“, „API Keys“ einen Schlüssel mit Zugriff auf Activity, Suppressions, Domains und Stats.`],
    url: 'https://app.smtp2go.com/sending/apikeys/',
    addDomain: true,
  },
  mailersend: {
    ...base,
    title: 'MailerSend',
    fields: [secret('apiKey', m`API-Token`, { placeholder: 'mlsn.…' })],
    steps: [m`Erstelle in MailerSend unter „API tokens“ einen Token mit vollem Zugriff.`],
    url: 'https://app.mailersend.com/api-tokens',
  },
  sparkpost: {
    ...base,
    title: 'SparkPost',
    fields: [place(EUROPE_USA), secret('apiKey', m`API-Schlüssel`)],
    steps: [m`Erstelle in SparkPost einen API-Schlüssel mit Lesezugriff auf Ereignisse, Domains, Sperrliste und Konto.`],
    url: 'https://app.sparkpost.com/account/api-keys',
    addDomain: true,
  },
}

export const SERVICE_TYPES = Object.keys(SERVICES) as ServiceType[]

export const isServiceType = (value: string): value is ServiceType => Object.hasOwn(SERVICES, value)

export type Passage = 'app' | 'server'

export function splitWay(way: string): { type: string; passage: Passage | null } {
  const [type = '', passage] = way.split('.')
  return { type, passage: passage === 'app' || passage === 'server' ? passage : null }
}

export const originTitle = (origin: string) => (isServiceType(origin) ? SERVICES[origin].title : null)
