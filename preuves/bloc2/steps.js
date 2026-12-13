// Le scénario de chaque étape du bloc 2, joué par capture.js.
export const steps = {
  1: {
    async run({ call, log, db }) {
      log('=== La table users en base (les 5 comptes de démo et 2 clients générés) ===');
      const rows = db.prepare(`
        SELECT id, first_name, email, role, password_hash FROM users WHERE id IN (1, 2, 201, 202, 203, 204, 205) ORDER BY id`).all();
      log(JSON.stringify(rows, null, 2));
      log();
      log('=== Nombre de comptes par rôle ===');
      log(JSON.stringify(db.prepare('SELECT role, COUNT(*) AS n FROM users GROUP BY role ORDER BY role').all()));
      log();
      log('=== Inscription en essayant de se donner le rôle admin ===');
      log();
      const created = await call('POST', '/v1/auth/register', {
        body: { email: 'eve@mail.test', password: 'un-mot-de-passe-solide', firstName: 'Eve', lastName: 'Attaquante', role: 'admin', id: 1 },
      });
      log('=== La ligne créée en base : rôle client, mot de passe haché ===');
      log(JSON.stringify(db.prepare('SELECT id, email, role, password_hash FROM users WHERE id = ?').get(created.json.id), null, 2));
      log();
      log(`Le mot de passe en clair est-il quelque part dans la table users ? ${
        db.prepare("SELECT COUNT(*) AS n FROM users WHERE password_hash LIKE '%un-mot-de-passe-solide%'").get().n > 0 ? 'OUI' : 'non'}`);
      log(`La réponse contient-elle un mot de passe ou un hash ? ${/password|\$2[aby]\$/.test(created.text) ? 'OUI' : 'non'}`);
      log();
      log('=== Le même e-mail une deuxième fois ===');
      log();
      await call('POST', '/v1/auth/register', {
        body: { email: 'eve@mail.test', password: 'un-autre-mot-de-passe', firstName: 'Eve', lastName: 'Bis' },
      });
      log('=== Un mot de passe trop court et un e-mail invalide ===');
      log();
      await call('POST', '/v1/auth/register', { body: { email: 'pas-un-email', password: '1234', firstName: 'X', lastName: 'Y' } });
    },
  },
};
