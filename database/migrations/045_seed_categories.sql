-- Starter categories, so a fresh installation can publish a service or plant a wish at once.
-- Members can still add more through POST /api/categories; the case-insensitive unique index
-- (category_ci) folds a later duplicate into one of these rows.
INSERT INTO tv.categories (name)
SELECT v.name
FROM (VALUES ('Tech & Digital'), ('Design & Media'), ('Languages'), ('Education'), ('Lifestyle')) AS v(name)
WHERE NOT EXISTS (
    SELECT FROM tv.categories AS c
    WHERE lower(btrim(regexp_replace(c.name, '[[:space:]]+', ' ', 'g'))) = lower(v.name)
);
