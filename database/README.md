# TimeVerse · PostgreSQL 17

[Approved master specification](docs/master_specification.md) · [Change register](docs/implementation_assumptions.md) · [Validation report](docs/senior_review.md)

Run retention.py through a trusted scheduled adapter as described in the security guide. No storage credentials are bundled.

This is a clean installation for the 26-table baseline. Keep the earlier 12-table prototype separate. There is no in-place upgrade or conversion of existing balances.

## Installation

Use an empty database with PostgreSQL 17 and the btree_gist extension available. Use a dedicated migration owner that application roles cannot assume. Disable untrusted CREATE on public. From this directory in PowerShell, set PGDATABASE, PGHOST and PGUSER for the new target. Confirm the target before running.

```powershell
psql -X -c "select current_database(),current_user"
$files = Get-ChildItem migrations/*.sql | Sort-Object Name
$argsSql = foreach ($file in $files) { '-f'; $file.FullName }
psql -X -v ON_ERROR_STOP=1 --single-transaction @argsSql
```

The application schema is tv. Review [privileges](docs/security_architecture.md) before granting any access. The migration installs no logins or scheduled jobs. Run [worker.sql](worker.sql) repeatedly through an external scheduler using psql with autocommit. Monitor exceptions and retry after a failed operation. Test in staging first.

## Diagram

In [DrawDB](https://www.drawdb.app/editor) create a blank PostgreSQL diagram, choose Import from SQL and upload [01_drawdb_schema.sql](erd/01_drawdb_schema.sql). Verify 26 entities and 42 references. Check the shared profile key, all unique foreign keys and the composite service link manually. Use [module views](erd/04_module_diagrams.md) to arrange tables. [Physical relationships](erd/02_relationships.md) and the [conceptual diagram](erd/03_conceptual_erd.md) describe key participation.

## Tests

Use Python 3 with psycopg2 installed. Set PGBIN to the PostgreSQL binary directory if different from the Windows 17 default. Run `python tests/run.py` as a non-admin user from a writable directory. It initializes its own password-protected temporary cluster on loopback, tests the diagram SQL in a rolled-back schema, applies migrations, runs the five dependent SQL suites alphabetically, runs races and stops the temporary instance. Never apply test fixtures to an application database.

See [validation](docs/senior_review.md), [dictionary](docs/data_dictionary.md), [rules](docs/business_rules.md) and [open decisions](docs/implementation_assumptions.md).
