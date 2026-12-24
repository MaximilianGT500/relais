# Domain und HTTPS

Relais zeigt, wer wem schreibt. Im Internet gehört es deshalb hinter HTTPS. Welcher Weg zu dir passt, hängt davon ab, was auf deinem Server schon läuft.

| Deine Lage                               | Der passende Weg                              |
| ---------------------------------------- | --------------------------------------------- |
| Auf dem Server läuft noch kein Webserver | [Mitgeliefertes Caddy](#mitgeliefertes-caddy) |
| Mailcow läuft auf demselben Server       | [Neben Mailcow](#neben-mailcow)               |
| Stalwart läuft auf demselben Server      | [Neben Stalwart](#neben-stalwart)             |
| Du hast schon einen Webserver            | [Eigener Webserver](#eigener-webserver)       |
| Du willst nichts nach außen öffnen       | [SSH-Tunnel](#ssh-tunnel)                     |

Für die ersten vier Wege brauchst du eine Domain wie `relais.example.com` mit einem A- oder AAAA-Eintrag auf deinen Server. Das [Installationsskript](installation.md#mit-dem-installationsskript) erkennt, welcher Weg passt, und richtet ihn ein.

## Mitgeliefertes Caddy

Caddy läuft als zweiter Container mit, holt das Zertifikat und erneuert es. Die Ports 80 und 443 müssen frei sein.

```sh
sudo bash /opt/relais/install.sh --domain relais.example.com
```

Von Hand trägst du das in die [`.env`](env.md) ein und startest mit `docker compose up -d`:

```ini
DOMAIN=relais.example.com
COMPOSE_PROFILES=caddy
PUBLIC_URL=https://relais.example.com
TRUST_PROXY=true
```

## Neben Mailcow

Mailcow bringt sein eigenes Nginx mit und belegt die Ports 80 und 443. Dieses Nginx kann Relais unter einer zweiten Domain ausliefern.

```sh
sudo bash /opt/relais/install.sh --domain relais.example.com --proxy mailcow
```

Das Skript ändert dabei zwei Dinge an Mailcow. Es legt `data/conf/nginx/relais.conf` an und prüft sie, bevor Nginx sie lädt. Lehnt Nginx sie ab, nimmt es die Datei wieder heraus. Danach trägt es die Domain unter `ADDITIONAL_SAN` in die `mailcow.conf` ein, damit Mailcow das Zertifikat erweitert. Der alte Stand bleibt als `mailcow.conf.vor-relais` liegen. Updates von Mailcow lassen beides unberührt.

### Von Hand

1. Trag das in die [`.env`](env.md) von Relais ein und starte es mit `docker compose up -d`:

   ```ini
   PUBLIC_URL=https://relais.example.com
   TRUST_PROXY=true
   COMPOSE_FILE=compose.yaml:docker/mailcow.yml
   MAILCOW_NETWORK=mailcowdockerized_mailcow-network
   ```

2. Kopier die Vorlage zu Mailcow, trag deine Domain ein und lass Nginx sie prüfen:

   ```sh
   cd /opt/mailcow-dockerized
   sed 's/relais.example.com/relais.deine-domain.de/' /opt/relais/docker/mailcow-nginx.conf > data/conf/nginx/relais.conf
   docker compose exec nginx-mailcow nginx -t
   docker compose exec nginx-mailcow nginx -s reload
   ```

3. Ergänze die Domain in der `mailcow.conf`. Mehrere Namen trennst du mit Komma, ohne Leerzeichen:

   ```ini
   ADDITIONAL_SAN=relais.example.com
   ```

4. Starte den Dienst neu, der die Zertifikate holt:

   ```sh
   docker compose up -d acme-mailcow
   ```

Hast du die Namen im Zertifikat schon in der Oberfläche von Mailcow gesetzt, gilt der Eintrag dort und nicht der aus der `mailcow.conf`. Ergänze die Domain dann unter **System › Konfiguration › Services › ACME**.

Hält Relais an, läuft Mailcow normal weiter. Nur `relais.example.com` antwortet dann mit einem Fehler.

## Neben Stalwart

Stalwart nimmt Port 443 meist selbst, für seine Oberfläche und JMAP. Zwei Programme können sich den Port nicht teilen. Stell deshalb einen [eigenen Webserver](#eigener-webserver) davor, der beide Namen verteilt: `mail.example.com` geht an Stalwart, `relais.example.com` an Relais. Mit Caddy sieht das so aus, wenn die Oberfläche von Stalwart auf Port 8080 lauscht:

```
mail.example.com {
	reverse_proxy 127.0.0.1:8080
}

relais.example.com {
	reverse_proxy 127.0.0.1:8095
}
```

Die Mail-Ports wie 25, 465 und 993 bleiben direkt bei Stalwart. Willst du nichts umbauen, öffnest du Relais über einen [SSH-Tunnel](#ssh-tunnel).

## Eigener Webserver

Leite deine Domain auf `http://127.0.0.1:8095` weiter und trag das in die [`.env`](env.md) ein:

```ini
PUBLIC_URL=https://relais.example.com
TRUST_PROXY=true
```

Dein Webserver muss den Hostnamen, die Adresse des Besuchers und das Protokoll weitergeben. In diesen Beispielen ist das schon drin.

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

Du brauchst die Module `ssl`, `proxy`, `proxy_http` und `headers`.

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

### Traefik, Nginx Proxy Manager und andere in Docker

Läuft dein Webserver selbst in einem Container, erreicht er `127.0.0.1` des Servers nicht. Bring beide in ein gemeinsames Netz. Heißt das Netz deines Webservers `proxy`, legst du neben die `compose.yaml` eine `compose.override.yaml`:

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

Nach `docker compose up -d` leitest du die Domain auf `http://relais:8095` weiter.

## SSH-Tunnel

Ohne Domain ist Relais nur auf dem Server selbst offen. Von deinem Rechner aus holst du es dir über SSH:

```sh
ssh -L 8095:127.0.0.1:8095 emi@dein-server
```

Solange das Fenster offen ist, erreichst du Relais unter `http://127.0.0.1:8095`. Das geht auch mit dem Terminal von Windows.

## Prüfen, ob es klappt

```sh
curl https://relais.example.com/healthz
```

Kommt `{"ok":true}` zurück, ist die Verbindung in Ordnung.

| Was passiert                                            | Woran es liegt                                                                                                                                                                              |
| ------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Fehler 502                                              | Relais läuft nicht oder dein Webserver erreicht es nicht. `sudo relais status` zeigt den Zustand.                                                                                           |
| Der Browser warnt vor dem Zertifikat                    | Die Domain zeigt noch nicht auf den Server, oder Port 80 ist von außen zu. Bei Mailcow dauert es nach dem Eintragen ein paar Minuten, den Verlauf zeigt `docker compose logs acme-mailcow`. |
| „Zu viele Versuche“, obwohl du dich nicht vertippt hast | `TRUST_PROXY` steht auf `false`. Relais hält dann alle Besucher für denselben.                                                                                                              |
