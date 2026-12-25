import { pool } from '../db.ts';

export async function getSkills(
    search: string | null,
    page: number,
    limit: number
) {
    const result = await pool.query(
        `SELECT * FROM tv.get_skills($1, $2, $3)`,
        [search, page, limit]
    );

    return result.rows;
}

export async function createSkill(
    userId: string,
    name: string
) {
    const result = await pool.query(
        `SELECT * FROM tv.create_skill($1, $2)`,
        [userId, name]
    );

    return result.rows[0] ?? null;
}

export async function getUserSkills(userId: string) {
    const result = await pool.query(
        `SELECT * FROM tv.get_user_skills($1)`,
        [userId]
    );

    return result.rows;
}

export async function addUserSkill(
    userId: string,
    skillId: string
) {
    await pool.query(
        `SELECT tv.add_user_skill($1, $2)`,
        [userId, skillId]
    );
}

export async function removeUserSkill(
    userId: string,
    skillId: string
) {
    await pool.query(
        `SELECT tv.remove_user_skill($1, $2)`,
        [userId, skillId]
    );
}