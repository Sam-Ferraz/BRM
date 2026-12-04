-- Modulo WA + IA de Pre-Atendimento (Fase 1 MVP).
--
-- DECISAO DE ARQUITETURA (2026-12-04): nao criar tabela paralela de sessoes
-- WhatsApp. A infra existente (whatsapp_sessions + WhatsAppSessionRepository
-- + providers Baileys/CloudApi) ja suporta tudo. O chip da IA e representado
-- por um USER VIRTUAL por account com role='ai_agent', que possui sua propria
-- entrada em whatsapp_sessions reusando 100% da infra de conexao.
--
-- Fica no mesmo servidor por 30 dias (reavaliar em 2026-12-19).

-- ===========================================================================
-- ai_agent_configs: configuracao da IA de pre-atendimento por account.
-- Uma por conta (UNIQUE). Cliente edita em /config/ai-pre-atendimento.
-- ===========================================================================
CREATE TABLE IF NOT EXISTS ai_agent_configs (
  id                SERIAL PRIMARY KEY,
  account_id        INTEGER NOT NULL UNIQUE REFERENCES accounts(id) ON DELETE CASCADE,
  -- Se FALSE, mesmo com chip conectado a IA nao responde (modo "pausa").
  enabled           BOOLEAN NOT NULL DEFAULT FALSE,
  -- user_id do usuario virtual 'ai_agent' que possui o chip. Criado em app layer
  -- quando o modulo e ativado (ModuleService.activateForAccount).
  agent_user_id     INTEGER REFERENCES users(id) ON DELETE SET NULL,
  agent_name        VARCHAR(50) NOT NULL DEFAULT 'Atendente',
  -- Prompt base configuravel pelo cliente. UI oferece template editavel.
  system_prompt     TEXT NOT NULL,
  -- Contexto do negocio injetado no prompt: imobiliaria, regiao, faixa, diferenciais.
  business_context  TEXT,
  -- Regras de handoff (quando repassar pro corretor). Array de objetos:
  --   [{"trigger": "cliente_pede_visita", "action": "handoff"},
  --    {"trigger": "mensagens_count_gt", "value": 10, "action": "handoff"}]
  -- Fase 1: cliente ja pode cadastrar, mas handoff ainda e manual (corretor
  -- clica "assumir"). Regras entram em vigor na Fase 2.
  handoff_rules     JSONB NOT NULL DEFAULT '[]'::jsonb,
  -- Horario de atendimento. Fora dele, IA responde mensagem de "fora de horario".
  -- NULL = 24/7.
  --   {"mon":["09:00","18:00"], "tue":[...], "sat":null, ...}
  business_hours    JSONB,
  model             VARCHAR(50) NOT NULL DEFAULT 'claude-haiku-5-5',
  temperature       NUMERIC(3,2) NOT NULL DEFAULT 0.7,
  created_at        TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
  updated_at        TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
);

-- ===========================================================================
-- Flag ai_managed na tabela conversations existente.
-- Quando TRUE, a IA de pre-atendimento esta cuidando dessa conversa.
-- Quando corretor assume, vira FALSE e ai_handoff_at marca o momento.
-- ===========================================================================
ALTER TABLE conversations
  ADD COLUMN IF NOT EXISTS ai_managed BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE conversations
  ADD COLUMN IF NOT EXISTS ai_handoff_at TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS idx_conversations_ai_managed
  ON conversations (ai_managed) WHERE ai_managed = TRUE;

-- Trigger updated_at.
CREATE OR REPLACE FUNCTION update_ai_agent_configs_updated_at()
RETURNS TRIGGER AS $$
BEGIN NEW.updated_at = CURRENT_TIMESTAMP; RETURN NEW; END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_ai_agent_configs_updated_at ON ai_agent_configs;
CREATE TRIGGER trg_ai_agent_configs_updated_at
BEFORE UPDATE ON ai_agent_configs
FOR EACH ROW EXECUTE FUNCTION update_ai_agent_configs_updated_at();

-- ===========================================================================
-- Novo modulo no catalogo vendavel.
-- DIFERENTE de 'whatsapp' (so conexao chat pro corretor) e de 'ai_summary'
-- (resumo pos-conversa). Este e o agente que RESPONDE o cliente ativamente.
-- ===========================================================================
INSERT INTO modules (slug, name, description, price_cents, is_base, active, display_order)
VALUES
  ('ai_pre_atendimento',
   'IA de Pre-Atendimento',
   'Agente de IA atende seus leads no WhatsApp 24/7: responde duvidas, qualifica interesse, consulta imoveis e agenda do corretor, e repassa quando o lead esta pronto pra conversar com humano.',
   0, FALSE, TRUE, 15)
ON CONFLICT (slug) DO NOTHING;
