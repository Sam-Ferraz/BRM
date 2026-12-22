# Pendências: e-mail do domínio e verificação do Google

**Aberto em:** 21/12/2026
**Revisar até:** 19/02/2027 (60 dias)

Documento de acompanhamento. Marque `[x]` conforme for fazendo.

---

## Estado atual

### O que já está resolvido (21/12/2026)

- [x] App OAuth do BRM **publicado em produção** no Google Cloud. Acabou o
      limite de testadores e acabou a expiração de 7 dias do token. O corretor
      conecta a agenda e a conexão não cai mais sozinha.
- [x] Branding preenchida: página inicial, política de privacidade, termos de
      serviço, domínio autorizado `brm.tec.br`.
- [x] Termos de Serviço criados (`public/terms.html`) — não existiam.
- [x] Política de privacidade corrigida: passou a declarar **Anthropic** e
      **OpenAI**, que recebem o texto das conversas e os áudios do atendimento
      e não estavam listados; ganhou a cláusula de Uso Limitado das APIs do
      Google; domínio de produção corrigido para `app.brm.tec.br`.
- [x] Links legais do rodapé da landing, que eram `href="#"`, agora funcionam.
- [x] Fonte Inter passou a ser servida pelo próprio servidor. A landing não
      carrega mais nada de terceiros, então a frase "não há rastreamento" da
      política virou literalmente verdade.

Projeto no Google Cloud: **"My First Project"** (`just-student-501603-k6`),
conta dona **suite.s.2024@gmail.com**.

### O que está quebrado

**1. O domínio não recebe e-mail nenhum.** `brm.tec.br` não tem registro MX.
`contato@brm.tec.br`, que está no rodapé da landing no ar, não existe — quem
escrever pra lá recebe erro de volta.

**2. O BRM não envia e-mail em produção.** `RESEND_API_KEY` e `EMAIL_FROM` não
estão no `.env` de produção. Sem a chave o código **lança erro**, não falha em
silêncio. Três fluxos dependem disso:

| Fluxo | Arquivo |
|---|---|
| "Esqueci minha senha" | `server/services/password-service.ts:97` |
| Criar conta / novo usuário ("defina sua senha") | `server/services/account-service.ts:121` |
| Aviso de interesse de compra vindo da landing | `server/routes/checkout-routes.ts:68` |

> **Confirmar antes de agir.** O `.env` pode não ser a única fonte — o systemd
> pode injetar variáveis por fora. Rode no servidor:
> ```bash
> systemctl list-units --type=service | grep -i brm
> sudo tr '\0' '\n' < /proc/$(systemctl show -p MainPID --value brm-prod)/environ \
>   | grep -E "^(EMAIL_FROM|RESEND_API_KEY)=" | sed 's/=.*/ = <definido>/'
> ```

---

## Bloco 1 — Fazer agora (destrava o resto)

- [x] **Rodar o sync da landing** (feito em 22/12/2026). `privacy.html` e
      `terms.html` passaram a devolver os documentos de verdade em
      `brm.tec.br`, e não mais a página de vendas.
      ```bash
      cd /opt/brm/staging
      git fetch origin trunk --quiet && git reset --hard origin/trunk --quiet
      cd deploy/subdomain
      sudo ./sync-landing.sh
      ```
      (É `/opt/brm/staging/...`, não `/opt/brm/...`. `/opt/brm` não é um
      repositório — é a pasta que contém os dois checkouts, `prod/` e
      `staging/`. A landing sai do checkout que acompanha a trunk.)

- [x] **Posse do domínio comprovada no Google Search Console** (22/12/2026).
      Propriedade `https://brm.tec.br/` criada na conta `suite.s.2024@gmail.com`
      — a mesma dona do projeto no Cloud, o que é obrigatório. Método: metatag
      `google-site-verification` no `<head>` da landing.
      **Não remova essa metatag** — tirar derruba a posse e, junto, a
      verificação da marca.

- [x] **Google Calendar configurado em produção** (22/12/2026). O `.env` de
      produção não tinha **nenhuma** variável do Google — por isso a agenda só
      funcionava em staging. Copiadas as credenciais do staging (é o mesmo
      cliente OAuth) e gravado o endereço de retorno de produção. No console do
      Google foram cadastrados os endereços de produção, que também não
      existiam:
      `https://app.brm.tec.br/api/google-calendar/callback` e a origem
      `https://app.brm.tec.br`.

- [ ] **A partir de 23/12/2026: repetir a verificação da marca.** O Google
      exige esperar 24h depois de comprovar a posse para os sistemas dele
      atualizarem. Caminho: Google Auth Platform → Branding → painel "Status da
      verificação" → **Ver problemas** → marcar *"Corrigi os problemas"* →
      Continuar.
      Efeito: o app passa a aparecer como **"BRM"** na tela de permissão, em vez
      de "brm.tec.br". **Não tira a tela amarela** — essa é a verificação
      seguinte.

- [ ] **29/12/2026: gravar o vídeo da verificação de acesso a dados.**
      É o que remove de vez o aviso *"O Google não verificou este app"*.
      - Gravação de tela de 2 a 3 minutos, feita pelo próprio Samuel. **Não
        precisa de cliente nenhum** — conta de teste serve.
      - Tem que mostrar, sem cortes: o clique em conectar dentro do BRM, a tela
        de permissão do Google inteira, e os eventos aparecendo no BRM.
      - **A tela de permissão do Google precisa estar em inglês** (há um
        seletor de idioma no rodapé dela). O BRM também tem versão em inglês.
      - Sobe no YouTube como **não listado**; o link vai no formulário.
      - Pré-requisito: a verificação da marca já ter passado. Antes disso a
        tela mostra "brm.tec.br" e o vídeo nasce reprovado.
      - Claude escreve o roteiro de cliques antes da gravação.

- [ ] **Avisar os corretores sobre a tela amarela** enquanto a análise do
      Google não sai. É problema de comunicação, não técnico: sem aviso prévio,
      o corretor lê "não seguro" e desiste de conectar.

- [ ] **Confirmar o estado real das variáveis de e-mail** (comando mais acima).

---

## Bloco 2 — Próximas semanas (um mexido só de DNS)

Tudo abaixo acontece no painel do **registro.br**. Faça de uma vez só.

- [ ] **Encaminhamento de e-mail** (serviço tipo ImprovMX, plano grátis: 1
      domínio, 25 endereços). Dois registros MX no registro.br e pronto:
      `suporte@brm.tec.br` e `contato@brm.tec.br` passam a cair no seu Gmail.
      Configure também o Gmail para **responder como** esses endereços.

- [ ] **Resend: chave + domínio verificado.** Siga `deploy/RESEND-EMAIL-SETUP.md`
      (já corrigido — ele mandava usar PM2, mas o BRM roda em systemd).
      São mais dois registros TXT no registro.br, SPF e DKIM.
      Atenção: `APP_URL` em produção é **`https://app.brm.tec.br`**, não
      `brm.tec.br`. Se apontar pra landing, o link de reset de senha quebra.

- [ ] **Testar os três fluxos quebrados** depois de configurar: criar uma conta
      de teste, pedir reset de senha, e disparar um interesse pela landing.

- [ ] **Pedir a verificação do Google** (só depois que o Bloco 1 estiver feito).
      Duas etapas: comprovar a posse de `brm.tec.br` no Google Search Console, e
      justificar o uso do escopo de agenda — o que normalmente inclui **gravar
      um vídeo** mostrando o corretor conectando a agenda dentro do BRM.
      Enquanto não sair, o corretor vê a tela amarela "o Google não verificou
      este app" e precisa clicar em Avançado → Acessar. Não bloqueia o uso.

---

## Bloco 3 — Dentro de 60 dias

- [ ] **Tirar as credenciais do WhatsApp de dentro da pasta de deploy.**
      Em produção elas moram em `/opt/brm/prod/auth/whatsapp/` (pastas `1` e
      `4`), e produção **não tem** a variável `WHATSAPP_AUTH_DIR` — o staging
      tem. Um deploy que limpe a pasta leva as credenciais junto, e aí todos os
      corretores precisam ler QR code de novo. Isso já derrubou o BRM inteiro
      uma vez.
      Cuidado ao fazer: o destino tem que ser **diferente** do que o staging
      usa (`/opt/brm/shared/auth/whatsapp`). Se os dois apontarem para a mesma
      pasta, as duas instâncias brigam pela mesma sessão do WhatsApp.
      Ordem correta: copiar o conteúdo atual para o destino novo **antes** de
      definir a variável, senão a sessão se perde.

- [ ] **DMARC.** Depois que SPF e DKIM estiverem no ar, publique DMARC.
      Sem ele qualquer um pode mandar e-mail se passando por `@brm.tec.br`.
      Num CRM imobiliário isso é vetor de golpe direto: alguém manda "segue o
      boleto do sinal do apartamento" com o seu domínio no remetente e o cliente
      paga. Comece em `p=none` para observar, leia os relatórios por algumas
      semanas, depois endureça para `p=quarantine`.

- [ ] **Separar os endereços por função** antes de virar bagunça:
      `contato@` (landing), `suporte@` (cliente que já usa) e um terceiro só
      para e-mails automáticos (`notificacoes@`). O endereço automático pode ser
      um que ninguém lê — mas o campo de resposta tem que apontar para um que
      alguém lê, senão o cliente responde o "defina sua senha" e cai no vazio.

- [ ] **Olhar a entregabilidade no Resend** uma vez por mês. Ele mostra quantos
      e-mails voltaram e quantos foram marcados como spam. Reputação de domínio
      cai rápido e demora para recuperar.

- [ ] **Avaliar sair do encaminhamento para caixa postal de verdade** — só
      quando houver mais de uma pessoa no suporte. Encaminhamento não resolve
      duas pessoas na mesma caixa, nem saber quem já respondeu o quê.
      Zoho Mail é grátis até 5 contas (sem IMAP/POP no plano grátis).

---

## Decisões que ficaram em aberto

**Qual e-mail é o oficial.** Hoje existem três em uso: `contato@brm.tec.br`
(rodapé da landing, não funciona), `sferraz.professional@gmail.com` (política de
privacidade) e `suite.s.2024@gmail.com` (contato do desenvolvedor no Google).
Escolher um e uniformizar.

**Google Workspace.** É a única forma de fazer aparecer um endereço
`@brm.tec.br` na tela de permissão do Google — aquele campo é uma lista fechada
que só aceita a conta Google dona do projeto ou um Grupo do Google. Custa por
usuário/mês. **Não resolve nenhum problema real de hoje**; entra na conta só se
o Gmail naquela tela passar a incomodar de verdade.

**Revisão jurídica dos Termos de Serviço.** Foram escritos com base no que o
sistema realmente faz, sem inventar nada (inclusive a cláusula de foro ficou de
fora por não haver como saber a comarca). Mas não houve revisão de advogado.
Antes de valer como contrato com cliente pagante, vale alguém da área ler.
