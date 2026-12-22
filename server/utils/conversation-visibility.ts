/**
 * Quem ve quais conversas do WhatsApp:
 *  - Corretor (e demais papeis sem gestao): todas as SUAS, com ou sem negocio.
 *  - Gestor (admin e gerente): so conversas de contatos com negocio criado.
 *    Admin ve as de todos os usuarios da conta; gerente, as proprias.
 */
const MANAGEMENT_ROLES = new Set(['admin', 'manager'])

export function seesOnlyDealConversations(role: string): boolean {
  return MANAGEMENT_ROLES.has(role)
}

/**
 * Acesso a UMA conversa (abrir, responder, apagar). A propria e sempre
 * permitida: o gestor pode abrir um contato sem negocio pela aba Contatos.
 */
export function canAccessConversation(
  viewer: { userId: number; role: string },
  conversation: { owner_user_id: number; deal_exists?: boolean },
): boolean {
  if (conversation.owner_user_id === viewer.userId) return true
  return viewer.role === 'admin' && conversation.deal_exists === true
}
