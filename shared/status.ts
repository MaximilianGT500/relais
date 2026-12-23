export type Direction = 'in' | 'out' | 'internal' | 'forward' | 'system'

export type Status =
  'queued' | 'relayed' | 'deferred' | 'delivered' | 'bounced' | 'expired' | 'rejected' | 'postponed' | 'held' | 'deleted' | 'lost'

export type Source = 'mailcow' | 'ses'

export type ScanAction = 'no action' | 'greylist' | 'add header' | 'rewrite subject' | 'soft reject' | 'reject'

export const DIRECTIONS: Record<Direction, string> = {
  out: 'Ausgehend',
  in: 'Eingehend',
  internal: 'Intern',
  forward: 'Weitergeleitet',
  system: 'System',
}

export const STATUSES: Record<Status, { title: string; hint: string; tone: 'ok' | 'wait' | 'fail' | 'off' }> = {
  delivered: { title: 'Zugestellt', hint: 'Der Zielserver hat die Nachricht angenommen.', tone: 'ok' },
  relayed: { title: 'An SES übergeben', hint: 'Amazon SES hat die Nachricht, das Ergebnis steht noch aus.', tone: 'ok' },
  queued: { title: 'In Warteschlange', hint: 'Der erste Zustellversuch läuft oder steht bevor.', tone: 'off' },
  deferred: { title: 'Verzögert', hint: 'Der letzte Versuch schlug fehl, Postfix versucht es erneut.', tone: 'wait' },
  held: { title: 'Angehalten', hint: 'Die Nachricht wartet, bis du sie freigibst.', tone: 'wait' },
  bounced: { title: 'Bounce', hint: 'Der Zielserver hat die Nachricht endgültig abgelehnt.', tone: 'fail' },
  expired: { title: 'Aufgegeben', hint: 'Alle Versuche schlugen fehl, die Nachricht ging zurück an den Absender.', tone: 'fail' },
  rejected: { title: 'Abgewiesen', hint: 'Dein Server hat die Nachricht nicht angenommen.', tone: 'off' },
  postponed: { title: 'Zurückgestellt', hint: 'Dein Server hat den Absender gebeten, es später erneut zu versuchen.', tone: 'off' },
  deleted: { title: 'Gelöscht', hint: 'Die Nachricht wurde aus der Warteschlange entfernt.', tone: 'off' },
  lost: { title: 'Ausgang unbekannt', hint: 'Die Protokollzeile mit dem Ergebnis fehlt.', tone: 'off' },
}

export const ACTIONS: Record<ScanAction, { title: string; hint: string }> = {
  'no action': { title: 'Sauber', hint: 'Ohne Beanstandung zugestellt' },
  greylist: { title: 'Greylisting', hint: 'Absender soll es erneut versuchen' },
  'add header': { title: 'Als Spam markiert', hint: 'Landet im Junk-Ordner' },
  'rewrite subject': { title: 'Betreff markiert', hint: 'Betreff als Spam gekennzeichnet' },
  'soft reject': { title: 'Zurückgestellt', hint: 'Vorübergehend abgewiesen' },
  reject: { title: 'Abgewiesen', hint: 'Bewertung über der Grenze' },
}

export const ACTION_ORDER: ScanAction[] = ['no action', 'greylist', 'add header', 'rewrite subject', 'soft reject', 'reject']

export const FAILED: Status[] = ['bounced', 'expired']
export const OPEN: Status[] = ['queued', 'deferred', 'held', 'relayed']
