# _archive — arquivos legados fora de uso

Arquivos aqui **NÃO são usados** em nenhum deploy, build ou dev atual.
Movidos pra cá em 2026-12-07 durante limpeza.

## O que tem aqui e por quê

### AWS CloudFormation (`cloudformation/`)
Infra da arquitetura AWS ECS Fargate antiga (sa-east-1). Hoje o BRM roda em
Hetzner com systemd — nada de AWS.

### Docker (`Dockerfile`, `docker-compose*.yml`, `docker-build.sh`, `Makefile`)
Era Docker Swarm pré-migração pra Hetzner. Hoje o servidor usa systemd
(`brm-staging.service`, `brm-prod.service`), não containers.

### `deploy.sh`
Script Docker Swarm do deploy antigo. O GitHub Actions ainda chama
`/opt/brm/deploy.sh` no servidor, mas esse arquivo **do servidor é diferente**
e mantido lá manualmente.

### `DEPLOYMENT.md`
Documentação da arquitetura AWS obsoleta.

### `run_local.sh`
Script Linux pra rodar o app via `docker run` — não usamos Docker mais.

### `start-brm.bat`, `stop-brm.bat`
Scripts dev local Windows. Sam não usa dev local — só trabalha em staging.

## Posso apagar isto?

Sim, se quiser. Está aqui como seguro extra — o git history preserva tudo
de qualquer jeito. Dá pra deletar a pasta inteira num futuro commit.
