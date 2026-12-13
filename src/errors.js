// Toutes les erreurs de l'API passent par ici : une seule forme (RFC 9457 Problem Details).
const TITLES = {
  400: 'Requête invalide',
  401: 'Non authentifié',
  403: 'Accès refusé',
  404: 'Ressource introuvable',
  409: 'Conflit',
  413: 'Requête trop volumineuse',
  422: 'Données refusées',
  429: 'Trop de requêtes',
  500: 'Erreur interne',
};

export class ApiError extends Error {
  constructor(status, detail, { errors, headers } = {}) {
    super(detail);
    this.status = status;
    this.errors = errors;
    this.headers = headers;
  }
}

export function sendProblem(res, status, detail, { errors, headers } = {}) {
  if (headers) res.set(headers);
  res.status(status).type('application/problem+json').json({
    type: `https://miamzy.example/problems/${status}`,
    title: TITLES[status] ?? 'Erreur',
    status,
    detail,
    ...(errors && { errors }),
  });
}

// Lit un identifiant dans l'URL : un entier positif, sinon 400.
export function parseId(value, name) {
  const id = Number(value);
  if (!Number.isInteger(id) || id <= 0) {
    throw new ApiError(400, `L'identifiant ${name} doit être un entier positif, reçu « ${value} ».`);
  }
  return id;
}

export function notFoundRoute(req, res) {
  sendProblem(res, 404, `La route ${req.method} ${req.path} n'existe pas.`);
}

// eslint-disable-next-line no-unused-vars
export function errorHandler(err, req, res, next) {
  if (err instanceof ApiError) return sendProblem(res, err.status, err.message, err);
  if (err.type === 'entity.parse.failed') {
    return sendProblem(res, 400, 'Le corps de la requête n\'est pas du JSON valide. Vérifiez les guillemets, virgules et accolades.');
  }
  if (err.status >= 400 && err.status < 500) return sendProblem(res, err.status, err.message);
  console.error(err);
  sendProblem(res, 500, 'Une erreur inattendue est survenue. Réessayez plus tard.');
}
