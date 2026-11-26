# Support RH — frontend

Interface React 19 + Vite du portail RH NCIL. L'API Django tourne à part (`backend/support_rh`).

## Démarrage

```bash
npm install
npm run dev        # http://localhost:5173, /api relayé vers http://127.0.0.1:8000
```

## Scripts

| Commande | Rôle |
| --- | --- |
| `npm run dev` | serveur de développement |
| `npm run build` | build de production dans `dist/` |
| `npm run lint` | ESLint |
| `npm test` | tests Vitest (jsdom + Testing Library) |

## Organisation

- `src/App.jsx` : session, navigation, école globale, comptes et rôles.
- Un fichier par module : `Overview.jsx` (import du relevé et synchronisation NCSS), `Attendance.jsx` / `MonthlyPointages.jsx` (vue hebdomadaire et tableau mensuel NCSS), `Irregularities.jsx`, `Teachers.jsx` / `TeacherDialog.jsx`, `Timetable.jsx`, `Punctuality.jsx`, `Bonuses.jsx`, `Reports.jsx`.
- `src/api/client.js` : **seul point d'accès à l'API** — `apiGet(url)` et `apiSend(url, { method, json | body })`. Jeton CSRF lu dans le cookie `csrftoken` (demandé au serveur à défaut), erreurs levées en `ApiError` avec le message du serveur ou un message lisible si la réponse n'est pas du JSON. Tout nouvel appel passe par ce module.
- `src/utils/` : lecture du fichier de pointage (`punchFile.js`), export du relevé à jour (`exportReleve.js`), primes, impression et CSV de l'emploi du temps.
- `src/__tests__/` : tests unitaires et d'intégration.

En production, servir `dist/` derrière le même domaine que l'API (proxy `/api`) et déclarer ce domaine dans `DJANGO_CSRF_TRUSTED_ORIGINS`.
