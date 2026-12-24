# Domain and HTTPS

Relais shows who writes to whom. On the internet it therefore belongs behind HTTPS. Which way suits you depends on what already runs on your server.

| Your situation                           | The way to go                               |
| ---------------------------------------- | ------------------------------------------- |
| There is no web server on the server yet | [Caddy included](#caddy-included)           |
| Mailcow runs on the same server          | [Next to Mailcow](#next-to-mailcow)         |
| Stalwart runs on the same server         | [Next to Stalwart](#next-to-stalwart)       |
| You already have a web server            | [Your own web server](#your-own-web-server) |
| You do not want to open anything         | [SSH tunnel](#ssh-tunnel)                   |

For the first four ways you need a domain like `relais.example.com` with an A or AAAA record pointing to your server. The [installation script](installation.md#with-the-installation-script) finds out which way fits and sets it up.

## Caddy included

Caddy runs as a second container, fetches the certificate and renews it. Ports 80 and 443 have to be free.

```sh
sudo bash /opt/relais/install.sh --domain relais.example.com
```

By hand, enter this in the [`.env`](env.md) and start with `docker compose up -d`:

```ini
DOMAIN=relais.example.com
COMPOSE_PROFILES=caddy
PUBLIC_URL=https://relais.example.com
TRUST_PROXY=true
```

## Next to Mailcow

Mailcow brings its own Nginx and uses ports 80 and 443. This Nginx can serve Relais under a second domain.

```sh
sudo bash /opt/relais/install.sh --domain relais.example.com --proxy mailcow
```

The script changes two things in Mailcow. It creates `data/conf/nginx/relais.conf` and checks it before Nginx loads it. If Nginx refuses it, the script removes the file again. Then it adds the domain to `ADDITIONAL_SAN` in `mailcow.conf` so that Mailcow extends the certificate. The previous state is kept as `mailcow.conf.vor-relais`. Updates of Mailcow leave both alone.

### By hand

1. Enter this in the [`.env`](env.md) of Relais and start it with `docker compose up -d`:

   ```ini
   PUBLIC_URL=https://relais.example.com
   TRUST_PROXY=true
   COMPOSE_FILE=compose.yaml:docker/mailcow.yml
   MAILCOW_NETWORK=mailcowdockerized_mailcow-network
   ```

2. Copy the template to Mailcow, enter your domain and let Nginx check it:

   ```sh
   cd /opt/mailcow-dockerized
   sed 's/relais.example.com/relais.your-domain.com/' /opt/relais/docker/mailcow-nginx.conf > data/conf/nginx/relais.conf
   docker compose exec nginx-mailcow nginx -t
   docker compose exec nginx-mailcow nginx -s reload
   ```

3. Add the domain to `mailcow.conf`. Separate several names with commas, without spaces:

   ```ini
   ADDITIONAL_SAN=relais.example.com
   ```

4. Restart the service that fetches the certificates:

   ```sh
   docker compose up -d acme-mailcow
   ```

If you already set the names in the certificate in the interface of Mailcow, that entry counts and not the one in `mailcow.conf`. Add the domain there, under **System › Configuration › Services › ACME**.

If Relais stops, Mailcow keeps running normally. Only `relais.example.com` answers with an error then.

## Next to Stalwart

Stalwart usually takes port 443 itself, for its interface and JMAP. Two programs cannot share the port. Put [your own web server](#your-own-web-server) in front that distributes both names: `mail.example.com` goes to Stalwart, `relais.example.com` to Relais. With Caddy it looks like this if the interface of Stalwart listens on port 8080:

```
mail.example.com {
	reverse_proxy 127.0.0.1:8080
}

relais.example.com {
	reverse_proxy 127.0.0.1:8095
}
```

The mail ports like 25, 465 and 993 stay directly with Stalwart. If you do not want to rebuild anything, open Relais through an [SSH tunnel](#ssh-tunnel).

## Your own web server

Point your domain to `http://127.0.0.1:8095` and enter this in the [`.env`](env.md):

```ini
PUBLIC_URL=https://relais.example.com
TRUST_PROXY=true
```

Your web server has to pass on the host name, the address of the visitor and the protocol. These examples already do.

### Caddy

```
relais.example.com {
	reverse_proxy 127.0.0.1:8095
}
```

### Nginx

```nginx
server {
  listen 443 ssl;
  listen [::]:443 ssl;
  server_name relais.example.com;

  ssl_certificate /etc/letsencrypt/live/relais.example.com/fullchain.pem;
  ssl_certificate_key /etc/letsencrypt/live/relais.example.com/privkey.pem;

  location / {
    proxy_pass http://127.0.0.1:8095;
    proxy_http_version 1.1;
    proxy_set_header Connection "";
    proxy_set_header Host $http_host;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
  }
}
```

### Apache

You need the modules `ssl`, `proxy`, `proxy_http` and `headers`.

```apache
<VirtualHost *:443>
  ServerName relais.example.com

  SSLEngine on
  SSLCertificateFile /etc/letsencrypt/live/relais.example.com/fullchain.pem
  SSLCertificateKeyFile /etc/letsencrypt/live/relais.example.com/privkey.pem

  ProxyPreserveHost On
  RequestHeader set X-Forwarded-Proto "https"
  ProxyPass / http://127.0.0.1:8095/ flushpackets=on
  ProxyPassReverse / http://127.0.0.1:8095/
</VirtualHost>
```

### Traefik, Nginx Proxy Manager and others in Docker

If your web server runs in a container itself, it cannot reach `127.0.0.1` of the server. Put both into one network. If the network of your web server is called `proxy`, create a `compose.override.yaml` next to `compose.yaml`:

```yaml
services:
  relais:
    networks:
      - default
      - proxy

networks:
  proxy:
    external: true
```

After `docker compose up -d`, point the domain to `http://relais:8095`.

## SSH tunnel

Without a domain, Relais is only open on the server itself. From your computer you reach it over SSH:

```sh
ssh -L 8095:127.0.0.1:8095 emi@your-server
```

As long as the window is open, Relais is available at `http://127.0.0.1:8095`. This also works with the terminal on Windows.

## Checking that it works

```sh
curl https://relais.example.com/healthz
```

If `{"ok":true}` comes back, the connection is fine.

| What happens                                            | What causes it                                                                                                                                                                                   |
| ------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Error 502                                               | Relais is not running or your web server cannot reach it. `sudo relais status` shows the state.                                                                                                  |
| The browser warns about the certificate                 | The domain does not point to the server yet, or port 80 is closed from the outside. With Mailcow it takes a few minutes after the change, `docker compose logs acme-mailcow` shows the progress. |
| “Too many attempts” although you made no typing mistake | `TRUST_PROXY` is `false`. Relais then takes all visitors for the same one.                                                                                                                       |
