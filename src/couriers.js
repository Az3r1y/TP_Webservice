import express from 'express';
import { ApiError, parseId } from './errors.js';
import { rateLimit } from './rateLimit.js';

// Étape 9 : position des livreurs. Une seule position par livreur, remplacée à chaque envoi (PUT).
// On renvoie deux routeurs. `updates` sert aux livreurs pour envoyer leur position. Il passe avant le compteur par IP,
// comme ça des livreurs qui ont la même adresse ne se bloquent pas entre eux. `reads` sert aux clients pour lire
// la position, et il reste sous la limite par IP comme les autres routes.
export function couriersRouters(db, limits, { allow, ANY }) {
  const updates = express.Router();
  const reads = express.Router();
  // Un téléphone envoie sa position toutes les 5 s : 3 envois par fenêtre de 5 s laissent de la marge pour un nouvel essai.
  // Compté par livreur : un téléphone qui bugue ne freine que lui-même.
  const perCourier = rateLimit({
    max: 3, windowMs: 5_000, unit: 'positions', key: (req) => `courier:${req.auth.id}`, ...limits.courier,
  });
  // Bloc 2, étape 4 : un livreur n'envoie que SA position. L'id de l'URL doit être celui du jeton.
  // Contrôlé avant le compteur : un livreur ne peut pas épuiser la limite d'un autre.
  const ownPositionOnly = (req, res, next) => {
    if (parseId(req.params.courierId, 'courierId') !== req.auth.id) {
      throw new ApiError(403, 'Vous ne pouvez envoyer que votre propre position.');
    }
    next();
  };
  // Qui peut lire la position d'un livreur : un admin, le livreur lui-même, ou un client
  // dont une commande payée est en cours de livraison par ce livreur. Sinon, 404.
  const deliversTo = db.prepare("SELECT 1 FROM orders WHERE courier_id = ? AND user_id = ? AND status = 'paid' LIMIT 1");
  const canSeeLocation = (courierId, auth) => auth.role === 'admin' || auth.id === courierId
    || (auth.role === 'client' && deliversTo.get(courierId, auth.id) !== undefined);

  const findCourier = db.prepare("SELECT id FROM users WHERE id = ? AND role = 'courier'");
  const upsert = db.prepare(`
    INSERT INTO courier_locations (courier_id, lat, lng, updated_at) VALUES (?, ?, ?, ?)
    ON CONFLICT(courier_id) DO UPDATE SET lat = excluded.lat, lng = excluded.lng, updated_at = excluded.updated_at`);
  const findLocation = db.prepare('SELECT * FROM courier_locations WHERE courier_id = ?');
  const toLocation = (l) => ({ courierId: l.courier_id, lat: l.lat, lng: l.lng, updatedAt: l.updated_at });

  updates.put('/couriers/:courierId/location', allow('courier'), ownPositionOnly, perCourier, express.json(), (req, res) => {
    const courierId = parseId(req.params.courierId, 'courierId');
    if (!findCourier.get(courierId)) throw new ApiError(404, `Le livreur ${courierId} n'existe pas.`);
    const { lat, lng } = req.body ?? {};
    const errors = [];
    if (typeof lat !== 'number' || lat < -90 || lat > 90) errors.push({ field: 'lat', message: 'lat doit être un nombre entre -90 et 90.' });
    if (typeof lng !== 'number' || lng < -180 || lng > 180) errors.push({ field: 'lng', message: 'lng doit être un nombre entre -180 et 180.' });
    if (errors.length) throw new ApiError(422, 'Position invalide, corrigez les champs listés dans errors.', { errors });

    upsert.run(courierId, lat, lng, new Date().toISOString());
    res.json(toLocation(findLocation.get(courierId)));
  });

  reads.get('/couriers/:courierId/location', allow(...ANY), (req, res) => {
    const courierId = parseId(req.params.courierId, 'courierId');
    if (!findCourier.get(courierId) || !canSeeLocation(courierId, req.auth)) {
      throw new ApiError(404, `Le livreur ${courierId} n'existe pas.`);
    }
    const location = findLocation.get(courierId);
    if (!location) throw new ApiError(404, `Le livreur ${courierId} n'a encore envoyé aucune position.`);
    res.json(toLocation(location));
  });

  return { updates, reads };
}
