export class AppError extends Error {
  constructor(status, message, details) {
    super(message);
    this.status = status;
    this.details = details;
    this.expose = true;
  }
}

export const badRequest = (message, details) => new AppError(400, message, details);
export const unauthorized = (message = 'Authentication required') => new AppError(401, message);
export const forbidden = (message = 'Not allowed') => new AppError(403, message);
export const notFound = (message = 'Not found') => new AppError(404, message);
export const conflict = (message) => new AppError(409, message);
export const payloadTooLarge = (message) => new AppError(413, message);
export const unprocessable = (message, details) => new AppError(422, message, details);
export const tooManyRequests = (message = 'Too many requests, slow down') => new AppError(429, message);
export const badGateway = (message) => new AppError(502, message);
//
