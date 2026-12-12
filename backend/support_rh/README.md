# Authentification, rôles et relevés mensuels

L’application utilise les sessions Django et le jeton CSRF. Il n’y a pas d’inscription publique ni de mot de passe de démonstration. Les collaborateurs et pointages sont alimentés par les relevés importés ; les taux horaires de paie peuvent être saisis dans le module Salaire ou importés depuis les classeurs et PDF de référence.

Les quatre codes canoniques utilisés dans tous les modules sont **NCIL**, **NCILII**, **NCBS** et **NCIIBS**. `NCIL2` est accepté comme alias de `NCILII`, et `NC2BS` comme alias de `NCIIBS`. Les variantes historiques mal orthographiées (`NCILBS`, `NCILBSII`, `NCILBS2`) sont aussi normalisées vers leur école correspondante. Seuls les quatre codes canoniques sont stockés et affichés.

## Démarrage

La base de données est PostgreSQL. Créer une fois le rôle et la base (le droit `CREATEDB` sert à `manage.py test`, qui crée une base `test_ncil_rh`) :

```bash
sudo -u postgres psql -c "CREATE ROLE ncil LOGIN CREATEDB PASSWORD 'motdepasse';"
sudo -u postgres createdb -O ncil ncil_rh
```

Depuis `backend/support_rh` :

```bash
pip install -r requirements.txt
export DJANGO_DEBUG=true   # developpement uniquement (voir .env.example)
export POSTGRES_PASSWORD=motdepasse   # ou DATABASE_URL=postgresql://ncil:motdepasse@localhost:5432/ncil_rh
python manage.py migrate
python manage.py createsuperuser
python manage.py runserver
```

Sans `DJANGO_SECRET_KEY`, une clé aléatoire est créée au premier lancement dans `.django_secret_key` (droits 600, à ne jamais partager ni commiter).

Depuis `frontend/support-Rh`, lancer `npm run dev`. Le proxy Vite envoie `/api` vers Django sur `http://127.0.0.1:8000`.

### Données de démonstration

Pour peupler une nouvelle base avec quelques enregistrements entièrement fictifs :

```bash
python manage.py seed_demo_data
```

Cette commande idempotente ajoute deux collaborateurs et six pointages de démonstration à NCIL. Elle ne crée aucun compte de connexion et ne modifie pas les données existantes. Les exports réels, la base locale, les fichiers de pointage et les données de paie ne sont pas inclus dans Git ; utilisez les procédures d’import pour charger ces données dans votre environnement autorisé.

## Créer les comptes

1. Créer le compte fondateur technique avec `python manage.py createsuperuser`. Il est reconnu comme Fondateur.
2. Lancer le frontend, se connecter avec ce compte et ouvrir **Comptes**.
3. Créer les comptes et leur attribuer un profil. Le mot de passe provisoire doit être remis directement à la personne concernée.
4. Seul le superutilisateur Django peut créer un autre compte Fondateur. Le Fondateur peut modifier ses propres informations; seul le superutilisateur peut modifier un autre compte Fondateur. Admin peut gérer les autres profils, mais n’obtient pas les privilèges superutilisateur Django.

Les groupes `Fondateur`, `DRH`, `Proviseur`, `Surveillant`, `Collaborateur` et `Admin` sont créés par migration. Un compte sans rôle, ou avec plusieurs rôles, ne peut pas ouvrir une session applicative. Il n’y a pas d’inscription publique ni d’identifiant partagé.

## Droits par profil

| Profil | Espaces visibles | Actions autorisées |
| --- | --- | --- |
| Fondateur | Vue d’ensemble, Collaborateurs, Pointeuses, Rapports, Accès & rôles, Comptes | Tous les espaces RH; modifier ses propres informations et configurer les modules des profils; seul superutilisateur Django peut créer/modifier un autre Fondateur. |
| DRH | Vue d’ensemble, Collaborateurs, Pointeuses, Rapports | Gérer le personnel et importer les relevés de pointage; consulter les rapports. Pas d’accès à la gestion des comptes ni à la matrice des rôles. |
| Proviseur | Vue d’ensemble, Collaborateurs, Pointeuses | Consulter l’équipe et les présences. Pas d’import, de rapports ou de gestion des comptes. |
| Surveillant | Vue d’ensemble, Pointeuses | Consulter le suivi des présences; aucun import de relevé. |
| Collaborateur | Vue d’ensemble | Accéder à son espace personnel uniquement. |
| Admin | Vue d’ensemble, Comptes | Créer et lister les comptes, sauf qu’il ne peut pas attribuer le rôle Fondateur. Pas d’accès RH; ce profil n’est pas un superutilisateur Django. |

Les modules affichés par profil sont configurables par le Fondateur dans **Accès & rôles**. Les valeurs sont conservées dans `RoleModuleAccess`; le Fondateur conserve toujours les espaces Vue d’ensemble, Accès & rôles et Comptes. Les thèmes de l’interface sont distincts : vert pour Fondateur, turquoise pour DRH, bleu/doré pour Proviseur, ocre pour Surveillant et ardoise/rouge pour Admin.

Les modules Comptes et Accès & rôles sont contrôlés côté Django. L’annuaire, les rapports, la ponctualité et les irrégularités sont calculés uniquement depuis les relevés mensuels importés : sans import, les écrans affichent « Aucun relevé importé ».

## Module Salaire

Exécuter les migrations (`python manage.py migrate`) avant d’utiliser le module. Les vacataires sont payés au taux horaire en vigueur pour les périodes de cours réellement assurées ; conformément aux fiches de paie de référence, une période de cours compte pour une heure. Les absences justifiées ou excusées ne sont pas payées. Les permanents conservent un salaire mensuel fixe. Le calcul reprend les présences et corrections du relevé mensuel et l’emploi du temps. La validation globale enregistre le montant et les heures payées ; le serveur recalcule les heures et montants des vacataires avant validation. Les primes restent séparées.

Les taux peuvent être modifiés dans l’écran Salaire ; chaque changement garde sa date d’effet et son historique. Pour précharger les taux des classeurs 2025-2026 et 2026-2027, lancer d’abord une prévisualisation (aucune écriture sans `--apply`) :

```bash
python manage.py import_payroll_rates \
  --nc2il-workbook "/chemin/NC2IL_Presences_Paie_Vacataires_2025-2026.xlsx" \
  --ncil-workbook "/chemin/NCIL_PartTime_Attendance_Payroll_EN_2026-2027.xlsx"
```

Les fiches PDF peuvent aussi être importées directement (le binaire `pdftotext`, fourni par `poppler-utils`, doit être installé) :

```bash
python manage.py import_payroll_rates \
  --nc2il-pdf "/chemin/NC2IL_Presences_Paie_Vacataires_2025-2026-1.pdf" \
  --ncil-pdf "/chemin/NCIL_PartTime_Attendance_Payroll_EN_2026-2027.pdf"
```

Le document NC2IL est rapproché de l’établissement NCILII et ses taux prennent effet au 1er septembre 2025 ; le document NCIL est rapproché de NCIL et prend effet au 1er septembre 2026. Ces commandes prévisualisent les changements ; ajouter `--apply` après vérification pour les enregistrer. L’import ne modifie pas les statuts professionnels et ignore les rapprochements ambigus ou les statuts contradictoires. Dans l’application, sélectionner l’établissement, le mois, la catégorie et le statut pour visualiser ou valider les salaires ; l’impression porte sur la sélection affichée ou sur la fiche d’un collaborateur.

## Import automatique NCSS

L’application conserve son stack existant : **Python 3.12 + Django + PostgreSQL** pour l’API et **React/Vite** pour l’interface. Les imports NCSS alimentent les mêmes `WeeklyImport` que l’ancien flux : Pointeuses, Irrégularités, Ponctualité, Collaborateurs, Vue d’ensemble et Rapports restent donc cohérents. Le cookie NCSS n’est utilisé que par Django.

Arborescence ajoutée :

```text
backend/support_rh/
  accounts/
    ncss_import.py                         # lecture des exports et client NCSS paginé
    pointages.py                           # API d’import et de consultation
    management/commands/
      import_ncss_uploads.py               # traite uploads/*.csv et *.json
      sync_ncss.py                         # synchronisation distante, utilisable par cron
    migrations/0034_ncss_import.py         # tables et contraintes PostgreSQL
    migrations/0035_ncss_checksum.py       # synchronisations identiques idempotentes
    migrations/0036_canonical_school_codes.py # quatre codes et variantes historiques
    migrations/0037_school_code_aliases.py # normalise les alias sans perdre les rattachements
    tests/test_ncss_import.py
  uploads/                                 # fichiers entrants, ignorés par git
frontend/support-Rh/src/
  MonthlyPointages.jsx                     # tableau mensuel, recherche et export CSV
```

Le schéma métier est porté par les modèles Django et la migration `0034_ncss_import` (ne pas exécuter un DDL parallèle) :

| Table Django | Champs principaux | Règles |
| --- | --- | --- |
| `accounts_school` | `id`, `code`, `name`, `source_system` | code unique ; quatre codes canoniques, alias historiques fusionnés par migration |
| `accounts_ncssdepartment` | `id`, `school_id`, `remote_id`, `name`, `personnel_type` | école + nom uniques ; ID distant unique par école lorsqu’il existe |
| `accounts_staff` | `staff_code`, `name`, `school_id`, `ncss_department_id` | `staff_code` est la clé métier unique existante de l’application |
| `accounts_ncsspunch` | `staff_id`, `date`, `heure_arrivee`, `month`, `month_id` | contrainte unique `(staff_id, date)` ; réimport = upsert |
| `accounts_weeklyimport` | `school_id`, `month`, `personnel_type`, `rows`, `summary`, `version`, `ncss_checksum` | relevé partagé ; le hash évite de créer une version à chaque cron sans changement |

### Déploiement et synchronisation

La connexion NCSS est faite par le backend uniquement. Le formulaire de connexion utilise `/login/emailLogin` avec les champs `email` et `password`. Pour la connexion automatique, renseigner les identifiants dans `backend/support_rh/.env` ; le cookie renouvelé est stocké côté serveur dans `.ncss-cookies.txt` (permissions 0600). Aucune donnée d’authentification n’est envoyée au frontend. Ne pas copier les identifiants ou cookies dans un ticket, un dépôt ou une commande partagée.

```dotenv
NCSS_BASE_URL=http://www.yunatt.com:82
NCSS_USERNAME=
NCSS_PASSWORD=
# Alternative à l’identifiant/mot de passe : cookie obtenu manuellement.
NCSS_SESSION_COOKIE=
# Facultatif : chemin privé du jar, du dossier uploads et du compte superutilisateur d’audit
NCSS_COOKIE_JAR=
NCSS_UPLOAD_DIR=
NCSS_IMPORT_USERNAME=
```

Le site étant en HTTP, les identifiants et cookies ne sont pas chiffrés sur le réseau. Réserver cette connexion à un réseau privé de confiance ; ne pas exposer le backend ou la pointeuse sur Internet sans tunnel VPN/TLS. Remplacer les valeurs d’exemple par les identifiants NCSS dans le `.env` local (ignoré par Git), puis redémarrer Django. Ne jamais mettre ces variables dans le frontend. `NCSS_IMPORT_USERNAME` désigne quant à lui le compte Fondateur Django utilisé par la commande cron, ce n’est pas l’identifiant NCSS.

La synchronisation lit `select#fq-monthDataId` et n’accepte que l’ID numérique associé au mois demandé. Elle découvre les écoles et départements depuis `/department/list`, ne conserve que les motifs Administration, Primary, Driver, Cleaner, Enseignant et Teacher, puis interroge chaque département par pages de 50 (`offset` jusqu’au `total`). Les écoles/départements absents sont simplement ignorés. Les lignes invalides ou hors cible sont journalisées sans nom ni matricule.

Pour tester une synchronisation manuelle (le compte doit avoir le droit d’importer) :

```bash
python manage.py sync_ncss
python manage.py sync_ncss --month 2026-11
```

La commande `sync_ncss` peut être appelée par le cron système ; elle utilise le mois actif NCSS par défaut et le compte superutilisateur choisi par `NCSS_IMPORT_USERNAME` (ou le premier superutilisateur). Exemple de tâche horaire, à adapter à l’installation :

```cron
*/30 * * * * cd /chemin/vers/backend/support_rh && /chemin/venv/bin/python manage.py sync_ncss >> /var/log/ncil-ncss.log 2>&1
```

Pour traiter un export déjà déposé dans `backend/support_rh/uploads/`, exécuter `python manage.py import_ncss_uploads`. Les fichiers réussis sont déplacés dans `uploads/processed/`. Le POST authentifié `/api/import` accepte aussi un champ multipart `file` (CSV/JSON, 10 Mo max) et archive le fichier traité.

CSV attendu : encodage UTF-8 (BOM accepté), séparateur `;`, colonnes `Ecole;Departement;Code;Nom;day-AAAA-MM-JJ...`. JSON accepté : `{ "month": "2026-11", "monthDataId": "72138", "rows": [...] }`, avec les mêmes champs par ligne. Les départements sont résolus dynamiquement ; aucun ID d’école ou de département NCSS n’est codé en dur.

### API du tableau mensuel

Ces routes exigent une session applicative, respectent l’affectation des écoles et renvoient du JSON :

```text
GET  /api/ecoles
GET  /api/departements?ecole=NCIL
GET  /api/mois
GET  /api/pointages?mois=2026-11&ecole=NCIL&departement=Teachers&search=alice&limit=500&offset=0
POST /api/import                         multipart/form-data, champ "file"
POST /api/rh/pointages/synchroniser/      synchronisation NCSS lancée depuis la Vue d’ensemble
```

`GET /api/pointages` répond `{ "total": n, "limit": 500, "offset": 0, "rows": [...] }`. Chaque ligne contient `code`, `nom`, les jours `01` à `31` (jours vides = `-`) et `statistiques.retards/absences`. La page **Pointeuses → Tableau mensuel complet** charge jusqu’à 500 lignes par appel, propose les filtres/recherche et exporte en CSV `;` avec BOM UTF-8. Les exports plus grands sont récupérés en plusieurs pages.

Exemples (remplacer les valeurs fictives par les cookies d’une session déjà ouverte ; ne pas les enregistrer dans le dépôt) :

```bash
curl -b 'sessionid=<SESSION>; csrftoken=<CSRF>' -H 'X-CSRFToken: <CSRF>' \
  -F 'file=@uploads/TOUT_2026-11.csv' http://127.0.0.1:8000/api/import

curl -b 'sessionid=<SESSION>' \
  'http://127.0.0.1:8000/api/pointages?mois=2026-11&ecole=NCIL&departement=Teachers&limit=500&offset=0'

curl -b 'sessionid=<SESSION>; csrftoken=<CSRF>' -H 'X-CSRFToken: <CSRF>' \
  -H 'Content-Type: application/json' -d '{"mois":"2026-11"}' \
  http://127.0.0.1:8000/api/rh/pointages/synchroniser/
```

## Relevé mensuel (DATA_POINTEUSE)

1. Se connecter en **Fondateur** ou **DRH**, ouvrir la **Vue d’ensemble**, choisir l’école puis le fichier de la pointeuse (`.xls`, `.xlsx`, `.csv` : `Staff Code | Name | 10-01 … 10-31`, cellules `07:13\n15:57` ou vides).
2. Le relevé est croisé avec l’emploi du temps de l’école et de sa catégorie : retard au-delà de 10 min après le début d’un cours, absence si aucun cours n’est suivi.
3. Dans la Vue d’ensemble, choisir une tuile de catégorie avant d’importer : **Collaborateur**, **Administration**, **Personnel chauffeur** ou **Service d’entretien**. La popup demande seulement le fichier et le mois. Chaque catégorie a son propre relevé actif et sa propre suite de versions pour une école et un mois ; les tuiles indiquent le cumul des irrégularités des relevés actifs de la catégorie. Les irrégularités des chauffeurs et du service d’entretien restent calculées selon l’emploi du temps, comme les autres catégories ; sans correspondance dans l’EDT, aucune absence n’est déduite. Le module **Pointeuses** affiche les heures brutes enregistrées dans le fichier importé, avec navigation par mois, semaine et jour, et sélection de la catégorie.
4. Au réimport, confirmer si le fichier est le même : une mise à jour conserve les semaines antérieures et leurs justifications (version n+1) ; un fichier différent archive le relevé actif et démarre la nouvelle version sans fusionner les anciennes données. Le Fondateur peut aussi demander un remplacement complet du mois pendant une mise à jour (`"mode": "replace"`).
5. **Export du fichier à jour** (module Rapports) : même extension que le fichier importé ; feuille « Punch Record » réimportable, feuille « Statuts » (justifications comprises) et feuille « Irrégularités » (décision, motif, auteur).

Dans **Rapports**, le filtre **Irrégularités + pointage** exclut les personnes sans aucun pointage sur le mois. **Rapport rapide · toutes les écoles** permet de prévisualiser les données de NCIL, NCIL2 (code canonique NCILII), NCBS et NC2BS (code canonique NCIIBS), uniquement parmi les écoles autorisées au compte. Il propose un bouton PDF distinct pour chaque école ; chaque document regroupe les irrégularités de ses collaborateurs, de son administration, de ses chauffeurs et de son service d’entretien. Les données d’entretien sont séparées entre permanents et vacants uniquement si elles existent. Le titre de chaque PDF précise l’école, la catégorie et le mois ; les personnes sans pointage dans le mois sont exclues.

Dans **Collaborateurs**, le panneau **Gestion du personnel** permet de consulter les quatre catégories issues des imports. Les statuts **Permanent / Vacataire** s’appliquent aux collaborateurs et au service d’entretien (où « vacataire » est affiché « vacant ») ; l’administration et les chauffeurs n’ont pas ces statuts.

## Emploi du temps

- Un emploi du temps par école **et par catégorie de personnel**, dans `DATA_POINTEUSE/<ÉCOLE>/<CATÉGORIE>/` ou `DATA_POINTEUSE/Emploi de temps <ÉCOLE>/<CATÉGORIE>/`, avec un fichier par jour (`lundi.xlsx` … `samedi.xlsx`, en-tête `DAYS | TIME | classes`). Les sous-dossiers sont `Collaborateur`, `Administration`, `Personnel chauffeur` et `Service d’entretien`. Pour compatibilité, l’emploi du temps historique de l’école (ou les fichiers à la racine de `DATA_POINTEUSE` pour NCIL) reste utilisé par Collaborateur si son sous-dossier dédié n’existe pas ; les autres catégories restent sans données tant que leur propre EDT n’existe pas.
- Le module **Emploi du temps** permet de choisir la catégorie ; lecture, modification, remplacement et versions précédentes restent isolés dans son dossier.
- **Remplacement** (« Remplacer l’EDT ») : un jour précis ou les 6 jours, après un aperçu. Formats acceptés : « par classe » (une feuille par classe, ligne « Périodes », puis une ligne matières et une ligne enseignants par jour ; colonnes fusionnées sur toute la hauteur = pauses ; plusieurs fichiers de classes fusionnés) ou format de l’application. Les fichiers remplacés sont copiés dans le sous-dossier `_archives/<date-heure>/` de la catégorie.
- En ligne de commande : `python manage.py import_timetable NCILII "../../DATA_POINTEUSE/Emploi de temps NCILII/"EMPLOI*.xlsx --personnel-type collaborator` (`--personnel-type` accepte `collaborator`, `administration`, `driver` ou `cleaning` ; `--day lundi` pour un seul jour, `--dry-run` pour un aperçu).

## Endpoints RH

Toutes les routes `/api/rh/` exigent une session et respectent l’**isolation par école** : un compte auquel des écoles sont attribuées (module Comptes) ne voit et ne modifie que ces écoles (403 sur un paramètre `school` / `department` étranger, 404 sur un objet d’une autre école). Le Fondateur voit toutes les écoles. DRH et Proviseur sans attribution ne voient aucune école ; les autres profils sans attribution gardent l’accès à toutes les écoles.

- `GET /api/rh/departments/` : écoles accessibles.
- `POST /api/rh/weekly-imports/` : `{ "department": "NCIL", "filename": "….xls", "weekStart": "2026-10-01", "rows": [[…]], "personnelType": "collaborator" | "administration" | "driver" | "cleaning", "mode": "week" | "replace" | "new" }`. `personnelType` est facultatif pour compatibilité et vaut `collaborator` par défaut. `new` démarre un nouveau relevé sans fusionner les pointages précédents.
- `GET /api/rh/staff/employment/?school=NCIL&personnelType=…` : liste le personnel d’une catégorie. L’import des grades accepte `personnelType=collaborator` ou `administration` uniquement ; l’API refuse les statuts des chauffeurs et du service d’entretien.
- `GET /api/rh/weekly-imports/` + `GET /api/rh/weekly-imports/<id>/` : historique (versions actives par défaut).
- `GET /api/rh/weekly-imports/<id>/export/` : données du relevé à jour pour l’export.
- `GET /api/rh/attendance/weeks/?school=`, `GET /api/rh/irregularities/weeks/?school=` : relevé découpé par semaine.
- `GET/POST/PATCH/DELETE /api/rh/irregularities/` : justifications (journalisées pour les rapports) ; `DELETE {id}` retire une décision (le cas redevient « à traiter »).
- `POST /api/rh/weekly-imports/<id>/rollback/` : annule un import ; la version précédente du mois redevient active avec ses justifications.
- `GET/POST /api/rh/timetable/archives/?school=&personnelType=` : versions archivées de l’emploi du temps d’une catégorie ; `POST {archive}` en restaure une (l’emploi du temps actuel de cette catégorie est archivé d’abord).
- `GET /api/rh/reports/weekly/?school=`, `GET /api/rh/reports/weekly/<id>/`, `POST …/<id>/regenerate/` : rapports hebdomadaires.
- `POST /api/rh/timetable/replace/?school=&personnelType=` (multipart `files`, `scope=day|all`, `day`, `dryRun=1`) : remplacement de l’emploi du temps de la catégorie.
- `GET /api/rh/punctuality/`, `GET/PATCH /api/rh/punctuality-policy/`, `GET/POST/DELETE /api/rh/bonuses/` (recherche `type`, `title`, `staff`, `q`, `month`/`year` ; `DELETE ?ids=` retire des primes), `GET /api/rh/teachers/?school=`, `/api/rh/timetable/…`.

## Endpoints de session

- `GET /api/auth/csrf/` : initialise le cookie CSRF.
- `POST /api/auth/login/` : ouvre une session avec `{ "username": "…", "password": "…" }`.
- `GET /api/auth/me/` : retourne l’utilisateur, son rôle et ses permissions.
- `POST /api/auth/logout/` : ferme la session.
- `GET /api/auth/roles/` : matrice des modules et niveaux d’accès, Fondateur seulement.
- `PATCH /api/auth/roles/` : enregistre `{ "role": "DRH", "modules": ["overview", "attendance"] }`; Fondateur seulement.
- `GET /api/auth/users/` : liste les comptes aux rôles auxquels le module Comptes a été attribué.
- `POST /api/auth/users/` : crée un compte pour les rôles auxquels le module Comptes a été attribué; seul un superutilisateur Django peut attribuer le rôle Fondateur. Les comptes DRH et Proviseur doivent avoir au moins une école dans `"schools"` (ex. `["NCILII"]`) ; sans école attribuée, ils n’accèdent à aucune école.
- `PATCH /api/auth/users/?id=<id>` : modifie les informations, le profil ou le statut actif d’un compte. Une attribution d’école ne peut pas être effacée pour un DRH ou un Proviseur.
- `DELETE /api/auth/users/?id=<id>` : supprime un compte; impossible de supprimer son propre compte ou le superutilisateur.

Le Fondateur standard peut modifier ses propres coordonnées et ne peut pas supprimer son compte. La modification d’un autre compte Fondateur, la création d’un compte Fondateur et la gestion de ce compte restent réservées au superutilisateur Django.

Le bouton **Changer de compte** demande les identifiants du compte à utiliser et ouvre une nouvelle authentification; il ne permet pas l’usurpation de session. Le sélecteur `FR` / `EN` change la langue de l’interface et mémorise le choix dans le navigateur.

## Sécurité et déploiement

- Variables d’environnement documentées dans `.env.example`. `DEBUG` est désactivé par défaut ; aucune clé secrète n’est écrite dans le code.
- Production : `DJANGO_ALLOWED_HOSTS`, `DJANGO_CSRF_TRUSTED_ORIGINS` (domaine du frontend) et `DJANGO_HTTPS=true` (cookies `Secure`, redirection HTTPS, HSTS) ; `DJANGO_BEHIND_PROXY=true` derrière un proxy TLS. Vérifier avec `python manage.py check --deploy`.
- Pas d’interface `/admin/` : les comptes se gèrent dans le module Comptes, le superutilisateur avec `createsuperuser`.
- Connexion : 5 échecs par identifiant et 20 par adresse IP sur 5 minutes, puis 429 ; une connexion réussie remet le compteur de l’identifiant à zéro. Mots de passe de 10 caractères minimum.
- Erreurs toujours renvoyées en JSON, sans trace ; en-têtes `nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy` et `Cross-Origin-Opener-Policy`.
- Le texte saisi dans l’emploi du temps est enregistré comme texte (jamais comme formule Excel) ; 40 créneaux et 500 caractères par cellule au maximum.

## Tests et qualité

```bash
pip install -r requirements-dev.txt
python manage.py test accounts   # base de test test_ncil_rh (rôle PostgreSQL avec CREATEDB)
ruff check .                     # règles dans ruff.toml
```

Cache partagé : les limiteurs anti force brute (connexion, « mot de passe oublié ») et le cache des modules par profil sont stockés dans la table PostgreSQL `ncil_cache`, créée par `migrate`. La limite vaut donc pour tous les processus du serveur (plusieurs workers gunicorn), sans Redis.

## Synchronisation NCSS : règles de fiabilité

- **Périmètre** (Vue d'ensemble ou `manage.py sync_ncss`) : générale (toutes les écoles et catégories), une catégorie dans toutes les écoles (`--categorie administration`), ou une catégorie d'une école (`--ecole NCIL --categorie collaborator`).
- **Mois** : le mois en cours (Africa/Dakar) par défaut, ou `--month AAAA-MM`. Jamais le mois « sélectionné » sur le site NCSS.
- **Aucune session conservée** : chaque synchronisation ouvre une session neuve, en mémoire, avec `NCSS_USERNAME` / `NCSS_PASSWORD`. Plus de fichier `.ncss-cookies.txt`.
- **Tous les pointages du jour** : NCSS envoie `07:13<br>15:57` (arrivée puis départ) ; les deux sont gardés.
- **La pointeuse fait foi** : le mois entier est remplacé (version n+1), les justifications sont reportées et les pointages périmés sont retirés pour l'école et la catégorie importées ; les autres périmètres ne changent pas. Une synchronisation identique ne crée pas de version.
- Les réponses de l'API portent `Cache-Control: no-store`.

## Cohérence des données

- `python manage.py audit_donnees [--month AAAA-MM] [--ncss]` : audit en lecture seule. Compare les modules Rapports et Irrégularités (même moteur), la base et la pointeuse NCSS (`--ncss`, mois obligatoire), et les statuts / jours (permanents sans jours, collaborateurs hors EDT, codes en double, jours spéciaux).
- `python manage.py recalculer_resumes [--month AAAA-MM] [--appliquer]` : recalcule les compteurs enregistrés des relevés actifs (absences, retards, taux) avec le moteur actuel ; aperçu sans `--appliquer`. À lancer après un changement de règle ou en début de mois.
