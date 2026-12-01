import { Router, Request, Response } from 'express'
import { ModuleService } from '../services/module-service.js'
import { CouponService } from '../services/coupon-service.js'
import { EmailService } from '../services/email-service.js'

/**
 * Rotas de checkout — publicas (sem auth). A LP chama elas antes de o
 * visitante ter conta.
 *
 * Enquanto Mercado Pago nao esta plugado (Fase 3), POST /intent so manda
 * email de notificacao pra Sam criar a conta manualmente. Quando MP entrar,
 * esse mesmo endpoint vai criar a preference e retornar a URL de checkout.
 */
export function createCheckoutRoutes(
  moduleService: ModuleService,
  couponService: CouponService,
  emailService: EmailService
): Router {
  const router = Router()

  router.post('/intent', async (req: Request, res: Response): Promise<void> => {
    try {
      const body = req.body || {}
      const company_name = String(body.company_name || '').trim()
      const admin_name = String(body.admin_name || '').trim()
      const admin_email = String(body.admin_email || '').trim()
      const admin_phone = body.admin_phone ? String(body.admin_phone).trim() : null
      const module_slugs: string[] = Array.isArray(body.module_slugs) ? body.module_slugs.map(String) : []
      const coupon_code = body.coupon_code ? String(body.coupon_code).trim() : null

      // Validacao basica
      if (!company_name || !admin_name || !admin_email) {
        res.status(400).json({ error: 'company_name, admin_name e admin_email sao obrigatorios' })
        return
      }
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(admin_email)) {
        res.status(400).json({ error: 'admin_email invalido' })
        return
      }

      // Busca modulos ativos + preco. Garante que base esta incluso.
      const allActive = await moduleService.listPublic()
      const base = allActive.find((m) => m.is_base)
      const wanted = new Set(module_slugs)
      if (base) wanted.add(base.slug)
      const picked = allActive.filter((m) => wanted.has(m.slug))

      const baseTotal = picked.reduce((sum, m) => sum + (m.price_cents || 0), 0)

      // Aplica cupom se informado (reaproveita o service existente)
      let total_cents = baseTotal
      let couponApplied: string | null = null
      if (coupon_code) {
        const validation = await couponService.validateForCheckout(coupon_code)
        if (validation.valid && validation.coupon) {
          couponApplied = validation.coupon.code
          if (validation.coupon.discount_type === 'percent') {
            total_cents = Math.round(baseTotal * (1 - validation.coupon.discount_value / 100))
          } else {
            // fixed_brl ja vem em centavos
            total_cents = Math.max(0, baseTotal - validation.coupon.discount_value)
          }
        }
      }

      // Notifica Sam por email (temporario — Fase 3 troca por MP checkout)
      try {
        await emailService.sendCheckoutIntentNotification({
          company_name,
          admin_name,
          admin_email,
          admin_phone,
          module_slugs: picked.map((m) => m.slug),
          module_names: picked.map((m) => m.name),
          total_cents,
          coupon_code: couponApplied,
        })
      } catch (emailErr) {
        // Email falhou mas nao quebra o fluxo — loga e deixa a LP mostrar
        // sucesso pro usuario. Sam ve nos logs se nao receber.
        console.warn('[checkout/intent] email de notificacao falhou:', emailErr instanceof Error ? emailErr.message : emailErr)
      }

      res.json({
        ok: true,
        message: 'Recebemos sua solicitação. Entraremos em contato em breve pra concluir a contratação.',
        summary: {
          company_name,
          admin_email,
          modules: picked.map((m) => ({ slug: m.slug, name: m.name, price_cents: m.price_cents })),
          total_cents,
          coupon_applied: couponApplied,
        },
      })
    } catch (err) {
      console.error('Error in checkout/intent:', err)
      res.status(500).json({ error: 'Erro interno' })
    }
  })

  return router
}
