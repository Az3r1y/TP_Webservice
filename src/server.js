import { createApp } from './app.js';
import { openDb } from './db.js';

const port = Number(process.env.PORT) || 3000;
const app = createApp({
  db: openDb(process.env.DB_PATH || 'miamzy.db'),
  jwtSecret: process.env.JWT_SECRET,
  // Réglable pour tester l'expiration sans attendre 15 minutes (jamais plus de 900 s).
  tokenTtlSeconds: Number(process.env.JWT_TTL_SECONDS) || 900,
});
app.listen(port, () => console.log(`API Miamzy sur http://localhost:${port}/v1`));
