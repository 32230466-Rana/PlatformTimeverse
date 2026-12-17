SET search_path=tv,pg_catalog;
WITH v AS (INSERT INTO cancellation_policy_versions(version,effective_from) VALUES(1,clock_timestamp()) RETURNING id)
INSERT INTO cancellation_policies(version_id,min_hours_before,penalty_percentage)
SELECT id,h,p FROM v CROSS JOIN (VALUES(48,10),(24,25),(12,50),(7,75),(0,100)) x(h,p);
