export type Direction = 'in' | 'out' | 'internal' | 'forward' | 'system'

export type Status =
  'queued' | 'relayed' | 'deferred' | 'delivered' | 'bounced' | 'expired' | 'rejected' | 'postponed' | 'held' | 'deleted' | 'lost'

import type { ServiceType } from './services.ts'
import { m, type Text } from './speech.ts'

export type Source = 'server' | ServiceType

export type ScanAction = 'no action' | 'greylist' | 'add header' | 'rewrite subject' | 'soft reject' | 'reject'

export const DIRECTIONS: Record<Direction, Text> = {
  out: m`Ausgehend`,
  in: m`Eingehend`,
  internal: m`Intern`,
  forward: m`Weitergeleitet`,
  system: m`System`,
}

export const STATUSES: Record<Status, { title: Text; hint: Text; tone: 'ok' | 'wait' | 'fail' | 'off' }> = {
  delivered: { title: m`Zugestellt`, hint: m`Der Zielserver hat die Nachricht angenommen.`, tone: 'ok' },
  relayed: { title: m`Übergeben`, hint: m`Der Versanddienst hat die Nachricht, das Ergebnis steht noch aus.`, tone: 'ok' },
  queued: { title: m`In Warteschlange`, hint: m`Der erste Zustellversuch läuft oder steht bevor.`, tone: 'off' },
  deferred: { title: m`Verzögert`, hint: m`Der letzte Versuch schlug fehl, dein Server versucht es erneut.`, tone: 'wait' },
  held: { title: m`Angehalten`, hint: m`Die Nachricht wartet, bis du sie freigibst.`, tone: 'wait' },
  bounced: { title: m`Bounce`, hint: m`Der Zielserver hat die Nachricht endgültig abgelehnt.`, tone: 'fail' },
  expired: { title: m`Aufgegeben`, hint: m`Alle Versuche schlugen fehl, die Nachricht ging zurück an den Absender.`, tone: 'fail' },
  rejected: { title: m`Abgewiesen`, hint: m`Dein Server hat die Nachricht nicht angenommen.`, tone: 'off' },
  postponed: { title: m`Zurückgestellt`, hint: m`Dein Server hat den Absender gebeten, es später erneut zu versuchen.`, tone: 'off' },
  deleted: { title: m`Gelöscht`, hint: m`Die Nachricht wurde aus der Warteschlange entfernt.`, tone: 'off' },
  lost: { title: m`Ausgang unbekannt`, hint: m`Die Protokollzeile mit dem Ergebnis fehlt.`, tone: 'off' },
}

export const ACTIONS: Record<ScanAction, { title: Text; hint: Text }> = {
  'no action': { title: m`Sauber`, hint: m`Ohne Beanstandung zugestellt` },
  greylist: { title: m`Greylisting`, hint: m`Absender soll es erneut versuchen` },
  'add header': { title: m`Als Spam markiert`, hint: m`Landet im Junk-Ordner` },
  'rewrite subject': { title: m`Betreff markiert`, hint: m`Betreff als Spam gekennzeichnet` },
  'soft reject': { title: m`Zurückgestellt`, hint: m`Vorübergehend abgewiesen` },
  reject: { title: m`Abgewiesen`, hint: m`Bewertung über der Grenze` },
}

export const ACTION_ORDER: ScanAction[] = ['no action', 'greylist', 'add header', 'rewrite subject', 'soft reject', 'reject']

export const FAILED: Status[] = ['bounced', 'expired']
export const OPEN: Status[] = ['queued', 'deferred', 'held', 'relayed']
