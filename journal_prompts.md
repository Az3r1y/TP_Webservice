# Journal de prompts — Groupe : ..............

L'API a été écrite avec Claude (Claude Code), à partir du sujet complet et de la consigne « tout le TP, étape par étape, Node + Express + SQLite ». Chaque étape a été commitée à part : `git log` montre l'ordre.

## Étape 0
**Ce qu'on a demandé à l'IA :**
> Le sujet complet du TP Miamzy, avec la consigne « Tout le TP step by step » et le choix Node + Express + SQLite.

**Ce qu'elle a bien fait :**
Elle a écrit le contrat OpenAPI et l'a commité avant le code. L'unité des prix (centimes) et le format des dates (ISO 8601) y sont précisés, avec une forme d'erreur unique.

**Ce qu'on a dû corriger, et pourquoi :**
À l'étape 9, trois descriptions du contrat écrites entre `{ }` contenaient une virgule. En YAML, la virgule coupe la valeur en deux, et le contrat devenait faux sans aucune erreur visible. On les a mises entre guillemets. Le fichier n'a pas pu être validé automatiquement sur la machine : **à vérifier en le collant dans https://editor.swagger.io**.

## Étape 1
**Ce qu'on a demandé à l'IA :**
> Les cinq routes conformes au contrat, et 5 000 commandes de test.

**Ce qu'elle a bien fait :**
Les URL sans verbe, `/v1`, le 201 + `Location`, et un script de données avec une graine fixe (mêmes données à chaque fois).

**Ce qu'on a dû corriger, et pourquoi :**
- Sa première version de la route profil faisait `SELECT *` et renvoyait la ligne complète (e-mail, téléphone, hash). Ce n'était pas conforme au contrat, et ça a été corrigé avant le premier commit.
- Le calcul du prix ne vérifiait ni les quantités ni que le plat appartient au restaurant. Une revue de sécurité automatique l'a signalé : corrigé à l'étape 2.
- Les captures faites avec `curl` étaient tronquées par un outil du terminal. On les a remplacées par un script Node (`preuves/capture.js`) qui écrit les réponses en entier.

## Étape 2
**Ce qu'on a demandé à l'IA :**
> Lister toutes les façons dont les routes peuvent échouer, puis un format d'erreur unique.

**Ce qu'elle a bien fait :**
Une seule fonction `sendProblem` et un seul middleware. Les erreurs de validation sont toutes renvoyées d'un coup dans `errors`. Le JSON illisible donne 400, jamais 500.

**Ce qu'on a dû corriger, et pourquoi :**
La création de commande n'annulait pas la transaction en cas d'erreur (`ROLLBACK` manquant). On a ajouté une fonction `transaction()`.

## Étape 3
**Ce qu'on a demandé à l'IA :**
> Pagination : défaut, maximum, curseur, et la base ne lit que la page.

**Ce qu'elle a bien fait :**
Le curseur sur l'id, le `LIMIT` dans le SQL, et `taille + 1` lignes pour savoir s'il y a une page suivante. Elle a vérifié le plan de la requête avec `EXPLAIN QUERY PLAN`.

**Ce qu'on a dû corriger, et pourquoi :**
Rien.

## Étape 4
**Ce qu'on a demandé à l'IA :**
> Paiement rejouable avec une clé d'idempotence.

**Ce qu'elle a bien fait :**
La clé fabriquée par le client, la réponse stockée et renvoyée à l'identique, et tout écrit dans une seule transaction. En plus, un index unique empêche deux paiements réussis pour la même commande.

**Ce qu'on a dû corriger, et pourquoi :**
Rien dans le code. **À discuter dans le groupe** : une nouvelle clé sur une commande déjà payée est refusée (409). Le sujet dit « une clé différente crée un nouveau paiement » : la preuve le montre donc sur une autre commande.

## Étape 5
**Ce qu'on a demandé à l'IA :**
> Un profil qui ne renvoie ni e-mail, ni téléphone, ni mot de passe, même si on ajoute une colonne demain.

**Ce qu'elle a bien fait :**
Une liste blanche dans la requête SQL (`SELECT id, first_name, created_at`), partagée par le profil et la commande.

**Ce qu'on a dû corriger, et pourquoi :**
Son remplacement automatique avait échoué en silence : la requête restreinte n'était pas écrite, mais le reste y faisait déjà appel. On l'a vu en relisant le fichier avec `grep`, et on l'a corrigé avant le commit.

## Étape 6
**Ce qu'on a demandé à l'IA :**
> Une limite de débit, avec la réponse à la question des 3 serveurs.

**Ce qu'elle a bien fait :**
Le compteur placé avant la base, et une preuve qui compte les requêtes SQL (0 pour les 429). Les deux clients sont distingués par leur vraie adresse (IPv4 et IPv6), pas par un en-tête falsifiable.

**Ce qu'on a dû corriger, et pourquoi :**
Le message d'erreur disait « Limite global de 100 requêtes » (formulation maladroite). Corrigé.

## Étape 7
**Ce qu'on a demandé à l'IA :**
> Les codes promo sans casser les applis installées.

**Ce qu'elle a bien fait :**
Uniquement des ajouts, `totalCents` garde son sens, et le contrat est passé en 1.1.0.

**Ce qu'on a dû corriger, et pourquoi :**
Rien.

## Étape 8
**Ce qu'on a demandé à l'IA :**
> 6 tests au minimum, et la preuve qu'ils peuvent échouer.

**Ce qu'elle a bien fait :**
Les tests vérifient le contenu (lignes en base, clés renvoyées, requêtes SQL), et 5 sabotages font chacun échouer le bon test.

**Ce qu'on a dû corriger, et pourquoi :**
Sa première version du test « une requête refusée ne touche pas la base » ne comptait que les appels à `db.prepare`. Or l'API prépare ses requêtes au démarrage : le test serait resté vert même sans protection. On compte maintenant chaque requête exécutée. C'est exactement le piège « un test qui ne peut pas échouer ».

## Étape 9
**Ce qu'on a demandé à l'IA :**
> La position des livreurs, avec une limite par livreur.

**Ce qu'elle a bien fait :**
`PUT` + une seule ligne par livreur, et une démo avec deux livreurs en même temps.

**Ce qu'on a dû corriger, et pourquoi :**
Dans sa première version, la lecture des positions par les clients échappait aussi à la limite par IP. On a séparé l'envoi (limité par livreur) de la lecture (limitée par IP).
