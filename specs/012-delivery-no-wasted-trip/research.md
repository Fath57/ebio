# Research: Livraison sans trajet perdu (012)

État du code relevé le 2026-11-29 sur `develop` (f9e981d). Chemins relatifs à `apps/api/src` sauf mention.

## §1 Rattacher à une livraison, pas à une tournée

**Decision**: une commande rattachée crée une `Delivery` ordinaire qui porte `attached_to_id` (la livraison principale). Elle n'est jamais diffusée seule : elle suit la principale (même livreur, mêmes étapes, même code de remise).

**Rationale**:
- Les tournées (`delivery_runs`, 006) sont dormantes : `createRunForCheckout` (deliveries.service.ts:306) n'est appelée par aucun code de production, un panier ne contient qu'une boutique (`assertSingleShop`, checkout.service.ts:158), et une tournée est liée à **un** passage en caisse (`delivery_runs.checkout_id`). Y greffer une commande d'un autre panier casserait cet invariant.
- L'app Livreur n'a aucun écran de tournée (seul l'acheteur appelle `/api/runs`). Un lien entre livraisons réutilise l'écran de course existant.
- Le règlement par livraison (`settleCourierWallet`) marche tel quel : la livraison rattachée porte `deliveryFee = courierFee = supplément` (0 par défaut, réglable), sans commission eBio ; le livreur touche 540 (+ le supplément s’il y en a un) sans code nouveau de règlement. Le versement boutique (`supplierShare`, payments/supplier-share.ts:30) retire déjà `order.deliveryFee` quand une course livrée existe.

**Alternatives considered**:
- Réveiller les tournées et y ajouter une commande : invariant « une tournée = un panier » à casser, dispatch de tournée (`isRunReady` attend `shopCount` livraisons) à revoir, écran livreur à créer. Plus lourd, sans gain en v1 (même boutique).
- Fusionner les commandes en une seule : impossible après paiement (montants, factures, remboursements distincts).

## §2 Détection au panier

**Decision**: `AttachmentService.findAttachable(buyerId, supplierId, point)` appelé par `CheckoutService.preview` et revérifié par `create`. Critères : même acheteur, même boutique, mode `DELIVERY`, commande non annulée ni livrée, livraison absente ou au statut `AWAITING_COURIER`/`ACCEPTED` (jamais `PICKED_UP`), `ST_DWithin` < `attach_radius_m` (100 m) sur les points de livraison, pas de commande pour un proche (checkout avec destinataire) ni terroir (`PickupMode.EXPORT`), principale non elle-même rattachée, moins de `attach_max_orders` commandes sur la course.

**Rationale**: le panier est l'unique endroit où le prix est fixé (`create` refait `preview`, checkout.service.ts:347). Requête SQL brute PostGIS comme `suppliers.service.ts`.

**Alternatives considered**: détecter à la création de la livraison seulement : le client aurait déjà payé le plein tarif.

## §3 Prix et argent d'une commande rattachée

**Decision**: frais de livraison de la commande = `attach_supplement` (0 par défaut). `deliveryReason` garde le motif du tarif (les apps publiées liraient un motif inconnu comme « position à choisir ») ; `attachment { orderNumber, supplement, normalFee }` pour le message du panier. La `Delivery` rattachée snapshotte `deliveryFee = courierFee = supplément` (taux de commission ignoré).

**Rationale**: Q2 de la spec (le client finance le supplément, aucun coût eBio). Égalité fee = courierFee : `settleCourierWallet` crédite le supplément en ligne (rien à 0), et en espèces débite `fee - courierFee = 0` (rien), le livreur gardant le supplément encaissé.

**Détachement** (seconde pas prête au retrait de la principale, ou principale annulée) : la livraison devient autonome et reçoit un vrai tarif (`pricing.quote`) ; la différence avec le supplément payé est portée par eBio via le mécanisme de livraison sponsorisée existant (`deliverySponsor = 'PLATFORM'`, compte `MARKETING`), généralisé à une prise en charge partielle (`sponsoredDeliveryFee = tarif - supplément`). Le client ne paie rien de plus (FR-017).

## §4 Procédure « client introuvable »

**Decision**:
- Nouveaux événements de livraison `CALL_ATTEMPTED`, `BUYER_ALERTED`, `UNREACHABLE_CLOSED` (CHECK `delivery_events_type_check` à réécrire, dernière version Migration20261109120000.ts:80).
- Colonnes `deliveries.buyer_alerted_at`, `deliveries.wait_ends_at` (lecture rapide par l'app et la garde serveur).
- Nouveau motif `DeliveryFailReason.CUSTOMER_UNREACHABLE` utilisé seulement par la clôture de fin de minuteur.
- Garde serveur dans `fail()` : `ADDRESS_NOT_FOUND`, `CUSTOMER_ABSENT` refusés (409) tant que `wait_ends_at` n'est pas passé ; `CUSTOMER_REFUSED`, `OTHER` restent libres (FR-006).
- Garde activable par le réglage `buyer_unreachable_gate` (désactivé par défaut) : les apps Livreur déjà installées envoient `fail` directement (use-offline-queue.ts:126) ; on l'active quand le nouveau build est publié.

**Rationale**: l'appel se fait déjà en `tel:` (active-delivery-screen.tsx:86) avec `buyerContact` (deliveries.mapper.ts:147) ; seule la trace manque. L'alerte part par `NotificationsService.send` canaux PUSH + IN_APP + SMS (`SmsService`, numéros béninois seulement).

**Alternatives considered**: statut de livraison nouveau (`WAITING_BUYER`) : toucherait `ACTIVE_STATUSES`, les filtres, le dispatch et le mobile partout ; deux colonnes suffisent.

## §5 Paiement en « client injoignable »

**Decision**: `closeUnreachable()` met la livraison (et ses rattachées) en `FAILED` motif `CUSTOMER_UNREACHABLE` puis :
- en ligne : `settleCourierWallet` (crédit `DELIVERY_EARNING` de `courierFee`, part eBio comme d'habitude) ;
- espèces : crédit `DELIVERY_EARNING` de `courierFee` au livreur, débit du compte plateforme `DELIVERY_COMMISSION` (nouveau type `DELIVERY_UNREACHABLE_COST`) : eBio paie (Q1).
- Escrow : la course n'étant pas livrée, `releaseEscrow` ne doit pas verser la vente ; la commande reste au support (remboursement ou re-livraison, hors spec). Aucun changement.

## §6 Remboursement des articles avancés (espèces)

**Decision**: à la clôture « client injoignable » d'une commande en espèces, la livraison passe `goods_refund_status = PENDING` avec `goods_refund_amount = cashToShop` (deliveries.mapper.ts:119). Quand la boutique confirme « colis récupéré » (app Fournisseur) ou qu'un admin le force : débit portefeuille boutique / crédit portefeuille livreur, type `COURIER_GOODS_REFUND` (solde boutique négatif autorisé, comme `COMMISSION_DEBIT`), statut `CONFIRMED`. « Contester » → `DISPUTED`, notification support.

**Rationale**: aucun mécanisme boutique → livreur n'existe ; le portefeuille est le seul canal d'argent entre eux. Le solde négatif est déjà toléré pour les boutiques (dette plafonnée par `supplier_max_debt`).

## §7 Réglages

Clés `platform_settings` sur le patron de `cash_on_delivery_max_amount` (platform-settings.service.ts:17/:358), endpoints `PUT /admin/settings/<nom>` (`@CanManage('Settings')`) :

| Clé | Défaut | Bornes |
|---|---|---|
| `buyer_wait_minutes` | 7 | 3 à 15 |
| `buyer_unreachable_gate` | false | booléen |
| `attach_radius_m` | 100 | 30 à 500 |
| `attach_supplement` | 0 | 0 à 1 000 FCFA |
| `attach_max_orders` | 5 | 2 à 10 |

`buyerWaitMinutes` exposé dans `GET /settings/public` pour l'app Livreur.

## §8 Back-office

`admin-order-detail-page.tsx` (web-spa) charge déjà la livraison (:113) ; afficher `ConfirmDialog` (features/admin/common/components/confirm-dialog.tsx) quand la cible est `DELIVERED` et la course `FAILED`, avec le livreur et le montant (`courierFee` de la principale + rattachées).

## §9 Notifications

Types nouveaux (CHECK `notifications_type_check`, Migration20261117090000.ts:395) : `COURIER_WAITING` (acheteur), `DELIVERY_ORDER_ATTACHED` (livreur et boutique), `PARCEL_RETURN_PENDING` (boutique). `AUDIENCE_TYPES` (notifications.service.ts:29) à compléter.

## Références externes

- Uber Eats, client introuvable : appel, minuteur de 7 minutes, paiement intégral : https://www.uber.com/gb/en/deliver/basics/tips-for-success/delivering-orders
- Uber Eats, commandes groupées payées au trajet : https://www.uber.com/gb/en/deliver/basics/making-deliveries/delivering-multiple-orders
- Critique du paiement des courses groupées (Taïwan) : https://taiwannews.com.tw/en/news/6420050
