import { argon2Verify } from 'hash-wasm';

/**
 * The offline PIN check (plan §8, D19): the server sends each employee's PIN as a slow salted
 * argon2id hash (`offlinePinCheck`, BACKEND_TICKET_OFFLINE_09). Checking one takes a moment on
 * purpose, so trying every 4-digit PIN on a stolen copy takes long. Mock mode sends
 * `mock$<pin>`.
 */
export async function checkOfflinePin(check: string, pin: string): Promise<boolean> {
  if (check.startsWith('mock$')) return check === `mock$${pin}`;
  if (!check.startsWith('$argon2')) return false;
  try {
    return await argon2Verify({ password: pin, hash: check });
  } catch {
    return false;
  }
}
