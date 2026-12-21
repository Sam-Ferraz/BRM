#!/usr/bin/env bash
# sync-landing.sh — sincroniza todos os arquivos de landing/ pro servidor.
#
# Roda APENAS no servidor de producao (Hetzner) onde a landing esta
# instalada em /var/www/brm-landing. Uso:
#
#   cd /opt/brm/deploy/subdomain
#   sudo ./sync-landing.sh
#
# Faz:
#   1. Pull mais recente da trunk (garante landing/ atualizada)
#   2. rsync landing/ -> /var/www/brm-landing/
#   3. nginx -t + reload (se mudanca em .conf tambem)
#
# NAO mexe no vhost — se precisar atualizar .conf, rode setup-subdomain.sh
# (one-shot) ou copie manualmente.

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
LANDING_DIR="/var/www/brm-landing"
REPO_DIR="/opt/brm"

if [ "$(id -u)" -ne 0 ]; then
  echo "Precisa rodar como root (sudo ./sync-landing.sh)" >&2
  exit 1
fi

if [ ! -d "$LANDING_DIR" ]; then
  echo "ERRO: $LANDING_DIR nao existe. Rode setup-subdomain.sh primeiro." >&2
  exit 1
fi

echo "[1/3] Atualizando repo em $REPO_DIR..."
cd "$REPO_DIR"
git fetch origin trunk --quiet
git reset --hard origin/trunk --quiet

echo "[2/4] Sincronizando landing/ -> $LANDING_DIR..."
rsync -av --delete "$SCRIPT_DIR/landing/" "$LANDING_DIR/"

# Paginas legais moram em public/ (servidas pela plataforma em app.brm.tec.br).
# Copiamos as mesmas para a landing para que https://brm.tec.br/privacy.html e
# /terms.html devolvam o documento de verdade. Sem isso o nginx da landing cai
# no fallback e devolve a propria index.html com HTTP 200 — quem abrisse o
# endereco (um cliente, ou o revisor da verificacao do Google) veria a pagina
# de vendas no lugar do documento. Um arquivo so, copiado, nunca dois editados.
echo "[3/4] Copiando paginas legais de public/ -> $LANDING_DIR..."
for doc in privacy.html terms.html; do
  if [ -f "$REPO_DIR/public/$doc" ]; then
    cp "$REPO_DIR/public/$doc" "$LANDING_DIR/$doc"
    echo "      $doc OK"
  else
    echo "      AVISO: $REPO_DIR/public/$doc nao encontrado" >&2
  fi
done

chown -R www-data:www-data "$LANDING_DIR"

echo "[4/4] Testando config do nginx..."
nginx -t

echo "OK — landing atualizada. Teste em https://brm.tec.br"
echo "     Confira tambem https://brm.tec.br/privacy.html e /terms.html"
