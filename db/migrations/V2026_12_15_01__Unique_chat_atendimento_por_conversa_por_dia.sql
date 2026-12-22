-- Regra de negocio (2026-12-15): 1 atendimento automatico por CONVERSA por
-- DIA-CALENDARIO (America/Sao_Paulo). Nao importa quantas idas e voltas
-- houve: conversou no dia, conta 1.
--
-- Ate agora isso era garantido SO em codigo (ChatService consulta
-- findChatOfConversationOnDay antes de inserir). Entre o SELECT e o INSERT
-- existe uma janela: duas mensagens que chegam quase juntas — tipico de
-- WhatsApp, cliente manda e corretor responde na sequencia — passam as duas
-- pela verificacao e inserem dois atendimentos da mesma conversa no mesmo
-- dia. O indicador entao mostra numero maior que o atendimento real.
--
-- Aqui a regra passa a ser do BANCO. Indice PARCIAL: vale so pros
-- atendimentos gerados automaticamente a partir de conversa
-- (origin='whatsapp' AND type='chat' AND conversation_id NOT NULL).
-- Registro manual do corretor, visita, agendamento e ligacao NAO sao
-- afetados — continuam podendo repetir no mesmo dia, como hoje.
--
-- A expressao de dia e a mesma ja usada em findChatOfConversationOnDay e nos
-- graficos, pra virada do dia bater nos tres lugares. `created_at` e
-- timestamp sem timezone guardando UTC, entao as duas conversoes sao
-- IMMUTABLE e podem indexar.

-- ===========================================================================
-- 1. Se alguma duplicata do dia estava marcada como realizada, a linha que
--    vai sobreviver (a mais antiga) herda answered=true. Sem isso a limpeza
--    do passo 2 poderia apagar a unica linha que registrava o atendimento
--    como feito.
-- ===========================================================================
UPDATE appointments alvo
   SET answered = true,
       updated_at = CURRENT_TIMESTAMP
 WHERE alvo.origin = 'whatsapp'
   AND alvo.type = 'chat'
   AND alvo.conversation_id IS NOT NULL
   AND alvo.answered IS DISTINCT FROM true
   AND EXISTS (
     SELECT 1
       FROM appointments irmao
      WHERE irmao.account_id = alvo.account_id
        AND irmao.conversation_id = alvo.conversation_id
        AND irmao.origin = 'whatsapp'
        AND irmao.type = 'chat'
        AND irmao.answered = true
        AND (irmao.created_at AT TIME ZONE 'UTC' AT TIME ZONE 'America/Sao_Paulo')::date
          = (alvo.created_at  AT TIME ZONE 'UTC' AT TIME ZONE 'America/Sao_Paulo')::date
   );

-- ===========================================================================
-- 2. Remove as duplicatas, mantendo a MAIS ANTIGA de cada
--    (account, conversa, dia) — foi ela que marcou o momento real em que o
--    atendimento aconteceu. Sem esta limpeza o indice do passo 3 falha.
-- ===========================================================================
DELETE FROM appointments
 WHERE id IN (
   SELECT id FROM (
     SELECT id,
            ROW_NUMBER() OVER (
              PARTITION BY
                account_id,
                conversation_id,
                (created_at AT TIME ZONE 'UTC' AT TIME ZONE 'America/Sao_Paulo')::date
              ORDER BY created_at ASC, id ASC
            ) AS posicao
       FROM appointments
      WHERE origin = 'whatsapp'
        AND type = 'chat'
        AND conversation_id IS NOT NULL
   ) ranqueado
    WHERE posicao > 1
 );

-- ===========================================================================
-- 3. A trava.
-- ===========================================================================
CREATE UNIQUE INDEX IF NOT EXISTS uniq_atendimento_chat_conversa_dia
  ON appointments (
    account_id,
    conversation_id,
    ((created_at AT TIME ZONE 'UTC' AT TIME ZONE 'America/Sao_Paulo')::date)
  )
  WHERE origin = 'whatsapp'
    AND type = 'chat'
    AND conversation_id IS NOT NULL;
