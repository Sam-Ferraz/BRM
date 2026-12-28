-- Privacidade do compromisso: o dono escolhe se os colegas veem o nome.
--
--   FALSE = colegas veem o nome e o horario
--   TRUE  = colegas (inclusive gestor) veem so "Ocupado" no horario
--   NULL  = criado antes desta escolha existir: colegas veem "Ocupado" e o
--           admin continua vendo o nome na agenda do time, como ja via
--
-- Aditiva: nenhum dado existente e alterado.
ALTER TABLE calendar_events ADD COLUMN IF NOT EXISTS hide_title BOOLEAN NULL;
