# Quickstart: Livraison sans trajet perdu (012)

Vérification locale (API :3010, base de dev). Comptes : un acheteur, une boutique validée, un livreur validé et disponible près de la boutique.

## 1. Commande rattachée

1. Acheteur : commander chez la boutique, livraison, payer en ligne (`EB-…-001`).
2. Avant tout pickup, refaire un panier dans la même boutique, même adresse.
   - `POST /api/checkout/preview` → `attachment.supplement = 0`, `deliveryFee = 0` (défaut).
   - Dans l'app Client, le panier affiche « … voyagera avec, livraison offerte ».
3. Payer. Boutique : accepter et passer les deux commandes à « prête ».
4. Livreur : une seule offre, `attachedOrdersCount = 1`, gain total = part de la course (+ supplément s’il est réglé). Accepter, récupérer : les deux livraisons passent `PICKED_UP`, un seul code envoyé à l'acheteur.
5. Livrer avec le code : les deux commandes `DELIVERED`.
6. Vérifier en base : `DELIVERY_EARNING` de la part de course (aucun pour la commande rattachée à 0) ; ventes boutique sans les frais de livraison (`SALE_CREDIT`).

Variante : à l'étape 3, ne passer que la première à « prête » puis la récupérer → la seconde est détachée (`DETACHED`), re-diffusée, l'acheteur ne paie rien de plus, `PLATFORM_MARKETING` débité de la différence.

## 2. Client introuvable

1. Livreur en course `IN_TRANSIT`, `buyer_unreachable_gate = true`.
2. `POST …/fail { reason: 'ADDRESS_NOT_FOUND' }` → 409.
3. `POST …/buyer-unreachable` sans appel → 422 `CALL_REQUIRED`.
4. `POST …/call-attempt` puis `…/buyer-unreachable` → acheteur notifié (push, SMS), `waitEndsAt` = +7 min.
5. `POST …/close-unreachable` avant la fin → 409 `WAIT_NOT_OVER`. Après (régler `buyer_wait_minutes = 3` pour tester) → `FAILED` / `CUSTOMER_UNREACHABLE`, `DELIVERY_EARNING` crédité.
6. Commande en espèces : idem, plus `DELIVERY_UNREACHABLE_COST` sur le compte eBio et `goods_refund_status = PENDING`. Boutique : `POST /api/supplier/deliveries/:id/parcel-returned` → `COURIER_GOODS_REFUND` boutique → livreur.

## 3. Back-office

Commande dont la course est `FAILED` : passer à « Livrée » → la confirmation affiche « Le livreur X sera payé N FCFA. La boutique ne touchera pas les frais de livraison. » Annuler ne change rien.

## Tests automatisés

- Unitaires : `attachment.service.spec.ts` (critères de rattachement), `deliveries.service.spec.ts` (garde du `fail`, minuteur, propagation des statuts aux rattachées, détachement), `supplier-share` inchangé.
- e2e (testcontainers PostGIS) : `order-attachment.e2e-spec.ts` (panier → livraison → règlement), `buyer-unreachable.e2e-spec.ts` (procédure, paiement en ligne et espèces, remboursement des articles).
