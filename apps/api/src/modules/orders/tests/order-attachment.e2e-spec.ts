import type { EntityManager } from '@mikro-orm/postgresql'
import type { INestApplication } from '@nestjs/common'
import { EntityManager as NestEntityManager } from '@mikro-orm/postgresql'
import { beforeEach, describe, expect, it } from 'vitest'
import { createUserData } from '../../../factories/user.factory'
import { initializeTestApp } from '../../../test/helpers/test-app.helper'
import { AuditModule } from '../../admin/audit.module'
import { RolesModule } from '../../auth/roles/roles.module'
import { DeliveriesModule } from '../../deliveries/deliveries.module'
import { DeliveriesService } from '../../deliveries/deliveries.service'
import { CheckoutService } from '../checkout.service'
import { OrderStatus } from '../entities/order.entity'
import { OrdersModule } from '../orders.module'
import { OrdersService } from '../orders.service'

/** Cotonou: the shop, and the buyer's door; the second cart is pinned 20 m away. */
const BOUTIQUE = { latitude: 6.3616, longitude: 2.4264 }
const PORTE = { latitude: 6.3700, longitude: 2.4300 }
const PORTE_VOISINE = { latitude: 6.37018, longitude: 2.4300 }
/** The default: the attached order's delivery is offered (012). */
const SUPPLEMENT = 0

interface Fixture {
  buyerId: string
  productId: string
  courierUserId: string
}

interface DeliveryRow {
  id: string
  status: string
  courier_id: string | null
  attached_to_id: string | null
  confirmation_code: string | null
  delivery_fee: number
  courier_fee: number
  dispatch_phase: string
}

async function seed(em: EntityManager): Promise<Fixture> {
  const buyer = await createUserData(em, { name: 'Awa Diallo', phone: '+2290197000077' })
  const shopUser = await createUserData(em)
  const courierUser = await createUserData(em, { name: 'Regis Livreur' })
  await em.flush()
  const db = em.getConnection()

  await db.execute(`CREATE TABLE IF NOT EXISTS "commission_rates" (
    "id" uuid NOT NULL DEFAULT gen_random_uuid(),
    "category_slug" varchar(50) NOT NULL UNIQUE,
    "rate" float NOT NULL,
    "created_at" timestamptz NOT NULL DEFAULT NOW(),
    "updated_at" timestamptz NOT NULL DEFAULT NOW(),
    CONSTRAINT "commission_rates_pkey" PRIMARY KEY ("id")
  );`)

  const [shop] = await db.execute(
    `INSERT INTO suppliers (user_id, shop_name, type, mode, validation_status, location, "createdAt", "updatedAt")
     VALUES (?, 'Lamichka', 'TRANSFORMER', 'ORDER', 'VALIDATED', ST_SetSRID(ST_MakePoint(?, ?), 4326)::geography, NOW(), NOW())
     RETURNING id`,
    [shopUser.id, BOUTIQUE.longitude, BOUTIQUE.latitude],
  ) as Array<{ id: string }>
  const [category] = await db.execute(
    `INSERT INTO categories (name, slug, "createdAt", "updatedAt") VALUES ('Épicerie', ?, NOW(), NOW()) RETURNING id`,
    [`epicerie-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`],
  ) as Array<{ id: string }>
  const [product] = await db.execute(
    `INSERT INTO products (supplier_id, category_id, name, price_per_unit, unit, stock, status, "createdAt", "updatedAt")
     VALUES (?, ?, 'Gari fin', 350, 'KG', 100, 'ACTIVE', NOW(), NOW())
     RETURNING id`,
    [shop.id, category.id],
  ) as Array<{ id: string }>
  await db.execute(
    `INSERT INTO courier_profiles (user_id, full_name, phone, vehicle_type, zone, validation_status, is_available, "createdAt", "updatedAt")
     VALUES (?, 'Regis', '+2290197000088', 'MOTO', 'Cotonou', 'VALIDATED', true, NOW(), NOW())`,
    [courierUser.id],
  )
  await db.execute(
    `INSERT INTO wallets (user_id, balance, "createdAt", "updatedAt") VALUES (?, 50000, NOW(), NOW())`,
    [buyer.id],
  )
  return { buyerId: buyer.id, productId: product.id, courierUserId: courierUser.id }
}

function cart(fixture: Fixture, quantity: number, point = PORTE): Parameters<CheckoutService['create']>[1] {
  return {
    items: [{ productId: fixture.productId, quantity }],
    pickupMode: 'DELIVERY',
    paymentMethod: 'WALLET',
    deliveryAddress: 'Atrokpocodji, deuxième von après l\'église',
    deliveryLatitude: point.latitude,
    deliveryLongitude: point.longitude,
    displayCurrency: 'XOF',
  } as Parameters<CheckoutService['create']>[1]
}

async function deliveryOf(em: EntityManager, orderId: string): Promise<DeliveryRow> {
  const [row] = await em.getConnection().execute(
    `SELECT id, status, courier_id, attached_to_id, confirmation_code, delivery_fee, courier_fee, dispatch_phase
     FROM deliveries WHERE order_id = ?`,
    [orderId],
  ) as DeliveryRow[]
  return row
}

async function orderStatus(em: EntityManager, orderId: string): Promise<string> {
  const [row] = await em.getConnection().execute(`SELECT status FROM orders WHERE id = ?`, [orderId]) as Array<{ status: string }>
  return row.status
}

/** A fresh read of everything the services wrote with raw SQL. */
function forget(app: INestApplication): void {
  app.get(NestEntityManager).clear()
}

/**
 * A second order of the same buyer, from the same shop, to the same place,
 * while the first has not left the shop (012): priced at the supplement,
 * carried in the same trip, the courier paid once plus the supplement.
 */
describe('commande rattachée à la livraison en cours (e2e)', () => {
  beforeEach(async (context) => {
    const { orm, app } = await initializeTestApp({ orm: context.orm, poolMax: 4 }, {
      imports: [RolesModule, AuditModule, DeliveriesModule, OrdersModule],
    })
    context.app = app
    context.em = orm.em.fork()
  })

  it('offre la livraison, part dans la même course et paie la course du livreur une seule fois', async (context) => {
    const { em, app } = context as { em: EntityManager, app: INestApplication }
    const fixture = await seed(em)
    const checkouts = app.get(CheckoutService)
    const orders = app.get(OrdersService)
    const deliveries = app.get(DeliveriesService)

    const first = await checkouts.create(fixture.buyerId, cart(fixture, 2))
    const firstOrderId = first.orders[0].orderId
    await orders.adminUpdateStatus(firstOrderId, OrderStatus.READY)
    forget(app)
    const main = await deliveryOf(em, firstOrderId)
    expect(main.attached_to_id).toBeNull()
    expect(Number(main.delivery_fee)).toBeGreaterThan(SUPPLEMENT)

    const preview = await checkouts.preview(fixture.buyerId, cart(fixture, 1, PORTE_VOISINE))
    expect(preview.attachment?.supplement).toBe(SUPPLEMENT)
    expect(preview.deliveryFee).toBe(SUPPLEMENT)
    expect(preview.attachment?.orderNumber).toBe(first.orders[0].orderNumber)

    const second = await checkouts.create(fixture.buyerId, cart(fixture, 1, PORTE_VOISINE))
    const secondOrderId = second.orders[0].orderId
    await orders.adminUpdateStatus(secondOrderId, OrderStatus.READY)
    forget(app)
    const attached = await deliveryOf(em, secondOrderId)
    expect(attached.attached_to_id).toBe(main.id)
    expect(Number(attached.delivery_fee)).toBe(SUPPLEMENT)
    expect(Number(attached.courier_fee)).toBe(SUPPLEMENT)
    // Never offered on its own.
    expect(attached.dispatch_phase).toBe('SCHEDULED')

    await em.getConnection().execute(`UPDATE deliveries SET dispatch_phase = 'BROADCAST' WHERE id = ?`, [main.id])
    await deliveries.accept(main.id, fixture.courierUserId)
    forget(app)
    const accepted = await deliveryOf(em, secondOrderId)
    expect(accepted.status).toBe('ACCEPTED')
    expect(accepted.courier_id).not.toBeNull()

    const mine = await deliveries.getMine(fixture.courierUserId, 'active')
    expect(mine.map(delivery => delivery.id)).toEqual([main.id])

    await deliveries.pickup(main.id, fixture.courierUserId)
    await deliveries.start(main.id, fixture.courierUserId)
    forget(app)
    const onTheRoad = await deliveryOf(em, secondOrderId)
    const mainOnTheRoad = await deliveryOf(em, firstOrderId)
    expect(onTheRoad.status).toBe('IN_TRANSIT')
    expect(onTheRoad.confirmation_code).toBe(mainOnTheRoad.confirmation_code)
    expect(await orderStatus(em, secondOrderId)).toBe('IN_DELIVERY')

    await deliveries.complete(main.id, fixture.courierUserId, { proofType: 'CODE', code: mainOnTheRoad.confirmation_code ?? '' })
    forget(app)
    expect((await deliveryOf(em, secondOrderId)).status).toBe('DELIVERED')
    expect(await orderStatus(em, secondOrderId)).toBe('DELIVERED')

    const earnings = await em.getConnection().execute(
      `SELECT wt.delivery_id, wt.amount::float AS amount FROM wallet_transactions wt
       WHERE wt.type = 'DELIVERY_EARNING' AND wt.delivery_id IN (?, ?)`,
      [main.id, attached.id],
    ) as Array<{ delivery_id: string, amount: number }>
    // One trip, one fare: the offered delivery adds nothing, and costs eBio nothing.
    expect(earnings).toEqual([{ delivery_id: main.id, amount: Number(main.courier_fee) }])
  })

  it('ne rattache plus une fois la première commande partie de la boutique', async (context) => {
    const { em, app } = context as { em: EntityManager, app: INestApplication }
    const fixture = await seed(em)
    const checkouts = app.get(CheckoutService)
    const orders = app.get(OrdersService)
    const deliveries = app.get(DeliveriesService)

    const first = await checkouts.create(fixture.buyerId, cart(fixture, 2))
    await orders.adminUpdateStatus(first.orders[0].orderId, OrderStatus.READY)
    forget(app)
    const main = await deliveryOf(em, first.orders[0].orderId)
    await em.getConnection().execute(`UPDATE deliveries SET dispatch_phase = 'BROADCAST' WHERE id = ?`, [main.id])
    await deliveries.accept(main.id, fixture.courierUserId)
    await deliveries.pickup(main.id, fixture.courierUserId)

    const preview = await checkouts.preview(fixture.buyerId, cart(fixture, 1))
    expect(preview.attachment).toBeNull()
    expect(preview.deliveryFee).toBe(Number(main.delivery_fee))
  })

  it('détache la commande pas prête au retrait : course à part, différence payée par eBio', async (context) => {
    const { em, app } = context as { em: EntityManager, app: INestApplication }
    const fixture = await seed(em)
    const checkouts = app.get(CheckoutService)
    const orders = app.get(OrdersService)
    const deliveries = app.get(DeliveriesService)

    const first = await checkouts.create(fixture.buyerId, cart(fixture, 2))
    await orders.adminUpdateStatus(first.orders[0].orderId, OrderStatus.READY)
    const second = await checkouts.create(fixture.buyerId, cart(fixture, 1))
    const secondOrderId = second.orders[0].orderId
    await orders.adminUpdateStatus(secondOrderId, OrderStatus.READY)
    // The shop takes it back to preparation: it will not be ready at pickup.
    await em.getConnection().execute(`UPDATE orders SET status = 'PREPARING' WHERE id = ?`, [secondOrderId])
    forget(app)
    const main = await deliveryOf(em, first.orders[0].orderId)
    await em.getConnection().execute(`UPDATE deliveries SET dispatch_phase = 'BROADCAST' WHERE id = ?`, [main.id])
    await deliveries.accept(main.id, fixture.courierUserId)
    await deliveries.pickup(main.id, fixture.courierUserId)
    forget(app)

    const detached = await deliveryOf(em, secondOrderId)
    expect(detached.attached_to_id).toBeNull()
    expect(detached.status).toBe('AWAITING_COURIER')
    expect(Number(detached.delivery_fee)).toBe(Number(main.delivery_fee))
    const [order] = await em.getConnection().execute(
      `SELECT delivery_fee, delivery_sponsor, sponsored_delivery_fee FROM orders WHERE id = ?`,
      [secondOrderId],
    ) as Array<{ delivery_fee: number, delivery_sponsor: string | null, sponsored_delivery_fee: number }>
    expect(Number(order.delivery_fee)).toBe(SUPPLEMENT)
    expect(order.delivery_sponsor).toBe('PLATFORM')
    // Offered at checkout, it stays offered: eBio takes the whole fare on.
    expect(Number(order.sponsored_delivery_fee)).toBe(Number(main.delivery_fee))
  })
})
