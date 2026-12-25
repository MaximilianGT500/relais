#!/bin/sh
if [ "$(id -u)" -eq 0 ]; then
  find /data ! -user node -exec chown -h node:node {} + 2>/dev/null
  export HOME=/home/node
  exec setpriv --reuid=node --regid=node --init-groups --inh-caps=-all --no-new-privs entrypoint.sh "$@"
fi
chmod 700 /data 2>/dev/null
exec "$@"
