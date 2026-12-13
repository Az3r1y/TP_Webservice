# Journal de prompts — Groupe : Envel, Soann et Dario

On a utilisé Claude (Claude Code) pour écrire l'API. On lui a donné le sujet complet en lui demandant de faire tout le TP étape par étape, avec Node, Express et SQLite. Chaque étape a son propre commit, donc `git log` montre dans quel ordre on a avancé.

## Étape 0
**Ce qu'on a demandé à l'IA :**
> Le sujet complet du TP Miamzy, avec « Tout le TP step by step » et le choix Node + Express + SQLite.

**Ce qu'elle a bien fait :**
Elle a écrit le contrat OpenAPI et l'a commité avant le code. Elle a précisé que les prix sont en centimes et les dates au format ISO 8601, et toutes les erreurs ont la même forme.

**Ce qu'on a dû corriger, et pourquoi :**
Plus tard, à l'étape 9, on s'est rendu compte que trois descriptions du contrat écrites entre `{ }` contenaient une virgule. En YAML, la virgule coupe la valeur en deux. Le contrat devenait faux sans aucun message d'erreur. On les a mises entre guillemets. On n'avait pas d'outil pour vérifier le fichier sur la machine, donc il faut encore le coller dans https://editor.swagger.io pour être sûrs.

## Étape 1
**Ce qu'on a demandé à l'IA :**
> Les cinq routes conformes au contrat, et 5 000 commandes de test.

**Ce qu'elle a bien fait :**
Il n'y a pas de verbe dans les URL et tout est sous `/v1`. La création renvoie 201 avec `Location`. Le script de données utilise toujours la même graine, donc on retrouve les mêmes données à chaque fois.

**Ce qu'on a dû corriger, et pourquoi :**
Dans sa première version, la route du profil faisait `SELECT *` et renvoyait toute la ligne, avec l'e-mail, le téléphone et le hash. Ça ne respectait pas notre contrat. On l'a corrigé avant le premier commit.

Le calcul du prix ne vérifiait pas non plus les quantités, ni que le plat était bien à la carte du restaurant. C'est une revue de sécurité automatique qui l'a vu, et on l'a corrigé à l'étape 2.

Enfin, les captures faites avec `curl` étaient coupées par un outil du terminal. On les a remplacées par un petit script Node (`preuves/capture.js`) qui écrit les réponses en entier.

## Étape 2
**Ce qu'on a demandé à l'IA :**
> Lister toutes les façons dont les routes peuvent échouer, puis un format d'erreur unique.

**Ce qu'elle a bien fait :**
Il y a une seule fonction pour les erreurs et un seul middleware. Toutes les erreurs de validation arrivent d'un coup dans `errors`. Un JSON illisible donne 400, jamais 500.

**Ce qu'on a dû corriger, et pourquoi :**
La création de commande n'annulait pas la transaction quand une erreur arrivait au milieu (le `ROLLBACK` manquait). On a ajouté une fonction `transaction()`.

## Étape 3
**Ce qu'on a demandé à l'IA :**
> Une pagination avec un défaut, un maximum et un curseur, et la base ne doit lire que la page demandée.

**Ce qu'elle a bien fait :**
Le curseur se base sur l'id et le `LIMIT` est dans le SQL. Elle lit une ligne de plus pour savoir s'il y a une page suivante. Elle a aussi vérifié avec `EXPLAIN QUERY PLAN` que la base utilise bien la clé primaire.

**Ce qu'on a dû corriger, et pourquoi :**
Rien.

## Étape 4
**Ce qu'on a demandé à l'IA :**
> Un paiement qu'on peut rejouer, avec une clé d'idempotence.

**Ce qu'elle a bien fait :**
C'est le client qui fabrique la clé. La réponse est gardée et renvoyée à l'identique, et tout est écrit dans la même transaction. Elle a aussi ajouté un index unique pour qu'une commande ne puisse jamais être payée deux fois.

**Ce qu'on a dû corriger, et pourquoi :**
Rien dans le code. Par contre, on a dû trancher un point. L'IA refuse avec un 409 une nouvelle clé sur une commande déjà payée, alors que le sujet dit qu'« une clé différente crée bien un nouveau paiement ». On a gardé le 409, parce qu'une commande ne se paie qu'une fois et qu'un deuxième paiement débiterait le client deux fois. Une clé différente crée bien un nouveau paiement, mais sur une commande pas encore payée, et c'est ce qu'on montre dans la preuve. On explique ce choix dans le journal de décisions.

## Étape 5
**Ce qu'on a demandé à l'IA :**
> Un profil sans e-mail, sans téléphone et sans mot de passe, même si on ajoute une colonne demain.

**Ce qu'elle a bien fait :**
La requête SQL ne lit que les colonnes publiques, et c'est la même requête pour le profil et pour la commande.

**Ce qu'on a dû corriger, et pourquoi :**
Une de ses modifications n'était pas passée, sans aucun message d'erreur. Le code appelait une requête qui n'existait pas encore. On l'a vu en relisant le fichier, et on l'a corrigé avant le commit.

## Étape 6
**Ce qu'on a demandé à l'IA :**
> Une limite de débit, avec la réponse à la question des 3 serveurs.

**Ce qu'elle a bien fait :**
Le compteur passe avant la base. La preuve compte les requêtes SQL, et il y en a 0 pour les 429. Les deux clients se distinguent par leur vraie adresse (une en IPv4, l'autre en IPv6) et pas par un en-tête qu'on peut falsifier.

**Ce qu'on a dû corriger, et pourquoi :**
Le message disait « Limite global de 100 requêtes ». Ça sonnait mal, on l'a reformulé.

## Étape 7
**Ce qu'on a demandé à l'IA :**
> Les codes promo, sans casser les applis déjà installées.

**Ce qu'elle a bien fait :**
Elle a seulement fait des ajouts. `totalCents` veut toujours dire la même chose, et le contrat est passé en 1.1.0.

**Ce qu'on a dû corriger, et pourquoi :**
Rien.

## Étape 8
**Ce qu'on a demandé à l'IA :**
> Au moins 6 tests, et la preuve qu'ils peuvent échouer.

**Ce qu'elle a bien fait :**
Les tests vérifient vraiment le contenu (lignes en base, champs renvoyés, requêtes SQL). On a fait 5 sabotages, et à chaque fois c'est le bon test qui devient rouge.

**Ce qu'on a dû corriger, et pourquoi :**
Sa première version du test « une requête refusée ne touche pas la base » comptait seulement les appels à `db.prepare`. Le problème, c'est que l'API prépare ses requêtes au démarrage. Le test serait donc resté vert même sans la protection. Maintenant, on compte chaque requête exécutée. C'est exactement le piège du test qui ne peut pas échouer.

## Étape 9
**Ce qu'on a demandé à l'IA :**
> La position des livreurs, avec une limite par livreur.

**Ce qu'elle a bien fait :**
Elle utilise `PUT`, avec une seule ligne par livreur. La démo fait tourner deux livreurs en même temps.

**Ce qu'on a dû corriger, et pourquoi :**
Dans sa première version, quand un client lisait la position d'un livreur, la limite par IP ne s'appliquait pas. On a séparé l'envoi des positions, limité par livreur, et la lecture, limitée par IP.

---

# Bloc 2

On a continué avec Claude (Claude Code). On lui a donné le sujet du bloc 2 en entier, et chaque étape a encore son propre commit.

## Étape 1
**Ce qu'on a demandé à l'IA :**
> Le sujet complet du bloc 2, et « on attaque le bloc 2 ».

**Ce qu'elle a bien fait :**
Le rôle est écrit en dur dans la requête d'inscription, donc le client ne peut pas le choisir. Le hash n'est même pas lu quand on relit le compte. Le mot de passe de démo vient d'une variable d'environnement, et le script de preuves le remplace par `••••••••` dans les captures.

**Ce qu'on a dû corriger, et pourquoi :**
Rien dans le code. On a vérifié dans la capture que le mot de passe en clair n'est nulle part dans la table `users`, et qu'aucune réponse ne contient de hash.

## Étape 2
**Ce qu'on a demandé à l'IA :**
> L'étape 2 du sujet : connexion, jeton de 15 minutes, 401 partout sans jeton.

**Ce qu'elle a bien fait :**
Elle vérifie le jeton avec l'algorithme imposé, et l'API refuse de démarrer sans clé de 32 caractères. Elle compare avec un hash bidon quand l'e-mail n'existe pas, pour que le temps de réponse ne trahisse rien. Les tests du TP 1 envoient maintenant un jeton, fabriqué avec la même fonction que la route de connexion.

**Ce qu'on a dû corriger, et pourquoi :**
Une revue de sécurité automatique a remarqué que la capture de l'étape 1 montrait les hashs bcrypt en entier. Même si le mot de passe de démo est aléatoire, un dépôt public ne doit pas les donner. Le script de preuves coupe maintenant chaque hash après le sel : on voit `$2b$12$` et le sel, pas le reste.

Dans la capture, on voit aussi qu'Alice reçoit dans sa liste la commande 5000, qui n'est pas à elle. C'est normal à cette étape : l'étape 4 s'en occupe.

## Étape 3
**Ce qu'on a demandé à l'IA :**
> Rejouer l'incident 3 contre notre API : rôle modifié, jeton sans signature, autre clé.

**Ce qu'elle a bien fait :**
Le code de l'étape 2 refusait déjà les trois jetons, il n'y a rien eu à changer dans l'API. Elle a écrit la preuve en fabriquant les trois jetons à la main, sans jwt.io, pour qu'on puisse la relancer.

**Ce qu'on a dû corriger, et pourquoi :**
Pour l'attaque 3, sa première version écrivait en dur dans le script la « clé de l'attaquant ». Ce n'est pas un vrai secret, mais à l'étape 9 notre recherche de secrets l'aurait trouvée, et un relecteur aurait pu croire à une fuite. La clé est maintenant tirée au hasard à chaque lancement.

## Étape 4
**Ce qu'on a demandé à l'IA :**
> L'étape 4 du sujet : chacun ses commandes, 404 ou 403 justifié.

**Ce qu'elle a bien fait :**
Le filtre sur le propriétaire est dans le `WHERE` de chaque requête SQL. La pagination du TP 1 a été mise dans une seule fonction, partagée par toutes les listes. La preuve met Alice et Bob côte à côte sur les mêmes requêtes.

**Ce qu'on a dû corriger, et pourquoi :**
Entre l'étape 2 et l'étape 4, la revue de sécurité automatique a listé quatre routes ouvertes à tous les comptes. C'était prévu pour cette étape. Elle a quand même trouvé un point qu'on n'avait pas prévu : la clé d'idempotence était lue avant de vérifier à qui est la commande. Avec la clé d'Alice, Bob aurait pu relire la réponse de son paiement. Maintenant, on vérifie la commande d'abord, et la clé est liée au client.

## Étape 5
**Ce qu'on a demandé à l'IA :**
> L'étape 5 du sujet, avec « une route sans règle doit être fermée, pas ouverte ».

**Ce qu'elle a bien fait :**
Elle a proposé la vérification au démarrage : l'API parcourt ses propres routes et refuse de démarrer s'il en manque une garde. La preuve contient le sabotage, avec une route `export-clients` ajoutée sans garde et le démarrage refusé.

**Ce qu'on a dû corriger, et pourquoi :**
Le message d'erreur du sabotage ne donne pas le préfixe `/v1` du routeur (Express ne garde pas ce préfixe sur les sous-routeurs). On l'a laissé tel quel : le chemin suffit pour trouver la route.

## Étape 6
**Ce qu'on a demandé à l'IA :**
> L'étape 6 du sujet : 5 échecs, 429 avec Retry-After, le bon mot de passe refusé pendant le blocage, des journaux sans mot de passe.

**Ce qu'elle a bien fait :**
Elle compte l'essai avant l'attente de bcrypt, pour que des requêtes envoyées en même temps ne passent pas toutes. Elle compte aussi les e-mails qui n'existent pas, pour que le blocage ne révèle pas qui est inscrit. Les journaux vont dans une fonction qu'on peut remplacer, et la preuve les relit pour vérifier qu'aucun mot de passe tenté n'y est.

**Ce qu'on a dû corriger, et pourquoi :**
Dans sa première version, une connexion réussie depuis une IP qui avait déjà 19 échecs posait quand même le blocage de l'IP au 20e essai, alors que la connexion était bonne. On a corrigé : une réussite retire l'essai du compteur de l'IP et lève le blocage si on repasse sous la limite.

## Étape 7
**Ce qu'on a demandé à l'IA :**
> L'étape 7 du sujet, en se servant du contrat du TP 1 pour les champs et les valeurs.

**Ce qu'elle a bien fait :**
La quantité, le prix et le statut étaient déjà contrôlés depuis le TP 1 et l'étape 5. Elle a ajouté `PATCH /users/me` avec une requête SQL fixe plutôt que construite à partir des clés reçues. La preuve envoie en même temps `role`, `email`, `id`, `totalCents`, `status` et `userId`, puis relit la base pour montrer que rien n'a bougé.

**Ce qu'on a dû corriger, et pourquoi :**
Rien dans le code. On a fait attention à l'ordre des routes : `/users/me` doit être déclarée avant `/users/:userId`, sinon « me » serait lu comme un id et donnerait 400.

## Étape 8
**Ce qu'on a demandé à l'IA :**
> L'étape 8 du sujet : la recherche de restaurants, et vérifier qu'aucune requête n'est construite en collant du texte reçu.

**Ce qu'elle a bien fait :**
La requête est paramétrée, et elle a pensé aux jokers `%` et `_` de LIKE, qu'on aurait oubliés. Pour la troisième preuve, elle a écrit un petit scanner qui liste tous les `${...}` présents dans du SQL dans `src/`, plutôt que de nous demander de la croire sur parole.

**Ce qu'on a dû corriger, et pourquoi :**
Sa première injection `UNION` faisait plus de 50 caractères. Elle était refusée en 400 par la limite de longueur, ce qui ne prouvait rien sur l'injection elle-même. On l'a raccourcie pour qu'elle passe la validation et montre bien 0 résultat.

## Étape 9
**Ce qu'on a demandé à l'IA :**
> L'étape 9 du sujet : aucun secret dans le code, fichier d'exemple, historique vérifié.

**Ce qu'elle a bien fait :**
Depuis l'étape 1, les secrets étaient dans `.env` et `.env` était dans le `.gitignore`. Pour la preuve, elle a cherché les vraies valeurs dans tout l'historique sans les afficher, et elle a lancé gitleaks. Elle a regardé une par une les 34 alertes de gitleaks avant de les classer en faux positifs, et elle a écrit les exceptions avec leur raison dans `.gitleaks.toml`.

**Ce qu'on a dû corriger, et pourquoi :**
Dans la première capture, deux sections étaient vides. Le fichier `.env.example` n'était pas encore commité, et gitleaks écrit son résultat sur la sortie d'erreur, que le script ne lisait pas. On a corrigé le script et refait la capture après le commit.

On a aussi ajouté un contrôle qu'on n'avait pas : une clé de 32 caractères tous identiques passait le test de longueur. Elle est maintenant refusée.

## Étape 10
**Ce qu'on a demandé à l'IA :**
> L'étape 10 du sujet : un jeton partenaire limité à la lecture des commandes d'un restaurant.

**Ce qu'elle a bien fait :**
Elle a mis le scope et le restaurant dans le jeton, mais la garde les relit en base, ce qui rend la révocation immédiate. Elle a aussi retiré `userId` des commandes vues par le partenaire. Dans la preuve, l'admin essaie de créer un partenaire `orders:write` (c'est ignoré), et on montre qu'un deuxième partenaire continue de marcher quand on révoque le premier.

**Ce qu'on a dû corriger, et pourquoi :**
Rien dans le code. On a vérifié une chose en plus : le jeton partenaire a `sub: "partner:1"`. Si la vérification du `typ` manquait, `Number("partner:1")` donnerait `NaN`, aucun utilisateur ne serait trouvé, et la garde répondrait 401. Le partenaire ne peut donc pas être pris pour l'utilisateur 1.

## Étape 11
**Ce qu'on a demandé à l'IA :**
> L'étape 11 du sujet : au moins 6 tests qui rejouent les attaques, une seule commande, et le README.

**Ce qu'elle a bien fait :**
Elle a écrit 11 tests au lieu de 6, un par règle du cours. Chaque test compare une photo de la base avant et après l'attaque, au lieu de regarder seulement le code de statut. Elle a refait le sabotage du TP 1 en script, pour qu'on puisse le relancer : 12 protections cassées, et à chaque fois le bon test devient rouge.

**Ce qu'on a dû corriger, et pourquoi :**
Deux tests ne pouvaient pas échouer pour la bonne raison.
- Le test « jeton d'un compte supprimé » signait le jeton avec une mauvaise clé. Il était donc refusé à cause de la signature, pas parce que le compte n'existe plus. On utilise maintenant la vraie clé de l'API du test.
- Le test de recherche comparait le nombre de pizzerias à une requête sur la base de test, qui n'en contient parfois aucune. « 0 = 0 » passait toujours. On ajoute maintenant une pizzeria avant la recherche, et on vérifie qu'elle est trouvée.

Le script de sabotage n'affichait rien au premier essai, parce que `node --test test/` ne prend pas un dossier. On passe maintenant le même motif que `npm test` (`test/*.test.js`).

## Étape 12 (bonus)
**Ce qu'on a demandé à l'IA :**
> L'étape 12 : un écran de consentement Refuser / Autoriser, un jeton limité au client, et une route pour retirer l'accès.

**Ce qu'elle a bien fait :**
Elle a sorti la vérification du mot de passe de la route de connexion dans une fonction commune. L'écran de consentement a donc le même blocage après 5 échecs que la connexion. Elle a aussi protégé la page : seules les applis connues peuvent l'afficher, le HTML est échappé, la page ne peut pas être affichée dans le cadre d'un autre site et n'est pas gardée en cache. Elle a ajouté 2 sabotages, et le test de l'étape 12 devient rouge pour les deux.

**Ce qu'on a dû corriger, et pourquoi :**
- En cas d'échec, la page affichait `err.detail`, un champ qui n'existe pas dans notre classe d'erreur (le message est dans `err.message`). Le test l'a montré avant le commit.
- Le libellé d'un sabotage disait « crée l'autorisation même quand on clique sur Refuser ». C'était faux : avec ce sabotage, « Refuser » mène à une page d'erreur sans rien créer. On a remis un libellé exact.

## Vérification finale du rendu
**Ce qu'on a demandé à l'IA :**
> Vérifie que tout est bien rendu selon le sujet.

**Ce qu'elle a fait :**
- Elle a comparé chaque étape au sujet : le résultat attendu, la preuve demandée et les questions 🤔 dans le journal.
- Elle a refait un clone neuf depuis GitHub. Sur ce clone : `npm ci`, `npm test` (21/21), `init-env`, `seed`, `npm start`, puis les exemples curl du README.

**Ce qu'elle a trouvé, et qu'on a corrigé :**
- Une commande curl du README ne marchait pas telle quelle sur Mac : zsh refuse l'URL `...?q=piz` sans guillemets.
- Le journal citait encore la ligne de `jwt.verify` d'avant l'étape 10. Il manquait aussi l'appli autorisée de l'étape 12 dans le tableau des droits, et la réponse explicite à « quelles pages, quelles redirections ? ».
- Le sujet demande « une courte vidéo ou trois captures du parcours » pour l'étape 12. On n'avait que la trace texte, donc on a ajouté trois captures d'écran.
- Les numéros de ligne dans les preuves 8 et 9 dataient de leur commit. On a refait ces deux captures, et leurs conclusions ne changent pas.
