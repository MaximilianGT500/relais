export type RoutePresetId =
  'ses' | 'mailgun' | 'mailjet' | 'brevo' | 'sendgrid' | 'postmark' | 'smtp2go' | 'mailersend' | 'resend' | 'custom'

export interface RoutePreset {
  title: string
  hosts: { host: string; label: string }[]
  ports: number[]
  user: { label: string; value?: string; placeholder?: string }
  password: { label: string }
  note: string
  pattern: RegExp | null
  include?: string
}

export const ROUTE_PRESETS: Record<RoutePresetId, RoutePreset> = {
  ses: {
    title: 'Amazon SES',
    hosts: [],
    ports: [587, 2587],
    user: { label: 'SMTP-Benutzer', placeholder: 'AKIA…' },
    password: { label: 'SMTP-Passwort' },
    note: 'Die Domain des Absenders muss in SES bestätigt sein.',
    pattern: /^email-smtp(-fips)?\.[a-z0-9-]+\.amazonaws\.com$/,
  },
  mailgun: {
    title: 'Mailgun',
    hosts: [
      { host: 'smtp.eu.mailgun.org', label: 'Europa' },
      { host: 'smtp.mailgun.org', label: 'USA' },
    ],
    ports: [587, 2525],
    user: { label: 'SMTP-Benutzer', placeholder: 'postmaster@example.com' },
    password: { label: 'SMTP-Passwort' },
    note: 'Die DKIM-Einträge für deine Domain zeigt dir Mailgun unter „Sending“, „Domains“.',
    pattern: /(^|\.)mailgun\.org$/,
    include: 'mailgun.org',
  },
  mailjet: {
    title: 'Mailjet',
    hosts: [{ host: 'in-v3.mailjet.com', label: 'Standard' }],
    ports: [587, 2525],
    user: { label: 'API-Schlüssel' },
    password: { label: 'Geheimer Schlüssel' },
    note: 'Den DKIM-Eintrag zeigt dir Mailjet in den Einstellungen der Absenderdomain.',
    pattern: /(^|\.)mailjet\.com$/,
    include: 'spf.mailjet.com',
  },
  brevo: {
    title: 'Brevo',
    hosts: [{ host: 'smtp-relay.brevo.com', label: 'Standard' }],
    ports: [587, 2525],
    user: { label: 'SMTP-Benutzer', placeholder: 'emi@example.com' },
    password: { label: 'SMTP-Schlüssel' },
    note: 'Nimm einen SMTP-Schlüssel, keinen API-Schlüssel. Die DKIM-Einträge zeigt dir Brevo unter „Domains“.',
    pattern: /(^|\.)(brevo|sendinblue)\.com$/,
  },
  sendgrid: {
    title: 'SendGrid',
    hosts: [{ host: 'smtp.sendgrid.net', label: 'Standard' }],
    ports: [587, 2525],
    user: { label: 'Benutzer', value: 'apikey' },
    password: { label: 'API-Schlüssel' },
    note: 'Der Benutzer heißt immer „apikey“. Die CNAME-Einträge zeigt dir SendGrid bei der „Sender Authentication“.',
    pattern: /(^|\.)sendgrid\.net$/,
  },
  postmark: {
    title: 'Postmark',
    hosts: [{ host: 'smtp.postmarkapp.com', label: 'Standard' }],
    ports: [587, 2525],
    user: { label: 'Server-Token' },
    password: { label: 'Server-Token' },
    note: 'Benutzer und Passwort sind beide der Token des Servers in Postmark.',
    pattern: /(^|\.)postmarkapp\.com$/,
  },
  smtp2go: {
    title: 'SMTP2GO',
    hosts: [{ host: 'mail.smtp2go.com', label: 'Standard' }],
    ports: [587, 2525],
    user: { label: 'SMTP-Benutzer' },
    password: { label: 'SMTP-Passwort' },
    note: 'Den Benutzer legst du bei SMTP2GO unter „Sending“, „SMTP Users“ an.',
    pattern: /(^|\.)smtp2go\.com$/,
  },
  mailersend: {
    title: 'MailerSend',
    hosts: [{ host: 'smtp.mailersend.net', label: 'Standard' }],
    ports: [587, 2525],
    user: { label: 'SMTP-Benutzer' },
    password: { label: 'SMTP-Passwort' },
    note: 'Den Benutzer legst du bei MailerSend in den Einstellungen der Domain an.',
    pattern: /(^|\.)mailersend\.net$/,
  },
  resend: {
    title: 'Resend',
    hosts: [{ host: 'smtp.resend.com', label: 'Standard' }],
    ports: [587, 2587],
    user: { label: 'Benutzer', value: 'resend' },
    password: { label: 'API-Schlüssel' },
    note: 'Der Benutzer heißt immer „resend“.',
    pattern: /(^|\.)resend\.com$/,
  },
  custom: {
    title: 'Anderer Server',
    hosts: [],
    ports: [587, 25],
    user: { label: 'Benutzer' },
    password: { label: 'Passwort' },
    note: 'Zum Beispiel ein zweites Mailcow oder das Relay deines Hosters.',
    pattern: null,
  },
}

export const isRoutePreset = (value: string): value is RoutePresetId => Object.hasOwn(ROUTE_PRESETS, value)

export function presetIdFor(host: string): RoutePresetId {
  const found = Object.entries(ROUTE_PRESETS).find(([, preset]) => preset.pattern?.test(host.toLowerCase()))
  return (found?.[0] as RoutePresetId | undefined) ?? 'custom'
}

export function presetFor(host: string): RoutePreset | null {
  const id = presetIdFor(host)
  return id === 'custom' ? null : ROUTE_PRESETS[id]
}

export const sesHost = (region: string) => `email-smtp.${region}.amazonaws.com`
export const sesRegionOf = (host: string) => /^email-smtp(?:-fips)?\.([a-z0-9-]+)\.amazonaws\.com$/i.exec(host)?.[1] ?? null

export const SES_REGIONS = [
  ['eu-central-1', 'Frankfurt'],
  ['eu-central-2', 'Zürich'],
  ['eu-west-1', 'Irland'],
  ['eu-west-2', 'London'],
  ['eu-west-3', 'Paris'],
  ['eu-north-1', 'Stockholm'],
  ['eu-south-1', 'Mailand'],
  ['us-east-1', 'Nord-Virginia'],
  ['us-east-2', 'Ohio'],
  ['us-west-1', 'Nordkalifornien'],
  ['us-west-2', 'Oregon'],
  ['ca-central-1', 'Kanada'],
  ['ap-south-1', 'Mumbai'],
  ['ap-northeast-1', 'Tokio'],
  ['ap-northeast-2', 'Seoul'],
  ['ap-southeast-1', 'Singapur'],
  ['ap-southeast-2', 'Sydney'],
  ['sa-east-1', 'São Paulo'],
] as const

export function routeTitle(host: string): string {
  const region = sesRegionOf(host)
  if (region) return `Amazon SES ${SES_REGIONS.find(([id]) => id === region)?.[1] ?? region}`
  return presetFor(host)?.title ?? host
}
