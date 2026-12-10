import { createApp } from './app.js';
import { openDb } from './db.js';

const port = Number(process.env.PORT) || 3000;
const app = createApp({ db: openDb(process.env.DB_PATH || 'miamzy.db') });
app.listen(port, () => console.log(`API Miamzy sur http://localhost:${port}/v1`));
