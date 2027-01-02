#!/usr/bin/env bash
set -eu
if [ "$(git branch --show-current)" != "dev" ]; then
  echo "Para iniciar a homologação, abra a branch dev."
  exit 0
fi
umask 077
nohup node backend/server.js --homologacao </dev/null >"$HOME/cimento-dev.log" 2>&1 &
pid=$!
for i in {1..30}; do
  if ! kill -0 "$pid" 2>/dev/null; then break; fi
  if curl -fsS --max-time 2 http://127.0.0.1:8780/healthz >/dev/null 2>&1; then
    echo "Cimento e Cia disponível na porta 8780."
    exit 0
  fi
  sleep 1
done
echo "Falha ao iniciar. Confira ~/cimento-dev.log."
exit 1
