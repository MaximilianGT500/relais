<div align="center">
  <a href="https://lunoxia-studio.de/relais/"><img src="docs/bilder/en/banner.webp" alt="Did the e-mail arrive? No, Microsoft rejects it." width="100%"></a>
  <h1>Relais</h1>
  <p>E-mail monitoring for Mailcow and Stalwart</p>

[![Checks](https://img.shields.io/github/actions/workflow/status/MaximilianGT500/relais/ci.yml?branch=main&label=Checks&style=flat-square&labelColor=000000&color=404040)](https://github.com/MaximilianGT500/relais/actions/workflows/ci.yml)
[![Version](https://img.shields.io/github/v/release/MaximilianGT500/relais?label=Version&style=flat-square&labelColor=000000&color=404040)](CHANGELOG.md)
[![Docker image](https://img.shields.io/badge/Docker-ghcr.io-404040?style=flat-square&logo=docker&logoColor=white&labelColor=000000)](https://github.com/MaximilianGT500/relais/pkgs/container/relais)
[![License](https://img.shields.io/github/license/MaximilianGT500/relais?label=License&style=flat-square&labelColor=000000&color=404040)](LICENSE)

<a href="https://lunoxia-studio.de/relais/">Website</a> &emsp; <a href="https://lunoxia-studio.de/relais/demo/?lang=en">Demo</a> &emsp; <a href="#installation">Installation</a> &emsp; <a href="docs/en/env.md">The&nbsp;.env&nbsp;explained</a> &emsp; <a href="CHANGELOG.md">Changelog</a> &emsp; <a href="README.md">Deutsch</a>

</div>

For every message of your mail server, Relais shows whether it arrived, where it is stuck and why it was rejected. If some of your e-mails go out through Amazon SES, Brevo or another sending service, you also see what happens to them there. On top of that, Relais checks DNS records, blocklists, certificates and services and speaks up when something is wrong. Everything runs in one container on your own server.

<img src="docs/bilder/en/overview.webp" alt="Overview: Microsoft rejects messages, below it the way of all messages from sending to the result" width="100%">

## What Relais can do

<table>
  <tr>
    <td width="50%"><img src="docs/bilder/en/message.webp" alt="A rejected message with the reason and advice"></td>
    <td width="50%"><img src="docs/bilder/en/sending.webp" alt="Three connected sending services with quota, trend and bounces"></td>
  </tr>
  <tr>
    <td>Every bounce with its reason and what you can do</td>
    <td>All sending services in one place</td>
  </tr>
  <tr>
    <td><img src="docs/bilder/en/domains.webp" alt="DNS check of three domains"></td>
    <td><img src="docs/bilder/en/alerts.webp" alt="Open alerts"></td>
  </tr>
  <tr>
    <td>Check DNS records and correct them at your provider</td>
    <td>Alerts before somebody complains</td>
  </tr>
</table>

- **Delivery:** Every message with recipient, history and the answer of the target server, in real time. Plus the queue and the delivery rate per provider.
- **Bounces:** 24 causes in plain words, from a full mailbox to the poor reputation of the server IP.
- **Recipients:** Look up an address and see what arrived, what failed and which suppression list it is on.
- **Sending services:** Quota, reputation, domains, suppression list and every result from Amazon SES, Brevo, MailerSend, Mailgun, Mailjet, Postmark, Resend, Scaleway TEM, SendGrid, SMTP2GO and SparkPost, including messages that never passed through your mail server.
- **Sending routes:** Decide per domain or mailbox whether your own server, one of these services or any other server with STARTTLS sends. If a route fails, Relais switches to another one by itself if you want.
- **DNS:** Target and actual state for MX, SPF, DKIM, DMARC, MTA-STS, DANE and more. Changes go directly to Amazon Route 53, Cloudflare, deSEC, DigitalOcean, Gandi, Hetzner, INWX, IONOS, netcup, OVHcloud, Porkbun, PowerDNS, Technitium or United Domains.
- **Mailboxes and aliases:** Create, edit and delete them, with password, storage and sending route.
- **Spam:** Score and rules from Rspamd for every message, with Mailcow also the quarantine to release from.
- **Server:** Ports, certificates, twelve blocklists, DMARC and TLS reports, on request test messages at fixed intervals. With Mailcow also containers and disk space.
- **Alerts:** 26 rules, reported through Discord, Telegram, ntfy, Slack, e-mail or your own webhook, plus quiet hours and a daily report.
- **Accounts:** Roles for reading and managing, two-factor protection, change history, metrics for Prometheus.

The interface speaks German, English, French, Spanish, Italian and Dutch, in dark or light. Data is stored in SQLite or PostgreSQL.

## Installation

You need a Linux server with about 150 MB of free memory, ideally the one your mail server runs on. One command does the rest:

```sh
curl -fsSL https://raw.githubusercontent.com/MaximilianGT500/relais/main/install.sh | sudo bash
```

The script checks your server, sets up Docker if it is missing, and starts Relais. If you give it a domain, it also takes care of HTTPS, with Caddy or through Mailcow’s Nginx. At the end it shows you the address and a setup code.

Relais then asks for your mail server. With Mailcow, a read-only API key is enough to follow along; to edit mailboxes, aliases and sending routes it needs read-write access. With Stalwart you use an API key, from version 0.16. Sending services and your DNS provider are optional.

### With Docker Compose

```sh
curl -fsSLO https://raw.githubusercontent.com/MaximilianGT500/relais/main/compose.yaml
docker compose up -d
docker compose logs relais
```

### Just looking

In the browser it works without installing anything, in the [demo](https://lunoxia-studio.de/relais/demo/?lang=en). On your computer with invented data and without a connection to a mail server:

```sh
docker run --rm -p 8095:8095 ghcr.io/maximiliangt500/relais node server/index.ts --demo
```

All ways, also without Docker, are described in the [installation guide](docs/en/installation.md).

## The .env

After the installation script it is filled in, and you change it with `sudo relais env`. By hand, four lines are enough for your own domain:

```ini
DOMAIN=relais.example.com
COMPOSE_PROFILES=caddy
PUBLIC_URL=https://relais.example.com
TRUST_PROXY=true
```

What every variable does is explained in [The .env explained](docs/en/env.md) with ready-made examples, also for Mailcow on the same server, for Stalwart, PostgreSQL and your own web server.

## Guides

| Guide                                                           | What is in it                                                        |
| --------------------------------------------------------------- | -------------------------------------------------------------------- |
| [Installation](docs/en/installation.md)                         | Script, Docker Compose, source code, without Docker, first start     |
| [The .env explained](docs/en/env.md)                            | Ready-made examples, every variable, typical mistakes                |
| [Domain and HTTPS](docs/en/https.md)                            | Caddy, next to Mailcow or Stalwart, your own web server, SSH tunnel  |
| [Connect](docs/en/connect.md)                                   | Mailcow, Stalwart, Rspamd, sending services, DNS providers, alerts   |
| [DNS, mailboxes and sending routes](docs/en/dns-and-sending.md) | What is checked, how changes work, what is different with Stalwart   |
| [Operations](docs/en/operations.md)                             | Updating, PostgreSQL, backup, moving, forgotten password, Prometheus |

The changelog and the guide for contributors are in German for now: [CHANGELOG.md](CHANGELOG.md), [docs/entwicklung.md](docs/entwicklung.md) and [CONTRIBUTING.md](CONTRIBUTING.md). Issues in English are welcome.

## Security and data

Relais stores sender, recipient, subject and history, but never the content of a message. Everything stays in a database on your server, stored credentials are encrypted. More about this, including how to report a vulnerability confidentially, is in the [SECURITY.md](SECURITY.md).

## License

[MIT](LICENSE). Relais is an independent project and not affiliated with Mailcow, Stalwart, Rspamd, Amazon or the other providers named here.
