# Installation

Relais runs as a single container on your server. Setting it up takes about five minutes, most easily with the script.

- [What you need](#what-you-need)
- [With the installation script](#with-the-installation-script)
- [With Docker Compose](#with-docker-compose)
- [From source](#from-source)
- [Without Docker](#without-docker)
- [On Windows and macOS](#on-windows-and-macos)
- [Just looking](#just-looking)
- [The first start](#the-first-start)
- [If something does not work](#if-something-does-not-work)

## What you need

| What        | How much                                                                                                                                 |
| ----------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| Server      | Linux on `amd64` or `arm64`. It can be the same server your mail server runs on.                                                         |
| Memory      | About 150 MB                                                                                                                             |
| Disk space  | About 400 MB for the image, plus the database                                                                                            |
| Docker      | Compose 2.24 or newer. If Docker is missing, the script sets it up.                                                                      |
| Mail server | [Mailcow](connect.md#mailcow) or [Stalwart](connect.md#stalwart) from version 0.16. You enter the credentials in the browser afterwards. |
| Domain      | Optional. Without a domain you reach Relais through an [SSH tunnel](https.md#ssh-tunnel).                                                |

## With the installation script

```sh
curl -fsSL https://raw.githubusercontent.com/MaximilianGT500/relais/main/install.sh | sudo bash
```

This is what the script does:

1. It asks for the language. Relais speaks German, English, French, Spanish, Italian and Dutch, the script itself German and English.
2. It checks architecture, memory, disk space and Docker. If Docker is missing, it asks whether to run the official script from get.docker.com.
3. It asks for a domain. If ports 80 and 443 are free, it starts Caddy alongside and fetches the certificate. If Mailcow uses the ports, it offers to serve Relais through Mailcow’s Nginx. More about that under [Domain and HTTPS](https.md).
4. It puts the files into `/opt/relais`, downloads the image, starts Relais and waits until it answers.
5. It shows you the address and the setup code.

Everything it does is written to `/var/log/relais-install.log`. If you want to read the script first, download it and run it afterwards:

```sh
curl -fsSLO https://raw.githubusercontent.com/MaximilianGT500/relais/main/install.sh
less install.sh
sudo bash install.sh
```

### Options

With options the script asks no questions:

```sh
curl -fsSL https://raw.githubusercontent.com/MaximilianGT500/relais/main/install.sh | sudo bash -s -- --lang en --domain relais.example.com --yes
```

| Option            | Meaning                                                                                                     |
| ----------------- | ----------------------------------------------------------------------------------------------------------- |
| `--lang CODE`     | Language of Relais: `de`, `en`, `fr`, `es`, `it` or `nl`                                                    |
| `--domain NAME`   | Domain for HTTPS                                                                                            |
| `--proxy KIND`    | Who takes care of HTTPS: `caddy`, `mailcow` or `own` for your own web server. Otherwise the script decides. |
| `--database KIND` | `sqlite` (default) or `postgres`, which starts [PostgreSQL](operations.md#sqlite-or-postgresql) alongside   |
| `--port NUMBER`   | Port on the server, default `8095`                                                                          |
| `--bind ADDRESS`  | Address the port listens on, default `127.0.0.1`                                                            |
| `--dir FOLDER`    | Installation folder, default `/opt/relais`                                                                  |
| `--update`        | Update an existing installation                                                                             |
| `--check`         | Only check whether the server is suitable, without changing anything                                        |
| `--yes`           | No questions. The script then only touches Mailcow if you also pass `--proxy mailcow`.                      |

Running it a second time updates Relais. With options it changes the settings along the way, for example when you add a domain later:

```sh
sudo bash /opt/relais/install.sh --domain relais.example.com
```

### The command `relais`

The script also sets up the command `relais`. With it you check the state, change the `.env`, install updates and back up your data. All commands are listed under [Operations](operations.md#the-command-relais).

## With Docker Compose

The image is in the GitHub Container Registry as `ghcr.io/maximiliangt500/relais`.

```sh
mkdir relais && cd relais
curl -fsSLO https://raw.githubusercontent.com/MaximilianGT500/relais/main/compose.yaml
curl -fsSL -o .env https://raw.githubusercontent.com/MaximilianGT500/relais/main/.env.en.example
docker compose up -d
docker compose logs relais
```

The log shows the setup code. At first Relais only listens on `127.0.0.1:8095`. How to make it available under a domain is described in [Domain and HTTPS](https.md), all settings in [The .env explained](env.md).

| Tag      | What you get                        |
| -------- | ----------------------------------- |
| `latest` | The newest state                    |
| `2.2`    | Version 2.2 including all bug fixes |
| `2.2.0`  | Exactly this version                |
| `sha-…`  | The image for one particular commit |

The image runs on `amd64` and `arm64`. Relais works without root privileges, and the file system of the container is read-only. Relais can only write to the folder `data` next to the `compose.yaml`, which holds the database and the keys. It belongs to user 1000, other users of the server cannot read it. The container sets the permissions itself when it starts. If you add Caddy, it puts its certificates into the folder `caddy`. PostgreSQL gets the folder `postgres`. There are no Docker volumes.

How to run it with PostgreSQL instead of SQLite is described under [Operations](operations.md#sqlite-or-postgresql).

Your own adjustments go into a `compose.override.yaml` next to it. Docker picks it up by itself, and updates leave it alone. If your `.env` contains a `COMPOSE_FILE`, add the file there: `COMPOSE_FILE=compose.yaml:docker/mailcow.yml:compose.override.yaml`.

## From source

If you cloned the repository or downloaded it as a ZIP, the script builds the image on the spot:

```sh
git clone https://github.com/MaximilianGT500/relais.git
cd relais
sudo bash install.sh
```

By hand it works like this:

```sh
cp .env.en.example .env
docker compose up -d --build
```

## Without Docker

You need Node.js 24 or newer.

```sh
git clone https://github.com/MaximilianGT500/relais.git
cd relais
npm ci
npm run build
cp .env.en.example .env
npm start
```

Database and key are then in the folder `data`. The variables `RELAIS_PORT` and `RELAIS_BIND` only apply to Docker, here you use [`PORT` and `HOST`](env.md#without-docker).

To bring Relais back after a reboot, create a service, for example `/etc/systemd/system/relais.service`. The folder has to belong to the user named there:

```ini
[Unit]
Description=Relais
After=network-online.target
Wants=network-online.target

[Service]
User=relais
WorkingDirectory=/opt/relais
ExecStart=/usr/bin/node --env-file-if-exists=.env server/index.ts
Restart=on-failure

[Install]
WantedBy=multi-user.target
```

```sh
sudo systemctl enable --now relais
```

## On Windows and macOS

With Docker Desktop, Relais also runs on your computer. The installation script is for Linux only, use [Docker Compose](#with-docker-compose) or the source code instead. In PowerShell the download command is `curl.exe` instead of `curl`.

Relais only collects data while your computer is running. For daily use it belongs on a server.

## Just looking

The demo runs with invented data, without a mail server and without a connection to the outside:

```sh
docker run --rm -p 8095:8095 ghcr.io/maximiliangt500/relais node server/index.ts --demo
```

Then open `http://localhost:8095`. Ctrl+C removes everything again.

## The first start

1. Open the address the script shows you.
2. Enter the setup code. You can look it up at any time with `sudo relais code` or in `docker compose logs relais`.
3. Create your account. Under **Settings › My account** you can then turn on two-factor protection.
4. Under **Settings › Mail server** choose Mailcow or Stalwart, enter address and credentials and click **Test connection**.

With Mailcow, Relais first reads the log Mailcow still keeps, and after a few seconds the first messages show up in the overview. With Stalwart, every message appears from this moment on. How to add sending services like Brevo or Amazon SES and your DNS provider is described under [Connect](connect.md).

Every account chooses its own language under **Settings › My account**.

## If something does not work

| What happens                                   | What helps                                                                                                                                         |
| ---------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| The browser says “connection refused”          | Relais is only open on the server itself. Open an [SSH tunnel](https.md#ssh-tunnel) or set up a [domain](https.md).                                |
| The setup code is wrong                        | There is a new one with every start. The last one from `sudo relais code` counts.                                                                  |
| The connection test says the IP is not allowed | In Mailcow, enter exactly the address named by the test at the API key.                                                                            |
| Port 8095 is in use                            | Set `RELAIS_PORT` in the [`.env`](env.md) to another port.                                                                                         |
| Changes in the `.env` have no effect           | `restart` does not read the file again. Use `sudo relais env` or `docker compose up -d`.                                                           |
| Relais does not start                          | `sudo relais logs` or `docker compose logs relais` shows the reason.                                                                               |
| You are stuck                                  | Open an [issue](https://github.com/MaximilianGT500/relais/issues) with the matching lines of the log, without passwords and keys. English is fine. |
