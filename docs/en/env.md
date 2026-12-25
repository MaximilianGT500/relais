# The `.env` explained

The `.env` is a small text file next to `compose.yaml`. It holds what Relais has to know right at the start, above all the address under which you reach it. Everything else you set in the browser under **Settings**.

- [Do I need it at all?](#do-i-need-it-at-all)
- [How to change it](#how-to-change-it)
- [Ready-made examples](#ready-made-examples)
- [All variables](#all-variables)
- [Which one counts, the `.env` or the settings?](#which-one-counts-the-env-or-the-settings)
- [Typical mistakes](#typical-mistakes)
- [Passwords in the `.env`](#passwords-in-the-env)
- [Without Docker](#without-docker)

## Do I need it at all?

- **You used the installation script:** Then it already exists, filled in, at `/opt/relais/.env`. There is nothing to do.
- **You only open Relais through an SSH tunnel:** Then it also runs without this file.
- **You want your own domain, another port, PostgreSQL or another time zone:** Then you need a few lines. Pick the matching [example](#ready-made-examples) below.

## How to change it

With the installation script it is one command. It opens the file, checks it after saving and starts Relais with the new values:

```sh
sudo relais env
```

By hand it takes three steps:

```sh
cp .env.en.example .env
nano .env
docker compose up -d
```

`docker compose restart` is not enough. It restarts Relais but does not read the `.env` again.

The template [`.env.en.example`](../../.env.en.example) explains every line right where it is. Lines starting with `#` are explanations or switched-off settings.

## Ready-made examples

Copy the matching example into your `.env` and replace the domain. Whatever you leave out keeps its default.

### Own domain, Relais fetches the certificate

For a server that does not run a web server yet. Ports 80 and 443 have to be free and the domain has to point to the server.

```ini
DOMAIN=relais.example.com
COMPOSE_PROFILES=caddy
PUBLIC_URL=https://relais.example.com
TRUST_PROXY=true
```

For this, [`docker/Caddyfile`](../../docker/Caddyfile) has to be next to `compose.yaml` too.

### Next to Mailcow on the same server

Mailcow already uses ports 80 and 443. Its Nginx serves Relais as well.

```ini
PUBLIC_URL=https://relais.example.com
TRUST_PROXY=true
COMPOSE_FILE=compose.yaml:docker/mailcow.yml
MAILCOW_NETWORK=mailcowdockerized_mailcow-network
MAILCOW_URL=https://mail.example.com
```

Mailcow needs one small file for it. The steps are under [Domain and HTTPS](https.md#next-to-mailcow), the installation script does them for you if you like.

### Behind your own web server

You already have Nginx, Caddy, Apache or Traefik and point the domain to `127.0.0.1:8095` there.

```ini
PUBLIC_URL=https://relais.example.com
TRUST_PROXY=true
```

### With Stalwart in the same Docker network

```ini
PUBLIC_URL=https://relais.example.com
TRUST_PROXY=true
STALWART_URL=https://mail.example.com
STALWART_PASSWORD=your-api-key
STALWART_CALLBACK_URL=http://relais:8095
```

An API key needs no user name. How to create it is described under [Connect](connect.md#stalwart).

### With PostgreSQL

To move a running installation, use `sudo relais database postgres`. By hand it takes three lines, and the password has to be the same in both places:

```ini
COMPOSE_PROFILES=postgres
POSTGRES_PASSWORD=a-long-password
DATABASE_URL=postgres://relais:a-long-password@postgres:5432/relais
```

If Caddy starts as well, the first line is `COMPOSE_PROFILES=caddy,postgres`. If the password contains characters like `@`, `/` or `#`, you have to rewrite them in the `DATABASE_URL`, for example `@` as `%40`. A password made only of letters and numbers is easier.

### In a home network, without HTTPS

```ini
RELAIS_BIND=0.0.0.0
```

Relais is then available to every device that can reach your server. Your password travels unencrypted. This is not for a server on the internet.

## All variables

All of them are optional.

### Address and port

| Variable      | What it does                                                                                                                                             | Default     |
| ------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------- |
| `RELAIS_PORT` | The port on your server. Change it if 8095 is already in use.                                                                                            | `8095`      |
| `RELAIS_BIND` | Who can reach the port. `127.0.0.1` means only the server itself, `0.0.0.0` means everyone.                                                              | `127.0.0.1` |
| `PUBLIC_URL`  | The address you type into the browser, with `https://`. Relais needs it for links in alerts, for sending services with a webhook and for Stalwart.       | empty       |
| `TRUST_PROXY` | `true` if a web server sits in front of Relais. Only then does Relais see the real address of your visitors and notice that the connection is encrypted. | `false`     |

`TRUST_PROXY` deserves a closer look. If it is `false` behind a web server, Relais takes all visitors for one and the same. When someone guesses a wrong password five times, you have to wait too. If it is `true` without a web server in front, anyone can fake any address and get around the lock.

### HTTPS

| Variable           | What it does                                                                                           | Default                             |
| ------------------ | ------------------------------------------------------------------------------------------------------ | ----------------------------------- |
| `DOMAIN`           | The domain for the included Caddy, without `https://`                                                  | empty                               |
| `COMPOSE_PROFILES` | What starts next to Relais: `caddy`, `postgres` or both with a comma in between                        | empty                               |
| `COMPOSE_FILE`     | Which files Docker reads, separated by colons. Add `docker/mailcow.yml` for Mailcow.                   | `compose.yaml`                      |
| `MAILCOW_NETWORK`  | The Docker network of Mailcow. It only differs if you change `COMPOSE_PROJECT_NAME` in `mailcow.conf`. | `mailcowdockerized_mailcow-network` |

### Database

| Variable            | What it does                                                                                                                                               | Default |
| ------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- | ------- |
| `DATABASE_URL`      | The address of a PostgreSQL database. If empty, Relais stores its data in a file with SQLite. More under [Operations](operations.md#sqlite-or-postgresql). | empty   |
| `POSTGRES_PASSWORD` | The password for the PostgreSQL that runs next to Relais with `COMPOSE_PROFILES=postgres`                                                                  | empty   |

### Credentials for the start

You can also leave them out and enter them in the browser later.

| Variable                                     | What it does                                                                                                                                                                             | Default         |
| -------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------- |
| `MAILCOW_URL`                                | The address of your Mailcow interface, for example `https://mail.example.com`                                                                                                            | empty           |
| `MAILCOW_API_KEY`                            | The [API key from Mailcow](connect.md#mailcow). A read-only key is enough for monitoring. To edit mailboxes, aliases and sending routes you need read-write access.                      | empty           |
| `STALWART_URL`                               | The address of [Stalwart](connect.md#stalwart) if you use it instead of Mailcow                                                                                                          | empty           |
| `STALWART_USER`, `STALWART_PASSWORD`         | The credentials for Stalwart. With an API key the user stays empty.                                                                                                                      | empty           |
| `STALWART_CALLBACK_URL`                      | The address under which Stalwart reaches Relais, for example `http://relais:8095`                                                                                                        | `PUBLIC_URL`    |
| `RSPAMD_PASSWORD`                            | The [password of the Rspamd interface](connect.md#rspamd)                                                                                                                                | empty           |
| `RSPAMD_URL`                                 | Only needed if Rspamd is not part of Mailcow                                                                                                                                             | through Mailcow |
| `SES_REGION`                                 | The region of your SES account                                                                                                                                                           | `eu-central-1`  |
| `SES_ACCESS_KEY_ID`, `SES_SECRET_ACCESS_KEY` | The [access key for Amazon SES](connect.md#amazon-ses). Relais only takes it over if both parts are there. Connect other [sending services](connect.md#sending-services) in the browser. | empty           |

### Operation

| Variable          | What it does                                                                                                                   | Default            |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------ | ------------------ |
| `RELAIS_LANGUAGE` | The language for notifications, log and new accounts: `de`, `en`, `fr`, `es`, `it` or `nl`                                     | `de`               |
| `TZ`              | Your time zone. Daily figures and the daily report follow it.                                                                  | `Europe/Berlin`    |
| `LOG_LEVEL`       | How much is in the log: `debug`, `info`, `warn` or `error`                                                                     | `info`             |
| `RELAIS_TAG`      | Which image runs: `latest`, a series like `2.2` or an exact version like `2.2.0`                                               | `latest`           |
| `APP_SECRET`      | Your own key for stored passwords and tokens. If you change it later, you have to enter all credentials in the settings again. | created and stored |

## Which one counts, the `.env` or the settings?

| What                                                              | Where Relais takes it from                                                                                                                                               |
| ----------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Port, HTTPS, database, `TRUST_PROXY`, time zone, log level, image | Always from the `.env`                                                                                                                                                   |
| `PUBLIC_URL`, `RELAIS_LANGUAGE` and the credentials               | From the `.env` at the start, as long as the settings are still empty. After that only what you enter in the browser counts. A later change in the `.env` has no effect. |
| Everything else, for example alerts and retention                 | Only from the settings in the browser                                                                                                                                    |

## Typical mistakes

| What happens                                           | What causes it                                                                                                                                              |
| ------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Nothing changes after saving                           | Apply the file with `sudo relais env` or `docker compose up -d`. A `restart` is not enough.                                                                 |
| A password arrives garbled                             | `$`, `#` and spaces have a meaning. Put the value into single quotes: `RSPAMD_PASSWORD='pa$$word #1'`                                                       |
| A new API key from the `.env` does not arrive          | There is already one in the settings. Change it there.                                                                                                      |
| Relais reports `PostgreSQL: user or password is wrong` | The password in `DATABASE_URL` and `POSTGRES_PASSWORD` is not the same. PostgreSQL only takes over `POSTGRES_PASSWORD` at its very first start.             |
| Docker reports `invalid hostPort`                      | `RELAIS_PORT` contains something other than a number, often a space next to the `=`.                                                                        |
| The file is not found                                  | Its name is exactly `.env`, with a dot in front and without an extension. The editor of Windows likes to add `.txt`. It is in the folder of `compose.yaml`. |
| You cannot find the file in the folder                 | Names starting with a dot are hidden. `ls -a` shows them.                                                                                                   |

## Passwords in the `.env`

If you enter credentials there, they are readable in the file. That is why the installation script only lets root in. If you created it yourself, catch up on that:

```sh
chmod 600 .env
```

After the first start the credentials are stored encrypted in the database. You can then clear the lines in the `.env`. Never upload the file to GitHub, in this project the `.gitignore` excludes it.

## Without Docker

If you start Relais directly with Node.js, `npm start` reads the same file. Instead of `RELAIS_PORT`, `RELAIS_BIND` and the variables for HTTPS, these apply:

| Variable   | What it does                                                                | Default   |
| ---------- | --------------------------------------------------------------------------- | --------- |
| `PORT`     | The port of the interface                                                   | `8095`    |
| `HOST`     | The address Relais listens on. Behind a web server use `127.0.0.1`.         | `0.0.0.0` |
| `DATA_DIR` | The folder for database and key                                             | `./data`  |
| `DEMO`     | `true` shows invented data instead of your mail server, like `npm run demo` | `false`   |
