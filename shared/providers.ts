import { m, type Text } from './speech.ts'

export const PROVIDERS: Record<string, Text> = {
  google: 'Google',
  microsoft: 'Microsoft',
  yahoo: m`Yahoo und AOL`,
  apple: 'Apple',
  gmx: m`GMX und WEB.DE`,
  ionos: 'IONOS',
  telekom: 'Telekom',
  strato: 'STRATO',
  freenet: 'freenet',
  vodafone: 'Vodafone',
  proton: 'Proton',
  posteo: 'Posteo',
  mailbox_org: 'mailbox.org',
  tuta: 'Tuta',
  hetzner: 'Hetzner',
  all_inkl: 'ALL-INKL',
  ovh: 'OVH',
  fastmail: 'Fastmail',
  zoho: 'Zoho',
  cloudflare: 'Cloudflare',
  mimecast: 'Mimecast',
  proofpoint: 'Proofpoint',
  hornetsecurity: 'Hornetsecurity',
  barracuda: 'Barracuda',
  ses: 'Amazon SES',
  local: m`Eigener Server`,
  other: m`Andere`,
}

export const POSTMASTERS: Record<string, { title: Text; url: string }[]> = {
  microsoft: [
    { title: m`Entsperrung bei Microsoft 365`, url: 'https://sender.office.com/' },
    { title: m`Formular für Outlook.com und Hotmail`, url: 'https://olcsupport.office.com/' },
  ],
  google: [{ title: m`Kontaktformular von Gmail`, url: 'https://support.google.com/mail/contact/gmail_bulk_sender_escalation' }],
  gmx: [{ title: m`Postmaster-Seite von GMX und WEB.DE`, url: 'https://postmaster.web.de/' }],
  telekom: [{ title: m`Telekom anschreiben: tobr@rx.t-online.de`, url: 'mailto:tobr@rx.t-online.de' }],
  yahoo: [{ title: m`Sender Hub von Yahoo`, url: 'https://senders.yahooinc.com/' }],
  apple: [{ title: m`Postmaster-Seite von iCloud`, url: 'https://support.apple.com/102322' }],
}
