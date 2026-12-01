# Tasks: Livraison sans trajet perdu (012)

**Input**: Design documents from `/specs/012-delivery-no-wasted-trip/`
**Prerequisites**: plan.md, spec.md, research.md, data-model.md, contracts/api.md, quickstart.md

**Tests**: inclus. L'argent bouge (paiement livreur, remboursement des articles, tarif du panier) : chaque règle d'argent a son test unitaire, chaque parcours son e2e (testcontainers PostGIS).

**Conventions** (rappel pour tout agent) : pas de point-virgule, Zod v4, MikroORM 6, commentaires de code en anglais, textes UI en français avec accents, jamais de tiret long, `pnpm lint` à 0 avant de déclarer fini, back-office par le SDK généré (`pnpm generate`), mobile par `apiFetch` (hors workspace, `npx eslint` depuis `apps/mobile`). Chemins API relatifs à `apps/api/src/`.

## Format: `[ID] [P?] [Story] Description`

- **[P]** : parallélisable (fichiers différents, pas de dépendance sur une tâche inachevée)
- **[Story]** : US1 client introuvable, US2 commande rattachée, US3 confirmation back-office, US4 réglages

---

## Phase 1: Setup

- [X] T001 Créer la migration `modules/db/migrations/Migration20261130090000.ts` : colonnes `deliveries.attached_to_id` (uuid null FK deliveries, index), `buyer_alerted_at`, `wait_ends_at` (timestamptz null), `goods_refund_status` (text null, CHECK `PENDING|CONFIRMED|DISPUTED`), `goods_refund_amount` (numeric null) ; `orders.attached_to_order_id` (uuid null FK orders) ; réécrire `delivery_events_type_check` (liste de Migration20261109120000.ts:80 + `CALL_ATTEMPTED`, `BUYER_ALERTED`, `UNREACHABLE_CLOSED`, `ATTACHED`, `DETACHED`, `GOODS_REFUND_CONFIRMED`, `GOODS_REFUND_DISPUTED`), `wallet_transactions_type_check` (liste de Migration20261122090000.ts + `COURIER_GOODS_REFUND`, `DELIVERY_UNREACHABLE_COST`), `notifications_type_check` (liste `NOTIFICATION_TYPES` de Migration20261117090000.ts:395 + `COURIER_WAITING`, `DELIVERY_ORDER_ATTACHED`, `PARCEL_RETURN_PENDING`) ; `down()` symétrique. Appliquer en local avec `npx mikro-orm migration:up --only Migration20261130090000`.

---

## Phase 2: Foundational (bloque toutes les stories)

- [X] T002 [P] Ajouter `DeliveryFailReason.CUSTOMER_UNREACHABLE` et `GoodsRefundStatus` + propriétés `attachedTo`, `buyerAlertedAt`, `waitEndsAt` (`type: 'Date'`), `goodsRefundStatus`, `goodsRefundAmount` dans `modules/deliveries/entities/delivery.entity.ts` ; les 7 valeurs d'événement dans `modules/deliveries/entities/delivery-event.entity.ts`
- [X] T003 [P] Ajouter `attachedToOrder` (ManyToOne nullable, `fieldName: 'attached_to_order_id'`) dans `modules/orders/entities/order.entity.ts`
- [X] T004 [P] Ajouter `COURIER_GOODS_REFUND`, `DELIVERY_UNREACHABLE_COST` à `WalletTransactionType` (`modules/wallet/entities/wallet-transaction.entity.ts`) et à l'enum du contrat `modules/wallet/contracts/wallet.contract.ts`
- [X] T005 [P] Ajouter `COURIER_WAITING` (audience acheteur), `DELIVERY_ORDER_ATTACHED` (livreur et fournisseur), `PARCEL_RETURN_PENDING` (fournisseur) dans `modules/notifications/notification.entity.ts` et `AUDIENCE_TYPES` de `modules/notifications/notifications.service.ts`
- [X] T006 Ajouter les clés `buyer_wait_minutes` (7, 3..15), `buyer_unreachable_gate` (false), `attach_radius_m` (100, 30..500), `attach_supplement` (150, 0..1000), `attach_max_orders` (5, 2..10) avec getters/setters validés dans `modules/settings/platform-settings.service.ts` (patron de `CASH_ON_DELIVERY_MAX_AMOUNT_KEY`) ; exposer `buyerWaitMinutes` dans `modules/settings/public-settings.controller.ts` et son contrat
- [X] T007 Ajouter `deliveryFailReasonEnum` `CUSTOMER_UNREACHABLE` (refusé par `failDeliverySchema`) et les champs de réponse `buyerWait`, `attachedOrders`, `totalCourierFee` (facultatifs) dans `modules/deliveries/contracts/delivery.contract.ts` ; `attachedOrdersCount`, `totalCourierFee` sur `DeliveryOffer`

**Checkpoint** : `pnpm -C apps/api exec tsc --noEmit` et la suite unitaire passent ; aucune différence de comportement.

---

## Phase 3: User Story 1 - Le livreur qui ne trouve pas le client (P1) 🎯 MVP

**Goal**: appel tracé, alerte à l'acheteur, minuteur, clôture « client injoignable » payée ; garde serveur activable ; remboursement des articles en espèces.

**Independent Test**: quickstart §2 (garde 409, `CALL_REQUIRED`, `WAIT_NOT_OVER`, paiement en ligne et espèces, `parcel-returned`).

### Tests US1

- [X] T008 [P] [US1] Tests unitaires dans `modules/deliveries/deliveries.service.spec.ts` : `recordCallAttempt` (course active seulement), `startBuyerWait` (422 sans appel, idempotent, `waitEndsAt` = alerte + réglage), `fail` avec garde active (409 sur `ADDRESS_NOT_FOUND`/`CUSTOMER_ABSENT` avant la fin, libre pour `OTHER`/`CUSTOMER_REFUSED`, libre si garde inactive), `closeUnreachable` (409 avant la fin ; en ligne → `DELIVERY_EARNING` ; espèces → `DELIVERY_EARNING` + `post(DELIVERY_COMMISSION, 'debit', DELIVERY_UNREACHABLE_COST)` + `goodsRefundStatus = PENDING` avec `cashToShop`), `confirmParcelReturned` (débit boutique `allowNegative`, crédit livreur, idempotent)
- [X] T009 [P] [US1] e2e `modules/deliveries/tests/buyer-unreachable.e2e-spec.ts` : parcours complet en ligne et en espèces, notification `COURIER_WAITING` créée, remboursement des articles par `parcel-returned`, litige `parcel-dispute`

### Implementation US1

- [X] T010 [US1] Implémenter dans `modules/deliveries/deliveries.service.ts` : `recordCallAttempt(id, userId, occurredAt?)` (événement `CALL_ATTEMPTED`), `startBuyerWait(id, userId, occurredAt?)` (exige un `CALL_ATTEMPTED`, pose `buyerAlertedAt`/`waitEndsAt`, événement `BUYER_ALERTED`, `notificationsService.send` `COURIER_WAITING` en PUSH + IN_APP + SMS avec nom et téléphone du livreur), garde dans `fail()` selon `buyer_unreachable_gate`, refus de `CUSTOMER_UNREACHABLE` par `fail()`
- [X] T011 [US1] Implémenter `closeUnreachable(id, userId)` dans `modules/deliveries/deliveries.service.ts` : `FAILED` / `CUSTOMER_UNREACHABLE`, événement `UNREACHABLE_CLOSED`, paiement (en ligne : `settleCourierWallet` ; espèces : nouvelle méthode privée `settleUnreachableCash` idempotente sur `delivery_id`), `goodsRefundStatus/Amount` en espèces (montant `cashAmounts().cashToShop` de `deliveries.mapper.ts:119`), notifications fournisseur `PARCEL_RETURN_PENDING` et support ; ne déclenche pas `applyStatusFromDelivery(DELIVERED)`
- [X] T012 [US1] Implémenter `confirmParcelReturned(deliveryId, supplierUserId)` et `disputeParcelReturn(deliveryId, supplierUserId, comment)` dans `modules/deliveries/deliveries.service.ts` (contrôle que la commande appartient à la boutique, mouvements `COURIER_GOODS_REFUND`, événements `GOODS_REFUND_CONFIRMED`/`GOODS_REFUND_DISPUTED`) et `resolveGoodsRefund(deliveryId, adminId, decision, note)` pour l'admin
- [X] T013 [US1] Routes livreur `POST deliveries/:id/call-attempt`, `deliveries/:id/buyer-unreachable`, `deliveries/:id/close-unreachable` dans `modules/deliveries/deliveries.controller.ts` (même garde de rôle que `fail`, schéma `{ occurredAt? }`) ; routes fournisseur `parcel-returned` / `parcel-dispute` et admin `POST admin/deliveries/:id/goods-refund` dans les contrôleurs existants (`deliveries.controller.ts`, `admin-couriers.controller.ts` ou celui qui porte `admin/deliveries`)
- [X] T014 [US1] Exposer `buyerWait` (compte des `CALL_ATTEMPTED`, `alertedAt`, `waitEndsAt`) et `goodsRefund` dans `modules/deliveries/deliveries.mapper.ts` pour les audiences livreur, fournisseur et admin
- [X] T015 [P] [US1] App Livreur `apps/mobile/src/features/courier/hooks/use-offline-queue.ts` : actions `call-attempt`, `buyer-unreachable`, `close-unreachable` (mêmes règles de file que `fail`)
- [X] T016 [US1] App Livreur `apps/mobile/src/features/courier/components/active-delivery-screen.tsx` : le bouton d'appel existant (:386) enregistre aussi `call-attempt` ; bouton « Client introuvable » en `IN_TRANSIT` (invite à appeler s'il n'y a pas eu d'appel) ; bandeau minuteur (« Le client a été prévenu, encore 4 min ») en texte JetBrains Mono, calculé sur `waitEndsAt` ; à la fin, « Clôturer : client injoignable » ; motifs `ADDRESS_NOT_FOUND`/`CUSTOMER_ABSENT` grisés dans la modale d'échec (:473) tant que le minuteur n'est pas fini, avec l'explication ; bouton « Contacter le support » permanent (fil de support existant)
- [X] T017 [P] [US1] App Client `apps/mobile/src/features/orders/components/order-tracking.tsx` : bandeau « Votre livreur est arrivé et ne vous trouve pas » avec bouton d'appel du livreur quand `buyerWait.alertedAt` est posé et la course pas finie
- [X] T018 [P] [US1] App Fournisseur `apps/mobile/src/features/supplier-dashboard/components/order-detail-screen.tsx` : carte « Colis à récupérer » (`goodsRefund.status = PENDING`) avec « Colis récupéré » (remboursement de N FCFA au livreur, confirmation) et « Contester » (commentaire)

**Checkpoint** : US1 testable seule (quickstart §2). Déployable avec `buyer_unreachable_gate = false` ; activer la garde après publication du build Livreur.

---

## Phase 4: User Story 2 - La deuxième commande voyage avec la première (P1)

**Goal**: rattachement au panier, 150 FCFA, une course, propagation des statuts, détachement payé par eBio.

**Independent Test**: quickstart §1 et sa variante de détachement.

### Tests US2

- [X] T019 [P] [US2] Tests unitaires `modules/deliveries/attachment.service.spec.ts` : critères de `findAttachable` (même acheteur, même boutique, rayon, principale `AWAITING_COURIER`/`ACCEPTED` seulement, exclusion `PICKED_UP`, annulée, livrée, cadeau, `EXPORT`, principale déjà rattachée, plafond `attach_max_orders`)
- [X] T020 [P] [US2] Tests unitaires dans `modules/deliveries/deliveries.service.spec.ts` : propagation `accept`/`assign`/`pickup`/`inTransit`/`complete`/`fail`/`closeUnreachable` aux rattachées, code de remise partagé, détachement au pickup si la rattachée n'est pas `READY`, détachement à l'annulation de la principale (re-tarif + sponsor `PLATFORM` partiel), offres et diffusion qui excluent les rattachées
- [X] T021 [P] [US2] e2e `modules/orders/tests/order-attachment.e2e-spec.ts` : aperçu `deliveryReason = 'ATTACHED'`, création au même prix, livraison en une course, `DELIVERY_EARNING` = part + 150, `SALE_CREDIT` sans frais de livraison ; refus quand la principale est récupérée ; détachement

### Implementation US2

- [X] T022 [US2] Créer `modules/deliveries/attachment.service.ts` : `findAttachable(buyerId, supplierId, { lat, lng })` en SQL brut PostGIS (`ST_DWithin` sur `orders.delivery_latitude/longitude`, patron `suppliers.service.ts`) renvoyant la commande principale et sa livraison ; `canStillAttach(primaryOrderId)` ; enregistrer dans `deliveries.module.ts` et l'exporter
- [X] T023 [US2] Ajouter la raison `ATTACHED` à `deliveryReasonEnum` (`modules/settings/contracts/delivery-pricing.contract.ts`) et `attachment { orderNumber, supplement, normalFee } | null` à `checkoutPreviewResponseSchema` (`modules/orders/contracts/checkout.contract.ts`)
- [X] T024 [US2] Dans `modules/orders/checkout.service.ts` : `preview` appelle `findAttachable` après `quoteCart` (pas de rattachement pour un cadeau ni le retrait sur place), remplace le frais par `attach_supplement` et remplit `attachment` ; `create` refait la détection (409 `PRICE_CHANGED` si le prix change) et passe `attachedToOrderId` à `ordersService.create` pour poser `orders.attached_to_order_id`
- [X] T025 [US2] Dans `modules/deliveries/deliveries.service.ts` `createDelivery` (:445) : si la commande porte `attachedToOrder` et que la principale est encore rattachable, créer la livraison avec `attachedTo`, `deliveryFee = courierFee = order.deliveryFee` (pas de commission), statut et livreur copiés de la principale, événement `ATTACHED`, notification `DELIVERY_ORDER_ATTACHED` au livreur assigné (« 1 commande ajoutée, +150 FCFA ») ; sinon livraison autonome (détachement immédiat, voir T027)
- [X] T026 [US2] Factoriser `applyToGroup(delivery, fn)` dans `modules/deliveries/deliveries.service.ts` et l'utiliser dans `accept`, `assignByAdmin`, `pickup`, `markInTransit`, `complete`, `fail`, `closeUnreachable`, `closeForOrder`, `cancelForOrder` ; au `pickup`, détacher les rattachées dont la commande n'est pas `READY` ; copier le `confirmationCode` de la principale ; `complete` déclenche `applyStatusFromDelivery(DELIVERED)` pour chaque commande du groupe et `settleCourierWallet` pour chaque livraison
- [X] T027 [US2] Implémenter `detach(delivery, reason)` : `attachedTo = null`, re-tarif `pricing.quote`, `courierFee` du vrai tarif, prise en charge eBio de la différence (généraliser la livraison sponsorisée `PLATFORM` à un montant partiel dans `settleCourierWallet`), événement `DETACHED`, lancement du dispatch normal ; appelé au pickup (T026) et à l'annulation de la principale (`cancelForOrder` : la première rattachée devient principale des autres)
- [X] T028 [US2] Dans `modules/deliveries/dispatch.service.ts` : exclure `attached_to_id IS NOT NULL` des offres (`offerNext`, `broadcast`) et de `getOffers` ; calculer `attachedOrdersCount` et `totalCourierFee` pour l'offre de la principale ; exposer `attachedOrders` et `totalCourierFee` dans `deliveries.mapper.ts`
- [X] T029 [US2] (fait autrement : l’app Fournisseur lit `attachedTo` / `attachedOrders` sur la livraison ; notification à la boutique ajoutée) Commandes fournisseur : `attachedToOrderNumber` et `attachedOrderNumbers` dans le mapper des commandes (`modules/orders/orders.mapper.ts`) et notification `DELIVERY_ORDER_ATTACHED` à la boutique à la création d'une commande rattachée
- [X] T030 [P] [US2] App Client `apps/mobile/src/features/cart/components/checkout-flow.tsx` : bandeau quand `attachment` est présent (« Votre commande #… n'est pas encore partie : celle-ci voyagera avec. Livraison 150 FCFA au lieu de 600 FCFA »), prix en JetBrains Mono ; `order-tracking.tsx` indique « voyage avec la commande #… »
- [X] T031 [P] [US2] App Livreur `offers-screen.tsx` (badge « + N commande(s) », gain total) et `active-delivery-screen.tsx` / `delivery-detail.tsx` (liste des commandes rattachées, état prête, espèces à remettre et à encaisser par commande, un seul code)
- [X] T032 [P] [US2] App Fournisseur `order-detail-screen.tsx` et `order-management.tsx` : étiquette « Part avec la commande #… » et regroupement visuel

**Checkpoint** : US2 testable seule (quickstart §1).

---

## Phase 5: User Story 3 - Confirmation au back-office (P2)

**Goal**: l'admin sait ce que déclenche « livrée » sur une course en échec.

**Independent Test**: quickstart §3.

- [X] T033 [US3] Exposer `attachedDeliveries [{ id, orderNumber, courierFee }]` et `goodsRefund` dans la réponse admin d'une livraison (`modules/deliveries/deliveries.mapper.ts` audience admin, contrat associé) puis `pnpm generate`
- [X] T034 [US3] Dans `apps/web-spa/app/features/admin/orders/pages/admin-order-detail-page.tsx` : si la cible est `DELIVERED` et la livraison chargée (:113) est `FAILED` avec un livreur, ouvrir `ConfirmDialog` (`features/admin/common/components/confirm-dialog.tsx`) « Le livreur {nom} sera payé {montant} FCFA. La boutique ne touchera pas les frais de livraison. » avant la mutation (:120) ; annuler ne change rien
- [X] T035 [P] [US3] Carte « Remboursement des articles » sur la même page quand `goodsRefund` existe (statut, montant, boutons Confirmer / Annuler vers `POST admin/deliveries/:id/goods-refund`) ; libellés dans `apps/web-spa/app/lib/i18n/locales/fr/common.locales.fr.json`

**Checkpoint** : US3 indépendante de US1 et US2 (s'appuie sur f9e981d).

---

## Phase 6: User Story 4 - Réglages (P3)

**Goal**: eBio règle minuteur, garde, rayon, supplément, plafond.

**Independent Test**: changer chaque valeur au back-office et vérifier qu'un nouvel aperçu de panier ou une nouvelle procédure l'applique.

- [X] T036 [US4] Endpoints `PUT admin/settings/buyer-unreachable` (`{ waitMinutes, gateEnforced }`) et `PUT admin/settings/order-attachment` (`{ radiusMeters, supplement, maxOrders }`) avec `@CanManage('Settings')` dans `modules/admin/admin.controller.ts`, schémas dans `modules/admin/contracts/admin.contract.ts`, lecture dans `GET admin/settings` (`admin.service.ts`) ; `pnpm generate`
- [X] T037 [P] [US4] Formulaires `apps/web-spa/app/features/admin/settings/forms/buyer-unreachable-form.tsx` et `order-attachment-form.tsx` sur le patron de `cash-limit-form.tsx`, enregistrés dans `settings-registry.tsx` et `use-admin-settings.ts`

---

## Phase 7: Polish & Cross-Cutting

- [ ] T038 `pnpm lint` à 0 à la racine et `npx eslint` dans `apps/mobile` ; `pnpm -C apps/api exec tsc --noEmit` ; suite de tests API complète
- [ ] T039 [P] `/design-review` sur les deux pages back-office modifiées ; captures sur émulateur des écrans Livreur (minuteur), Client (bandeau panier) et Fournisseur (colis à récupérer) contre `.claude/context/design-principles.md`
- [ ] T040 Dérouler `quickstart.md` en local de bout en bout
- [ ] T041 Préparer le déploiement : SQL de la migration généré depuis `dist`, appliqué en prod par l'utilisateur, push `dokku-api`, `migration:up --only Migration20261130090000`, push `dokku-web` ; builds EAS des trois variantes ; activer `buyer_unreachable_gate` une fois le build Livreur publié
- [X] T042 [P] Mettre à jour la mémoire projet (`project_failed_run_then_delivered.md`) avec l'état livré

---

## Dependencies & Execution Order

- **Setup (T001)** → **Foundational (T002 à T007)** → stories.
- **US3 (T033 à T035)** : ne dépend que de Foundational ; peut partir en premier (petit, utile tout de suite).
- **US1 (T008 à T018)** : indépendante de US2. API (T010 à T014) avant mobile (T015 à T018).
- **US2 (T019 à T032)** : indépendante de US1 côté panier ; T026 touche les mêmes méthodes que T010/T011 : faire US1 avant US2 ou fusionner avec soin (`closeUnreachable` doit propager au groupe).
- **US4 (T036, T037)** : après Foundational ; les valeurs par défaut suffisent aux autres stories.
- **Polish** : en dernier.

### Parallel Opportunities

- Foundational : T002, T003, T004, T005 ensemble (fichiers distincts).
- US1 : T008 et T009 ensemble ; puis T015, T017, T018 en parallèle une fois l'API prête.
- US2 : T019, T020, T021 ensemble ; T030, T031, T032 en parallèle une fois l'API prête.
- US3 et US4 peuvent avancer en parallèle de US1.

```text
# Exemple : écrans mobiles de US1 en parallèle
T015 use-offline-queue.ts   T017 order-tracking.tsx   T018 order-detail-screen.tsx
```

## Implementation Strategy

1. **Lot 1** : Setup + Foundational + US3 → déploiement API et back-office (aucun changement mobile).
2. **Lot 2 (MVP)** : US1 côté API (garde désactivée) + écrans mobiles → build EAS → activation de la garde.
3. **Lot 3** : US2 → build EAS (bandeau panier, écrans Livreur et Fournisseur).
4. **Lot 4** : US4.

Chaque lot est déployable et vérifiable avec `quickstart.md`.
