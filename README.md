# TimeVerse local development

Use Docker Desktop in Linux container mode, Docker Compose v2 or newer, PowerShell and Node 24 LTS with npm. From the repository root, start Docker Desktop and wait for its engine. Use a clean shell without overrides for POSTGRES_PASSWORD, DATABASE_URL, TV_ISOLATED_PORT or COMPOSE_PROJECT_NAME.

```powershell
npm.cmd --prefix backend ci --ignore-scripts
npm.cmd --prefix backend run check
.\start-dev.ps1
```

After the first install, run just the last command. The script generates a private .env only when absent, checks for Docker and port/volume conflicts, starts PostgreSQL 17 with no container replacement, verifies migrations, runs a read-only HTTP smoke test and starts Express on loopback. No frontend or existing API was present. The API has one endpoint. Test in a second terminal.

```powershell
docker compose ps
Invoke-RestMethod http://127.0.0.1:3100/health/db
docker compose exec -T postgres psql -X -U tv_owner -d timeverse -c "SELECT count(*) FROM pg_tables WHERE schemaname='tv'"
```

For manual startup after inspecting existing resources, use these commands instead of the script.

```powershell
if (!(Test-Path .env)) { node backend/init-env.mjs }
docker compose config --quiet
docker compose up -d --no-recreate --wait postgres
npm.cmd --prefix backend run db
npm.cmd --prefix backend test
npm.cmd --prefix backend run dev
```

Stop the local server with Ctrl+C and optionally run docker compose stop postgres. Preserve the timeverse_pgdata volume and its credentials. Never commit .env, print expanded Compose configuration, or replace the file on an initialized volume. Back up credentials separately. The generated secrets are independent random hex values. Use the generator instead of copying the placeholder URL. Runtime uses tv_runtime with schema usage only. No application table reads or direct financial writes are authorized. Do not expose the owner role to HTTP clients.

## Migration policy

Only target the dedicated local Compose instance at 127.0.0.1:5433. The migration client uses tv_owner, creates timeverse when absent, and refuses untracked application schemas or public objects. It also refuses an existing runtime role on a fresh installation. It acquires an advisory lock, applies 001 through 010 as one transaction, stores SHA-256 checksums in tv_meta.migrations and checks the catalog and five cancellation tiers before commit. An identical rerun skips all ten. Changed or incomplete history stops execution. The metadata table is outside the approved 26 application tables. Do not also apply the manual installation in database/README.md. Reconcile any legacy installation manually before onboarding it. Do not use the DrawDB schema for deployment.

## Tests and workers

The health endpoint checks the runtime identity, schema and 26-table count. It returns 503 on failure. The pool caps each process at eight connections. Run the following only with local PostgreSQL 17 tools and Python with psycopg2 installed. Set PGBIN to the PostgreSQL bin directory if needed. Both tests initialize their own disposable loopback clusters with independent credentials and random ports.

```powershell
python backend/integration.py
python database/tests/run.py
```

No jobs are scheduled. A future trusted scheduler should run database/worker.sql via psql. The booking scan calls tv.act with tick to expire requests, restore original funds, advance completion, settle eligible escrow or freeze unresolved cases. The wish scan calls tv.sweep for extensions, expiry and donor refunds after outstanding holds settle. Monitor retries and overdue records. Use a separate job for database/retention.py with a private storage adapter, bounded timeouts and confirmed deletion after 30 days. Do not enable these jobs until permissions, monitoring and the storage integration are reviewed.
