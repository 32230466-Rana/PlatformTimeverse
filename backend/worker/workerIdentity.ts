import type pg from "pg";

/** The database functions the worker is allowed to run. Nothing else may be executable by its role. */
export const WORKER_FUNCTIONS = [
  "bookings_due(integer)",
  "wishes_due(integer)",
  "run_due_booking(uuid)",
  "run_due_wish(uuid)",
  "record_settlement_failure(text, uuid, text)",
  "clear_settlement_failure(text, uuid)",
  "forget_settled_retries()",
  "settlement_backlog()",
];

interface Identity {
  current_user: string;
  session_user: string;
  is_superuser: boolean;
  can_create_role: boolean;
  can_create_db: boolean;
  can_replicate: boolean;
  bypasses_rls: boolean;
  memberships: number;
  missing_functions: string[];
  extra_functions: string[];
  table_privileges: number;
  owned_objects: number;
}

/**
 * Asks PostgreSQL who this connection really is and what it may do, instead of trusting the URL.
 * A wrong user, a superuser, a role that is a member of other roles, or any right beyond the eight
 * functions makes the worker refuse to run: a worker that can do more than settle due items would
 * defeat the point of having a separate login.
 */
export async function verifyWorkerConnection(client: pg.Pool | pg.PoolClient): Promise<void> {
  const { rows } = await client.query<Identity>(
    `SELECT current_user::text AS current_user, session_user::text AS session_user,
            r.rolsuper AS is_superuser, r.rolcreaterole AS can_create_role, r.rolcreatedb AS can_create_db,
            r.rolreplication AS can_replicate, r.rolbypassrls AS bypasses_rls,
            (SELECT count(*)::int FROM pg_auth_members m WHERE m.member = r.oid) AS memberships,
            ARRAY(SELECT f FROM unnest($1::text[]) AS f
                  WHERE NOT has_function_privilege(current_user, 'tv.' || f, 'EXECUTE')) AS missing_functions,
            ARRAY(SELECT p.proname || '(' || oidvectortypes(p.proargtypes) || ')' FROM pg_proc p
                  WHERE p.pronamespace = 'tv'::regnamespace
                    AND has_function_privilege(current_user, p.oid, 'EXECUTE')
                    AND p.proname || '(' || oidvectortypes(p.proargtypes) || ')' <> ALL ($1::text[])) AS extra_functions,
            (SELECT count(*)::int FROM pg_class c
              WHERE c.relnamespace IN ('tv'::regnamespace, 'tv_meta'::regnamespace) AND c.relkind IN ('r', 'v', 'm', 'p')
                AND (has_table_privilege(current_user, c.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
                     OR has_any_column_privilege(current_user, c.oid, 'SELECT,INSERT,UPDATE,REFERENCES'))) AS table_privileges,
            (SELECT count(*)::int FROM pg_class c WHERE c.relowner = r.oid) AS owned_objects
       FROM pg_roles r WHERE r.rolname = current_user`,
    [WORKER_FUNCTIONS],
  );
  const who = rows[0];
  const problems: string[] = [];
  if (who === undefined) problems.push("role not found");
  else {
    if (who.current_user !== "tv_worker") problems.push("connected as '" + who.current_user + "', not tv_worker");
    if (who.session_user !== who.current_user) problems.push("session_user differs from current_user (SET ROLE in use)");
    if (who.is_superuser || who.can_create_role || who.can_create_db || who.can_replicate || who.bypasses_rls) {
      problems.push("role has administrative attributes (superuser, createrole, createdb, replication or bypassrls)");
    }
    if (who.memberships > 0) problems.push("role is a member of other roles");
    if (who.missing_functions.length > 0) problems.push("missing EXECUTE on " + who.missing_functions.join(", "));
    if (who.extra_functions.length > 0) problems.push("may execute functions beyond the worker's: " + who.extra_functions.join(", "));
    if (who.table_privileges > 0) problems.push("has privileges on tables");
    if (who.owned_objects > 0) problems.push("owns database objects");
  }
  if (problems.length > 0) {
    throw new Error("Worker database login rejected: " + problems.join("; ") + ". See backend/worker/README.md.");
  }
}
