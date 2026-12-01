-- Catálogo de módulos vendaveis + vínculo com accounts.
--
-- Estrategia "monte seu plano": o visitante na landing marca checkboxes
-- com os modulos que quer, preco atualiza client-side, e no checkout o
-- backend cria a account+user admin ativando so esses modulos.
--
-- O preco base da conta (mensalidade minima) e tambem um modulo com
-- is_base=TRUE. Sempre vem ativo. Sem is_base, qualquer modulo e add-on
-- opcional, cobrado alem do base.

CREATE TABLE IF NOT EXISTS modules (
  id                SERIAL PRIMARY KEY,
  slug              VARCHAR(50) UNIQUE NOT NULL,
  name              VARCHAR(100) NOT NULL,
  description       TEXT,
  -- Preco mensal em centavos. Default 0 = defino depois no admin.
  price_cents       INTEGER NOT NULL DEFAULT 0,
  -- is_base = parte do pacote base da assinatura (nao e add-on).
  -- Exatamente 1 modulo deve ter is_base=TRUE pra ser o pacote minimo
  -- obrigatorio (enforced na app layer, nao no banco, pra permitir setup).
  is_base           BOOLEAN NOT NULL DEFAULT FALSE,
  -- active = aparece na landing e pode ser escolhido. Inativo fica no
  -- catalogo mas nao e oferecido (ex: modulo descontinuado).
  active            BOOLEAN NOT NULL DEFAULT TRUE,
  display_order     INTEGER NOT NULL DEFAULT 0,
  created_at        TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at        TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_modules_active_order
  ON modules (active, display_order);

-- Modulos ativos por conta. Historicamente trackeamos quando foi
-- ativado/desativado (soft via disabled_at) pra poder prorratar cobranca.
CREATE TABLE IF NOT EXISTS account_modules (
  id            SERIAL PRIMARY KEY,
  account_id    INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  module_id     INTEGER NOT NULL REFERENCES modules(id) ON DELETE CASCADE,
  enabled_at    TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  disabled_at   TIMESTAMP,
  UNIQUE (account_id, module_id)
);

CREATE INDEX IF NOT EXISTS idx_account_modules_account
  ON account_modules (account_id) WHERE disabled_at IS NULL;

-- Seed inicial: modulos candidatos com preco R$ 0 (Sam preenche no admin).
-- Primeiro: o base. Demais sao add-ons.
INSERT INTO modules (slug, name, description, price_cents, is_base, active, display_order)
VALUES
  ('core', 'BRM Core', 'Gestao de negocios, clientes, atendimentos e imoveis. Pacote base obrigatorio.', 0, TRUE, TRUE, 0),
  ('whatsapp', 'Chat WhatsApp', 'Conversas WhatsApp integradas, por sessao Baileys ou Cloud API.', 0, FALSE, TRUE, 10),
  ('ai_summary', 'Resumo automatico com IA', 'A cada pausa de 15min na conversa, gera resumo automatico do atendimento via Claude Haiku. Reduz tempo de registro manual.', 0, FALSE, TRUE, 20),
  ('google_calendar', 'Google Calendar', 'Sincronizacao unidirecional dos eventos do Google Calendar do corretor na agenda do BRM.', 0, FALSE, TRUE, 30),
  ('analytics_advanced', 'Analytics avancado', 'Paineis analiticos avancados: previsao de VGV, taxa de conversao por etapa do funil, atribuicao de origem de lead.', 0, FALSE, TRUE, 40),
  ('leads_capture', 'Captura de leads', 'Integracao com Meta Ads e webhooks genericos para importar leads automaticamente.', 0, FALSE, TRUE, 50),
  ('multi_user', 'Multiplos usuarios', 'Adicionar corretores extras na conta (alem do admin). Cobrado por seat adicional.', 0, FALSE, TRUE, 60)
ON CONFLICT (slug) DO NOTHING;

-- Trigger pra atualizar updated_at em modules
CREATE OR REPLACE FUNCTION update_modules_updated_at()
RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at = CURRENT_TIMESTAMP;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_modules_updated_at ON modules;
CREATE TRIGGER trg_modules_updated_at
BEFORE UPDATE ON modules
FOR EACH ROW
EXECUTE FUNCTION update_modules_updated_at();
