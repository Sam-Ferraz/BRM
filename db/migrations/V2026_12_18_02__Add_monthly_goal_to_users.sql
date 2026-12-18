-- Meta mensal de atendimentos por corretor (decisão do usuário em
-- 2026-12-18). Alimenta o card "Meta" no BI, ao lado de Realizados.
--
-- Por que no usuário e não na conta: o BI tem filtro por corretor. Com a meta
-- individual, filtrar por "João" mostra a meta do João; em "Todos os
-- corretores" o card soma as metas da equipe. Uma meta única da imobiliária
-- não acompanharia o filtro e o card ficaria comparando laranja com maçã.
--
-- NULL = corretor sem meta definida. Diferente de 0 ("meta zero"), e é o que
-- todo mundo vai ter até o admin preencher — por isso a coluna é nullable e
-- a soma usa COALESCE.

ALTER TABLE users
  ADD COLUMN IF NOT EXISTS monthly_goal INTEGER;

-- Meta negativa não existe. Deixa o banco recusar em vez de confiar só na
-- validação da aplicação.
ALTER TABLE users DROP CONSTRAINT IF EXISTS users_monthly_goal_check;
ALTER TABLE users
  ADD CONSTRAINT users_monthly_goal_check
  CHECK (monthly_goal IS NULL OR monthly_goal >= 0);
