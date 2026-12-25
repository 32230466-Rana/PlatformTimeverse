import type { Response } from 'express';
import type { AuthRequest } from '../middleware/authMiddleware.ts';

import * as serviceService from './serviceService.ts';

import {
    getServicesSchema,
    serviceIdSchema,
    createServiceSchema,
    updateServiceSchema,
    serviceStatusSchema
} from './serviceValidation.ts';

// GET /api/services
export async function getServices(req: AuthRequest, res: Response) {
    const validation = getServicesSchema.safeParse(req.query);

    if (!validation.success) {
        return res.status(400).json({
            message: 'Invalid service filters',
            errors: validation.error.flatten()
        });
    }

    try {
        const {
            categoryId,
            providerId,
            search,
            minCost,
            maxCost,
            page,
            limit
        } = validation.data;

        const services = await serviceService.listServices(
            categoryId ?? null,
            providerId ?? null,
            search ?? null,
            minCost ?? null,
            maxCost ?? null,
            page,
            limit
        );

        const total = Number(services[0]?.total_count ?? 0);

        return res.status(200).json({
            data: services,
            pagination: {
                page,
                limit,
                total,
                totalPages: Math.ceil(total / limit)
            }
        });
    } catch (error) {
        console.error('Get services error:', error);

        return res.status(500).json({
            message: 'Failed to retrieve services'
        });
    }
}

// GET /api/services/:id
export async function getService(req: AuthRequest, res: Response) {
    const validation = serviceIdSchema.safeParse(req.params);

    if (!validation.success) {
        return res.status(400).json({
            message: 'Invalid service ID',
            errors: validation.error.flatten()
        });
    }

    try {
        const service = await serviceService.getService(
            validation.data.id
        );

        if (!service) {
            return res.status(404).json({
                message: 'Service not found'
            });
        }

        return res.status(200).json({
            data: service
        });
    } catch (error) {
        console.error('Get service details error:', error);

        return res.status(500).json({
            message: 'Failed to retrieve service'
        });
    }
}

// POST /api/services
export async function createService(req: AuthRequest, res: Response) {
    const validation = createServiceSchema.safeParse(req.body);

    if (!validation.success) {
        return res.status(400).json({
            message: 'Invalid service data',
            errors: validation.error.flatten()
        });
    }

    try {
        const userId = req.user?.id;

        if (!userId) {
            return res.status(401).json({
                message: 'Authentication required'
            });
        }

        const service = await serviceService.addService(
            userId,
            validation.data
        );

        return res.status(201).json({
            message: 'Service created successfully',
            data: service
        });
    } catch (error) {
        console.error('Create service error:', error);

        return res.status(400).json({
            message: 'Unable to create service. Check the category and service details.'
        });
    }
}

// PATCH /api/services/:id
export async function updateService(req: AuthRequest, res: Response) {
    const paramsValidation = serviceIdSchema.safeParse(req.params);
    const bodyValidation = updateServiceSchema.safeParse(req.body);

    if (!paramsValidation.success || !bodyValidation.success) {
        return res.status(400).json({
            message: 'Invalid service update data',
            errors: {
                params: paramsValidation.success
                    ? undefined
                    : paramsValidation.error.flatten(),
                body: bodyValidation.success
                    ? undefined
                    : bodyValidation.error.flatten()
            }
        });
    }

    try {
        const userId = req.user?.id;

        if (!userId) {
            return res.status(401).json({
                message: 'Authentication required'
            });
        }

        const service = await serviceService.editService(
            userId,
            paramsValidation.data.id,
            bodyValidation.data
        );

        return res.status(200).json({
            message: 'Service updated successfully',
            data: service
        });
    } catch (error) {
        console.error('Update service error:', error);

        return res.status(400).json({
            message: 'Unable to update service. Check ownership, category, and service details.'
        });
    }
}

// PATCH /api/services/:id/status
export async function updateServiceStatus(
    req: AuthRequest,
    res: Response
) {
    const paramsValidation = serviceIdSchema.safeParse(req.params);
    const bodyValidation = serviceStatusSchema.safeParse(req.body);

    if (!paramsValidation.success || !bodyValidation.success) {
        return res.status(400).json({
            message: 'Invalid service status data'
        });
    }

    try {
        const userId = req.user?.id;

        if (!userId) {
            return res.status(401).json({
                message: 'Authentication required'
            });
        }

        const service = await serviceService.changeServiceStatus(
            userId,
            paramsValidation.data.id,
            bodyValidation.data.isActive
        );

        return res.status(200).json({
            message: 'Service status updated successfully',
            data: service
        });
    } catch (error) {
        console.error('Update service status error:', error);

        return res.status(400).json({
            message: 'Unable to update service status. Check ownership and service details.'
        });
    }
}