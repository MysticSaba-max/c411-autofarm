# c411-autofarm

Remontée de ratio sur [c411.org](https://c411.org) à **débit crédible**.

Le principe : le tracker crédite un torrent au maximum `secondes écoulées × 125 Mo/s`, et ce
plafond est **par couple (compte, torrent)** — empiler des peers sur un même torrent n'ajoute
rien. Le script annonce donc **un peer par torrent**, sur beaucoup de torrents différents, en
répartissant un débit total choisi à l'avance.

C'est ce débit total qui se voit de l'extérieur. Tout l'intérêt est de le garder plausible.

> ⚠️ **Projet éducatif et expérimental uniquement.** Ce dépôt sert à comprendre comment un
> tracker BitTorrent compte l'upload et le ratio. Il n'est pas fait pour tricher sur un
> compte : tu l'utilises à tes risques, et tu es seul responsable de ce que tu en fais.
> Voir [Avertissement](#avertissement).

---

## Sommaire

- [Démarrage rapide](#démarrage-rapide)
- [Obtenir le cookie](docs/obtenir-le-cookie.md)
- [Profils et débits](#profils-et-débits)
- [Combien par heure](#combien-par-heure)
- [Options](#options)
- [Comment ça marche](#comment-ça-marche)
- [Risques](#risques)
- [Voir aussi](#voir-aussi)
- [Avertissement](#avertissement)

---

## Démarrage rapide

```bash
git clone <ce-repo> && cd c411-autofarm
# Node 18+ suffit, aucune dépendance à installer.

echo "COOKIE_ICI" > .cookie          # voir docs/obtenir-le-cookie.md
node farm.mjs --dry-run             # vérifie le cookie et affiche le plan
node farm.mjs                       # profil par défaut : 1 Gbit/s, 40 torrents, 2 min
```

Le `--dry-run` affiche le nom du compte et le ratio : si ça s'affiche, le cookie est bon.

---

## Profils et débits

Le plafond du tracker (125 Mo/s par torrent) n'est **pas** la bonne référence : un torrent
obscur à deux seeders ne rend pas 125 Mo/s. Ce qui se remarque, c'est le débit total.

| Profil | `--mbit` | `--torrents` | `--seconds` | Par torrent | Par passage |
|---|---|---|---|---|---|
| Très prudent | 100 | 20 | 180 | 0,63 Mo/s | **2,25 Go** |
| Prudent | 250 | 30 | 150 | 1,04 Mo/s | **4,69 Go** |
| Seedbox | 500 | 40 | 120 | 1,56 Mo/s | **7,5 Go** |
| **Défaut** | 1000 | 40 | 120 | 3,13 Mo/s | **15 Go** |
| Seedbox rapide | 2000 | 40 | 120 | 6,25 Mo/s | **30 Go** |

Pour référence, un lien fibre domestique fait 1 Gbit/s, une seedbox 1 à 10 Gbit/s.

```bash
node farm.mjs --mbit 100  --torrents 20 --seconds 180   # très prudent
node farm.mjs --mbit 250  --torrents 30 --seconds 150   # prudent
node farm.mjs                                           # défaut, 1 Gbit/s
node farm.mjs --mbit 2000 --torrents 40 --seconds 120   # seedbox rapide
```

---

## Combien par heure

Un torrent ne recrédite pas avant ~20 min, d'où un cycle de 20 min en mode `--loop`, soit
**3 passages par heure**.

| Profil | Par passage | Par heure (3 passages) | Par jour |
|---|---|---|---|
| Très prudent (100 Mbit) | 2,25 Go | **6,8 Go** | 162 Go |
| Prudent (250 Mbit) | 4,69 Go | **14 Go** | 338 Go |
| Seedbox (500 Mbit) | 7,5 Go | **22,5 Go** | 540 Go |
| Défaut (1000 Mbit) | 15 Go | **45 Go** | 1,08 To |
| Seedbox rapide (2000 Mbit) | 30 Go | **90 Go** | 2,16 To |

```bash
node farm.mjs --mbit 100 --torrents 20 --seconds 180 --loop
```

Chiffres **théoriques**. En pratique il faut retirer :

- **~10 à 15 %** d'écart entre le plan et le crédit réellement appliqué (mesuré : 12,2 Go
  crédités pour un plan de 14 Go sur le profil défaut) ;
- les torrents **plus petits que `--min-size`**, ignorés ;
- le **catalogue disponible** : il faut ~120 torrents distincts par heure pour tenir la
  cadence. Si la réserve s'épuise, les passages rétrécissent.

Compter donc **~6 Go/h** en très prudent et **~38 Go/h** au défaut.

---

## Options

| Option | Défaut | Rôle |
|---|---|---|
| `--cookie <str>` | — | cookie du navigateur (ou `$C411_COOKIE`, ou `.cookie`) |
| `--mbit <n>` | `1000` | débit **total** simulé, en Mbit/s |
| `--torrents <n>` | `40` | torrents par passage |
| `--seconds <n>` | `120` | maintien par torrent |
| `--concurrency <n>` | `10` | annonces simultanées |
| `--max-factor <n>` | `3` | delta plafonné à N× la taille du torrent |
| `--min-size <Mo>` | `50` | ignore les torrents plus petits |
| `--cooldown <min>` | `20` | réattente avant de réutiliser un torrent |
| `--loop` | off | enchaîne les passages |
| `--rounds <n>` | ∞ | nombre de passages en mode `--loop` |
| `--dry-run` | off | affiche le plan sans rien envoyer |

---

## Comment ça marche

1. **Cookie** → `GET /api/auth/me` lit le compte et le ratio.
2. **Passkey** : lue dans un `.torrent` du compte courant (elle change à chaque compte, et un
   `.torrent` porte l'URL d'annonce complète).
3. **Sélection** : pagine `/api/torrents`, écarte les torrents en réattente et les fichiers
   trop petits.
4. **Annonce `started`** sur chaque torrent, avec `left` = taille.
5. **Attente** de `--seconds`.
6. **Annonce `stopped`** avec le delta calculé :
   `min(part du débit × secondes, taille × --max-factor)`.
7. **Attente du crédit** : les stats du site sont différées de 20 à 60 s.

Le `peer_id` fait exactement 20 octets (`-C411RM-` + 12 caractères), longueur exigée par le
tracker — c'est la première cause d'échec quand on bricole à la main.

---

## Risques

⚠️ **Ce script écrit de fausses statistiques sur un compte réel.** Le tracker détecte les
« anomalies de vitesse » et suspend définitivement l'accès au tracker. C'est arrivé à un
compte lors de la mise au point : 250 torrents × 125 Mo/s d'un coup, soit ~31 Go/s cumulés.

Ce qui limite le risque, et que le script applique par défaut :

- un débit **total** crédible plutôt que le plafond par torrent ;
- un **delta plafonné** à 3× la taille du torrent (on ne rend pas 7 Go sur un fichier de
  200 Mo) ;
- des torrents **ignorés** s'ils sont trop petits pour justifier le débit annoncé ;
- une **réattente** de 20 min par torrent.

Aucun réglage ne rend l'opération sûre. Reste sur le profil prudent si tu veux dormir
tranquille, et n'enchaîne pas les passages en rafale.

Si tu préfères la voie légitime : c411 a une monnaie, les **Zen**, qui achètent du crédit de
téléchargement. Le guide officiel est sur `https://c411.org/guide/tokens`.

---

## Voir aussi

Flux RSS des liens de Loadix : [loadix.fun/rss/liens.xml](https://loadix.fun/rss/liens.xml).

---

## Avertissement

Ce projet est fourni **uniquement à des fins éducatives et expérimentales** : étudier le
protocole d'annonce BitTorrent et la façon dont un tracker calcule le ratio.

- Il n'encourage ni ne cautionne la triche, le contournement des règles d'un tracker ou
  toute violation des lois et des conditions d'utilisation applicables.
- L'auteur n'est pas responsable de l'usage qui en est fait, ni des suspensions ou
  bannissements de compte qui pourraient en découler.
- Chaque utilisateur est seul responsable de ce qu'il en fait.

---

## Licence

MIT. Fourni à des fins éducatives et expérimentales uniquement ; voir [Avertissement](#avertissement).
