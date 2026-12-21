/**
 * Reaplica os remendos de `patches/` depois de cada instalação de pacotes.
 *
 * Hoje há um só: o Baileys declara ao WhatsApp, fixo no código, que NÃO
 * aceita histórico de chamadas (`supportCallLogHistory: false`). Com isso o
 * WhatsApp não envia o registro das ligações feitas pelo celular — medido no
 * servidor, com o canal de sincronização já comprovadamente funcionando.
 * O WhatsApp Web declara o contrário, e por isso mostra essas ligações.
 *
 * Por que um script em vez de chamar `patch-package` direto no postinstall:
 * se o remendo falhar, o `npm ci` do deploy falharia junto e a publicação
 * inteira pararia por causa de um recurso acessório. Aqui o erro é gritado
 * no log e a instalação segue — o BRM sobe sem o registro de ligação feita,
 * que é muito melhor do que não subir.
 */
import { spawnSync } from 'node:child_process'

const resultado = spawnSync('npx', ['patch-package'], {
  stdio: 'inherit',
  shell: process.platform === 'win32',
})

if (resultado.status !== 0) {
  console.warn(
    '\n[patches] AVISO: os remendos de patches/ NAO foram aplicados.\n' +
      '[patches] O BRM funciona, mas o registro de ligacoes FEITAS pelo celular\n' +
      '[patches] deixa de chegar. Verifique se os remendos ainda batem com a\n' +
      '[patches] versao instalada da biblioteca (provavel apos atualizar o Baileys).\n'
  )
}

// Sempre sai com sucesso: remendo que falha nao pode impedir o deploy.
process.exit(0)
