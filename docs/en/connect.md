# Connect

You set up all connections in the browser. For each one Relais checks the credentials before saving them and tells you the reason if something is missing.

- [Mail server](#mail-server): [Mailcow](#mailcow) or [Stalwart](#stalwart)
- [Rspamd](#rspamd)
- [Sending services](#sending-services): [Amazon SES](#amazon-ses) and ten others
- [DNS providers](#dns-providers)
- [DMARC mailbox](#dmarc-mailbox)
- [Test messages](#test-messages)
- [Alerts on your phone](#alerts-on-your-phone)

Only the mail server is required. You add everything else whenever you like.

## Mail server

Under **Settings › Mail server** you choose what runs on your side. If you switch later, all existing messages stay.

### Mailcow

1. In Mailcow, open **System › Configuration › Access › Administrators** and expand the section about the API.
2. Create an API key:

   | Kind of key       | What Relais can do with it                                                                                                                                                    |
   | ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
   | Read-only         | Show everything: messages, bounces, queue, quarantine, mailboxes, services                                                                                                    |
   | Read-write access | Also edit mailboxes, aliases and [sending routes](dns-and-sending.md#sending-routes), set up DKIM and MTA-STS, control the queue, release messages from quarantine, lift bans |

3. Among the allowed IP addresses, enter the server Relais runs on. If the address is wrong, the connection test names the right one.
4. In Relais, enter the address of your Mailcow interface and the key.

On the first run Relais reads the log Mailcow still keeps. The default is 9,999 lines per service, adjustable with `LOG_LINES` in `mailcow.conf`.

If Mailcow rejects the key, Relais waits 15 minutes before it tries again. That way Fail2ban does not lock you out. **Test connection** tries it right away.

### Stalwart

You need Stalwart version 0.16 or newer.

1. Sign in to Stalwart as an administrator, open **Account › Credentials › API Keys** and create a key. Instead of the key, user name and password of an administrator work too.
2. In Relais, enter the address of Stalwart and the key. With a key, the field for the user stays empty.
3. Check whether Stalwart can reach Relais. It sends its events to the public address of Relais. If both run in the same Docker network, enter `http://relais:8095` under **Address of Relais for Stalwart**.

Relais creates the webhook for the events in Stalwart itself and keeps it up to date. Every event is signed with its own key. Relais does not know messages from before the connection, because Stalwart does not hand them out.

If both run in Docker, but in different networks, add Relais to the network of Stalwart with a `compose.override.yaml`:

```yaml
services:
  relais:
    networks: [default, stalwart]

networks:
  stalwart:
    external: true
    name: stalwart_default
```

What is different with Stalwart than with Mailcow is described under [DNS, mailboxes and sending routes](dns-and-sending.md#differences-between-mailcow-and-stalwart).

## Rspamd

With Mailcow, the scan history already comes through the API. With the password of the Rspamd interface you also get rules with descriptions, the learning state and error messages. You set it in Mailcow under **System › Configuration › Access › Rspamd UI**.

Stalwart has its own spam filter. If you still have Rspamd in front of it, enter its address and password under **Settings › Rspamd**.

## Sending services

If some of your e-mails go out through a service like Brevo, your mail server only says “handed over”. What happens afterwards, only the service knows. Relais fetches these results and joins both sides into one message. You also see quota, reputation, verified domains and the suppression list.

Under **Sending services › Connect service** you choose the service and enter the key. Several accounts at the same service are possible.

| Service                   | What you enter                                   | How results arrive        | Suppression list | Domains      |
| ------------------------- | ------------------------------------------------ | ------------------------- | ---------------- | ------------ |
| [Amazon SES](#amazon-ses) | Region, access key                               | Through Amazon SNS or SQS | View and change  | View, create |
| Brevo                     | API key, not the SMTP key                        | Polling, webhook optional | View and remove  | View, create |
| MailerSend                | API token with full access                       | Polling                   | View and change  | View         |
| Mailgun                   | Location, API key                                | Polling, webhook optional | View and change  | View, create |
| Mailjet                   | API key and secret key                           | Webhook                   | Not available    | View         |
| Postmark                  | Server token, for domains also the account token | Polling, webhook optional | View and change  | View         |
| Resend                    | API key with “Full access”                       | Polling, webhook optional | View and change  | View, create |
| Scaleway TEM              | Project ID, secret key                           | Polling                   | View and change  | View, create |
| SendGrid                  | Location, API key with full access               | Webhook                   | View and remove  | View         |
| SMTP2GO                   | Location, API key                                | Polling                   | View and change  | View, create |
| SparkPost                 | Location, API key                                | Polling                   | View and change  | View, create |

**Polling** means Relais asks for itself every minute. That also works if Relais cannot be reached from the internet. **Webhook** means the service tells Relais right away. For that Relais needs a public address with HTTPS. You set up the webhook with one click on the page of the service. Relais only accepts reports at a secret address and checks the signature if the service sends one along.

If your service is missing, you still see everything up to the handover. How to add one is described in [CONTRIBUTING.md](../../CONTRIBUTING.md#einen-versanddienst-ergänzen), in German.

### Amazon SES

In AWS IAM, create a separate user for Relais and give it only these permissions:

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Effect": "Allow",
      "Action": [
        "ses:GetAccount",
        "ses:GetSendStatistics",
        "ses:ListEmailIdentities",
        "ses:GetEmailIdentity",
        "ses:ListConfigurationSets",
        "ses:GetConfigurationSetEventDestinations",
        "ses:ListSuppressedDestinations",
        "ses:PutSuppressedDestination",
        "ses:DeleteSuppressedDestination",
        "cloudwatch:GetMetricData"
      ],
      "Resource": "*"
    }
  ]
}
```

With these you see quota, reputation, domains and the suppression list. If you want more, add:

| For what                                                                   | Extra permissions                                                   |
| -------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| Creating domains in SES from within Relais                                 | `ses:CreateEmailIdentity`, `ses:PutEmailIdentityMailFromAttributes` |
| Using the same key as a [sending route](dns-and-sending.md#sending-routes) | `ses:SendRawEmail`                                                  |
| Feedback through an SQS queue                                              | `sqs:ReceiveMessage`, `sqs:DeleteMessage` for this queue            |

Whether a message really arrived after it was handed over to SES, Relais only learns through events. There are two ways:

- **Amazon SNS directly to Relais** if Relais can be reached over HTTPS from the internet. Relais shows you the address on the page of the service and confirms the subscription itself. It checks every message against Amazon’s signature.
- **An SQS queue** if Relais is behind a firewall.

### Through the mail server or directly

To Relais, a sending service is a data source of its own. Once it is connected, you see everything it sends:

- **Mailcow through Scaleway TEM:** Your mail server hands the message over to the service. Relais merges both reports into one, from the sender to the reply of the destination server.
- **Scaleway TEM, directly:** Your application sends the message to the service itself, through the API or SMTP. Your mail server knows nothing about it, Relais only knows it from the service.

Both appear separately in the chart on the overview, and under **Messages** you pick them in the sending route filter.

If your applications at Scaleway send through a different project than your mail server, set **Fetch messages from** to all projects when connecting. The API key then needs the right `TransactionalEmailFullAccess` in each of them.

## DNS providers

Connect the provider that holds your zones under **Settings › DNS providers** or directly on the page **Domains**. Which permissions the token needs is described there step by step.

| Provider        | What you enter                                    | Note                                                                                                      |
| --------------- | ------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| Amazon Route 53 | Access key and secret key                         | Can be the same user as for SES                                                                           |
| Cloudflare      | API token                                         | Not the global key                                                                                        |
| deSEC           | Token                                             |                                                                                                           |
| DigitalOcean    | API token                                         |                                                                                                           |
| Gandi           | Personal access token                             |                                                                                                           |
| Hetzner         | API token                                         | DNS in the Hetzner Console. Tokens from the former DNS Console no longer work                             |
| INWX            | User name and password                            | Best a sub-user only for nameservers                                                                      |
| IONOS           | API key                                           | Domains and web hosting, not IONOS Cloud                                                                  |
| netcup          | API key                                           | CloudDNS. For other domains there is the older CCP interface.                                             |
| OVHcloud        | Application key, application secret, consumer key |                                                                                                           |
| Porkbun         | API key and secret key                            | “API Access” has to be on for each domain                                                                 |
| PowerDNS        | Address and key of the API                        | Your own name server                                                                                      |
| Technitium      | Address of the web interface and API token        | Your own name server. The user of the token needs the rights “View”, “Modify” and “Delete” for each zone. |
| United Domains  | API key                                           |                                                                                                           |

If a domain is hosted elsewhere, Relais still checks it and shows you the records to copy.

## DMARC mailbox

Relais can fetch a mailbox that receives DMARC and TLS reports, complaints and error mails, and evaluates them under **Reports**. You set it up under **Settings › DMARC mailbox**. It is best to use a separate mailbox like `dmarc@example.com`.

Stalwart evaluates reports itself. Relais takes them over without a separate mailbox.

## Test messages

At fixed intervals, Relais sends a message to an external mailbox and measures whether and how fast it arrives. You set this up under **Settings › Test messages**. You need a mailbox on your server for sending and one at another provider for receiving.

You can create as many as you like, for example one per [sending route](dns-and-sending.md#sending-routes). Each has its own sender, target, interval, history and alert. **Duplicate** takes over all details including the passwords, so you only change the sender.

- **After a failure** Relais keeps testing every 5 minutes, at most five times, then your interval applies again.
- **The spam folder** is searched as well. If the message lands there, Relais reports it as a separate alert.
- **If it arrives later**, Relais adds the transit time and deletes the message.
- **If the target cannot be reached**, for example because of a changed password, the alert says so. It does not count as an outage of your sending.

The history is under **Services**. With a test message, Relais can also switch to a [fallback route](dns-and-sending.md#fallback-route) during an outage if you want.

## Alerts on your phone

Under **Alerts** you decide what Relais reports and where: Discord, Telegram, ntfy, Slack, e-mail or your own webhook. A test message shows whether the channel works.

With **quiet hours** under **Settings › Notifications**, only critical alerts get through at night. Relais sends the rest in a single message afterwards. The time of the server applies.

Do not send alerts only by e-mail through the same server. If it is down, the alert will not arrive either.
