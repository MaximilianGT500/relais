import { SERVICES, SES_REGIONS, type ServiceType } from './services.ts'
import { m, type Text } from './speech.ts'

export type RoutePresetId = ServiceType | 'custom'

export interface RoutePreset {
  title: Text
  hosts: { host: string; label: Text }[]
  ports: number[]
  user: { label: Text; value?: string; placeholder?: string }
  password: { label: Text }
  note: Text
  pattern: RegExp | null
  include?: string
  formerly?: string[]
}

export const ROUTE_PRESETS: Record<RoutePresetId, RoutePreset> = {
  ses: {
    title: SERVICES.ses.title,
    hosts: [],
    ports: [587, 2587],
    user: { label: m`SMTP-Benutzer`, placeholder: 'AKIA…' },
    password: { label: m`SMTP-Passwort` },
    note: m`Die Domain des Absenders muss in SES bestätigt sein.`,
    pattern: /^email-smtp(-fips)?\.[a-z0-9-]+\.amazonaws\.com$/,
  },
  mailgun: {
    title: SERVICES.mailgun.title,
    hosts: [
      { host: 'smtp.eu.mailgun.org', label: m`Europa` },
      { host: 'smtp.mailgun.org', label: 'USA' },
    ],
    ports: [587, 2525],
    user: { label: m`SMTP-Benutzer`, placeholder: 'postmaster@example.com' },
    password: { label: m`SMTP-Passwort` },
    note: m`Die DKIM-Einträge für deine Domain zeigt dir Mailgun unter „Sending“, „Domains“.`,
    pattern: /^smtp\.(eu\.)?mailgun\.org$/,
    include: 'mailgun.org',
  },
  mailjet: {
    title: SERVICES.mailjet.title,
    hosts: [{ host: 'in-v3.mailjet.com', label: m`Standard` }],
    ports: [587, 2525],
    user: { label: m`API-Schlüssel` },
    password: { label: m`Geheimer Schlüssel` },
    note: m`Den DKIM-Eintrag zeigt dir Mailjet in den Einstellungen der Absenderdomain.`,
    pattern: /^in(-v\d+)?\.mailjet\.com$/,
    include: 'spf.mailjet.com',
  },
  brevo: {
    title: SERVICES.brevo.title,
    hosts: [{ host: 'smtp-relay.brevo.com', label: m`Standard` }],
    ports: [587, 2525],
    user: { label: m`SMTP-Benutzer`, placeholder: 'emi@example.com' },
    password: { label: m`SMTP-Schlüssel` },
    note: m`Nimm einen SMTP-Schlüssel, keinen API-Schlüssel. Die DKIM-Einträge zeigt dir Brevo unter „Domains“.`,
    pattern: /^smtp-relay\.(brevo|sendinblue)\.com$/,
  },
  sendgrid: {
    title: SERVICES.sendgrid.title,
    hosts: [{ host: 'smtp.sendgrid.net', label: m`Standard` }],
    ports: [587, 2525],
    user: { label: m`Benutzer`, value: 'apikey' },
    password: { label: m`API-Schlüssel` },
    note: m`Der Benutzer heißt immer „apikey“. Die CNAME-Einträge zeigt dir SendGrid bei der „Sender Authentication“.`,
    pattern: /^smtp\.(eu\.)?sendgrid\.net$/,
  },
  postmark: {
    title: SERVICES.postmark.title,
    hosts: [{ host: 'smtp.postmarkapp.com', label: m`Standard` }],
    ports: [587, 2525],
    user: { label: m`Server-Token` },
    password: { label: m`Server-Token` },
    note: m`Benutzer und Passwort sind beide der Token des Servers in Postmark.`,
    pattern: /^smtp(-broadcasts)?\.postmarkapp\.com$/,
  },
  smtp2go: {
    title: SERVICES.smtp2go.title,
    hosts: [{ host: 'mail.smtp2go.com', label: m`Standard` }],
    ports: [587, 2525],
    user: { label: m`SMTP-Benutzer` },
    password: { label: m`SMTP-Passwort` },
    note: m`Den Benutzer legst du bei SMTP2GO unter „Sending“, „SMTP Users“ an.`,
    pattern: /(^|\.)smtp2go\.com$/,
  },
  mailersend: {
    title: SERVICES.mailersend.title,
    hosts: [{ host: 'smtp.mailersend.net', label: m`Standard` }],
    ports: [587, 2525],
    user: { label: m`SMTP-Benutzer` },
    password: { label: m`SMTP-Passwort` },
    note: m`Den Benutzer legst du bei MailerSend in den Einstellungen der Domain an.`,
    pattern: /^smtp\.mailersend\.net$/,
  },
  resend: {
    title: SERVICES.resend.title,
    hosts: [{ host: 'smtp.resend.com', label: m`Standard` }],
    ports: [587, 2587],
    user: { label: m`Benutzer`, value: 'resend' },
    password: { label: m`API-Schlüssel` },
    note: m`Der Benutzer heißt immer „resend“.`,
    pattern: /(^|\.)resend\.com$/,
  },
  scaleway: {
    title: SERVICES.scaleway.title,
    hosts: [{ host: 'smtp.tem.scaleway.com', label: 'Paris' }],
    ports: [587, 2587],
    user: { label: m`Projekt-ID`, placeholder: '11111111-1111-1111-1111-111111111111' },
    password: { label: m`Geheimer Schlüssel` },
    note: m`Der Benutzer ist die ID deines Projekts, das Passwort der geheime Teil eines API-Schlüssels.`,
    pattern: /^smtp\.tem\.(scaleway\.com|scw\.cloud)$/,
    include: '_spf.tem.scaleway.com',
    formerly: ['_spf.scw-tem.cloud'],
  },
  sparkpost: {
    title: SERVICES.sparkpost.title,
    hosts: [
      { host: 'smtp.eu.sparkpostmail.com', label: m`Europa` },
      { host: 'smtp.sparkpostmail.com', label: 'USA' },
    ],
    ports: [587, 2525],
    user: { label: m`Benutzer`, value: 'SMTP_Injection' },
    password: { label: m`API-Schlüssel` },
    note: m`Der Benutzer heißt immer „SMTP_Injection“. Der API-Schlüssel braucht das Recht „Send via SMTP“.`,
    pattern: /^smtp\.(eu\.)?sparkpostmail\.com$/,
  },
  custom: {
    title: m`Anderer Server`,
    hosts: [],
    ports: [587, 25],
    user: { label: m`Benutzer` },
    password: { label: m`Passwort` },
    note: m`Zum Beispiel ein zweiter Mailserver oder das Relay deines Hosters.`,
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

export function routeTitle(host: string): Text {
  const region = sesRegionOf(host)
  if (region) return m`Amazon SES ${SES_REGIONS.find(([id]) => id === region)?.[1] ?? region}`
  return presetFor(host)?.title ?? host
}

export function serviceOfHost(host: string | null | undefined): ServiceType | null {
  if (!host) return null
  if (/(^|\.)email-smtp(-fips)?\.[a-z0-9-]+(\.vpce)?\.amazonaws\.com$/i.test(host)) return 'ses'
  const id = presetIdFor(host)
  return id === 'custom' ? null : id
}
