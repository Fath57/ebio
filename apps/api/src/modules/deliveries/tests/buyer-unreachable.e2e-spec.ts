import type { EntityManager } from '@mikro-orm/postgresql'
import type { INestApplication } from '@nestjs/common'
import { beforeEach, describe, expect, it } from 'vitest'
import { initializeTestApp } from '../../../test/helpers/test-app.helper'
import { AuditModule } from '../../admin/audit.module'
import { RolesModule } from '../../auth/roles/roles.module'
import { seedDeliveryInTransit } from '../../gift/tests/gift-fixtures'
import { DeliveriesModule } from '../deliveries.module'
import { DeliveriesService } from '../deliveries.service'

/** The error body a refusal carries, for its `code`. */
async function refusal(promise: Promise<unknown>): Promise<Record<string, unknown>> {
  try {
    await promise
  }
  catch (error) {
    const response = (error as { getResponse?: () => unknown }).getResponse?.()
    return (typeof response === 'object' && response !== null ? response : {}) as Record<string, unknown>
  }
  throw new Error('L’action aurait dû être refusée')
}

async function movements(em: EntityManager, deliveryId: string): Promise<Array<{ type: string, amount: number, owner: string }>> {
  const rows = await em.getConnection().execute(
    `SELECT wt.type, wt.amount::float AS amount,
            CASE WHEN w.courier_profile_id IS NOT NULL THEN 'courier'
                 WHEN w.supplier_id IS NOT NULL THEN 'shop'
                 ELSE COALESCE(w.platform_account, 'user') END AS owner
     FROM wallet_transactions wt JOIN wallets w ON w.id = wt.wallet_id
     WHERE wt.delivery_id = ? ORDER BY wt."createdAt", wt.type`,
    [deliveryId],
  ) as Array<{ type: string, amount: number, owner: string }>
  return rows
}

/** Ends the wait now, as if the minutes had passed. */
async function endWait(em: EntityManager, deliveryId: string): Promise<void> {
  await em.getConnection().execute(`UPDATE deliveries SET wait_ends_at = NOW() - interval '1 second' WHERE id = ?`, [deliveryId])
}

/**
 * The courier who cannot find the buyer (012): call, alert, wait, closure
 * paid, and the goods of a cash order paid back by the shop, against a
 * real database (wallet rows, CHECK constraints, conditional updates).
 */
describe('client introuvable (e2e)', () => {
  beforeEach(async (context) => {
    const { orm, app } = await initializeTestApp({ orm: context.orm, poolMax: 4 }, {
      imports: [RolesModule, AuditModule, DeliveriesModule],
    })
    context.app = app
    context.em = orm.em.fork()
  })

  it('exige l’appel, prévient l’acheteur et paie la course en ligne à la fin de l’attente', async (context) => {
    const { em, app } = context as { em: EntityManager, app: INestApplication }
    const deliveries = app.get(DeliveriesService)
    const fixture = await seedDeliveryInTransit(em, { gift: false, deliveryFee: 600, courierFee: 540 })
    const [deliveryId] = fixture.deliveryIds

    const noCall = await refusal(deliveries.startBuyerWait(deliveryId, fixture.courierUserId))
    expect(noCall.code).toBe('CALL_REQUIRED')

    await deliveries.recordCallAttempt(deliveryId, fixture.courierUserId)
    const waiting = await deliveries.startBuyerWait(deliveryId, fixture.courierUserId)
    expect(waiting.waitEndsAt).toBeInstanceOf(Date)

    const [alert] = await em.getConnection().execute(
      `SELECT type, channel FROM notifications WHERE "userId" = ? AND type = 'COURIER_WAITING'`,
      [fixture.buyerId],
    ) as Array<{ type: string, channel: string }>
    expect(alert?.type).toBe('COURIER_WAITING')

    const tooSoon = await refusal(deliveries.closeUnreachable(deliveryId, fixture.courierUserId))
    expect(tooSoon.code).toBe('WAIT_NOT_OVER')

    await endWait(em, deliveryId)
    const closed = await deliveries.closeUnreachable(deliveryId, fixture.courierUserId)
    expect(closed.status).toBe('FAILED')
    expect(closed.failReason).toBe('CUSTOMER_UNREACHABLE')
    expect(closed.goodsRefundStatus ?? null).toBeNull()

    const moves = await movements(em, deliveryId)
    expect(moves).toEqual(expect.arrayContaining([
      { type: 'DELIVERY_EARNING', amount: 540, owner: 'courier' },
      { type: 'PLATFORM_DELIVERY_SHARE', amount: 60, owner: 'DELIVERY_COMMISSION' },
    ]))
  })

  it('refuse « adresse introuvable » avant la fin de l’attente quand la garde est active', async (context) => {
    const { em, app } = context as { em: EntityManager, app: INestApplication }
    const deliveries = app.get(DeliveriesService)
    await em.getConnection().execute(
      `INSERT INTO platform_settings (key, value, "updatedAt") VALUES ('buyer_unreachable_gate', 'true', NOW())
       ON CONFLICT (key) DO UPDATE SET value = 'true'`,
    )
    const fixture = await seedDeliveryInTransit(em, { gift: false })
    const [deliveryId] = fixture.deliveryIds

    const blocked = await refusal(deliveries.fail(deliveryId, fixture.courierUserId, { reason: 'ADDRESS_NOT_FOUND' }))
    expect(blocked.code).toBe('UNREACHABLE_PROCEDURE_REQUIRED')

    const refused = await deliveries.fail(deliveryId, fixture.courierUserId, { reason: 'CUSTOMER_REFUSED' })
    expect(refused.status).toBe('FAILED')
    await em.getConnection().execute(`DELETE FROM platform_settings WHERE key = 'buyer_unreachable_gate'`)
  })

  it('espèces : eBio paie la course, la boutique rend les articles au retour du colis, une seule fois', async (context) => {
    const { em, app } = context as { em: EntityManager, app: INestApplication }
    const deliveries = app.get(DeliveriesService)
    const fixture = await seedDeliveryInTransit(em, { gift: false, orderTotal: 5600, deliveryFee: 600, courierFee: 540 })
    const [deliveryId] = fixture.deliveryIds
    await em.getConnection().execute(`UPDATE orders SET payment_method = 'CASH_ON_DELIVERY' WHERE id = ?`, [fixture.orderIds[0]])

    await deliveries.recordCallAttempt(deliveryId, fixture.courierUserId)
    await deliveries.startBuyerWait(deliveryId, fixture.courierUserId)
    await endWait(em, deliveryId)
    const closed = await deliveries.closeUnreachable(deliveryId, fixture.courierUserId)
    expect(closed.goodsRefundStatus).toBe('PENDING')
    expect(Number(closed.goodsRefundAmount)).toBe(5000)

    expect(await movements(em, deliveryId)).toEqual(expect.arrayContaining([
      { type: 'DELIVERY_EARNING', amount: 540, owner: 'courier' },
      { type: 'DELIVERY_UNREACHABLE_COST', amount: -540, owner: 'DELIVERY_COMMISSION' },
    ]))

    const returned = await deliveries.confirmParcelReturned(deliveryId, fixture.shopUserId)
    expect(returned.goodsRefundStatus).toBe('CONFIRMED')
    expect(await movements(em, deliveryId)).toEqual(expect.arrayContaining([
      { type: 'COURIER_GOODS_REFUND', amount: -5000, owner: 'shop' },
      { type: 'COURIER_GOODS_REFUND', amount: 5000, owner: 'courier' },
    ]))

    const again = await refusal(deliveries.confirmParcelReturned(deliveryId, fixture.shopUserId))
    expect(again.message).toBeDefined()
    const refunds = (await movements(em, deliveryId)).filter(move => move.type === 'COURIER_GOODS_REFUND')
    expect(refunds).toHaveLength(2)
  })

  it('la boutique conteste, le support tranche', async (context) => {
    const { em, app } = context as { em: EntityManager, app: INestApplication }
    const deliveries = app.get(DeliveriesService)
    const fixture = await seedDeliveryInTransit(em, { gift: false, orderTotal: 5600, deliveryFee: 600, courierFee: 540 })
    const [deliveryId] = fixture.deliveryIds
    await em.getConnection().execute(`UPDATE orders SET payment_method = 'CASH_ON_DELIVERY' WHERE id = ?`, [fixture.orderIds[0]])
    await deliveries.recordCallAttempt(deliveryId, fixture.courierUserId)
    await deliveries.startBuyerWait(deliveryId, fixture.courierUserId)
    await endWait(em, deliveryId)
    await deliveries.closeUnreachable(deliveryId, fixture.courierUserId)

    const disputed = await deliveries.disputeParcelReturn(deliveryId, fixture.shopUserId, 'Le colis est revenu ouvert')
    expect(disputed.goodsRefundStatus).toBe('DISPUTED')

    const resolved = await deliveries.resolveGoodsRefund(deliveryId, fixture.buyerId, 'CONFIRM', 'Vérifié avec le livreur')
    expect(resolved.goodsRefundStatus).toBe('CONFIRMED')
    expect((await movements(em, deliveryId)).filter(move => move.type === 'COURIER_GOODS_REFUND')).toHaveLength(2)
  })
})
