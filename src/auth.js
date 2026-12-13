import express from 'express';
import bcrypt from 'bcryptjs';
import { ApiError } from './errors.js';

// Bloc 2, étape 1 : ce qu'un utilisateur voit de son propre compte. Jamais le hash du mot de passe.
const findAccount = 'SELECT id, first_name, last_name, email, phone, address, role, created_at FROM users WHERE id = ?';
export const toAccount = (u) => ({
  id: u.id, firstName: u.first_name, lastName: u.last_name, email: u.email,
  phone: u.phone, address: u.address, role: u.role, memberSince: u.created_at,
});

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const text = (v, max) => typeof v === 'string' && v.trim().length > 0 && v.length <= max;

export function authRoutes({ db, bcryptCost = 12 }) {
  const router = express.Router();
  const accountById = db.prepare(findAccount);
  const emailTaken = db.prepare('SELECT 1 FROM users WHERE email = ?');
  // Le rôle est écrit en dur dans la requête : ce que le client envoie n'est jamais lu pour le rôle.
  const insertClient = db.prepare(`
    INSERT INTO users (first_name, last_name, email, phone, password_hash, address, created_at, role)
    VALUES (?, ?, ?, ?, ?, ?, ?, 'client')`);

  router.post('/auth/register', async (req, res) => {
    const body = req.body ?? {};
    // Liste blanche : seuls ces champs sont lus. "role", "id" ou "createdAt" envoyés par le client sont ignorés.
    const { email, password, firstName, lastName, phone = '', address = '' } = body;
    const errors = [];
    if (!text(email, 254) || !EMAIL.test(email.trim())) errors.push({ field: 'email', message: 'email doit être une adresse e-mail valide.' });
    // bcrypt ne lit que les 72 premiers octets : au-delà, la fin du mot de passe serait ignorée sans prévenir.
    if (typeof password !== 'string' || password.length < 10 || Buffer.byteLength(password) > 72) {
      errors.push({ field: 'password', message: 'password doit faire entre 10 caractères et 72 octets.' });
    }
    if (!text(firstName, 50)) errors.push({ field: 'firstName', message: 'firstName est obligatoire (50 caractères au plus).' });
    if (!text(lastName, 50)) errors.push({ field: 'lastName', message: 'lastName est obligatoire (50 caractères au plus).' });
    if (typeof phone !== 'string' || phone.length > 20) errors.push({ field: 'phone', message: 'phone doit faire 20 caractères au plus.' });
    if (typeof address !== 'string' || address.length > 200) errors.push({ field: 'address', message: 'address doit faire 200 caractères au plus.' });
    if (errors.length) throw new ApiError(422, 'Le compte contient des erreurs, corrigez les champs listés dans errors.', { errors });

    const normalized = email.trim().toLowerCase();
    if (emailTaken.get(normalized)) throw new ApiError(409, 'Un compte existe déjà avec cet e-mail. Connectez-vous.');
    const hash = await bcrypt.hash(password, bcryptCost);
    let id;
    try {
      id = Number(insertClient.run(firstName.trim(), lastName.trim(), normalized, phone, hash, address,
        new Date().toISOString()).lastInsertRowid);
    } catch (err) {
      // Deux inscriptions avec le même e-mail en même temps : l'index unique de la base tranche.
      if (/UNIQUE/.test(err.message)) throw new ApiError(409, 'Un compte existe déjà avec cet e-mail. Connectez-vous.');
      throw err;
    }
    res.status(201).location(`/v1/users/${id}`).json(toAccount(accountById.get(id)));
  });

  return router;
}
