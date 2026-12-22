#!/usr/bin/env bash
# sync-landing.sh — sincroniza todos os arquivos de landing/ pro servidor.
#
# Roda APENAS no servidor de producao (Hetzner) onde a landing esta
# instalada em /var/www/brm-landing. Uso:
#
#   cd /opt/brm/staging/deploy/subdomain
#   sudo ./sync-landing.sh
#
# Faz:
#   1. Atualiza o checkout a partir da trunk (so se ele estiver NA trunk)
#   2. rsync landing/ -> /var/www/brm-landing/
#   3. copia as paginas legais de public/
#   4. nginx -t
#
# NAO mexe no vhost — se precisar atualizar .conf, rode setup-subdomain.sh
# (one-shot) ou copie manualmente.
#
# Por que rodar a partir de /opt/brm/staging: /opt/brm nao e um repositorio,
# e so a pasta que contem os dois checkouts (prod/ e staging/). O checkout de
# staging e o que acompanha a trunk, que e o conteudo que queremos publicado.
# A landing e um site estatico unico — nao existe "landing de staging".

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
LANDING_DIR="/var/www/brm-landing"
# Raiz do repositorio e sempre dois niveis acima deste script
# (<repo>/deploy/subdomain/sync-landing.sh). Caminho fixo aqui ja quebrou uma
# vez: o script apontava para /opt/brm, que nao e repositorio nenhum.
REPO_DIR="$(cd "$SCRIPT_DIR/../.." && pwd)"

if [ "$(id -u)" -ne 0 ]; then
  echo "Precisa rodar como root (sudo ./sync-landing.sh)" >&2
  exit 1
fi

if [ ! -d "$LANDING_DIR" ]; then
  echo "ERRO: $LANDING_DIR nao existe. Rode setup-subdomain.sh primeiro." >&2
  exit 1
fi

echo "[1/4] Atualizando repo em $REPO_DIR..."
cd "$REPO_DIR"
# So atualiza se o checkout estiver na trunk. Em /opt/brm/prod o deploy e feito
# pelo GitHub Actions com aprovacao: um `git reset --hard` aqui passaria por
# cima disso e deixaria a arvore de producao fora de sincronia com o que esta
# rodando. Nesse caso sincronizamos o que ja existe no disco e avisamos.
BRANCH_ATUAL="$(git rev-parse --abbrev-ref HEAD 2>/dev/null || echo '?')"
if [ "$BRANCH_ATUAL" = "trunk" ]; then
  git fetch origin trunk --quiet
  git reset --hard origin/trunk --quiet
  echo "      checkout atualizado para origin/trunk"
else
  echo "      AVISO: checkout esta em '$BRANCH_ATUAL', nao na trunk." >&2
  echo "      Nao vou mexer no git. Sincronizando os arquivos como estao." >&2
fi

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
