-- O gráfico do BI passa a mostrar meta x realizado para as TRÊS métricas
-- (atendimentos, agendamentos e visitas), todas no mesmo padrão: barra cinza
-- = meta, barra colorida = realizado, percentual de atingimento em cima.
--
-- V2026_12_18_02 criou só `monthly_goal` (atendimentos). Aqui entram as
-- outras duas. Mantive o nome `monthly_goal` sem sufixo pra não quebrar o
-- que já foi gravado — ele continua sendo a meta de ATENDIMENTOS.
--
-- Todas nullable: NULL = sem meta, que é diferente de meta 0. Sem meta, a
-- barra cinza daquela métrica não é desenhada e não há percentual — melhor
-- do que mostrar 0% e parecer que o corretor falhou.

ALTER TABLE users
  ADD COLUMN IF NOT EXISTS monthly_goal_schedules INTEGER,
  ADD COLUMN IF NOT EXISTS monthly_goal_visits    INTEGER;

ALTER TABLE users DROP CONSTRAINT IF EXISTS users_monthly_goal_schedules_check;
ALTER TABLE users
  ADD CONSTRAINT users_monthly_goal_schedules_check
  CHECK (monthly_goal_schedules IS NULL OR monthly_goal_schedules >= 0);

ALTER TABLE users DROP CONSTRAINT IF EXISTS users_monthly_goal_visits_check;
ALTER TABLE users
  ADD CONSTRAINT users_monthly_goal_visits_check
  CHECK (monthly_goal_visits IS NULL OR monthly_goal_visits >= 0);
