import type pg from "pg";

/**
 * The develop branch requires two-factor authentication on every signed-in request. Fixture users get it
 * switched on there; a database built without that migration has no such table and needs nothing.
 */
export async function enableTwoFactor(owner: pg.Pool, userId: string) {
  const { rows } = await owner.query("SELECT to_regclass('tv.user_two_factor') IS NOT NULL AS found");
  if (!rows[0].found) return;
  await owner.query("INSERT INTO tv.user_two_factor(user_id, secret_encrypted, is_enabled) VALUES ($1, 'fixture', true)", [userId]);
}

/**
 * The body code a disabled or unknown account gets. Without the two-factor gate the database refuses it with
 * ACCOUNT_DISABLED; with it, the authentication middleware (another module) answers 403 first, without a code.
 */
export async function disabledCode(owner: pg.Pool): Promise<string | undefined> {
  const { rows } = await owner.query("SELECT to_regclass('tv.user_two_factor') IS NOT NULL AS found");
  return rows[0].found ? undefined : "ACCOUNT_DISABLED";
}
