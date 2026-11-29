# Obtenir le cookie c411

Le script a besoin de deux cookies de `c411.org` :

| Cookie | Rôle |
|---|---|
| `__Host-c411_session` | la session — c'est lui qui identifie ton compte |
| `__csrf` | jeton anti-CSRF, envoyé par le navigateur accompagné de la session |

⚠️ `__Host-c411_session` est **HttpOnly** : `document.cookie` dans la console ne l'affiche
pas. Il faut passer par l'onglet Réseau. C'est la cause n°1 des cookies incomplets.

---

## Méthode fiable — onglet Réseau (Firefox et Chrome)

1. Se connecter sur <https://c411.org>.
2. Ouvrir les outils de développement : **F12** (ou `Ctrl+Maj+I`).
3. Onglet **Réseau** / **Network**.
4. Recharger la page (**F5**).
5. Cliquer sur la première requête vers `c411.org` (souvent `document` ou `/api/auth/me`).
6. Panneau de droite → **En-têtes** / **Headers** → section **En-têtes de la requête** /
   **Request Headers**.
7. Repérer la ligne **`Cookie:`** et copier **toute sa valeur**.

Elle ressemble à ça :

```
__csrf=1fad9b8d-cf5d-420e-86ef-215b19e6028c; community-nav=expanded; __Host-c411_session=8c1ca6b3ed93bee49fbea19665b94282ec750e9a2f22472a7a3b309ad175b545
```

8. La coller telle quelle dans `.cookie` (un seul fichier, une seule ligne).

```bash
echo 'COLLE_ICI' > .cookie
```

---

## Méthode alternative — onglet Stockage

Si la ligne `Cookie:` est difficile à attraper :

1. **F12** → onglet **Application** (Chrome) ou **Stockage** (Firefox).
2. Section **Cookies** → `https://c411.org`.
3. Relever la **valeur** de `__Host-c411_session`, puis celle de `__csrf`.
4. Les recoller à la main, séparés par `; ` :

```
__csrf=<valeur>; __Host-c411_session=<valeur>
```

L'ordre n'a pas d'importance, mais les deux-points et l'espace après le point-virgule si.

---

## Vérifier que le cookie est bon

```bash
node farm.mjs --dry-run
```

Attendu :

```
c411 autofarm — compte <ton_pseudo>, ratio <x.xx>
débit 1000 Mbit/s sur 40 torrents = 3.13 Mo/s chacun
un passage ≈ 15.00 Go en 120s
```

Si le nom du compte s'affiche, le cookie est valide.

Sinon, les erreurs possibles :

| Message | Cause |
|---|---|
| `Cookie manquant` | `.cookie` vide ou non trouvé |
| `passkey introuvable — cookie expiré ?` | session périmée, refaire la manip |
| `HTTP 401` | mauvais cookie, ou site en « accès restreint » |
| `HTTP 403` | compte suspendu du tracker |

---

## Durée de vie

Le cookie de session expire vite — quelques jours, parfois moins après une reconnexion
ailleurs. Le script le dit en clair quand c'est périmé ; il suffit de refaire la manip.

**Ne commite jamais le fichier `.cookie`** : il est déjà dans `.gitignore`.

---

## Passer le cookie autrement

Sans fichier :

```bash
node farm.mjs --cookie "__csrf=…; __Host-c411_session=…" --dry-run
```

Par variable d'environnement :

```bash
export C411_COOKIE="__csrf=…; __Host-c411_session=…"
node farm.mjs --dry-run
```

Ou pour PowerShell :

```powershell
$env:C411_COOKIE = "__csrf=…; __Host-c411_session=…"
node farm.mjs --dry-run
```
