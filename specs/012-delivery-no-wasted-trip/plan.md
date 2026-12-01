# Implementation Plan: Livraison sans trajet perdu

**Branch**: `012-delivery-no-wasted-trip` | **Date**: 2026-11-29 | **Spec**: [spec.md](./spec.md)
**Input**: Feature specification from `/specs/012-delivery-no-wasted-trip/spec.md`

## Summary

Deux causes de trajets perdus, constatées le 26/11 (EB-20261125-002/-003) :

1. **Client introuvable** : le livreur n'a qu'un bouton « échec ». On ajoute une procédure (appel tracé, alerte à l'acheteur, minuteur de 7 minutes réglable, clôture « client injoignable » payée). Le serveur refuse les échecs « adresse introuvable » / « client absent » avant la fin du minuteur, derrière un interrupteur activé une fois le nouveau build Livreur publié.
2. **Deuxième commande vers la même adresse** : détectée au panier (même acheteur, même boutique, < 100 m, première pas encore récupérée), livrée sans frais (supplément réglable, 0 par défaut), et **rattachée à la livraison en cours** par un lien direct entre livraisons (`attached_to_id`). La livraison rattachée suit la principale (même livreur, même code) et se règle par le mécanisme existant : `deliveryFee = courierFee = supplément` (0 par défaut).

Choix structurant (research §1) : les tournées `delivery_runs` (006) sont dormantes (aucun code de production ne les crée, un panier = une boutique) et l'app Livreur n'a pas d'écran de tournée ; un lien entre livraisons réutilise l'écran de course, le dispatch et le règlement par livraison.

Côté argent (spec Q1/Q2) : client injoignable en espèces payé par eBio, articles avancés remboursés par la boutique au retour du colis ; supplément d'une commande rattachée payé par l'acheteur, aucun coût eBio sauf au détachement.

## Technical Context

**Language/Version**: TypeScript strict, Node.js 24.13.0 (API, back-office) ; React Native 0.81.5 / Expo SDK 54, React 19.1 (apps Client, Fournisseur, Livreur)
**Primary Dependencies**: NestJS, MikroORM 6, Zod + nzoth, Better Auth, CASL, PostGIS (API) ; React Navigation 7, file hors-ligne `use-offline-queue` (mobile) ; React 19 + SDK OpenAPI généré, `ConfirmDialog` existant (back-office). Aucune dépendance nouvelle.
**Storage**: PostgreSQL + PostGIS. Aucune table nouvelle : colonnes sur `deliveries` (`attached_to_id`, `buyer_alerted_at`, `wait_ends_at`, `goods_refund_status`, `goods_refund_amount`) et `orders` (`attached_to_order_id`) ; valeurs ajoutées aux CHECK `delivery_events_type_check`, `wallet_transactions_type_check`, `notifications_type_check` ; cinq clés `platform_settings`.
**Testing**: Vitest (unitaires) ; e2e sur PostGIS via testcontainers
**Target Platform**: API sous dokku ; apps Android/iOS (Client, Fournisseur, Livreur) ; back-office web
**Project Type**: mobile + API + back-office
**Performance Goals**: détection du rattachement dans l'aperçu du panier < 100 ms (une requête PostGIS indexée sur l'acheteur) ; aucune requête ajoutée au chemin de diffusion des offres hors filtre `attached_to_id IS NULL`
**Constraints**: anciennes apps Livreur compatibles (garde désactivée par défaut, nouveaux champs facultatifs) ; aucun montant versé deux fois (règlements idempotents sur `delivery_id`) ; migrations prod avec `--only` (registre désynchronisé)
**Scale/Scope**: 4 user stories ; API (deliveries, orders/checkout, settings, notifications, wallet, admin) ; app Livreur 1 écran modifié (course active) + offres ; app Client 2 écrans (panier, suivi) ; app Fournisseur 1 écran (détail commande) ; back-office 2 pages (détail commande, paramètres)

## Constitution Check

*GATE : à passer avant la phase 0, revérifié après la phase 1.*

| Principe | Verdict | Comment il est tenu |
|---|---|---|
| **I. Design System** | ✅ | Composants existants ; minuteur en JetBrains Mono, bandeau de rattachement en jetons vert. |
| **II. Brand Consistency** | ✅ | Textes en vouvoiement ; « Acheteur », « Fournisseur » dans le back-office ; montants « 1 200 FCFA ». Les apps grand public gardent « client » / « boutique » comme ailleurs. |
| **III. Monorepo** | ⚠️ | Mobile sans SDK généré (écart existant depuis 007) ; back-office par SDK régénéré. |
| **IV. Accessibility** | ✅ | Minuteur annoncé en texte (« encore 4 min ») et pas seulement par une couleur ; boutons 44 px. |
| **V. TypeScript Strict** | ✅ | Contrats Zod ; critères de rattachement et calcul du minuteur en fonctions pures testées. |
| **VI. Token-Based Styling** | ✅ | `theme.ts` (mobile), classes `ebio-*` (web). |
| Workflow « specs dans docs/features » | ⚠️ | Les specs vivent dans `specs/` depuis 001 ; convention du dépôt conservée. |

Post-design : inchangé. Aucun écart non justifié.

## Project Structure

### Documentation (this feature)

```text
specs/012-delivery-no-wasted-trip/
├── spec.md
├── plan.md              # ce fichier
├── research.md          # choix et justifications (§1 à §9)
├── data-model.md        # colonnes, enums, transitions, mouvements d'argent
├── quickstart.md        # vérification de bout en bout
├── contracts/api.md     # endpoints et champs ajoutés
├── checklists/requirements.md
└── tasks.md             # /speckit.tasks
```

### Source Code (repository root)

```text
apps/api/src/
├── modules/deliveries/
│   ├── deliveries.service.ts        # garde fail, call-attempt, buyer-unreachable, close-unreachable,
│   │                                # propagation aux rattachées, détachement, remboursement des articles
│   ├── attachment.service.ts        # NEW : findAttachable (PostGIS), attach/detach
│   ├── dispatch.service.ts          # offres et diffusion : exclure les rattachées, gain total
│   ├── deliveries.controller.ts     # 3 routes livreur
│   ├── deliveries.mapper.ts         # buyerWait, attachedOrders, totalCourierFee
│   ├── contracts/delivery.contract.ts
│   └── entities/{delivery,delivery-event}.entity.ts
├── modules/orders/
│   ├── checkout.service.ts          # preview/create : rattachement, livraison au supplément (0 par défaut), attachment
│   ├── contracts/checkout.contract.ts
│   └── entities/order.entity.ts     # attachedToOrder
├── modules/settings/
│   ├── platform-settings.service.ts # 5 clés
│   ├── delivery-pricing.service.ts  # raison ATTACHED
│   └── public-settings.controller.ts
├── modules/notifications/           # 3 types, audiences
├── modules/wallet/                  # 2 types de mouvement
├── modules/admin/                   # réglages, goods-refund, AdminDelivery
├── modules/suppliers/ (ou orders)   # parcel-returned, parcel-dispute
└── modules/db/migrations/Migration20261130090000.ts

apps/mobile/src/features/
├── courier/components/active-delivery-screen.tsx  # appel tracé, « Client introuvable », minuteur, commandes rattachées
├── courier/components/offers-screen.tsx           # badge « + 1 commande », gain total
├── courier/hooks/use-offline-queue.ts             # nouvelles actions
├── cart/components/checkout-flow.tsx              # bandeau « voyagera avec »
├── orders/components/order-tracking.tsx           # « votre livreur vous attend », commandes groupées
└── supplier-dashboard/components/order-detail-screen.tsx  # groupées, « colis récupéré » / contester

apps/web-spa/app/features/admin/
├── orders/pages/admin-order-detail-page.tsx       # ConfirmDialog course en échec → livrée ; remboursement articles
└── settings/…                                      # deux cartes de réglages
```

**Structure Decision**: monorepo existant (API NestJS, apps mobiles Expo hors workspace, back-office web-spa). Un seul service nouveau, `AttachmentService`, dans le module deliveries ; le reste étend des fichiers existants.

## Mise en œuvre par lots

1. **Socle API** : migration, enums, réglages, notifications, mouvements de portefeuille.
2. **US3 + garde** (petit, utile tout de suite) : confirmation back-office ; routes de la procédure ; garde derrière `buyer_unreachable_gate = false`.
3. **US1 mobile** : écran de course Livreur (appel tracé, minuteur, clôture) ; suivi acheteur ; app Fournisseur (colis rendu). Build EAS, puis activation de la garde.
4. **US2** : `AttachmentService`, panier, propagation des statuts, offres, détachement ; bandeau panier, écrans Livreur et Fournisseur.
5. **US4** : cartes de réglages au back-office.

Déploiement API : SQL de la migration appliqué avant le push, puis `migration:up --only Migration20261130090000` (voir mémoire « registre de migrations »). Apps : nouveau build EAS des trois variantes ; l'API reste compatible avec les anciennes.

## Risques

| Risque | Parade |
|---|---|
| Livreur bloqué par la garde sans réseau pour appeler | La tentative est tracée au toucher du bouton, même si l'appel échoue (file hors-ligne) ; motifs `OTHER` / `CUSTOMER_REFUSED` toujours libres ; support joignable. |
| Livraison rattachée oubliée lors d'une transition | Toute transition passe par une fonction unique `applyToGroup(delivery, fn)` ; tests de propagation sur chaque transition. |
| Double paiement du livreur | Règlement idempotent sur `delivery_id` (existant) ; la rattachée a sa propre ligne, à 0 par défaut. |
| Rattachement obtenu au panier, perdu avant paiement | `create` refait la détection ; prix figé à la création, détachement ensuite payé par eBio. |
| Boutique en dette après remboursement des articles | Déjà encadré par `supplier_max_debt` (blocage des espèces au-delà). |

## Complexity Tracking

Aucun écart à justifier au-delà de ceux déjà acceptés (mobile sans SDK généré, dossier `specs/`).
