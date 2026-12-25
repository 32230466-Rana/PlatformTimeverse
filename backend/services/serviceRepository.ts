import { pool } from '../db.ts';

// Get services with optional filters and pagination.
export async function getServices(
    categoryId: string | null,
    providerId: string | null,
    search: string | null,
    minCost: number | null,
    maxCost: number | null,
    page: number,
    limit: number
) {
    const result = await pool.query(
        `SELECT *
         FROM tv.get_services($1, $2, $3, $4, $5, $6, $7)`,
        [
            categoryId,
            providerId,
            search,
            minCost,
            maxCost,
            page,
            limit
        ]
    );

    return result.rows;
}

// Get one service by its ID.
export async function getServiceById(serviceId: string) {
    const result = await pool.query(
        `SELECT *
         FROM tv.get_service($1)`,
        [serviceId]
    );

    return result.rows[0] ?? null;
}

// Create a service for the authenticated provider.
export async function createService(
    userId: string,
    categoryId: string,
    title: string,
    description: string,
    durationMinutes: number,
    costMinutes: number
) {
    const result = await pool.query(
        `SELECT *
         FROM tv.create_service($1, $2, $3, $4, $5, $6)`,
        [
            userId,
            categoryId,
            title,
            description,
            durationMinutes,
            costMinutes
        ]
    );

    return result.rows[0];
}

// Update an existing service owned by the authenticated provider.
// Update an existing service owned by the authenticated provider.
export async function updateService(
    userId: string,
    serviceId: string,
    changes: Record<string, unknown>
) {
    // Convert API field names to database field names.
    const databaseChanges: Record<string, unknown> = {};

    const fieldMapping: Record<string, string> = {
        title: 'title',
        description: 'description',
        categoryId: 'category_id',
        durationMinutes: 'duration_minutes',
        costMinutes: 'cost_minutes'
    };

    for (const [key, value] of Object.entries(changes)) {
        const databaseField = fieldMapping[key];

        if (databaseField) {
            databaseChanges[databaseField] = value;
        }
    }

    const result = await pool.query(
        `SELECT *
         FROM tv.update_service($1, $2, $3::jsonb)`,
        [
            userId,
            serviceId,
            JSON.stringify(databaseChanges)
        ]
    );

    return result.rows[0];
}

// Activate or deactivate an owned service.
export async function setServiceStatus(
    userId: string,
    serviceId: string,
    isActive: boolean
) {
    const result = await pool.query(
        `SELECT *
         FROM tv.set_service_status($1, $2, $3)`,
        [userId, serviceId, isActive]
    );

    return result.rows[0];
}