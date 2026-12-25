import { pool } from '../db.ts';

import type {
    UpdateProfileInput,
} from './profileValidation.ts';

export async function getPublicProfile(userId: string) {
    const result = await pool.query(
        `SELECT * FROM tv.get_public_profile($1)`,
        [userId]
    );

    return result.rows[0] ?? null;
}

export async function getOwnProfile(userId: string) {
    return getPublicProfile(userId);
}

export async function updateOwnProfile(
    userId: string,
    data: UpdateProfileInput
) {
    const result = await pool.query(
        `SELECT * FROM tv.update_user_profile($1, $2::jsonb)`,
        [
            userId,
            JSON.stringify(data),
        ]
    );

    return result.rows[0] ?? null;
}