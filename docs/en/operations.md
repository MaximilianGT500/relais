# Operations

- [The command `relais`](#the-command-relais)
- [Updating](#updating)
- [SQLite or PostgreSQL](#sqlite-or-postgresql)
- [Backup and restore](#backup-and-restore)
- [Moving to another server](#moving-to-another-server)
- [Forgotten password](#forgotten-password)
- [Language and appearance](#language-and-appearance)
- [What Relais stores and for how long](#what-relais-stores-and-for-how-long)
- [Prometheus and API](#prometheus-and-api)
- [Log](#log)
- [Removing](#removing)

## The command `relais`

The [installation script](installation.md#with-the-installation-script) sets it up. All commands need `sudo`.

| Command                  | What it does                                                           |
| ------------------------ | ---------------------------------------------------------------------- |
| `relais status`          | Show state, version and address, and whether an update is available    |
| `relais logs`            | Follow the log, stop with Ctrl+C                                       |
| `relais start`           | Start Relais                                                           |
| `relais stop`            | Stop Relais                                                            |
| `relais restart`         | Restart Relais                                                         |
| `relais env`             | Open the [`.env`](env.md), check it and apply it                       |
| `relais update`          | Back up the data and update to the newest version                      |
| `relais backup [folder]` | Back up the data while Relais keeps running                            |
| `relais restore <file>`  | Restore a backup                                                       |
| `relais database`        | Show the database, with `postgres` or `sqlite` behind it move all data |
| `relais code`            | Show the setup code for the first account                              |
| `relais users`           | List all accounts                                                      |
| `relais password <name>` | Reset a forgotten password                                             |
| `relais uninstall`       | Remove Relais, the data stays                                          |

## Updating

```sh
sudo relais update
```

The command first backs up your data to `/opt/relais/backups` and keeps the last three backups. Then it downloads the new image and restarts Relais. Your `.env` stays as it is.

With Docker Compose alone it takes two commands:

```sh
docker compose pull
docker compose up -d
```

If you build the image from source, fetch the new files and run `docker compose up -d --build`.

The database adapts itself at the start. After that there is no way back to an older version except by restoring a backup. The [changelog](../../CHANGELOG.md) lists what changed, in German.

## SQLite or PostgreSQL

By default Relais stores its data in a file, with SQLite. That is almost always enough and the fastest: in our test, Relais processed about 10,000 log lines per second with it on two cores, and about 2,000 with PostgreSQL. Both are far beyond what a mail server writes.

PostgreSQL fits if you run one anyway, back it up there or want to evaluate the data with other programs. Relais is tested with PostgreSQL 16 and 19.

### PostgreSQL next to Relais

```sh
sudo relais database postgres
```

The command backs up the data, starts PostgreSQL 19 as a second container, loads everything into it and restarts Relais. If something goes wrong, Relais keeps running with the old state. The way back is the same, with `sudo relais database sqlite`.

For a new installation, use `--database postgres` right away. By hand, enter it in the [`.env`](env.md#with-postgresql).

### Your own PostgreSQL server

1. Create an empty database and a user who owns it:

   ```sql
   CREATE USER relais WITH PASSWORD 'a-long-password';
   CREATE DATABASE relais OWNER relais;
   ```

2. Back up the data with `sudo relais backup` if you want to keep it.
3. Enter the address with `sudo relais env`: `DATABASE_URL=postgres://relais:a-long-password@db.example.com:5432/relais?sslmode=require`
4. Restore the backup with `sudo relais restore <file>`.

Only one Relais may use a database at a time, a second one gives up with a message after 30 seconds. For that Relais keeps one connection open all the time. Behind PgBouncer you therefore need `pool_mode = session`.

## Backup and restore

```sh
sudo relais backup
sudo relais restore /opt/relais/backups/relais-2026-12-24-120000.tar.gz
```

The backup contains all data, no matter from which database, the key for the stored credentials and your `.env`. Whoever has it can get at your credentials. Keep it as safe as the server itself.

Without the command `relais` it works just the same:

```sh
docker compose exec -T relais relais backup > relais.tar.gz
```

```sh
docker compose stop relais
docker compose run --rm --no-deps -T relais relais restore < relais.tar.gz
docker compose start relais
```

You then copy your `.env` yourself. If you entered an `APP_SECRET` there, you need it for restoring.

A backup from SQLite can be restored into PostgreSQL and the other way round. Backups from version 1 work too.

To back up every night, for example with `sudo crontab -e`:

```
15 4 * * * /usr/local/bin/relais backup /srv/backups/relais
```

Relais does not delete old backups by itself.

## Moving to another server

1. Back up the data on the old server with `sudo relais backup` and copy the file to the new one.
2. Set up Relais there with the [installation script](installation.md#with-the-installation-script). Do not create an account.
3. Restore the backup with `sudo relais restore <file>` and sign in with your existing account.
4. In Mailcow, enter the address of the new server at the API key. With Stalwart, check under **Settings › Mail server** whether the address of Relais is still right.

## Forgotten password

```sh
sudo relais password emi
```

Relais sets a new password and shows it. It also ends all sessions of this account and turns off its two-factor protection. Without the command `relais`:

```sh
docker compose exec relais relais password emi
```

## Language and appearance

Every account chooses its language under **Settings › My account**. The language of alerts, the daily report and e-mails is set under **Settings › Notifications**. Log and command line follow `RELAIS_LANGUAGE` in the [`.env`](env.md).

Relais counts days in your time zone. That one is in the `.env` as well, as `TZ`.

Dark, light or same as your device: you switch it in the menu at the bottom left. It applies to the browser you set it in.

## What Relais stores and for how long

Everything is in a database on your server. Relais sends no usage data to us or anyone else.

| What                                            | How long |
| ----------------------------------------------- | -------- |
| Messages with sender, recipient and history     | 30 days  |
| Messages rejected on arrival                    | 14 days  |
| Raw log lines                                   | 7 days   |
| Statistics without reference to single messages | 400 days |

Relais never stores the content of messages. You change the periods under **Settings › Data and storage**, where you can also turn off subject lines and raw logs altogether.

Relais encrypts stored passwords and tokens with AES-256-GCM. The key is next to the database in `secret.key` or in your `APP_SECRET`. That protects a copied database, but not against someone who takes over the whole server.

## Prometheus and API

Metrics for Prometheus are at `/metrics`. Create a token under **Settings › Accounts** and enter it:

```yaml
scrape_configs:
  - job_name: relais
    scheme: https
    authorization:
      credentials: rl_your-token
    static_configs:
      - targets: [relais.example.com]
```

The same token also reads the API under `/api`, it cannot change anything:

```sh
curl -H 'Authorization: Bearer rl_your-token' https://relais.example.com/api/overview
```

| Metric                                                          | What it shows                                                         |
| --------------------------------------------------------------- | --------------------------------------------------------------------- |
| `relais_deliveries_24h`                                         | Deliveries of the last 24 hours by direction, result and provider     |
| `relais_scans_24h`                                              | Scans by Rspamd by decision                                           |
| `relais_queue_messages`, `relais_queue_oldest_seconds`          | Length of the queue and age of the oldest message                     |
| `relais_service_up`, `relais_certificate_expiry_seconds`        | Whether a service answers and how long its certificate is still valid |
| `relais_sending_used`, `relais_sending_quota`                   | Usage and quota per sending service                                   |
| `relais_sending_bounce_ratio`, `relais_sending_complaint_ratio` | Bounce and complaint rate, as far as the service reports them         |
| `relais_roundtrip_up`, `relais_roundtrip_seconds`               | Whether the last test message arrived in time and how long it took    |
| `relais_roundtrip_spam`                                         | Whether the last test message landed in the spam folder               |
| `relais_route_fallback`                                         | Whether a sending route is currently replaced by its fallback route   |
| `relais_incidents_open`                                         | Open alerts by severity                                               |
| `relais_source_up`                                              | Whether a data source delivers data                                   |

## Log

```sh
sudo relais logs
docker compose logs -f relais
```

To track down a problem, set `LOG_LEVEL=debug` in the [`.env`](env.md). Docker keeps at most 30 MB.

## Removing

```sh
sudo relais uninstall
```

This removes the container and the command. If Mailcow served Relais, it also takes the file out of Mailcow’s Nginx. Your data and settings stay until you delete them yourself. The commands for that are shown at the end.

## Good to know

- Mailcow keeps trying for five days before it gives up on a message. Relais then shows it as “Given up” and counts it as a bounce.
- Spamhaus and other blocklists do not answer if you ask through a public DNS server like 8.8.8.8. Relais shows that instead of reporting “clean”. Enter your own DNS server under **Settings › DNS and blocklists** or get a free Spamhaus DQS key.
