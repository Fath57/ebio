import { BadRequestException, ConflictException, ForbiddenException, GoneException, UnprocessableEntityException } from '@nestjs/common'
import { OrderStatus } from '../orders/entities/order.entity'
import { ValidationStatus } from '../suppliers/supplier.entity'
import { DeliveriesService } from './deliveries.service'
import { DeliveryFailReason, DeliveryStatus, DispatchPhase, GoodsRefundStatus } from './entities/delivery.entity'

interface MockEm {
  findOne: ReturnType<typeof vi.fn>
  count: ReturnType<typeof vi.fn>
  findOneOrFail: ReturnType<typeof vi.fn>
  find: ReturnType<typeof vi.fn>
  create: ReturnType<typeof vi.fn>
  flush: ReturnType<typeof vi.fn>
  getConnection: () => { execute: ReturnType<typeof vi.fn> }
}

function buildService() {
  const execute = vi.fn().mockResolvedValue([])
  const em: MockEm = {
    findOne: vi.fn(),
    count: vi.fn().mockResolvedValue(0),
    findOneOrFail: vi.fn(),
    find: vi.fn().mockResolvedValue([]),
    create: vi.fn((_entity: unknown, data: Record<string, unknown>) => ({ ...data })),
    flush: vi.fn(),
    getConnection: () => ({ execute }),
  }
  const notifications = { send: vi.fn().mockResolvedValue(undefined) }
  const dispatch = {
    broadcast: vi.fn().mockResolvedValue(0),
    startDispatch: vi.fn().mockResolvedValue(undefined),
    respondToOffer: vi.fn().mockResolvedValue(undefined),
    cancelPendingOffer: vi.fn().mockResolvedValue(undefined),
  }
  const orders = { applyStatusFromDelivery: vi.fn().mockResolvedValue(undefined) }
  const wallet = {
    // eBio's own books are posted best-effort alongside every movement.
    post: vi.fn().mockResolvedValue(undefined),
    getOrCreate: vi.fn().mockResolvedValue({ id: 'wallet-1', balance: '0' }),
    credit: vi.fn().mockResolvedValue(0),
    debit: vi.fn().mockResolvedValue(0),
  }
  const settings = {
    getDeliveryCommissionRate: vi.fn().mockResolvedValue(0.1),
    getCourierMaxDebt: vi.fn().mockResolvedValue(0),
    getBuyerUnreachablePolicy: vi.fn().mockResolvedValue({ waitMinutes: 7, gateEnforced: false }),
  }
  // Re-pricing a run that lost a shop.
  const pricing = { quoteRun: vi.fn().mockResolvedValue({ fee: 0, distanceKm: null, reason: 'FLAT' }) }
  // Deliveries to a relative; none in these cases.
  const giftNotifier = { sendCodeToRecipient: vi.fn(), notifyDelivered: vi.fn() }
  const giftFailure = { onGiftDeliveryFailed: vi.fn() }
  const service = new DeliveriesService(
    em as never,
    notifications as never,
    dispatch as never,
    orders as never,
    wallet as never,
    settings as never,
    pricing as never,
    giftNotifier as never,
    giftFailure as never,
  )
  return { service, em, execute, notifications, dispatch, orders, wallet, settings, pricing, giftNotifier, giftFailure }
}

const validProfile = {
  id: 'courier-1',
  user: { id: 'user-1' },
  fullName: 'Jean Livreur',
  phone: '+2290197000000',
  validationStatus: ValidationStatus.VALIDATED,
  isAvailable: true,
}

function buildDelivery(status: DeliveryStatus, extra: Record<string, unknown> = {}, paymentMethod = 'FEDAPAY') {
  return {
    id: 'delivery-1',
    status,
    createdAt: new Date('2026-08-24T08:00:00Z'),
    courier: { id: 'courier-1', user: { id: 'user-1' } },
    order: {
      id: 'order-1',
      orderNumber: 'EB-20260824-001',
      paymentMethod,
      buyer: { id: 'buyer-1', name: 'Amina' },
      supplier: { id: 'supplier-1', shopName: 'Bio Shop', user: { id: 'sup-user-1', email: 'k@e.io' } },
      items: { isInitialized: () => false, count: () => 0 },
    },
    ...extra,
  }
}

describe('deliveriesService', () => {
  describe('registerCourier', () => {
    it('rejects a second application for the same account', async () => {
      const { service, em } = buildService()
      em.findOne.mockResolvedValueOnce({ id: 'existing' })
      await expect(service.registerCourier('user-1', {
        fullName: 'Jean',
        phone: '+2290197000000',
        vehicleType: 'MOTO',
        zone: 'Cotonou',
      })).rejects.toBeInstanceOf(ConflictException)
    })
  })

  describe('setAvailability', () => {
    it('refuses when the profile is not validated', async () => {
      const { service, em } = buildService()
      em.findOne.mockResolvedValueOnce({ ...validProfile, validationStatus: ValidationStatus.PENDING })
      await expect(service.setAvailability('user-1', true)).rejects.toBeInstanceOf(ForbiddenException)
    })
  })

  describe('accept (atomic claim)', () => {
    it('returns 409 when another courier already claimed the delivery', async () => {
      const { service, em, execute } = buildService()
      em.findOne
        .mockResolvedValueOnce(validProfile)
        .mockResolvedValueOnce(buildDelivery(DeliveryStatus.AWAITING_COURIER))
        .mockResolvedValueOnce(buildDelivery(DeliveryStatus.ACCEPTED))
      execute.mockResolvedValueOnce([])
      await expect(service.accept('delivery-1', 'user-1')).rejects.toBeInstanceOf(ConflictException)
    })

    it('returns 410 when the order was cancelled meanwhile', async () => {
      const { service, em, execute } = buildService()
      em.findOne
        .mockResolvedValueOnce(validProfile)
        .mockResolvedValueOnce(buildDelivery(DeliveryStatus.CANCELLED))
        .mockResolvedValueOnce(buildDelivery(DeliveryStatus.CANCELLED))
      execute.mockResolvedValueOnce([])
      await expect(service.accept('delivery-1', 'user-1')).rejects.toBeInstanceOf(GoneException)
    })

    it('refuse la prise d\'une course qui appartient à une tournée', async () => {
      const { service, em } = buildService()
      em.findOne
        .mockResolvedValueOnce(validProfile)
        .mockResolvedValueOnce(buildDelivery(DeliveryStatus.AWAITING_COURIER, { deliveryRun: { id: 'run-1' } }))
      // Without this refusal a courier would take half a run and the
      // single fee promised to the buyer would no longer cover the ride.
      await expect(service.accept('delivery-1', 'user-1')).rejects.toBeInstanceOf(ConflictException)
    })

    it('refuses a courier that is offline', async () => {
      const { service, em } = buildService()
      em.findOne.mockResolvedValueOnce({ ...validProfile, isAvailable: false })
      await expect(service.accept('delivery-1', 'user-1')).rejects.toBeInstanceOf(ForbiddenException)
    })

    it('notifies buyer and supplier on a successful claim', async () => {
      const { service, em, execute, notifications } = buildService()
      const delivery = buildDelivery(DeliveryStatus.ACCEPTED)
      em.findOne
        .mockResolvedValueOnce(validProfile)
        .mockResolvedValueOnce(buildDelivery(DeliveryStatus.AWAITING_COURIER))
        .mockResolvedValueOnce(delivery)
      execute.mockResolvedValueOnce([{ id: 'delivery-1' }])
      const result = await service.accept('delivery-1', 'user-1')
      expect(result).toBe(delivery)
      expect(notifications.send).toHaveBeenCalledTimes(2)
    })
  })

  describe('transitions', () => {
    it('refuses pickup on a delivery that is not accepted', async () => {
      const { service, em } = buildService()
      em.findOne.mockResolvedValueOnce(buildDelivery(DeliveryStatus.AWAITING_COURIER, { courier: { id: 'courier-1', user: { id: 'user-1' } } }))
      await expect(service.pickup('delivery-1', 'user-1')).rejects.toBeInstanceOf(BadRequestException)
    })

    it('drives the order to IN_DELIVERY on pickup and sends the code to the buyer', async () => {
      const { service, em, orders, notifications } = buildService()
      const delivery = buildDelivery(DeliveryStatus.ACCEPTED)
      em.findOne.mockResolvedValueOnce(delivery)
      const result = await service.pickup('delivery-1', 'user-1')
      expect(result.status).toBe(DeliveryStatus.PICKED_UP)
      expect(result.confirmationCode).toMatch(/^\d{4}$/)
      expect(orders.applyStatusFromDelivery).toHaveBeenCalledWith('order-1', OrderStatus.IN_DELIVERY)
      expect(notifications.send).toHaveBeenCalledOnce()
    })

    it('clamps a future occurredAt to now', async () => {
      const { service, em } = buildService()
      const delivery = buildDelivery(DeliveryStatus.ACCEPTED)
      em.findOne.mockResolvedValueOnce(delivery)
      const future = new Date(Date.now() + 60 * 60 * 1000).toISOString()
      const result = await service.pickup('delivery-1', 'user-1', future)
      expect(result.pickedUpAt!.getTime()).toBeLessThanOrEqual(Date.now())
    })

    it('clamps occurredAt below the previous event floor', async () => {
      const { service, em } = buildService()
      const delivery = buildDelivery(DeliveryStatus.ACCEPTED)
      const floor = new Date('2026-08-24T10:00:00Z')
      em.findOne.mockResolvedValueOnce(delivery)
      em.find.mockResolvedValueOnce([{ occurredAt: floor }])
      const result = await service.pickup('delivery-1', 'user-1', '2026-08-24T09:00:00Z')
      expect(result.pickedUpAt!.getTime()).toBe(floor.getTime())
    })

    it('rejects delivery completion with a wrong confirmation code', async () => {
      const { service, em } = buildService()
      const delivery = buildDelivery(DeliveryStatus.IN_TRANSIT, { confirmationCode: '1234' })
      em.findOne.mockResolvedValueOnce(delivery)
      await expect(service.complete('delivery-1', 'user-1', { proofType: 'CODE', code: '0000' }))
        .rejects
        .toBeInstanceOf(UnprocessableEntityException)
    })

    it('completes with the right code and drives the order to DELIVERED', async () => {
      const { service, em, orders } = buildService()
      const delivery = buildDelivery(DeliveryStatus.IN_TRANSIT, { confirmationCode: '1234' })
      em.findOne.mockResolvedValueOnce(delivery)
      const result = await service.complete('delivery-1', 'user-1', { proofType: 'CODE', code: '1234' })
      expect(result.status).toBe(DeliveryStatus.DELIVERED)
      expect(orders.applyStatusFromDelivery).toHaveBeenCalledWith('order-1', OrderStatus.DELIVERED)
    })

    it('credits the courier share on an online-paid order', async () => {
      const { service, em, wallet, notifications } = buildService()
      const delivery = buildDelivery(DeliveryStatus.IN_TRANSIT, {
        confirmationCode: '1234',
        deliveryFee: 1000,
        courierFee: 900,
      })
      em.findOne.mockResolvedValueOnce(delivery)
      em.findOneOrFail.mockResolvedValueOnce({ id: 'user-1' })
      await service.complete('delivery-1', 'user-1', { proofType: 'CODE', code: '1234' })
      expect(wallet.getOrCreate).toHaveBeenCalledWith({ courierId: 'courier-1' })
      expect(wallet.credit).toHaveBeenCalledWith('wallet-1', expect.objectContaining({
        type: 'DELIVERY_EARNING',
        amount: 900,
        deliveryId: 'delivery-1',
      }))
      expect(wallet.debit).not.toHaveBeenCalled()
      expect(notifications.send).toHaveBeenCalledWith(expect.objectContaining({ type: 'COURIER_EARNING' }))
    })

    it('debits the platform cut on a cash order, allowing a negative balance', async () => {
      const { service, em, wallet } = buildService()
      const delivery = buildDelivery(DeliveryStatus.IN_TRANSIT, {
        confirmationCode: '1234',
        deliveryFee: 1000,
        courierFee: 900,
      }, 'CASH_ON_DELIVERY')
      em.findOne.mockResolvedValueOnce(delivery)
      em.findOneOrFail.mockResolvedValueOnce({ id: 'user-1' })
      await service.complete('delivery-1', 'user-1', { proofType: 'CODE', code: '1234' })
      expect(wallet.debit).toHaveBeenCalledWith('wallet-1', expect.objectContaining({
        type: 'DELIVERY_COMMISSION',
        amount: 100,
        allowNegative: true,
      }))
      expect(wallet.credit).not.toHaveBeenCalled()
    })

    it('settles the wallet once: an existing ledger line short-circuits', async () => {
      const { service, em, execute, wallet } = buildService()
      const delivery = buildDelivery(DeliveryStatus.IN_TRANSIT, {
        confirmationCode: '1234',
        deliveryFee: 1000,
        courierFee: 900,
      })
      em.findOne.mockResolvedValueOnce(delivery)
      execute.mockResolvedValueOnce([{ '?column?': 1 }])
      await service.complete('delivery-1', 'user-1', { proofType: 'CODE', code: '1234' })
      expect(wallet.credit).not.toHaveBeenCalled()
    })

    it('still completes the delivery when the wallet settlement throws', async () => {
      const { service, em, wallet, orders } = buildService()
      const delivery = buildDelivery(DeliveryStatus.IN_TRANSIT, {
        confirmationCode: '1234',
        deliveryFee: 1000,
        courierFee: 900,
      })
      em.findOne.mockResolvedValueOnce(delivery)
      wallet.credit.mockRejectedValueOnce(new Error('ledger down'))
      const result = await service.complete('delivery-1', 'user-1', { proofType: 'CODE', code: '1234' })
      expect(result.status).toBe(DeliveryStatus.DELIVERED)
      expect(orders.applyStatusFromDelivery).toHaveBeenCalledWith('order-1', OrderStatus.DELIVERED)
    })

    it('forbids transitions from a courier that does not own the delivery', async () => {
      const { service, em } = buildService()
      const delivery = buildDelivery(DeliveryStatus.ACCEPTED, { courier: { id: 'courier-2', user: { id: 'other-user' } } })
      em.findOne
        .mockResolvedValueOnce(delivery)
        .mockResolvedValueOnce({ id: 'courier-1' })
      await expect(service.pickup('delivery-1', 'user-1')).rejects.toBeInstanceOf(ForbiddenException)
    })
  })

  describe('handleSupplierTakeover (self-delivery)', () => {
    it('closes an unclaimed delivery as SELF_DELIVERED', async () => {
      const { service, em } = buildService()
      const delivery = buildDelivery(DeliveryStatus.AWAITING_COURIER, { courier: null })
      em.findOne.mockResolvedValueOnce(delivery)
      await service.handleSupplierTakeover({ id: 'order-1' } as never)
      expect(delivery.status).toBe(DeliveryStatus.CANCELLED)
    })

    it('blocks the manual move when a courier is already engaged', async () => {
      const { service, em } = buildService()
      em.findOne.mockResolvedValueOnce(buildDelivery(DeliveryStatus.PICKED_UP))
      await expect(service.handleSupplierTakeover({ id: 'order-1' } as never))
        .rejects
        .toBeInstanceOf(ConflictException)
    })
  })

  describe('closeForOrder (order marked delivered by someone else)', () => {
    it('closes an active run as delivered and pays the courier', async () => {
      const { service, em, wallet } = buildService()
      const delivery = buildDelivery(DeliveryStatus.IN_TRANSIT, { deliveryFee: 600, courierFee: 540 })
      em.findOne.mockResolvedValueOnce(delivery)
      em.findOneOrFail.mockResolvedValueOnce({ id: 'user-1' })
      await service.closeForOrder({ id: 'order-1' } as never)
      expect(delivery.status).toBe(DeliveryStatus.DELIVERED)
      expect(wallet.credit).toHaveBeenCalledWith('wallet-1', expect.objectContaining({
        type: 'DELIVERY_EARNING',
        amount: 540,
        deliveryId: 'delivery-1',
      }))
    })

    it('closes a run the courier declared failed and still pays them', async () => {
      const { service, em, wallet } = buildService()
      const delivery = buildDelivery(DeliveryStatus.FAILED, { deliveryFee: 600, courierFee: 540 })
      em.findOne.mockResolvedValueOnce(delivery)
      em.findOneOrFail.mockResolvedValueOnce({ id: 'user-1' })
      await service.closeForOrder({ id: 'order-1' } as never)
      // DELIVERED is also what the escrow release looks for to keep the fee
      // out of the shop's credit.
      expect(delivery.status).toBe(DeliveryStatus.DELIVERED)
      expect(em.create).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
        type: 'DELIVERED',
        payload: { source: 'ORDER', previousStatus: DeliveryStatus.FAILED },
      }))
      expect(wallet.credit).toHaveBeenCalledWith('wallet-1', expect.objectContaining({
        type: 'DELIVERY_EARNING',
        amount: 540,
      }))
    })

    it('leaves a cancelled run alone', async () => {
      const { service, em, wallet } = buildService()
      const delivery = buildDelivery(DeliveryStatus.CANCELLED, { deliveryFee: 600, courierFee: 540 })
      em.findOne.mockResolvedValueOnce(delivery)
      await service.closeForOrder({ id: 'order-1' } as never)
      expect(delivery.status).toBe(DeliveryStatus.CANCELLED)
      expect(wallet.credit).not.toHaveBeenCalled()
    })
  })

  describe('cancelForOrder', () => {
    it('notifies the assigned courier when the order dies', async () => {
      const { service, em, notifications } = buildService()
      const delivery = buildDelivery(DeliveryStatus.ACCEPTED, {
        courier: { id: 'courier-1', user: { id: 'user-1' }, fullName: 'Jean' },
      })
      em.findOne.mockResolvedValueOnce(delivery)
      await service.cancelForOrder({ id: 'order-1', orderNumber: 'EB-1' } as never)
      expect(delivery.status).toBe(DeliveryStatus.CANCELLED)
      expect(notifications.send).toHaveBeenCalledOnce()
    })

    it('leaves already delivered deliveries untouched', async () => {
      const { service, em, notifications } = buildService()
      const delivery = buildDelivery(DeliveryStatus.DELIVERED)
      em.findOne.mockResolvedValueOnce(delivery)
      await service.cancelForOrder({ id: 'order-1', orderNumber: 'EB-1' } as never)
      expect(delivery.status).toBe(DeliveryStatus.DELIVERED)
      expect(notifications.send).not.toHaveBeenCalled()
    })
  })

  describe('delivery window', () => {
    const inHours = (hours: number) => new Date(Date.now() + hours * 60 * 60 * 1000)

    type WindowTestDelivery = ReturnType<typeof buildDelivery> & {
      dispatchPhase?: DispatchPhase
      dispatchAt?: Date
      pickupWarnedAt?: Date | null
    }

    function buildScheduled(extra: Record<string, unknown> = {}): WindowTestDelivery {
      return buildDelivery(DeliveryStatus.AWAITING_COURIER, {
        courier: null,
        dispatchPhase: DispatchPhase.SCHEDULED,
        dispatchAt: inHours(-1),
        pickupReadyAt: null,
        deliveryRun: null,
        ...extra,
      })
    }

    it('keeps a ready parcel waiting until an hour before the buyer window', async () => {
      const { service, em, dispatch } = buildService()
      const delivery = buildScheduled()
      em.findOne.mockResolvedValueOnce(delivery)
      const windowStart = inHours(4)
      await service.createForOrder({ id: 'order-1', deliveryWindowStart: windowStart } as never)
      expect(delivery.dispatchPhase).toBe(DispatchPhase.SCHEDULED)
      expect((delivery.dispatchAt as Date).getTime()).toBe(windowStart.getTime() - 60 * 60 * 1000)
      expect(dispatch.startDispatch).not.toHaveBeenCalled()
    })

    it('searches at once without a window', async () => {
      const { service, em, dispatch } = buildService()
      em.findOne.mockResolvedValueOnce(buildScheduled())
      await service.createForOrder({ id: 'order-1', deliveryWindowStart: null } as never)
      expect(dispatch.startDispatch).toHaveBeenCalledWith('delivery-1')
    })

    it('puts an unclaimed run back to waiting when the window moves away', async () => {
      const { service, em, dispatch } = buildService()
      const delivery = buildScheduled({ dispatchPhase: DispatchPhase.BROADCAST, pickupReadyAt: inHours(-1) })
      em.findOne.mockResolvedValueOnce(delivery)
      const order = { id: 'order-1', orderNumber: 'EB-1', status: OrderStatus.READY, deliveryWindowStart: inHours(5), deliveryWindowEnd: inHours(7) }
      await service.applyWindowChange(order as never, 'admin-1')
      expect(delivery.dispatchPhase).toBe(DispatchPhase.SCHEDULED)
      expect(dispatch.cancelPendingOffer).toHaveBeenCalledWith('delivery-1')
    })

    it('keeps the assigned courier and tells them the new window', async () => {
      const { service, em, notifications } = buildService()
      const delivery: WindowTestDelivery = buildDelivery(DeliveryStatus.ACCEPTED, { deliveryRun: null, pickupWarnedAt: new Date() })
      em.findOne.mockResolvedValueOnce(delivery)
      const order = { id: 'order-1', orderNumber: 'EB-1', status: OrderStatus.READY, deliverySlot: 'Demain entre 8h00 et 10h00', deliveryWindowStart: inHours(20) }
      await service.applyWindowChange(order as never, 'admin-1')
      expect(delivery.status).toBe(DeliveryStatus.ACCEPTED)
      expect(delivery.pickupWarnedAt).toBeNull()
      expect(notifications.send.mock.calls[0][0].type).toBe('DELIVERY_WINDOW_CHANGED')
    })
  })

  describe('buyer unreachable procedure (012)', () => {
    const past = () => new Date(Date.now() - 60_000)
    const future = () => new Date(Date.now() + 5 * 60_000)

    it('journals a call attempt on an active run', async () => {
      const { service, em } = buildService()
      em.findOne.mockResolvedValueOnce(buildDelivery(DeliveryStatus.IN_TRANSIT))
      await service.recordCallAttempt('delivery-1', 'user-1')
      expect(em.create).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ type: 'CALL_ATTEMPTED' }))
    })

    it('refuses a call attempt on a finished run', async () => {
      const { service, em } = buildService()
      em.findOne.mockResolvedValueOnce(buildDelivery(DeliveryStatus.DELIVERED))
      await expect(service.recordCallAttempt('delivery-1', 'user-1')).rejects.toBeInstanceOf(BadRequestException)
    })

    it('refuses to alert the buyer before any call', async () => {
      const { service, em } = buildService()
      em.findOne.mockResolvedValueOnce(buildDelivery(DeliveryStatus.IN_TRANSIT))
      em.count.mockResolvedValueOnce(0)
      await expect(service.startBuyerWait('delivery-1', 'user-1')).rejects.toBeInstanceOf(UnprocessableEntityException)
    })

    it('alerts the buyer by push, in-app and SMS and starts the configured wait', async () => {
      const { service, em, notifications, settings } = buildService()
      settings.getBuyerUnreachablePolicy.mockResolvedValue({ waitMinutes: 5, gateEnforced: false })
      const delivery = buildDelivery(DeliveryStatus.IN_TRANSIT, {
        courier: { id: 'courier-1', user: { id: 'user-1' }, fullName: 'Regis', phone: '+2290100000000' },
      }) as Record<string, unknown>
      em.findOne.mockResolvedValueOnce(delivery)
      em.count.mockResolvedValueOnce(1)
      await service.startBuyerWait('delivery-1', 'user-1')
      const alertedAt = delivery.buyerAlertedAt as Date
      const waitEndsAt = delivery.waitEndsAt as Date
      expect(waitEndsAt.getTime() - alertedAt.getTime()).toBe(5 * 60_000)
      expect(notifications.send).toHaveBeenCalledWith(expect.objectContaining({
        type: 'COURIER_WAITING',
        channels: ['PUSH', 'IN_APP', 'SMS'],
      }))
    })

    it('does not restart the wait on a second tap', async () => {
      const { service, em, notifications } = buildService()
      const alertedAt = new Date('2026-11-30T10:00:00Z')
      const delivery = buildDelivery(DeliveryStatus.IN_TRANSIT, { buyerAlertedAt: alertedAt, waitEndsAt: future() }) as Record<string, unknown>
      em.findOne.mockResolvedValueOnce(delivery)
      await service.startBuyerWait('delivery-1', 'user-1')
      expect(delivery.buyerAlertedAt).toBe(alertedAt)
      expect(notifications.send).not.toHaveBeenCalled()
    })

    it('lets every failure through while the gate is off', async () => {
      const { service, em } = buildService()
      const delivery = buildDelivery(DeliveryStatus.IN_TRANSIT)
      em.findOne.mockResolvedValueOnce(delivery)
      await service.fail('delivery-1', 'user-1', { reason: 'ADDRESS_NOT_FOUND' })
      expect(delivery.status).toBe(DeliveryStatus.FAILED)
    })

    it('refuses « adresse introuvable » before the wait is over when the gate is on', async () => {
      const { service, em, settings } = buildService()
      settings.getBuyerUnreachablePolicy.mockResolvedValue({ waitMinutes: 7, gateEnforced: true })
      em.findOne.mockResolvedValueOnce(buildDelivery(DeliveryStatus.IN_TRANSIT, { waitEndsAt: future() }))
      await expect(service.fail('delivery-1', 'user-1', { reason: 'ADDRESS_NOT_FOUND' })).rejects.toBeInstanceOf(ConflictException)
    })

    it('refuses « client absent » with no procedure at all when the gate is on', async () => {
      const { service, em, settings } = buildService()
      settings.getBuyerUnreachablePolicy.mockResolvedValue({ waitMinutes: 7, gateEnforced: true })
      em.findOne.mockResolvedValueOnce(buildDelivery(DeliveryStatus.IN_TRANSIT))
      await expect(service.fail('delivery-1', 'user-1', { reason: 'CUSTOMER_ABSENT' })).rejects.toBeInstanceOf(ConflictException)
    })

    it('keeps a refusal or another reason free with the gate on', async () => {
      const { service, em, settings } = buildService()
      settings.getBuyerUnreachablePolicy.mockResolvedValue({ waitMinutes: 7, gateEnforced: true })
      const delivery = buildDelivery(DeliveryStatus.IN_TRANSIT)
      em.findOne.mockResolvedValueOnce(delivery)
      await service.fail('delivery-1', 'user-1', { reason: 'CUSTOMER_REFUSED' })
      expect(delivery.status).toBe(DeliveryStatus.FAILED)
    })

    it('refuses to close before the end of the wait', async () => {
      const { service, em } = buildService()
      em.findOne.mockResolvedValueOnce(buildDelivery(DeliveryStatus.IN_TRANSIT, { waitEndsAt: future() }))
      await expect(service.closeUnreachable('delivery-1', 'user-1')).rejects.toBeInstanceOf(ConflictException)
    })

    it('refuses to close without the buyer alerted', async () => {
      const { service, em } = buildService()
      em.findOne.mockResolvedValueOnce(buildDelivery(DeliveryStatus.IN_TRANSIT))
      await expect(service.closeUnreachable('delivery-1', 'user-1')).rejects.toBeInstanceOf(UnprocessableEntityException)
    })

    it('closes an online run unreachable and credits the courier share', async () => {
      const { service, em, wallet } = buildService()
      const delivery = buildDelivery(DeliveryStatus.IN_TRANSIT, { waitEndsAt: past(), deliveryFee: 600, courierFee: 540 }) as Record<string, unknown>
      em.findOne.mockResolvedValueOnce(delivery)
      em.findOneOrFail.mockResolvedValue({ id: 'user-1' })
      await service.closeUnreachable('delivery-1', 'user-1')
      expect(delivery.status).toBe(DeliveryStatus.FAILED)
      expect(delivery.failReason).toBe(DeliveryFailReason.CUSTOMER_UNREACHABLE)
      expect(delivery.goodsRefundStatus).toBeUndefined()
      expect(wallet.credit).toHaveBeenCalledWith('wallet-1', expect.objectContaining({ type: 'DELIVERY_EARNING', amount: 540 }))
      expect(wallet.debit).not.toHaveBeenCalled()
    })

    it('closes a cash run unreachable: eBio pays the share, the goods are owed back', async () => {
      const { service, em, wallet } = buildService()
      const delivery = buildDelivery(DeliveryStatus.IN_TRANSIT, { waitEndsAt: past(), deliveryFee: 600, courierFee: 540 }, 'CASH_ON_DELIVERY') as Record<string, unknown>
      ;(delivery.order as Record<string, unknown>).totalAmount = 5600
      ;(delivery.order as Record<string, unknown>).deliveryFee = 600
      em.findOne.mockResolvedValueOnce(delivery)
      em.findOneOrFail.mockResolvedValue({ id: 'user-1' })
      await service.closeUnreachable('delivery-1', 'user-1')
      expect(wallet.credit).toHaveBeenCalledWith('wallet-1', expect.objectContaining({ type: 'DELIVERY_EARNING', amount: 540 }))
      expect(wallet.post).toHaveBeenCalledWith('DELIVERY_COMMISSION', 'debit', expect.objectContaining({ type: 'DELIVERY_UNREACHABLE_COST', amount: 540 }))
      expect(delivery.goodsRefundStatus).toBe(GoodsRefundStatus.PENDING)
      expect(delivery.goodsRefundAmount).toBe('5000.00')
    })

    it('pays the goods back from the shop to the courier when the shop confirms the return', async () => {
      const { service, em, execute, wallet } = buildService()
      const delivery = buildDelivery(DeliveryStatus.FAILED, { goodsRefundStatus: GoodsRefundStatus.PENDING, goodsRefundAmount: '5000.00' })
      em.findOne.mockResolvedValue(delivery)
      em.findOneOrFail.mockResolvedValue({ id: 'user-1' })
      execute.mockResolvedValueOnce([{ id: 'delivery-1' }])
      await service.confirmParcelReturned('delivery-1', 'sup-user-1')
      expect(wallet.getOrCreate).toHaveBeenCalledWith({ supplierId: 'supplier-1' })
      expect(wallet.debit).toHaveBeenCalledWith('wallet-1', expect.objectContaining({ type: 'COURIER_GOODS_REFUND', amount: 5000, allowNegative: true }))
      expect(wallet.credit).toHaveBeenCalledWith('wallet-1', expect.objectContaining({ type: 'COURIER_GOODS_REFUND', amount: 5000 }))
    })

    it('moves no money when the refund was already handled', async () => {
      const { service, em, execute, wallet } = buildService()
      em.findOne.mockResolvedValue(buildDelivery(DeliveryStatus.FAILED, { goodsRefundStatus: GoodsRefundStatus.PENDING, goodsRefundAmount: '5000.00' }))
      execute.mockResolvedValueOnce([])
      await expect(service.confirmParcelReturned('delivery-1', 'sup-user-1')).rejects.toBeInstanceOf(ConflictException)
      expect(wallet.debit).not.toHaveBeenCalled()
    })

    it('refuses a return confirmation from another shop', async () => {
      const { service, em } = buildService()
      em.findOne.mockResolvedValue(buildDelivery(DeliveryStatus.FAILED, { goodsRefundStatus: GoodsRefundStatus.PENDING, goodsRefundAmount: '5000.00' }))
      await expect(service.confirmParcelReturned('delivery-1', 'someone-else')).rejects.toBeInstanceOf(ForbiddenException)
    })
  })

  describe('attached order gone its own way (012)', () => {
    function detachedDelivery(paymentMethod: string) {
      const delivery = buildDelivery(DeliveryStatus.IN_TRANSIT, { confirmationCode: '1234', deliveryFee: 600, courierFee: 540 }, paymentMethod) as Record<string, unknown>
      Object.assign(delivery.order as Record<string, unknown>, { deliveryFee: 150, deliverySponsor: 'PLATFORM', sponsoredDeliveryFee: 450 })
      return delivery
    }

    it('online: the courier gets the full share, eBio covers what the buyer did not pay', async () => {
      const { service, em, wallet } = buildService()
      em.findOne.mockResolvedValueOnce(detachedDelivery('FEDAPAY'))
      em.findOneOrFail.mockResolvedValue({ id: 'user-1' })
      await service.complete('delivery-1', 'user-1', { proofType: 'CODE', code: '1234' })
      expect(wallet.credit).toHaveBeenCalledWith('wallet-1', expect.objectContaining({ type: 'DELIVERY_EARNING', amount: 540 }))
      expect(wallet.post).toHaveBeenCalledWith('MARKETING', 'debit', expect.objectContaining({ type: 'PLATFORM_MARKETING', amount: 390 }))
    })

    it('cash: the courier kept the reduced fee in hand, the rest is credited', async () => {
      const { service, em, wallet } = buildService()
      em.findOne.mockResolvedValueOnce(detachedDelivery('CASH_ON_DELIVERY'))
      em.findOneOrFail.mockResolvedValue({ id: 'user-1' })
      await service.complete('delivery-1', 'user-1', { proofType: 'CODE', code: '1234' })
      expect(wallet.credit).toHaveBeenCalledWith('wallet-1', expect.objectContaining({ type: 'DELIVERY_EARNING', amount: 390 }))
      expect(wallet.debit).not.toHaveBeenCalled()
      expect(wallet.post).toHaveBeenCalledWith('MARKETING', 'debit', expect.objectContaining({ amount: 390 }))
    })

    it('refuses a courier action on an attached delivery: it follows its main run', async () => {
      const { service, em } = buildService()
      em.findOne.mockResolvedValueOnce(buildDelivery(DeliveryStatus.ACCEPTED, { attachedTo: { id: 'main-1' } }))
      await expect(service.pickup('delivery-2', 'user-1')).rejects.toBeInstanceOf(ConflictException)
    })
  })
})
