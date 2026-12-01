# Feature Specification: Livraison sans trajet perdu

**Feature Branch**: `012-delivery-no-wasted-trip`
**Created**: 2026-11-29
**Status**: Draft
**Input**: User description: "Livraison sans trajet perdu : deux problèmes constatés en production le 26/11/2026 (commandes EB-20261125-002 et -003). 1) Le livreur qui ne trouve pas le client n'a qu'un bouton « échec » ; reprendre le modèle Uber Eats : appel depuis l'app, bouton « client introuvable » qui prévient le client et lance un minuteur réglable, support intégré ; l'échec n'est possible qu'après ces étapes et le livreur qui les a suivies est payé. Confirmation explicite au back-office quand un admin passe à « livrée » une commande dont la course est en échec. 2) Deuxième commande vers la même adresse : rattachée à la livraison en cours tant que la première n'est pas récupérée, livraison offerte ou réduite annoncée dans le panier, un trajet payé une fois au livreur avec un supplément par commande ajoutée. V2 hors périmètre : autre boutique ajoutée comme arrêt."

## Contexte

Le 26/11/2026, un client a passé deux paniers dans la même boutique, vers la même adresse, à 37 minutes d'écart. Il a payé deux fois la livraison (600 + 600 FCFA). Le livreur a pris les deux courses, n'a pas trouvé l'adresse, les a déclarées en échec alors que le client attendait, puis a remis les deux colis en un seul passage. Un admin a passé les commandes à « livrée ». Le livreur n'a pas été payé et la boutique a touché les frais de livraison. Le défaut de paiement est corrigé (commit f9e981d) et les comptes régularisés, mais les deux causes restent :

1. le livreur n'a aucun recours entre « je cherche » et « échec » ;
2. rien ne relie deux commandes du même client vers le même endroit.

En production, 3 commandes livrées sur 7 sont une deuxième commande vers le même endroit en moins de 6 heures.

Référence : Uber Eats impose au livreur d'appeler le client, puis de lancer un minuteur de 7 minutes qui prévient le client ; passé ce délai, le livreur clôture la course et il est payé. Uber regroupe aussi plusieurs commandes en un trajet, payé au trajet, ce qui lui vaut des critiques quand le livreur n'est pas rémunéré pour le temps passé sur chaque commande.

## Clarifications

### Session 2026-11-29

- Q: Commande en espèces clôturée en « client injoignable » : qui paie le livreur et comment récupère-t-il l'argent avancé ? → A: eBio paie la part du livreur ; la boutique lui rembourse le prix des articles au retour du colis.
- Q: Qui finance le supplément du livreur pour une commande rattachée ? → A: Le client paie une livraison réduite, égale au supplément (150 FCFA par défaut) ; aucun coût pour eBio.
- Q: Montant du supplément par défaut ? → A: 0 (session du 2026-12-01) : le livreur passe à la même boutique et fait le même trajet, la livraison de la commande rattachée est offerte ; le montant reste réglable de 0 à 1 000 FCFA.

## Vocabulaire

- **Course** : le trajet d'un livreur de la boutique au client pour une ou plusieurs commandes.
- **Client introuvable** : procédure suivie par le livreur sur place quand il ne trouve pas le client ou l'adresse : appel, alerte au client, minuteur, support.
- **Minuteur d'attente** : délai pendant lequel le livreur attend une réaction du client après l'alerte (7 minutes par défaut).
- **Commande rattachée** : une commande passée par un client vers la même adresse et dans la même boutique qu'une commande pas encore récupérée par le livreur, et qui voyage avec elle.
- **Supplément par commande ajoutée** : ce que le livreur touche en plus de sa course pour chaque commande rattachée ; le client le paie sous forme de livraison réduite.

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Le livreur qui ne trouve pas le client (Priority: P1)

Regis arrive dans le quartier mais ne trouve pas la maison. Dans l'app, l'écran de la course lui propose « Appeler le client ». Le client ne répond pas. Regis appuie sur « Client introuvable » : le client reçoit une notification et un SMS (« Votre livreur est arrivé et ne vous trouve pas, appelez-le »), et un minuteur de 7 minutes démarre sur l'écran de Regis. Le client rappelle au bout de 3 minutes et vient chercher son colis : Regis saisit le code et la course est livrée. Si personne ne s'était manifesté, à la fin du minuteur Regis aurait pu clôturer la course comme « client injoignable » et être payé.

**Why this priority**: C'est la cause directe de l'incident du 26/11 : des colis remis déclarés en échec, un livreur impayé, un client qui attendait. Chaque échec évité est une vente, un livreur payé et un client servi.

**Independent Test**: Un livreur en course appuie sur « Client introuvable » sans avoir appelé, puis après avoir appelé ; on vérifie que l'alerte part au client, que le minuteur s'affiche, que l'échec reste impossible avant la fin du minuteur, et qu'à la fin le livreur peut clôturer et reçoit sa part.

**Acceptance Scenarios**:

1. **Given** une course en route vers le client, **When** le livreur ouvre l'écran de la course, **Then** il voit « Appeler le client » et « Contacter le support » en permanence, et le bouton « Client introuvable » à son arrivée.
2. **Given** un livreur qui n'a pas encore tenté d'appeler le client depuis l'app, **When** il appuie sur « Client introuvable », **Then** l'app lui demande d'abord d'appeler le client.
3. **Given** un appel tenté, **When** le livreur appuie sur « Client introuvable », **Then** le client reçoit une notification et un SMS avec le nom et le numéro du livreur, et un minuteur d'attente démarre (7 minutes par défaut).
4. **Given** un minuteur en cours, **When** le client se manifeste et le livreur saisit le code, **Then** la course est livrée normalement et le minuteur disparaît.
5. **Given** un minuteur en cours, **When** le livreur veut déclarer un échec, **Then** l'app l'en empêche et affiche le temps restant (sauf motifs qui ne dépendent pas du client, voir FR-006).
6. **Given** un minuteur écoulé sans réaction du client, **When** le livreur clôture la course en « client injoignable », **Then** il est payé de sa part de la course comme pour une course livrée, et la boutique et le support sont prévenus.
7. **Given** un livreur qui a déclaré un échec sans suivre la procédure (motif hors client), **When** la course se clôt, **Then** il n'est payé que si la commande est finalement livrée (règle déjà en place depuis f9e981d).

---

### User Story 2 - La deuxième commande voyage avec la première (Priority: P1)

Le client a commandé à 11h37 chez LAMICHKA. À 12h14, il revient dans l'app pour ajouter des articles de la même boutique, livrés à la même adresse. La première commande n'est pas encore partie de la boutique. Le panier lui affiche : « Votre commande précédente n'est pas encore partie : celle-ci voyagera avec, livraison offerte. » Il ne paie que ses articles (le supplément, 0 par défaut, est réglable). La boutique voit les deux commandes groupées, le livreur (déjà assigné ou non) les récupère ensemble et les remet en un seul passage.

**Why this priority**: 3 commandes livrées sur 7 sont dans ce cas. Aujourd'hui le client paie deux livraisons pour un seul trajet, et le livreur peut faire deux déplacements ou toucher deux courses pour un seul.

**Independent Test**: Un client passe une commande livrée, puis, avant que le livreur ne l'ait récupérée, une seconde dans la même boutique vers la même adresse ; on vérifie l'annonce dans le panier, les frais de livraison calculés par la plateforme, le regroupement côté boutique et côté livreur, et un seul paiement de course plus le supplément.

**Acceptance Scenarios**:

1. **Given** une commande livrée pas encore récupérée par le livreur, **When** le même client prépare une commande dans la même boutique vers une adresse à moins de 100 m, **Then** le panier annonce le rattachement et les frais de livraison réduits (égaux au supplément du livreur) avant le paiement.
2. **Given** la première commande déjà récupérée par le livreur, **When** le client prépare la seconde, **Then** les frais de livraison sont normaux et aucun rattachement n'est annoncé.
3. **Given** une commande rattachée payée, **When** un livreur est déjà assigné à la première, **Then** la seconde lui est ajoutée et il reçoit une notification (« 1 commande ajoutée à votre course, même client, même boutique, +X FCFA »).
4. **Given** une commande rattachée payée, **When** aucun livreur n'est encore assigné, **Then** l'offre envoyée aux livreurs présente les deux commandes comme une seule course, avec la rémunération totale.
5. **Given** une course avec une commande rattachée, **When** le livreur la livre, **Then** il est payé une fois sa course plus le supplément par commande ajoutée, et chaque commande est clôturée.
6. **Given** une adresse différente ou une autre boutique, **When** le client commande, **Then** aucune règle de rattachement ne s'applique (autre boutique : version 2).

---

### User Story 3 - L'admin qui passe à « livrée » une commande en échec (Priority: P2)

Une admin reçoit un appel du client : « J'ai bien reçu ma commande. » Dans le back-office, la commande affiche une course en échec. Quand elle la passe à « livrée », une confirmation lui indique : « Le livreur Regis sera payé 540 FCFA. La boutique ne touchera pas les frais de livraison. » Elle confirme.

**Why this priority**: Le paiement est déjà juste depuis f9e981d ; ce qui manque, c'est que l'admin sache ce que son geste déclenche.

**Independent Test**: Une commande dont la course est en échec est passée à « livrée » depuis le back-office ; on vérifie le message de confirmation, son contenu chiffré, et qu'annuler ne change rien.

**Acceptance Scenarios**:

1. **Given** une commande dont la course est en échec, **When** un admin la passe à « livrée », **Then** une confirmation affiche le nom du livreur, le montant qu'il touchera et le fait que la boutique ne garde pas les frais de livraison.
2. **Given** cette confirmation, **When** l'admin annule, **Then** rien ne change.
3. **Given** une commande sans course en échec, **When** un admin la passe à « livrée », **Then** le parcours actuel ne change pas.

---

### User Story 4 - eBio règle la procédure et les montants (Priority: P3)

Depuis les paramètres du back-office, eBio règle la durée du minuteur d'attente, la distance de rattachement et le supplément par commande rattachée (payé par le client, versé au livreur).

**Why this priority**: Les valeurs par défaut suffisent au lancement ; les régler permet d'ajuster après observation.

**Independent Test**: Modifier chaque réglage et vérifier qu'une nouvelle course ou un nouveau panier l'applique.

**Acceptance Scenarios**:

1. **Given** les paramètres plateforme, **When** eBio change la durée du minuteur (entre 3 et 15 minutes), **Then** les procédures « client introuvable » suivantes l'utilisent.
2. **Given** les paramètres plateforme, **When** eBio change le supplément, **Then** les paniers et courses suivants l'appliquent, sans toucher aux commandes déjà payées.

---

### Edge Cases

- Le client se manifeste après la fin du minuteur mais avant que le livreur clôture : la course reste livrable normalement.
- Le livreur clôture en « client injoignable » : que devient le colis ? Par défaut, il le rapporte à la boutique et le support contacte le client (re-livraison ou remboursement, traités par le support, hors de cette spec).
- Commande en espèces et client injoignable : le livreur n'a encaissé aucun frais et a avancé le prix des articles à la boutique. eBio lui paie sa part de la course (FR-022) et la boutique lui rembourse le prix des articles quand il rapporte le colis (FR-023).
- Le client sans numéro de téléphone joignable : l'alerte part par notification seule, la procédure reste la même.
- Le livreur n'a pas de réseau pour appeler depuis l'app : la tentative d'appel est enregistrée dès qu'il appuie sur le bouton, même si l'appel n'aboutit pas.
- La commande rattachée n'est pas prête quand le livreur arrive à la boutique : la première part seule, la seconde redevient une livraison normale, sans frais supplémentaires pour le client (eBio porte la course en plus).
- La boutique refuse la seconde commande : la première n'est pas affectée.
- La première commande est annulée après le rattachement : la seconde garde sa livraison et devient la commande principale de la course ; le client ne paie pas de frais de livraison a posteriori.
- Le client fait une troisième commande : même règle, rattachée tant que rien n'est récupéré, dans la limite d'un nombre maximal de commandes par course (5 par défaut).
- La première commande est en espèces et la seconde en ligne (ou l'inverse) : le rattachement s'applique ; chaque commande garde son mode de paiement et ses règles propres.
- Commande pour un proche (diaspora, 009) ou commande terroir (011) : exclues du rattachement en v1.

## Requirements *(mandatory)*

### Functional Requirements

**Client introuvable**

- **FR-001**: L'écran d'une course en cours MUST proposer d'appeler le client et de contacter le support à tout moment.
- **FR-002**: Le système MUST enregistrer chaque tentative d'appel du livreur vers le client (date, course).
- **FR-003**: Le livreur MUST pouvoir déclencher « Client introuvable » seulement après au moins une tentative d'appel enregistrée sur la course.
- **FR-004**: « Client introuvable » MUST prévenir le client par notification et par SMS, avec le nom du livreur et un moyen de le joindre, et démarrer un minuteur d'attente visible par le livreur.
- **FR-005**: La durée du minuteur MUST être un réglage plateforme, 7 minutes par défaut, entre 3 et 15 minutes.
- **FR-006**: Les motifs d'échec qui dépendent du client (adresse introuvable, client absent ou injoignable) MUST être indisponibles tant que la procédure « client introuvable » n'est pas allée au bout du minuteur. Les autres motifs (colis endommagé, accident, refus du client sur place, problème à la boutique) restent disponibles à tout moment.
- **FR-007**: À la fin du minuteur, le livreur MUST pouvoir clôturer la course en « client injoignable » ; il MUST alors être payé de sa part de la course comme pour une course livrée (commande payée en ligne).
- **FR-008**: La clôture en « client injoignable » MUST prévenir la boutique et le support, et indiquer au livreur de rapporter le colis à la boutique.
- **FR-009**: Une course livrée pendant ou après le minuteur MUST se clôturer normalement (code du client), sans pénalité pour le livreur.
- **FR-022**: Pour une commande en espèces clôturée en « client injoignable », eBio MUST payer au livreur sa part de la course (le livreur n'a encaissé aucun frais).
- **FR-023**: Pour une commande en espèces clôturée en « client injoignable », la boutique MUST rembourser au livreur le prix des articles quand il rapporte le colis ; le système MUST suivre ce remboursement jusqu'à ce que la boutique le confirme, et le support MUST pouvoir intervenir en cas de désaccord.
- **FR-010**: Le support MUST voir, pour une course, l'historique de la procédure : tentatives d'appel, alerte, début et fin du minuteur, clôture.

**Commande rattachée**

- **FR-011**: Au calcul du panier, le système MUST détecter une commande du même client, dans la même boutique, avec une adresse de livraison à moins de 100 m (réglable), dont la livraison n'est pas encore récupérée par un livreur et qui n'est ni annulée ni livrée.
- **FR-012**: Dans ce cas, le panier MUST annoncer le rattachement avant le paiement et appliquer des frais de livraison réduits, calculés par la plateforme et égaux au supplément du livreur (FR-014).
- **FR-013**: Une commande rattachée payée MUST rejoindre la course de la première : même livreur s'il est assigné (et notifié avec le supplément), ou une seule offre groupée aux livreurs sinon.
- **FR-014**: Le livreur d'une course avec commandes rattachées MUST être payé une seule fois sa part de course, plus un supplément par commande ajoutée (réglage plateforme, 0 par défaut : un seul trajet, une seule course payée).
- **FR-015**: Le supplément du livreur MUST être financé par les frais de livraison réduits payés par le client pour la commande rattachée ; une commande rattachée ne coûte rien à eBio et ne réduit pas la part du livreur sur la première commande. eBio ne prend pas de commission sur ce supplément.
- **FR-016**: La boutique MUST voir les commandes rattachées regroupées et savoir qu'elles partent ensemble.
- **FR-017**: Si la commande rattachée n'est pas prête quand le livreur récupère la première, le système MUST la détacher et la traiter comme une livraison normale, sans frais supplémentaires pour le client.
- **FR-018**: Le rattachement MUST être limité à un nombre maximal de commandes par course (5 par défaut) et exclure les commandes pour un proche et les commandes terroir.
- **FR-019**: Le versement à la boutique MUST ne jamais inclure de frais de livraison pour une commande livrée par un livreur eBio, rattachée ou non.

**Back-office**

- **FR-020**: Passer à « livrée » une commande dont la course est en échec MUST demander une confirmation qui affiche le livreur, le montant qu'il touchera et le fait que la boutique ne garde pas les frais de livraison.
- **FR-021**: Les réglages du minuteur, de la distance de rattachement, du supplément par commande rattachée et du nombre maximal de commandes par course MUST être modifiables dans les paramètres plateforme et ne s'appliquer qu'aux paniers et courses suivants.

### Key Entities

- **Procédure client introuvable** : rattachée à une course ; tentatives d'appel (dates), alerte envoyée (date, canaux), début et fin du minuteur, issue (livrée, client injoignable).
- **Course** : existante ; gagne la liste de ses commandes rattachées et le supplément versé au livreur.
- **Commande rattachée** : une commande liée à la course d'une commande précédente du même client, avec ses frais de livraison réduits.
- **Réglages plateforme** : durée du minuteur, distance de rattachement, supplément par commande rattachée (frais réduits du client, gain du livreur), nombre maximal de commandes par course.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: Aucune course déclarée en échec pour un motif lié au client sans tentative d'appel ni minuteur écoulé.
- **SC-002**: Le nombre de commandes passées à « livrée » par un admin après un échec de course baisse d'au moins 80 % sur les 2 mois suivant la mise en service.
- **SC-003**: 100 % des livreurs ayant suivi la procédure jusqu'au bout sont payés de leur course, sans intervention manuelle.
- **SC-004**: Aucun client ne paie deux fois la livraison pour deux commandes de la même boutique vers la même adresse quand la première n'était pas encore partie.
- **SC-005**: Les commandes rattachées sont remises en un seul passage dans au moins 90 % des cas.
- **SC-006**: Un livreur touche, pour une course avec une commande rattachée, au moins sa part de course plus le supplément, jamais moins que pour une course simple.

## Assumptions

- Le correctif f9e981d (une course en échec puis commande passée à « livrée » paie le livreur et retire les frais du versement boutique) est en production et reste la règle de secours.
- L'appel se fait par la composition normale du téléphone du livreur ; aucun numéro masqué en v1.
- Le SMS au client passe par le fournisseur SMS actuel (numéros béninois) ; hors Bénin, la notification seule.
- Le colis d'une course clôturée en « client injoignable » revient à la boutique ; la suite (re-livraison, remboursement) est traitée par le support comme aujourd'hui.
- Le rattachement réutilise la notion de tournée du panier unifié (006) ; seules les commandes d'une même boutique sont concernées en v1.
- Les apps mobiles ne changent qu'avec un nouveau build ; l'API doit rester compatible avec les anciennes versions de l'app Livreur (ancien bouton « échec ») pendant la transition.

## Out of Scope

- Rattacher une commande d'une autre boutique comme arrêt supplémentaire (v2).
- Numéros masqués ou appels passés par la plateforme.
- Re-livraison automatique après « client injoignable ».
- Modifier une commande déjà payée (ajouter des articles à la même commande).
