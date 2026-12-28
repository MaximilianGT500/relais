# DNS, mailboxes and sending routes

- [Checking DNS records](#checking-dns-records)
- [Changing DNS records](#changing-dns-records)
- [Mailboxes and aliases](#mailboxes-and-aliases)
- [Sending routes](#sending-routes)
- [Looking up recipients](#looking-up-recipients)
- [Differences between Mailcow and Stalwart](#differences-between-mailcow-and-stalwart)
- [Who may do what](#who-may-do-what)

## Checking DNS records

Every 30 minutes Relais asks the responsible name servers directly and not the cache of a resolver. If it cannot reach them, it uses your resolver. Then it compares the answers with what your server needs. If a domain, a key or a sending service is added, it checks right away.

| What is checked               | What Relais compares it with                                                                        |
| ----------------------------- | --------------------------------------------------------------------------------------------------- |
| MX                            | The host name of your mail server                                                                   |
| SPF                           | Your sending IPs, your [sending routes](#sending-routes) and the connected sending services         |
| DKIM                          | The keys from Mailcow or Stalwart and those of your [sending services](connect.md#sending-services) |
| DMARC                         | Whether there is an effective policy and an address for reports                                     |
| MTA-STS and autoconfiguration | The host name of your mail server                                                                   |
| DANE                          | The certificate of your mail server                                                                 |
| TLS reports and BIMI          | Whether a record exists                                                                             |
| Return path                   | What the sending service asks for, with Amazon SES it is called MAIL FROM                           |
| Address, CAA and reverse DNS  | Your sending IPs and the certificate authority                                                      |

If something is missing or someone changes a record, you get an alert.

## Changing DNS records

If your [provider is connected](connect.md#dns-providers), you correct wrong records directly in Relais. Under **Zone** you can edit every other record too.

- Before every change you see the old and the new state.
- If the zone changed in the meantime, Relais writes nothing and shows you the new comparison.
- If the provider aborts halfway, Relais restores the old state.
- Every change is listed under **History** and can be undone there.

With Cloudflare, the proxy has to be off for the name of the mail server and for Autoconfig. Relais creates such records without the proxy and warns you if it is on.

### Replacing a DKIM key

After replacing the key, Mailcow signs with the new one right away. So enter the DNS record immediately afterwards, Relais takes you there. The new key gets its own selector. Delete the old record after a few days, so that messages still on their way can be checked.

Stalwart rotates its keys itself at fixed intervals. Relais shows you which records belong to them and whether they are in DNS.

## Mailboxes and aliases

If Relais may [write to your mail server](connect.md#mail-server), you create, edit and delete mailboxes and aliases: name, storage, password and sending route, with Mailcow also allowed protocols and limits.

## Sending routes

A sending route decides which server sends the messages of a domain or a mailbox. Mailcow calls this “Sender-dependent transport maps”, Stalwart “MTA Routes”.

- **Templates** exist for Amazon SES, Mailgun, Mailjet, Brevo, SendGrid, Postmark, SMTP2GO, MailerSend, Resend, Scaleway TEM and SparkPost. Any other server with STARTTLS works too.
- **You can assign** a whole domain or individual mailboxes. The mailbox takes precedence.
- **Without separate SMTP credentials** you get by with connected services whose key also works for sending: Amazon SES, Mailjet, Postmark, Resend, Scaleway TEM, SendGrid and SparkPost. Relais then offers the stored credentials itself.
- **Before the switch** Relais warns you if the service does not know the domain yet or has not verified it, and creates it there if you want and the service allows it.
- **Testing** sends a sample through the route and tells you the reason if the server refuses. This only works with Mailcow.

Mailcow always connects to a sending route over STARTTLS. Port 465 therefore does not work, use 587.

### Fallback route

If a service accepts nothing any more or takes forever, Relais can move the domains and mailboxes of that sending route to another one, for example from Scaleway TEM to Brevo or to your own server. This is off until you set it up under **Sending routes**, and it works with Mailcow and Stalwart.

**By hand** it is enough to choose the fallback route. **Fall back now** switches, **Switch back** undoes it.

**By itself** Relais switches if you link a [test message](connect.md#test-messages) to the sending route:

1. Create a separate mailbox on your mail server that nobody else writes from, and a test message with this sender. The target must be at another provider.
2. Select it for the fallback route. Relais firmly assigns the mailbox to the watched sending route and never moves it. Only that way it notices when the route works again.
3. Decide after how many failures in a row Relais switches, and whether it goes back by itself. The defaults are three failures, back after three test messages on time and after one hour at the earliest.

What Relais pays attention to:

- **If the fallback route does not know a domain** or has not verified it, the domain stays where it is and Relais reports it. Once you have fixed that, it moves along at the next failure. Relais can only check this for [connected sending services](connect.md#sending-services).
- **If the target is at fault**, Relais switches nothing. An error while fetching never counts as an outage. A cross-check makes it safer, meaning a second test message to the same target over a different route: if that one does not arrive either, everything stays as it is.
- **If the fallback route is having problems itself** or is turned off, everything stays in place as well, and you get a critical alert.
- **Every switch** raises an alert and appears in the change history. Assignments you change yourself in the meantime are left alone when switching back.
- **Messages in your queue** are retried by the mail server right after switching. Relais does not bring back what the service has already accepted.

SPF has to allow both routes before you need them. Relais checks this under **Domains** as soon as the fallback route is set up.

## Looking up recipients

On the page **Recipients** you search for an address and see what arrived there, what failed and which suppression list it is on. Without a search, the list shows all addresses with errors, also as CSV for cleaning up your mailing list. If someone is wrongly on a suppression list, you take them off there with one click.

## Differences between Mailcow and Stalwart

Delivery, bounces, recipients, queue, DNS, mailboxes, sending routes, bans and alerts exist for both. This is different:

| Area                | Mailcow                                          | Stalwart                                                  |
| ------------------- | ------------------------------------------------ | --------------------------------------------------------- |
| New events          | Relais reads the log every few seconds           | Stalwart reports every event right away through a webhook |
| Subject             | Comes from Rspamd                                | Missing, Stalwart does not pass it on                     |
| Spam filter         | Rspamd with rules, learning state and quarantine | Result of its own filter, without quarantine              |
| Queue               | Deliver again, hold, delete                      | Deliver again and delete                                  |
| DKIM                | Replace the key in Relais                        | Stalwart rotates the keys itself                          |
| MTA-STS             | Relais sets it up in Mailcow                     | You set it up in Stalwart, Relais checks it               |
| Containers and load | CPU, memory and state of the containers          | Missing, Relais checks ports and certificates anyway      |
| Reports             | From a [DMARC mailbox](connect.md#dmarc-mailbox) | Directly from Stalwart                                    |

## Who may do what

Only accounts with the role Admin can change anything. Who changed what is listed under **Settings › Change history**.
