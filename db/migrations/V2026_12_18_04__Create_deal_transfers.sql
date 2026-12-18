-- Transferência de Negócio entre pessoas da equipe — o fluxo do SDR, que
-- qualifica o cliente e passa pro corretor fechar.
--
-- Até aqui `deals.user_id` era definido na criação e NUNCA mudava: quem
-- cadastrou ficava dono pra sempre. Não havia como o SDR entregar o cliente.
--
-- Por que uma tabela de histórico e não só trocar o user_id: numa imobiliária
-- "quem passou o cliente pra quem" decide comissão. Sem registro, a troca é
-- invisível e vira discussão sem prova. Cada transferência fica gravada com
-- origem, destino, quem executou e quando.

CREATE TABLE IF NOT EXISTS deal_transfers (
  id             SERIAL PRIMARY KEY,
  account_id     INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  deal_id        INTEGER NOT NULL REFERENCES deals(id)    ON DELETE CASCADE,

  -- Quem era o dono antes. Nullable porque negócio antigo pode estar sem dono.
  from_user_id   INTEGER REFERENCES users(id) ON DELETE SET NULL,
  -- Quem passou a ser o dono.
  to_user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE SET NULL,
  -- Quem APERTOU o botão: pode ser o próprio SDR, um gerente ou o admin.
  -- Guardado separado de from/to porque gerente transfere entre terceiros.
  performed_by   INTEGER REFERENCES users(id) ON DELETE SET NULL,

  note           TEXT,
  created_at     TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- A consulta natural é "histórico deste negócio, mais recente primeiro".
CREATE INDEX IF NOT EXISTS idx_deal_transfers_deal
  ON deal_transfers (deal_id, created_at DESC);

-- E "o que entrou pra este corretor", pra futura tela de recebidos.
CREATE INDEX IF NOT EXISTS idx_deal_transfers_to_user
  ON deal_transfers (account_id, to_user_id, created_at DESC);
