# Data Model: Livraison sans trajet perdu (012)

Aucune table nouvelle. Une migration `Migration20261130*` : colonnes, valeurs d'enum, réécriture de trois CHECK.

## `deliveries` (colonnes ajoutées)

| Colonne | Type | Règle |
|---|---|---|
| `attached_to_id` | uuid null, FK `deliveries(id)` | Livraison principale. Une principale n'est jamais elle-même rattachée (CHECK applicatif). Index. |
| `buyer_alerted_at` | timestamptz null | Début du minuteur (premier `BUYER_ALERTED`). |
| `wait_ends_at` | timestamptz null | `buyer_alerted_at + buyer_wait_minutes`. |
| `goods_refund_status` | text null | `PENDING`, `CONFIRMED`, `DISPUTED` ; seulement commande en espèces clôturée `CUSTOMER_UNREACHABLE`. CHECK. |
| `goods_refund_amount` | numeric null | `cashToShop` figé à la clôture. |

### Règles d'une livraison rattachée

- Créée par `createDelivery` quand la commande porte `attachedToOrderId` (voir `orders`) et que la principale est encore `AWAITING_COURIER` ou `ACCEPTED`.
- `deliveryFee = courierFee = attach_supplement` figé au panier.
- Statut : copie celui de la principale à chaque transition (accept, assignation admin, pickup, in transit, delivered, failed). Jamais proposée seule aux livreurs (filtre `attached_to_id IS NULL` dans offres et diffusion).
- Code de remise : celui de la principale (`confirmation_code` copié au pickup).
- **Détachement** (`attached_to_id := null`) : seconde pas `READY` au pickup de la principale, ou principale annulée. Re-tarif `pricing.quote`, part eBio via sponsorisation partielle (research §3), dispatch normal.

### Transitions (procédure client introuvable)

```text
IN_TRANSIT ──call-attempt──► (événement CALL_ATTEMPTED, ×n)
IN_TRANSIT ──buyer-unreachable [≥1 appel]──► buyer_alerted_at, wait_ends_at, BUYER_ALERTED
  ├─ complete (code) ───────────────► DELIVERED (minuteur ignoré)
  └─ close-unreachable [now ≥ wait_ends_at] ─► FAILED / CUSTOMER_UNREACHABLE, UNREACHABLE_CLOSED, livreur payé
fail ADDRESS_NOT_FOUND | CUSTOMER_ABSENT ─► 409 si gate actif et (wait_ends_at null ou futur)
fail CUSTOMER_REFUSED | OTHER ─────────► FAILED (inchangé)
```

## `orders` (colonne ajoutée)

| Colonne | Type | Règle |
|---|---|---|
| `attached_to_order_id` | uuid null, FK `orders(id)` | Commande principale décidée au panier. Conservée même après détachement (historique, rapports). |

## Enums

| Enum | Ajout |
|---|---|
| `DeliveryFailReason` | `CUSTOMER_UNREACHABLE` |
| `DeliveryEventType` (+ CHECK) | `CALL_ATTEMPTED`, `BUYER_ALERTED`, `UNREACHABLE_CLOSED`, `ATTACHED`, `DETACHED`, `GOODS_REFUND_CONFIRMED`, `GOODS_REFUND_DISPUTED` |
| `WalletTransactionType` (+ CHECK) | `COURIER_GOODS_REFUND`, `DELIVERY_UNREACHABLE_COST` |
| `NotificationType` (+ CHECK) | `COURIER_WAITING`, `DELIVERY_ORDER_ATTACHED`, `PARCEL_RETURN_PENDING` |
| `deliveryReasonEnum` (contrat) | `ATTACHED` |

## `platform_settings` (clés)

`buyer_wait_minutes` (7), `buyer_unreachable_gate` (false), `attach_radius_m` (100), `attach_supplement` (150), `attach_max_orders` (5). Voir research §7.

## Mouvements d'argent

| Cas | Livreur | Boutique | eBio |
|---|---|---|---|
| Commande rattachée livrée (en ligne) | +150 `DELIVERY_EARNING` | vente sans les 150 | 0 |
| Commande rattachée livrée (espèces) | garde 150 encaissés, débit 0 | commission habituelle | 0 |
| Client injoignable, en ligne | +`courierFee` `DELIVERY_EARNING` | rien (vente non versée) | part habituelle |
| Client injoignable, espèces | +`courierFee` `DELIVERY_EARNING` | rien | −`courierFee` `DELIVERY_UNREACHABLE_COST` (compte `DELIVERY_COMMISSION`) |
| Colis rendu, espèces | +`goods_refund_amount` `COURIER_GOODS_REFUND` | −même montant (solde négatif permis) | 0 |
| Détachement | `courierFee` du vrai tarif | inchangé | −(tarif − 150) `PLATFORM_MARKETING` |
