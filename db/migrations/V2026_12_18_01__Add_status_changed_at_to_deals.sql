-- "Há quantos dias este negócio está nesta etapa?" (pedido do usuário em
-- 2026-12-18, card do Kanban de Negócios).
--
-- Por que uma coluna nova e não `updated_at`: updated_at muda a CADA edição
-- do negócio — trocar o telefone, corrigir o VGV, ajustar o imóvel, a
-- sincronização em cascata de syncPhoneByClientName. Usar updated_at faria o
-- contador zerar sozinho sem o negócio ter saído do lugar, e o número ficaria
-- mentiroso justamente nos casos que importam (negócio parado há meses que
-- alguém abriu pra editar uma vírgula).
--
-- `status_changed_at` só se move quando o status REALMENTE muda (ver o
-- CASE ... IS DISTINCT FROM no DealRepository).

ALTER TABLE deals
  ADD COLUMN IF NOT EXISTS status_changed_at TIMESTAMP;

-- Backfill dos negócios que já existem. Não há histórico de movimentação na
-- base, então COALESCE(updated_at, created_at) é a MELHOR ESTIMATIVA
-- disponível — e é só uma estimativa: pra um negócio editado ontem mas parado
-- na mesma etapa há 3 meses, vai mostrar "1 dia".
--
-- A alternativa seria deixar NULL e não mostrar nada até a primeira
-- movimentação, o que faria o recurso parecer quebrado por semanas. A partir
-- da primeira mudança de etapa de cada negócio, o valor passa a ser exato.
UPDATE deals
   SET status_changed_at = COALESCE(updated_at, created_at)
 WHERE status_changed_at IS NULL;

-- Negócios criados daqui pra frente já nascem com a data preenchida.
ALTER TABLE deals
  ALTER COLUMN status_changed_at SET DEFAULT CURRENT_TIMESTAMP;
