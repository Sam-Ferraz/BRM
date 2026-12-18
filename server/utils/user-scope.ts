/**
 * Resolve o filtro "por corretor" dos gráficos do BI.
 *
 * Regra de segurança: quem NÃO tem visão geral da operação (ou seja, não é
 * admin nem gerente) não consegue espiar os números de outro corretor
 * passando `?userId=` na mão. Nesse caso o filtro é forçado pra ele mesmo em
 * vez de devolver erro — o gráfico continua funcionando, só não vaza dado.
 *
 * Ausência de filtro (`undefined`) significa "a conta inteira", que é o
 * comportamento que os gráficos sempre tiveram. Isso é de propósito: este
 * helper ADICIONA a possibilidade de filtrar, não restringe quem via tudo.
 */

const ROLES_COM_VISAO_GERAL = new Set(['admin', 'manager'])

export function resolveUserScope(
  raw: unknown,
  requester: { userId: number; role: string }
): number | undefined {
  // 'all' e vazio são as formas de dizer "sem filtro, conta inteira"
  if (raw === undefined || raw === null || raw === '' || raw === 'all') return undefined
  if (typeof raw !== 'string') return undefined

  const parsed = Number(raw)
  if (!Number.isInteger(parsed) || parsed <= 0) return undefined

  if (ROLES_COM_VISAO_GERAL.has(requester.role)) return parsed
  return requester.userId
}
