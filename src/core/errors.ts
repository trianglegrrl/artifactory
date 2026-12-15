export class NotFoundError extends Error {
  override name = 'NotFoundError';
}

export class ConflictError extends Error {
  override name = 'ConflictError';
}

export class ValidationError extends Error {
  override name = 'ValidationError';
}

export class AuthError extends Error {
  override name = 'AuthError';
}

/** An authenticated caller whose account the server does not allow. */
export class ForbiddenError extends AuthError {
  override name = 'ForbiddenError';
}
