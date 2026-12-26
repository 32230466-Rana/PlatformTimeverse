-- PROPOSAL for Jineen (not a migration, not applied anywhere): let the API role call registration.
--
-- tv.register_user already is SECURITY DEFINER (migration 009 converts every function it creates), pins
-- search_path and timezone, and checks the registration rate limit itself. What is missing is only the EXECUTE
-- grant: tv_runtime gets "permission denied for function register_user", so POST /api/auth/register cannot work.
-- Put the statement in her next auth migration (a new file; never edit 009, it is already applied).
REVOKE ALL ON FUNCTION tv.register_user(text, text, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION tv.register_user(text, text, text, text, text) TO tv_runtime;
