import { useState } from 'react'
import { SES_REGIONS } from '@shared/routes.ts'
import type { PublicSettings } from '@shared/settings.ts'
import { CopyButton, Field } from '../../ui/controls.tsx'
import { ChoiceRow, Form, ListRow, NumberRow, Panel, SecretRow, Snippet, Steps, SwitchRow, TextRow, useDraft } from './form.tsx'

const POLICY = JSON.stringify(
  {
    Version: '2012-10-17',
    Statement: [
      {
        Effect: 'Allow',
        Action: [
          'ses:GetAccount',
          'ses:GetSendStatistics',
          'ses:ListEmailIdentities',
          'ses:GetEmailIdentity',
          'ses:ListConfigurationSets',
          'ses:GetConfigurationSetEventDestinations',
          'ses:ListSuppressedDestinations',
          'ses:PutSuppressedDestination',
          'ses:DeleteSuppressedDestination',
          'cloudwatch:GetMetricData',
        ],
        Resource: '*',
      },
    ],
  },
  null,
  2,
)

const WRITE_POLICY = JSON.stringify(
  {
    Effect: 'Allow',
    Action: ['ses:CreateEmailIdentity', 'ses:PutEmailIdentityMailFromAttributes', 'ses:SendRawEmail'],
    Resource: '*',
  },
  null,
  2,
)

const QUEUE_POLICY = JSON.stringify(
  { Effect: 'Allow', Action: ['sqs:ReceiveMessage', 'sqs:DeleteMessage'], Resource: 'arn:aws:sqs:REGION:KONTO:WARTESCHLANGE' },
  null,
  2,
)

interface Props {
  settings: PublicSettings
}

export function MailcowPanel({ settings }: Props) {
  const draft = useDraft('mailcow', settings)
  return (
    <Panel
      title="Mailcow"
      text="Aus der Mailcow-API liest Relais das Postfix-Protokoll, die Warteschlange, Domains, Postfächer, die Quarantäne und den Zustand der Container."
      aside={
        <Steps
          items={[
            <>
              Öffne in Mailcow <b className="font-medium text-ink">System, Konfiguration, Zugang, Administratoren</b> und klappe den Bereich
              zur API auf.
            </>,
            <>
              Lege einen API-Key an. Mit <b className="font-medium text-ink">Lese-Schreib-Zugriff</b> kannst du aus Relais heraus
              Postfächer, Aliasse und Versandwege bearbeiten, Nachrichten freigeben und Sperren aufheben. Zum reinen Mitlesen reicht der
              schreibgeschützte.
            </>,
            <>Trage bei den erlaubten IP-Adressen die Adresse des Servers ein, auf dem Relais läuft.</>,
          ]}
        />
      }
    >
      <Form draft={draft} test="mailcow" idle={!draft.value('url')}>
        <TextRow draft={draft} name="url" label="Adresse" placeholder="https://mail.example.com" type="url" />
        <SecretRow draft={draft} name="apiKey" label="API-Key" />
        <NumberRow draft={draft} name="logInterval" label="Protokolle abrufen alle" unit="Sekunden" min={5} max={120} />
        <SwitchRow
          draft={draft}
          name="insecure"
          label="Selbst signiertes Zertifikat erlauben"
          hint="Nur einschalten, wenn die Verbindung über dein eigenes Netz läuft."
        />
      </Form>
    </Panel>
  )
}

export function RspamdPanel({ settings }: Props) {
  const draft = useDraft('rspamd', settings)
  return (
    <Panel
      title="Rspamd"
      text="Der Prüfverlauf kommt schon über die Mailcow-API. Mit dem Passwort von Rspamd kommen Symbole mit Beschreibung, Grenzwerte, Lernstand und Fehlermeldungen dazu."
      aside={
        <Steps
          items={[
            <>
              Das Passwort setzt du in Mailcow unter <b className="font-medium text-ink">System, Konfiguration, Zugang, Rspamd UI</b>.
            </>,
            <>Lass die Adresse leer, wenn du Mailcow benutzt. Relais fragt dann /rspamd/ auf deinem Mailserver ab.</>,
            <>Für ein eigenständiges Rspamd trägst du den Controller ein, meist Port 11334.</>,
          ]}
        />
      }
    >
      <Form draft={draft} test="rspamd">
        <SecretRow draft={draft} name="password" label="Passwort" />
        <TextRow
          draft={draft}
          name="url"
          label="Adresse"
          type="url"
          placeholder={settings.mailcow.url ? `${settings.mailcow.url}/rspamd` : 'https://mail.example.com/rspamd'}
          hint="Freiwillig"
        />
        <SwitchRow draft={draft} name="insecure" label="Selbst signiertes Zertifikat erlauben" />
      </Form>
    </Panel>
  )
}

export function SesPanel({ settings }: Props) {
  const draft = useDraft('ses', settings)
  const events = draft.value('events')
  const hook = `${settings.general.publicUrl || location.origin}${settings.ses.hookPath}`
  return (
    <Panel
      title="Amazon SES"
      text="Relais zeigt Kontingent, Ruf, Identitäten und Sperrliste. Mit den Rückmeldungen weißt du auch, was nach der Übergabe an SES passiert ist."
      aside={
        <div className="grid grid-cols-1 gap-8">
          <div className="grid grid-cols-1 gap-3">
            <h3 className="font-medium">Rechte für den Zugangsschlüssel</h3>
            <p className="text-sm text-soft">Lege in IAM einen eigenen Benutzer an und gib ihm nur diese Richtlinie.</p>
            <Snippet text={POLICY} />
          </div>
          <div className="grid grid-cols-1 gap-3">
            <h3 className="font-medium">Zusätzlich zum Anlegen und Senden</h3>
            <p className="text-sm text-soft">
              Diesen Abschnitt brauchst du nur, wenn du aus Relais heraus Domains in SES anlegst oder den Zugang als Versandweg für Mailcow
              benutzt.
            </p>
            <Snippet text={WRITE_POLICY} />
          </div>
          {events === 'webhook' && (
            <div className="grid grid-cols-1 gap-3">
              <h3 className="font-medium">Rückmeldungen über SNS</h3>
              <Steps
                items={[
                  <>Lege in SNS ein Standard-Thema an.</>,
                  <>
                    Abonniere es mit dem Protokoll HTTPS und dieser Adresse. Relais bestätigt das Abo von selbst.
                    <span className="mt-1 flex items-start gap-1 text-ink">
                      <span className="min-w-0 break-all">{hook}</span>
                      <CopyButton text={hook} className="-my-1" />
                    </span>
                  </>,
                  <>
                    Füge deinem Konfigurationssatz in SES ein Ereignisziel mit diesem Thema hinzu und wähle Senden, Zustellung, Bounce,
                    Beschwerde, Ablehnung und Verzögerung.
                  </>,
                  <>Stelle den Satz als Standard für deine Identität ein, damit er auch für Nachrichten aus Mailcow gilt.</>,
                ]}
              />
              <p className="text-sm text-faint">
                Relais muss dafür aus dem Internet über HTTPS erreichbar sein. Wenn nicht, nimm die SQS-Warteschlange.
              </p>
            </div>
          )}
          {events === 'queue' && (
            <div className="grid grid-cols-1 gap-3">
              <h3 className="font-medium">Rückmeldungen über SQS</h3>
              <Steps
                items={[
                  <>
                    Lege in SNS ein Standard-Thema und in SQS eine Standard-Warteschlange an und abonniere das Thema mit der Warteschlange.
                  </>,
                  <>Füge deinem Konfigurationssatz in SES ein Ereignisziel mit diesem Thema hinzu.</>,
                  <>Ergänze die Richtlinie oben um diesen Abschnitt.</>,
                ]}
              />
              <Snippet text={QUEUE_POLICY} />
            </div>
          )}
        </div>
      }
    >
      <Form draft={draft} test="ses" idle={!draft.value('enabled')}>
        <SwitchRow draft={draft} name="enabled" label="Amazon SES überwachen" />
        <ChoiceRow
          draft={draft}
          name="region"
          label="Region"
          options={SES_REGIONS.map(([value, city]) => ({ value: value as string, label: `${city}, ${value}` }))}
        />
        <TextRow draft={draft} name="accessKeyId" label="Zugangsschlüssel" placeholder="AKIA…" />
        <SecretRow draft={draft} name="secretAccessKey" label="Geheimer Schlüssel" />
        <ChoiceRow
          draft={draft}
          name="events"
          label="Rückmeldungen"
          options={[
            { value: 'none', label: 'Keine', hint: 'Nur Kontodaten, keine Ergebnisse je Nachricht' },
            { value: 'webhook', label: 'Über SNS direkt an Relais', hint: 'Relais ist aus dem Internet erreichbar' },
            { value: 'queue', label: 'Über eine SQS-Warteschlange', hint: 'Relais steht hinter einer Firewall' },
          ]}
        />
        {events === 'webhook' && (
          <ListRow
            draft={draft}
            name="topics"
            label="Erlaubte Themen"
            hint="Kommt nach dem Bestätigen des Abos von selbst dazu. Ein Thema je Zeile."
            placeholder="arn:aws:sns:eu-central-1:123456789012:relais"
          />
        )}
        {events === 'queue' && (
          <TextRow
            draft={draft}
            name="queueUrl"
            label="Adresse der Warteschlange"
            placeholder="https://sqs.eu-central-1.amazonaws.com/123456789012/relais"
          />
        )}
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
    <Field label="Weitere DKIM-Selektoren" hint="Den Selektor aus Mailcow und die von SES kennt Relais schon. Format: example.com: s1, s2">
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
      title="DNS und Blocklisten"
      text="Relais prüft regelmäßig die DNS-Einträge deiner Domains, den Reverse DNS, offene Ports, Zertifikate und Blocklisten."
    >
      <Form draft={draft}>
        <TextRow
          draft={draft}
          name="hostname"
          label="Hostname des Mailservers"
          placeholder="mail.example.com"
          hint="Leer lassen, um den Namen aus der Mailcow-Adresse zu nehmen."
        />
        <ListRow
          draft={draft}
          name="addresses"
          label="Versand-IPs"
          placeholder="203.0.113.25"
          hint="Leer lassen, um die Adressen des Hostnamens zu nehmen. Eine je Zeile."
        />
        <ListRow
          draft={draft}
          name="domains"
          label="Weitere Domains"
          placeholder="example.com"
          hint="Domains aus Mailcow sind schon dabei."
        />
        <Selectors draft={draft} />
        <SecretRow
          draft={draft}
          name="spamhausKey"
          label="Spamhaus-DQS-Schlüssel"
          hint="Kostenlos bei Spamhaus. Ohne ihn antwortet Spamhaus nur, wenn dein DNS-Server selbst auflöst."
        />
        <ListRow
          draft={draft}
          name="resolvers"
          label="DNS-Server"
          placeholder="172.22.1.254"
          hint="Leer lassen, um den des Systems zu nehmen. Für Blocklisten ist ein eigener wie der Unbound aus Mailcow am besten."
        />
        <SwitchRow draft={draft} name="blocklists" label="Blocklisten prüfen" />
        <SwitchRow
          draft={draft}
          name="probes"
          label="Ports und Zertifikate prüfen"
          hint="Baut alle 2 Minuten kurz eine Verbindung zu SMTP, IMAP, POP3, Sieve und Webmail auf."
        />
      </Form>
    </Panel>
  )
}

export function ReportsPanel({ settings }: Props) {
  const draft = useDraft('reports', settings)
  return (
    <Panel
      title="DMARC-Postfach"
      text="Relais holt DMARC- und TLS-Berichte sowie Beschwerden und Fehlermeldungen aus einem Postfach. Gelesene Nachrichten bleiben dort liegen, außer du gibst einen Ordner zum Ablegen an."
      aside={
        <Steps
          items={[
            <>Lege in Mailcow ein Postfach nur für Berichte an, zum Beispiel dmarc@example.com.</>,
            <>
              Trage diese Adresse im DMARC-Eintrag bei rua und im TLS-RPT-Eintrag ein. Die fertigen Einträge zeigt dir die Seite „Domains“.
            </>,
            <>Die ersten Berichte kommen nach ein bis zwei Tagen.</>,
          ]}
        />
      }
    >
      <Form draft={draft} test="reports" idle={!draft.value('enabled')}>
        <SwitchRow draft={draft} name="enabled" label="Postfach abrufen" />
        <div className="grid grid-cols-[minmax(0,1fr)_96px] gap-3">
          <TextRow draft={draft} name="host" label="IMAP-Server" placeholder="mail.example.com" />
          <NumberRow draft={draft} name="port" label="Port" min={1} max={65535} />
        </div>
        <SwitchRow
          draft={draft}
          name="secure"
          label="Verbindung sofort verschlüsseln"
          hint="Üblich bei Port 993. Ohne diese Einstellung nutzt Relais STARTTLS."
        />
        <TextRow draft={draft} name="user" label="Benutzer" placeholder="dmarc@example.com" />
        <SecretRow draft={draft} name="password" label="Passwort" />
        <TextRow draft={draft} name="folder" label="Ordner" placeholder="INBOX" />
        <TextRow draft={draft} name="archive" label="Danach ablegen in" placeholder="Archive" hint="Freiwillig" />
        <SwitchRow draft={draft} name="insecure" label="Selbst signiertes Zertifikat erlauben" />
      </Form>
    </Panel>
  )
}

export function RoundtripPanel({ settings }: Props) {
  const draft = useDraft('roundtrip', settings)
  return (
    <Panel
      title="Testnachricht"
      text="Relais verschickt regelmäßig eine Nachricht, wartet am Ziel darauf und misst die Laufzeit. So merkst du einen Ausfall, bevor sich jemand meldet."
      aside={
        <Steps
          items={[
            <>Nimm zum Senden ein Postfach auf deinem Mailcow.</>,
            <>
              Am aussagekräftigsten ist ein Ziel bei einem anderen Anbieter. Dann prüft die Testnachricht auch SPF, DKIM und DMARC aus
              fremder Sicht.
            </>,
            <>Relais löscht seine Testnachrichten am Ziel wieder.</>,
          ]}
        />
      }
    >
      <Form draft={draft} test="roundtrip" idle={!draft.value('enabled')}>
        <SwitchRow draft={draft} name="enabled" label="Testnachrichten verschicken" />
        <NumberRow draft={draft} name="minutes" label="Alle" unit="Minuten" min={5} max={1440} />
        <h3 className="mt-3 font-medium">Senden</h3>
        <div className="grid grid-cols-[minmax(0,1fr)_96px] gap-3">
          <TextRow draft={draft} name="smtpHost" label="SMTP-Server" placeholder="mail.example.com" />
          <NumberRow draft={draft} name="smtpPort" label="Port" min={1} max={65535} />
        </div>
        <SwitchRow
          draft={draft}
          name="smtpSecure"
          label="Verbindung sofort verschlüsseln"
          hint="Üblich bei Port 465. Ohne diese Einstellung nutzt Relais STARTTLS."
        />
        <TextRow draft={draft} name="smtpUser" label="Benutzer" placeholder="test@example.com" />
        <SecretRow draft={draft} name="smtpPassword" label="Passwort" />
        <TextRow draft={draft} name="from" label="Absender" placeholder="test@example.com" hint="Leer lassen, um den Benutzer zu nehmen." />
        <h3 className="mt-3 font-medium">Empfangen</h3>
        <TextRow draft={draft} name="to" label="Zieladresse" placeholder="lea@example.net" />
        <div className="grid grid-cols-[minmax(0,1fr)_96px] gap-3">
          <TextRow draft={draft} name="imapHost" label="IMAP-Server" placeholder="imap.example.net" />
          <NumberRow draft={draft} name="imapPort" label="Port" min={1} max={65535} />
        </div>
        <SwitchRow draft={draft} name="imapSecure" label="Verbindung sofort verschlüsseln" />
        <TextRow draft={draft} name="imapUser" label="Benutzer" placeholder="lea@example.net" />
        <SecretRow draft={draft} name="imapPassword" label="Passwort" />
        <SwitchRow draft={draft} name="insecure" label="Selbst signiertes Zertifikat erlauben" />
      </Form>
    </Panel>
  )
}
