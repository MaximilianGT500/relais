import { createHmac } from 'node:crypto'
import { createTransport } from 'nodemailer'
import type { ChannelField, ChannelType, Severity } from '../../shared/types.ts'
import { http, type HttpOptions } from '../lib/http.ts'

export interface Notice {
  event: 'incident' | 'resolved' | 'bounces' | 'digest' | 'test'
  severity: Severity
  title: string
  detail: string
  fields: [name: string, value: string][]
  link: string | null
  at: number
}

export type ChannelConfig = Record<string, string>

const field = (key: string, label: string, placeholder = '', extra: Partial<ChannelField> = {}): ChannelField => ({
  key,
  label,
  placeholder,
  secret: false,
  optional: false,
  ...extra,
})

export const CHANNELS: Record<ChannelType, { title: string; fields: ChannelField[] }> = {
  discord: { title: 'Discord', fields: [field('url', 'Webhook-Adresse', 'https://discord.com/api/webhooks/…', { secret: true })] },
  telegram: {
    title: 'Telegram',
    fields: [field('token', 'Bot-Token', '123456:ABC…', { secret: true }), field('chat', 'Chat-ID', '-1001234567890')],
  },
  ntfy: {
    title: 'ntfy',
    fields: [
      field('server', 'Server', 'https://ntfy.sh', { optional: true }),
      field('topic', 'Thema', 'relais-alarme'),
      field('token', 'Zugangstoken', 'tk_…', { secret: true, optional: true }),
    ],
  },
  slack: { title: 'Slack', fields: [field('url', 'Webhook-Adresse', 'https://hooks.slack.com/services/…', { secret: true })] },
  webhook: {
    title: 'Eigener Webhook',
    fields: [
      field('url', 'Adresse', 'https://example.com/hook'),
      field('secret', 'Signaturschlüssel', '', { secret: true, optional: true }),
    ],
  },
  email: {
    title: 'E-Mail',
    fields: [
      field('host', 'SMTP-Server', 'smtp.example.com'),
      field('port', 'Port', '587'),
      field('user', 'Benutzer', 'relais@example.com', { optional: true }),
      field('password', 'Passwort', '', { secret: true, optional: true }),
      field('from', 'Absender', 'relais@example.com'),
      field('to', 'Empfänger', 'emi@example.com'),
    ],
  },
}

const COLORS: Record<Severity, number> = { critical: 0xf0443a, warning: 0xf5a524, info: 0xa3a3a3 }
const PRIORITY: Record<Severity, number> = { critical: 5, warning: 4, info: 3 }

const escapeHtml = (value: string) =>
  value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;')
const clip = (value: string, length: number) => (value.length > length ? `${value.slice(0, length - 1)}…` : value)
const escapeMarkdown = (value: string) => value.replace(/([*_~`|>\\])/g, '\\$1')

function plain(notice: Notice): string {
  return [notice.detail, ...notice.fields.map(([name, value]) => `${name}: ${value}`), notice.link].filter(Boolean).join('\n')
}

async function post(url: string, body: unknown, options: HttpOptions = {}) {
  const response = await http(url, {
    method: 'POST',
    timeout: 12_000,
    body: typeof body === 'string' ? body : JSON.stringify(body),
    ...options,
    headers: { 'content-type': 'application/json', ...options.headers },
  })
  if (response.status >= 300)
    throw new Error(`HTTP ${response.status}: ${clip(response.text.replace(/\s+/g, ' ').trim(), 160) || 'keine Begründung'}`)
}

const SENDERS: Record<ChannelType, (config: ChannelConfig, notice: Notice) => Promise<void>> = {
  discord: (config, notice) =>
    post(config.url!, {
      username: 'Relais',
      allowed_mentions: { parse: [] },
      embeds: [
        {
          title: clip(notice.title, 250),
          description: clip(escapeMarkdown(notice.detail), 3500),
          color: notice.event === 'resolved' ? 0xe5e5e5 : COLORS[notice.severity],
          timestamp: new Date(notice.at).toISOString(),
          ...(notice.link?.startsWith('http') ? { url: notice.link } : {}),
          fields: notice.fields.slice(0, 20).map(([name, value]) => ({
            name: clip(name, 250),
            value: clip(escapeMarkdown(value), 1000) || '–',
            inline: value.length < 40,
          })),
        },
      ],
    }),
  telegram: (config, notice) =>
    post(`https://api.telegram.org/bot${config.token}/sendMessage`, {
      chat_id: config.chat,
      parse_mode: 'HTML',
      link_preview_options: { is_disabled: true },
      text: clip([`<b>${escapeHtml(notice.title)}</b>`, escapeHtml(plain(notice))].join('\n'), 4000),
    }),
  ntfy: (config, notice) =>
    post(
      (config.server || 'https://ntfy.sh').replace(/\/+$/, ''),
      {
        topic: config.topic,
        title: notice.title,
        message: clip(plain({ ...notice, link: null }), 3500) || notice.title,
        priority: notice.event === 'resolved' ? 2 : PRIORITY[notice.severity],
        ...(notice.link?.startsWith('http') ? { click: notice.link } : {}),
      },
      config.token ? { headers: { authorization: `Bearer ${config.token}` } } : {},
    ),
  slack: (config, notice) =>
    post(config.url!, {
      text: notice.title,
      blocks: [
        { type: 'section', text: { type: 'plain_text', text: clip(notice.title, 2900) } },
        { type: 'section', text: { type: 'plain_text', text: clip(plain(notice), 2900) || '–' } },
      ],
    }),
  webhook: (config, notice) => {
    const body = JSON.stringify({ source: 'relais', ...notice, fields: notice.fields.map(([name, value]) => ({ name, value })) })
    const headers: Record<string, string> = config.secret
      ? { 'x-relais-signature': `sha256=${createHmac('sha256', config.secret).update(body).digest('hex')}` }
      : {}
    return post(config.url!, body, { headers })
  },
  email: async (config, notice) => {
    const port = Number(config.port) || 587
    const transport = createTransport({
      host: config.host,
      port,
      secure: port === 465,
      requireTLS: port !== 465 && Boolean(config.user),
      auth: config.user ? { user: config.user, pass: config.password ?? '' } : undefined,
      connectionTimeout: 12_000,
      greetingTimeout: 12_000,
      socketTimeout: 20_000,
    })
    try {
      await transport.sendMail({
        from: config.from,
        to: config.to,
        subject: notice.title,
        text: plain(notice),
        headers: { 'Auto-Submitted': 'auto-generated' },
      })
    } finally {
      transport.close()
    }
  },
}

export function isChannelType(value: string): value is ChannelType {
  return Object.hasOwn(CHANNELS, value)
}

export function deliver(type: ChannelType, config: ChannelConfig, notice: Notice): Promise<void> {
  const missing = CHANNELS[type].fields.find((entry) => !entry.optional && !config[entry.key])
  if (missing) return Promise.reject(new Error(`${missing.label} fehlt`))
  return SENDERS[type](config, notice)
}
