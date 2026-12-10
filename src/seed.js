import { rmSync } from 'node:fs';
import { openDb, seed } from './db.js';

const path = process.env.DB_PATH || 'miamzy.db';
for (const suffix of ['', '-wal', '-shm']) rmSync(path + suffix, { force: true });

const db = openDb(path);
seed(db);
const count = (table) => db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n;
console.log(`Base ${path} : ${count('restaurants')} restaurants, ${count('users')} utilisateurs, ${count('orders')} commandes.`);
