-- Default privileges for functions created from now on.
--
-- 001 ran ALTER DEFAULT PRIVILEGES IN SCHEMA tv REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC.
-- That statement cannot work: PostgreSQL grants EXECUTE to PUBLIC through the GLOBAL default,
-- and a schema-specific default is only added to the global one, never subtracted from it.
-- So every new function was still executable by PUBLIC unless its own migration revoked it
-- (009 did for the functions that existed then, and 015-022 each revoke explicitly).
--
-- The global form below removes PUBLIC EXECUTE from every function that tv_owner creates in
-- future, in any schema. Existing functions are not touched and no applied migration changes.
-- A migration that forgets its own REVOKE now fails closed instead of exposing a function.

ALTER DEFAULT PRIVILEGES FOR ROLE tv_owner REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;
