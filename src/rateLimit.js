import { sendProblem } from './errors.js';

// Fenêtre fixe : chaque client a droit à `max` requêtes par fenêtre de `windowMs`.
// Le compteur est en mémoire, donc il marche pour un seul serveur. Avec 3 serveurs, chacun aurait le sien
// et un client aurait droit à 3 fois plus. Il faudrait alors un compteur partagé dans Redis (voir le journal, étape 6).
export function rateLimit({ max, windowMs, key = (req) => req.ip, unit = 'requêtes' }) {
  const hits = new Map(); // clé client -> { count, resetAt }

  setInterval(() => {
    const now = Date.now();
    for (const [k, v] of hits) if (v.resetAt <= now) hits.delete(k);
  }, windowMs).unref();

  return (req, res, next) => {
    const now = Date.now();
    const k = key(req);
    let entry = hits.get(k);
    if (!entry || entry.resetAt <= now) {
      entry = { count: 0, resetAt: now + windowMs };
      hits.set(k, entry);
    }
    entry.count++;

    const retryAfter = Math.ceil((entry.resetAt - now) / 1000);
    res.set('RateLimit-Limit', String(max));
    res.set('RateLimit-Remaining', String(Math.max(0, max - entry.count)));
    if (entry.count > max) {
      // On répond tout de suite : la requête refusée ne va jamais jusqu'à la base.
      return sendProblem(res, 429, `Limite de ${max} ${unit} par ${windowMs / 1000} s dépassée. Réessayez dans ${retryAfter} s.`, {
        headers: { 'Retry-After': String(retryAfter) },
      });
    }
    next();
  };
}
