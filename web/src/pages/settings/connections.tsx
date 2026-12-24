import { useState, type ReactNode } from 'react'
import type { PublicSettings } from '@shared/settings.ts'
import type { MailServerKind } from '@shared/types.ts'
import { rich, t } from '../../lib/i18n.ts'
import { Field, Segments } from '../../ui/controls.tsx'
import { Form, ListRow, NumberRow, Panel, SecretRow, Steps, SwitchRow, TextRow, useDraft } from './form.tsx'

interface Props {
  settings: PublicSettings
}

const STRONG = [<b className="font-medium text-ink" />]

const SERVERS: Record<MailServerKind, { title: string; text: string; steps: ReactNode[] }> = {
  mailcow: {
    title: 'Mailcow',
    text: t`Aus der Mailcow-API liest Relais das Postfix-Protokoll, die Warteschlange, Domains, Postfächer, die Quarantäne und den Zustand der Container.`,
    steps: [
      rich(t`Öffne in Mailcow <0>System, Konfiguration, Zugang, Administratoren</0> und klappe den Bereich zur API auf.`, STRONG),
      rich(
        t`Lege einen API-Key an. Mit <0>Lese-Schreib-Zugriff</0> kannst du aus Relais heraus Postfächer, Aliasse und Versandwege bearbeiten, Nachrichten freigeben und Sperren aufheben. Zum reinen Mitlesen reicht der schreibgeschützte.`,
        STRONG,
      ),
      <>{t`Trage bei den erlaubten IP-Adressen die Adresse des Servers ein, auf dem Relais läuft.`}</>,
    ],
  },
  stalwart: {
    title: 'Stalwart',
    text: t`Stalwart schickt Relais jedes Ereignis in dem Moment, in dem es passiert. Warteschlange, Domains, Postfächer und Sperren liest Relais über JMAP.`,
    steps: [
      <>{t`Du brauchst Stalwart ab Version 0.16.`}</>,
      rich(
        t`Melde dich dort als Administrator an, öffne <0>Account, Credentials, API Keys</0> und lege einen Schlüssel an. Alternativ gehen auch Benutzer und Passwort.`,
        STRONG,
      ),
      <>{t`Den Webhook für die Ereignisse richtet Relais selbst ein. Dafür muss Stalwart Relais erreichen, zum Beispiel unter der öffentlichen Adresse oder im selben Docker-Netz unter http://relais:8095.`}</>,
    ],
  },
}

export function ServerPanel({ settings }: Props) {
  const general = useDraft('general', settings)
  const mailcow = useDraft('mailcow', settings)
  const stalwart = useDraft('stalwart', settings)
  const kind = general.value('server')
  const info = SERVERS[kind]
  const chosen = kind === 'mailcow' ? mailcow : stalwart
  const draft = {
    dirty: general.dirty || chosen.dirty,
    busy: general.busy || chosen.busy,
    error: general.error ?? chosen.error,
    save: async () => {
      if (chosen.dirty) await chosen.save()
      if (general.dirty) await general.save()
    },
  }
  return (
    <Panel title={t`Mailserver`} text={info.text} aside={<Steps items={info.steps} />}>
      <Form key={kind} draft={draft} test="server" idle={!(kind === 'mailcow' ? mailcow.value('url') : stalwart.value('url'))}>
        <Field label={t`System`}>
          {() => (
            <span>
              <Segments
                label={t`System`}
                value={kind}
                options={(Object.keys(SERVERS) as MailServerKind[]).map((value) => ({ value, label: SERVERS[value].title }))}
                onChange={(value) => general.set('server', value)}
              />
            </span>
          )}
        </Field>
        {kind === 'mailcow' ? (
          <>
            <TextRow draft={mailcow} name="url" label={t`Adresse`} placeholder="https://mail.example.com" type="url" />
            <SecretRow draft={mailcow} name="apiKey" label={t`API-Key`} />
            <NumberRow draft={mailcow} name="logInterval" label={t`Protokolle abrufen alle`} unit={t`Sekunden`} min={5} max={120} />
            <SwitchRow
              draft={mailcow}
              name="insecure"
              label={t`Selbst signiertes Zertifikat erlauben`}
              hint={t`Nur einschalten, wenn die Verbindung über dein eigenes Netz läuft.`}
            />
          </>
        ) : (
          <>
            <TextRow draft={stalwart} name="url" label={t`Adresse`} placeholder="https://mail.example.com" type="url" />
            <TextRow draft={stalwart} name="user" label={t`Benutzer`} placeholder="admin" hint={t`Bei einem API-Schlüssel leer lassen.`} />
            <SecretRow draft={stalwart} name="password" label={stalwart.value('user') ? t`Passwort` : t`API-Schlüssel`} />
            <TextRow
              draft={stalwart}
              name="callback"
              label={t`Adresse von Relais für Stalwart, freiwillig`}
              placeholder={settings.general.publicUrl || 'http://relais:8095'}
              hint={t`Hierhin schickt Stalwart seine Ereignisse. Leer lassen, um die öffentliche Adresse von Relais zu nehmen.`}
              type="url"
            />
            <SwitchRow
              draft={stalwart}
              name="insecure"
              label={t`Selbst signiertes Zertifikat erlauben`}
              hint={t`Nur einschalten, wenn die Verbindung über dein eigenes Netz läuft.`}
            />
          </>
        )}
      </Form>
    </Panel>
  )
}

export function RspamdPanel({ settings }: Props) {
  const draft = useDraft('rspamd', settings)
  const mailcow = settings.general.server === 'mailcow'
  return (
    <Panel
      title="Rspamd"
      text={
        mailcow
          ? t`Der Prüfverlauf kommt schon über die Mailcow-API. Mit dem Passwort von Rspamd kommen Symbole mit Beschreibung, Grenzwerte, Lernstand und Fehlermeldungen dazu.`
          : t`Stalwart bringt einen eigenen Spamfilter mit. Hast du trotzdem Rspamd davor, zeigt Relais dessen Prüfungen, Symbole und Grenzwerte.`
      }
      aside={
        <Steps
          items={
            mailcow
              ? [
                  rich(t`Das Passwort setzt du in Mailcow unter <0>System, Konfiguration, Zugang, Rspamd UI</0>.`, STRONG),
                  <>{t`Lass die Adresse leer. Relais fragt dann /rspamd/ auf deinem Mailserver ab.`}</>,
                  <>{t`Für ein eigenständiges Rspamd trägst du den Controller ein, meist Port 11334.`}</>,
                ]
              : [
                  <>{t`Trage die Adresse des Controllers ein, meist Port 11334.`}</>,
                  <>{t`Das Passwort steht in der Datei worker-controller.inc von Rspamd.`}</>,
                ]
          }
        />
      }
    >
      <Form draft={draft} test="rspamd">
        <SecretRow draft={draft} name="password" label={t`Passwort`} />
        <TextRow
          draft={draft}
          name="url"
          label={t`Adresse`}
          type="url"
          placeholder={mailcow ? `${settings.mailcow.url || 'https://mail.example.com'}/rspamd` : 'http://rspamd:11334'}
          hint={mailcow ? t`Freiwillig` : undefined}
        />
        <SwitchRow draft={draft} name="insecure" label={t`Selbst signiertes Zertifikat erlauben`} />
      </Form>
    </Panel>
  )
}

function Selectors({ draft }: { draft: ReturnType<typeof useDraft<'checks'>> }) {
  const [text, setText] = useState(() =>
    Object.entries(draft.value('selectors'))
      .map(([domain, names]) => `${domain}: ${names.join(', ')}`)
      .join('\n'),
  )
  return (
    <Field
      label={t`Weitere DKIM-Selektoren`}
      hint={t`Die Selektoren deines Mailservers und deiner Versanddienste kennt Relais schon. Format: example.com: s1, s2`}
    >
      {(id) => (
        <textarea
          id={id}
          rows={2}
          spellCheck={false}
          value={text}
          onChange={(event) => {
            setText(event.target.value)
            draft.set(
              'selectors',
              Object.fromEntries(
                event.target.value
                  .split('\n')
                  .map((line) => line.split(':'))
                  .filter((parts) => parts.length === 2 && parts[0]!.trim() && parts[1]!.trim())
                  .map(([domain, names]) => [
                    domain!.trim().toLowerCase(),
                    names!
                      .split(',')
                      .map((name) => name.trim())
                      .filter(Boolean),
                  ]),
              ),
            )
          }}
          className="w-full resize-y rounded-md border border-edge bg-transparent px-3 py-2 text-sm placeholder:text-faint hover:border-faint focus-visible:outline-offset-0"
        />
      )}
    </Field>
  )
}

export function ChecksPanel({ settings }: Props) {
  const draft = useDraft('checks', settings)
  return (
    <Panel
      title={t`DNS und Blocklisten`}
      text={t`Relais prüft regelmäßig die DNS-Einträge deiner Domains, den Reverse DNS, offene Ports, Zertifikate und Blocklisten.`}
    >
      <Form draft={draft}>
        <TextRow
          draft={draft}
          name="hostname"
          label={t`Hostname des Mailservers`}
          placeholder="mail.example.com"
          hint={t`Leer lassen, um den Namen aus der Adresse des Mailservers zu nehmen.`}
        />
        <ListRow
          draft={draft}
          name="addresses"
          label={t`Versand-IPs`}
          placeholder="203.0.113.25"
          hint={t`Leer lassen, um die Adressen des Hostnamens zu nehmen. Eine je Zeile.`}
        />
        <ListRow
          draft={draft}
          name="domains"
          label={t`Weitere Domains`}
          placeholder="example.com"
          hint={t`Die Domains deines Mailservers sind schon dabei.`}
        />
        <Selectors draft={draft} />
        <SecretRow
          draft={draft}
          name="spamhausKey"
          label={t`Spamhaus-DQS-Schlüssel`}
          hint={t`Kostenlos bei Spamhaus. Ohne ihn antwortet Spamhaus nur, wenn dein DNS-Server selbst auflöst.`}
        />
        <ListRow
          draft={draft}
          name="resolvers"
          label={t`DNS-Server`}
          placeholder="172.22.1.254"
          hint={t`Leer lassen, um den des Systems zu nehmen. Für Blocklisten ist ein eigener wie der Unbound aus Mailcow am besten.`}
        />
        <SwitchRow draft={draft} name="blocklists" label={t`Blocklisten prüfen`} />
        <SwitchRow
          draft={draft}
          name="probes"
          label={t`Ports und Zertifikate prüfen`}
          hint={t`Baut alle 2 Minuten kurz eine Verbindung zu SMTP, IMAP, POP3, Sieve und Webmail auf. Was dein Server nicht anbietet, löst keinen Alarm aus.`}
        />
      </Form>
    </Panel>
  )
}

export function ReportsPanel({ settings }: Props) {
  const draft = useDraft('reports', settings)
  return (
    <Panel
      title={t`DMARC-Postfach`}
      text={t`Relais holt DMARC- und TLS-Berichte sowie Beschwerden und Fehlermeldungen aus einem Postfach. Gelesene Nachrichten bleiben dort liegen, außer du gibst einen Ordner zum Ablegen an.`}
      aside={
        <Steps
          items={[
            <>{t`Lege in Mailcow ein Postfach nur für Berichte an, zum Beispiel dmarc@example.com.`}</>,
            <>{t`Trage diese Adresse im DMARC-Eintrag bei rua und im TLS-RPT-Eintrag ein. Die fertigen Einträge zeigt dir die Seite „Domains“.`}</>,
            <>{t`Die ersten Berichte kommen nach ein bis zwei Tagen.`}</>,
          ]}
        />
      }
    >
      <Form draft={draft} test="reports" idle={!draft.value('enabled')}>
        <SwitchRow draft={draft} name="enabled" label={t`Postfach abrufen`} />
        <div className="grid grid-cols-[minmax(0,1fr)_96px] gap-3">
          <TextRow draft={draft} name="host" label={t`IMAP-Server`} placeholder="mail.example.com" />
          <NumberRow draft={draft} name="port" label={t`Port`} min={1} max={65535} />
        </div>
        <SwitchRow
          draft={draft}
          name="secure"
          label={t`Verbindung sofort verschlüsseln`}
          hint={t`Üblich bei Port 993. Ohne diese Einstellung nutzt Relais STARTTLS.`}
        />
        <TextRow draft={draft} name="user" label={t`Benutzer`} placeholder="dmarc@example.com" />
        <SecretRow draft={draft} name="password" label={t`Passwort`} />
        <TextRow draft={draft} name="folder" label={t`Ordner`} placeholder="INBOX" />
        <TextRow draft={draft} name="archive" label={t`Danach ablegen in`} placeholder="Archive" hint={t`Freiwillig`} />
        <SwitchRow draft={draft} name="insecure" label={t`Selbst signiertes Zertifikat erlauben`} />
      </Form>
    </Panel>
  )
}

export function RoundtripPanel({ settings }: Props) {
  const draft = useDraft('roundtrip', settings)
  return (
    <Panel
      title={t`Testnachricht`}
      text={t`Relais verschickt regelmäßig eine Nachricht, wartet am Ziel darauf und misst die Laufzeit. So merkst du einen Ausfall, bevor sich jemand meldet.`}
      aside={
        <Steps
          items={[
            <>{t`Nimm zum Senden ein Postfach auf deinem Mailserver.`}</>,
            <>{t`Am aussagekräftigsten ist ein Ziel bei einem anderen Anbieter. Dann prüft die Testnachricht auch SPF, DKIM und DMARC aus fremder Sicht.`}</>,
            <>{t`Relais löscht seine Testnachrichten am Ziel wieder.`}</>,
          ]}
        />
      }
    >
      <Form draft={draft} test="roundtrip" idle={!draft.value('enabled')}>
        <SwitchRow draft={draft} name="enabled" label={t`Testnachrichten verschicken`} />
        <NumberRow draft={draft} name="minutes" label={t`Abstand`} unit={t`Minuten`} min={5} max={1440} />
        <h3 className="mt-3 font-medium">{t`Senden`}</h3>
        <div className="grid grid-cols-[minmax(0,1fr)_96px] gap-3">
          <TextRow draft={draft} name="smtpHost" label={t`SMTP-Server`} placeholder="mail.example.com" />
          <NumberRow draft={draft} name="smtpPort" label={t`Port`} min={1} max={65535} />
        </div>
        <SwitchRow
          draft={draft}
          name="smtpSecure"
          label={t`Verbindung sofort verschlüsseln`}
          hint={t`Üblich bei Port 465. Ohne diese Einstellung nutzt Relais STARTTLS.`}
        />
        <TextRow draft={draft} name="smtpUser" label={t`Benutzer`} placeholder="test@example.com" />
        <SecretRow draft={draft} name="smtpPassword" label={t`Passwort`} />
        <TextRow
          draft={draft}
          name="from"
          label={t`Absender`}
          placeholder="test@example.com"
          hint={t`Leer lassen, um den Benutzer zu nehmen.`}
        />
        <h3 className="mt-3 font-medium">{t`Empfangen`}</h3>
        <TextRow draft={draft} name="to" label={t`Zieladresse`} placeholder="lea@example.net" />
        <div className="grid grid-cols-[minmax(0,1fr)_96px] gap-3">
          <TextRow draft={draft} name="imapHost" label={t`IMAP-Server`} placeholder="imap.example.net" />
          <NumberRow draft={draft} name="imapPort" label={t`Port`} min={1} max={65535} />
        </div>
        <SwitchRow draft={draft} name="imapSecure" label={t`Verbindung sofort verschlüsseln`} />
        <TextRow draft={draft} name="imapUser" label={t`Benutzer`} placeholder="lea@example.net" />
        <SecretRow draft={draft} name="imapPassword" label={t`Passwort`} />
        <SwitchRow draft={draft} name="insecure" label={t`Selbst signiertes Zertifikat erlauben`} />
      </Form>
    </Panel>
  )
}
