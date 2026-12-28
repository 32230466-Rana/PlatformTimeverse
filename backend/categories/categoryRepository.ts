import { pool } from '../db.ts';

export async function getCategories(
    search: string | null,
    page: number,
    limit: number
) {
    const result = await pool.query(
        `SELECT * FROM tv.get_categories($1, $2, $3)`,
        [search, page, limit]
    );

    return result.rows;
}

export async function createCategory(
    userId: string,
    name: string
) {
    const result = await pool.query(
        `SELECT * FROM tv.create_category($1, $2)`,
        [userId, name]
    );

    return result.rows[0] ?? null;
}
