import { describe, it, expect } from '@jest/globals'
import {
  canAccessConversation,
  seesOnlyDealConversations,
} from '../../utils/conversation-visibility.js'

const own = { owner_user_id: 1 }
const others = { owner_user_id: 2 }

describe('visibilidade de conversas', () => {
  it('gestor lista so conversas com negocio; corretor lista todas as suas', () => {
    expect(seesOnlyDealConversations('admin')).toBe(true)
    expect(seesOnlyDealConversations('manager')).toBe(true)
    expect(seesOnlyDealConversations('broker')).toBe(false)
    expect(seesOnlyDealConversations('sdr')).toBe(false)
  })

  it('corretor abre as suas, com ou sem negocio, e nunca as de outro', () => {
    const broker = { userId: 1, role: 'broker' }
    expect(canAccessConversation(broker, { ...own, deal_exists: false })).toBe(true)
    expect(canAccessConversation(broker, { ...others, deal_exists: true })).toBe(false)
  })

  it('admin so abre conversa de outro usuario se o contato tem negocio', () => {
    const admin = { userId: 1, role: 'admin' }
    expect(canAccessConversation(admin, { ...others, deal_exists: true })).toBe(true)
    expect(canAccessConversation(admin, { ...others, deal_exists: false })).toBe(false)
    expect(canAccessConversation(admin, others)).toBe(false)
    expect(canAccessConversation(admin, { ...own, deal_exists: false })).toBe(true)
  })
})
