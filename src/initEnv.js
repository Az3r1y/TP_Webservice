// Crée .env à partir de .env.example, avec des valeurs aléatoires. Ne remplace jamais un .env existant.
// Pour un nouveau membre du groupe : `npm run init-env`, puis `npm run seed` et `npm start`.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';

if (existsSync('.env')) {
  console.log('.env existe déjà, on n\'y touche pas.');
  process.exit(0);
}
const values = {
  JWT_SECRET: randomBytes(48).toString('base64url'), // 64 caractères aléatoires
  DEMO_PASSWORD: randomBytes(12).toString('base64url'),
};
const env = readFileSync('.env.example', 'utf8').replace(/^(\w+)=$/gm, (line, name) => `${name}=${values[name] ?? ''}`);
writeFileSync('.env', env, { mode: 0o600 }); // lisible seulement par son propriétaire
console.log('.env créé avec une clé de signature et un mot de passe de démo aléatoires.');
console.log('Le mot de passe des comptes de démo est la valeur de DEMO_PASSWORD dans .env.');
