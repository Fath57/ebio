# Captures d'écran store, eBio

Captures PNG **1080 × 1920** (9:16), prises sur émulateur Android (API 35), barre de statut en mode démo (9:00, batterie pleine, Wi-Fi).

| Dossier | App | Package | Données |
|---|---|---|---|
| `client/` | eBio (client) | `com.ebio.mobile` | API de production (vrais produits, position Cotonou) |
| `supplier/` | eBio Fournisseur | `com.ebio.supplier` | API locale, boutique de démo « Huiles Bio Koffi » |
| `courier/` | eBio Livreur | `com.ebio.courier` | API locale, livreur de démo, course EB-20260906-001 |

## Google Play
Format accepté tel quel (téléphone : 16:9 ou 9:16, 320 à 3840 px). Glisser les fichiers dans Play Console → Fiche du Play Store → Captures d'écran (téléphone). Minimum 2, maximum 8 par app.

## App Store
Apple exige le format iPhone : la case « iPhone avec Dynamic Island (écran moyen) » prend du **1179 × 2556** (type API `APP_IPHONE_61`). Les captures Android ne passent pas telles quelles.

`ios/client/` et `ios/supplier/` (5 chacune, 2026-12-01) sont **montées** par `ios-compose.py` à partir des captures Android : barre d'état Android retirée, capture aux coins arrondis sur fond vert eBio, titre en DM Serif Display et sous-titre en Plus Jakarta Sans. Le simulateur iOS d'EAS n'étant pas ouvert sur le compte, c'est la voie retenue. Le portefeuille est volontairement écarté (règle 5.1.1(ix)). Pour changer un titre ou l'ordre : éditer `SHOTS` dans le script, relancer `python3 apps/mobile/store/screenshots/ios-compose.py`. Envoi dans App Store Connect par l'API (voir la mémoire projet « iOS »).

## Refaire une capture
Outil utilisé : `adb exec-out screencap -p` sur l'AVD `ebio_store` (1080 × 1920, densité 420, clavier matériel). Voir la mémoire projet « dev-loop mobile » pour le dev-client et Metro.
