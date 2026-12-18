-- Tipo da mensagem e duração da ligação.
--
-- O provider (Baileys) já classificava cada ligação em call_missed /
-- call_short / call_answered e media a duração, mas a tabela `messages` não
-- tinha onde guardar isso: o repository gravava só content e media_url. O tipo
-- morria na camada de serviço, depois de decidir se a ligação contava como
-- atendimento.
--
-- Consequência: a ligação virava um balão de texto comum ("📞 Ligação de voz
-- — 8s") e não havia como contá-la sem ler string, nem como desenhar o card
-- de chamada igual ao do WhatsApp Web.
--
-- media_type guarda também image/audio/video/document, que hoje são deduzidos
-- pela extensão do arquivo em media_url — dedução que falha em arquivo sem
-- extensão. Passam a ser explícitos daqui pra frente.

ALTER TABLE messages
  ADD COLUMN IF NOT EXISTS media_type        VARCHAR(20),
  ADD COLUMN IF NOT EXISTS call_duration_sec INTEGER;

-- Recupera as ligações já registradas. Elas estão gravadas como texto, com o
-- prefixo 📞 que o provider monta, então dá pra reclassificar sem perder o
-- histórico — senão a contagem de ligações começaria do zero.
--
-- A duração NÃO é extraída do texto: o parsing de "1min 5s" em SQL erra mais
-- do que acerta. Fica NULL no histórico, e a tela usa o `content`, que já traz
-- o rótulo pronto. Só as ligações novas terão a duração em número.
UPDATE messages
   SET media_type = CASE
         WHEN content LIKE '%Nao atendida%' OR content LIKE '%Não atendida%'
           OR content LIKE '%Perdida%'   THEN 'call_missed'
         WHEN content LIKE '%Atendida %s%' THEN 'call_short'
         ELSE 'call_answered'
       END
 WHERE media_type IS NULL
   AND content LIKE '📞%';

-- O gráfico de atendimento conta ligações por dia dentro de um período, e a
-- conversa carrega as chamadas de um contato. Os dois caminhos passam por
-- media_type, e só as mensagens de chamada interessam — daí o índice parcial,
-- que fica pequeno mesmo numa base com milhões de mensagens de texto.
CREATE INDEX IF NOT EXISTS idx_messages_calls
  ON messages (account_id, sent_at)
  WHERE media_type IN ('call_missed', 'call_short', 'call_answered');
