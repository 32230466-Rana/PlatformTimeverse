
import { pool } from '../db.ts';

export interface LoginUser {
  id: string;
  password_hash: string;
  role: string;
  is_active: boolean;
}

export async function findUserByEmail(email: string): Promise<LoginUser | null> {
  const { rows } = await pool.query(
    'SELECT * FROM tv.login_user($1)',
    [email]
  );

  return rows[0] ?? null;
}
