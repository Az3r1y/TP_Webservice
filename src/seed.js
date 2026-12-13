import { rmSync } from 'node:fs';
import { DEMO_ACCOUNTS, openDb, seed } from './db.js';

const path = process.env.DB_PATH || 'miamzy.db';
for (const suffix of ['', '-wal', '-shm']) rmSync(path + suffix, { force: true });

const db = openDb(path);
seed(db, { demoPassword: process.env.DEMO_PASSWORD });
const count = (table) => db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n;
console.log(`Base ${path} : ${count('restaurants')} restaurants, ${count('users')} utilisateurs, ${count('orders')} commandes.`);
console.log('Comptes de démo (mot de passe : la valeur de DEMO_PASSWORD) :');
for (const a of DEMO_ACCOUNTS) console.log(`  ${a.role.padEnd(8)} ${a.email}`);
