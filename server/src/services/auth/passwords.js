import bcrypt from 'bcryptjs';
import { z } from 'zod';

/** bcrypt cost used for every stored password. */
export const BCRYPT_ROUNDS = 12;
export const PASSWORD_MIN = 8;
export const PASSWORD_MAX = 200;

/** The rule every new password must meet: registration, change and reset. */
export const NewPasswordSchema = z
  .string()
  .min(PASSWORD_MIN, `Password must be at least ${PASSWORD_MIN} characters`)
  .max(PASSWORD_MAX, `Password must be at most ${PASSWORD_MAX} characters`);

export const hashPassword = (plain) => bcrypt.hash(plain, BCRYPT_ROUNDS);
export const verifyPassword = (plain, hash) => bcrypt.compare(plain, hash);
