-- Conserta a FK de deal_transfers.to_user_id.
--
-- A V2026_12_18_04 criou a coluna como NOT NULL com ON DELETE SET NULL — as
-- duas regras se contradizem: se o usuário for apagado, o Postgres tenta
-- gravar NULL numa coluna que não aceita NULL e o DELETE falha com erro de
-- constraint, em vez de uma mensagem clara.
--
-- O comportamento certo é RESTRICT: não deixar apagar um usuário que aparece
-- como destino de transferência. O histórico é prova de quem ficou com o
-- cliente — não pode perder o destino. Na prática o produto desativa usuário
-- (active = FALSE) em vez de apagar, então isso é uma trava de segurança,
-- não um fluxo do dia a dia.

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.table_constraints
     WHERE constraint_name = 'deal_transfers_to_user_id_fkey'
       AND table_name = 'deal_transfers'
  ) THEN
    ALTER TABLE deal_transfers DROP CONSTRAINT deal_transfers_to_user_id_fkey;
  END IF;
END $$;

ALTER TABLE deal_transfers
  ADD CONSTRAINT deal_transfers_to_user_id_fkey
  FOREIGN KEY (to_user_id) REFERENCES users(id) ON DELETE RESTRICT;
