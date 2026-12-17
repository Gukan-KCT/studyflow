import jwt from 'jsonwebtoken';
import { config } from '../../src/config.js';
import { COOKIE_NAME } from '../../src/middleware/auth.js';

export function createTestSessionCookie(user = { id: 'test-user-1', email: 'test@studyflow.local' }) {
  const token = jwt.sign(
    { sub: user.id, email: user.email },
    config.jwtSecret,
    { expiresIn: '7d', issuer: 'studyflow' }
  );
  return `${COOKIE_NAME}=${token}`;
}

export function createExpiredSessionCookie(user = { id: 'test-user-1', email: 'test@studyflow.local' }) {
  const token = jwt.sign(
    { sub: user.id, email: user.email },
    config.jwtSecret,
    { expiresIn: '-1s', issuer: 'studyflow' }
  );
  return `${COOKIE_NAME}=${token}`;
}

//
