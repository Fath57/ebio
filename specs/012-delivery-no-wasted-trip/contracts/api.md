# API Contracts: Livraison sans trajet perdu (012)

Contrats Zod dans les fichiers `contracts/` des modules ; le SDK du back-office est régénéré (`pnpm generate`). Les apps mobiles appellent par `apiFetch` (écart existant).

## Livreur (`deliveries.controller.ts`, rôle livreur, propriétaire de la course)

### `POST /api/deliveries/:id/call-attempt`
Enregistre une tentative d'appel. Corps : `{ occurredAt?: string }` (file hors-ligne). Réponse : `CourierDelivery`. 400 si la course n'est pas active.

### `POST /api/deliveries/:id/buyer-unreachable`
Démarre la procédure. Corps : `{ occurredAt?: string }`.
- 422 `CALL_REQUIRED` si aucune tentative d'appel enregistrée.
- Idempotent : un second appel ne relance pas le minuteur.
- Effets : `buyer_alerted_at`, `wait_ends_at`, événement `BUYER_ALERTED`, notification `COURIER_WAITING` à l'acheteur (PUSH, IN_APP, SMS).
- Réponse : `CourierDelivery` avec `buyerWait`.

### `POST /api/deliveries/:id/close-unreachable`
Clôture en « client injoignable ».
- 409 `WAIT_NOT_OVER` avec `{ waitEndsAt }` si le minuteur court ; 422 si jamais démarré.
- Effets : `FAILED` / `CUSTOMER_UNREACHABLE` (rattachées comprises), paiement (research §5), `goods_refund_status = PENDING` en espèces, notifications boutique (`PARCEL_RETURN_PENDING`) et support.

### `POST /api/deliveries/:id/fail` (existant, `FailDelivery`)
- `reason` accepte `CUSTOMER_UNREACHABLE` ? Non : réservé à `close-unreachable` (400).
- Avec `buyer_unreachable_gate = true` : `ADDRESS_NOT_FOUND` et `CUSTOMER_ABSENT` → 409 `UNREACHABLE_PROCEDURE_REQUIRED` tant que le minuteur n'est pas écoulé.

### `CourierDelivery` (ajouts)
```ts
buyerWait: {
  callAttempts: number
  alertedAt: string | null
  waitEndsAt: string | null
} | null
attachedOrders: Array<{ orderId: string, orderNumber: string, itemsCount: number, ready: boolean, cashToCollect: number | null, cashToShop: number | null }>
// earnings shown on the run card include the attached supplements
totalCourierFee: number
```
Les offres (`DeliveryOffer`) gagnent `attachedOrdersCount` et `totalCourierFee`.

## Acheteur

### `POST /api/checkout/preview` et `POST /api/checkout` (existants)
`CheckoutPreviewResponse` gagne :
```ts
// deliveryReason keeps the fare's own reason: published apps read an unknown
// reason as « position à choisir » and block the order.
attachment: {
  orderId: string
  orderNumber: string      // the order it travels with
  supplement: number       // fee actually charged (0 by default)
  normalFee: number        // what it would have cost alone
} | null
```
`create` refait la détection : si la principale n'est plus rattachable entre l'aperçu et la création, le tarif normal s'applique et la réponse le dit (409 `PRICE_CHANGED`, déjà le comportement quand le total change).

## Fournisseur

### `POST /api/supplier/deliveries/:id/parcel-returned`
La boutique confirme avoir récupéré le colis d'une course en espèces clôturée « client injoignable ». Effets : `COURIER_GOODS_REFUND` boutique → livreur, `goods_refund_status = CONFIRMED`.

### `POST /api/supplier/deliveries/:id/parcel-dispute`
Corps : `{ comment: string }` (1 à 500). `goods_refund_status = DISPUTED`, notification support.

Les commandes (`SupplierOrder`) gagnent `attachedToOrderNumber: string | null` et `attachedOrderNumbers: string[]`.

## Admin

### `PATCH /api/admin/orders/:id/status` (existant)
Aucun changement de contrat ; la confirmation est côté back-office. `AdminDelivery` expose déjà `courierFee` ; ajout de `attachedDeliveries: Array<{ id, orderNumber, courierFee }>` et `goodsRefund: { status, amount } | null`.

### `POST /api/admin/deliveries/:id/goods-refund`
Corps : `{ decision: 'CONFIRM' | 'CANCEL', note?: string }`. Tranche un litige `DISPUTED` ou force un `PENDING`.

### Réglages : `PUT /api/admin/settings/buyer-unreachable`
```ts
{ waitMinutes: number /* 3..15 */, gateEnforced: boolean }
```
### `PUT /api/admin/settings/order-attachment`
```ts
{ radiusMeters: number /* 30..500 */, supplement: number /* 0..1000 */, maxOrders: number /* 2..10 */ }
```
`GET /api/admin/settings` renvoie ces valeurs ; `GET /api/settings/public` ajoute `buyerWaitMinutes`.
