import type {
    Response,
} from 'express';

import type {
    AuthRequest,
} from '../middleware/authMiddleware.ts';

import {
    getUserProfile,
    getMyProfile,
    editMyProfile,
} from './profileService.ts';

import {
    updateProfileSchema,
} from './profileValidation.ts';

export async function getPublicUserProfile(
    req: AuthRequest,
    res: Response
) {
    try {
        const id = Array.isArray(req.params.id)
    ? req.params.id[0]
    : req.params.id;

        const profile = await getUserProfile(id);

        if (!profile) {
            return res.status(404).json({
                message: 'Profile not found',
            });
        }

        return res.status(200).json({
            profile,
        });
    } catch (error) {
        console.error('Get public profile error:', error);

        return res.status(500).json({
            message: 'Internal server error',
        });
    }
}

export async function getMyUserProfile(
    req: AuthRequest,
    res: Response
) {
    try {
        const userId = req.user?.id;

        if (!userId) {
            return res.status(401).json({
                message: 'Unauthorized',
            });
        }

        const profile = await getMyProfile(userId);

        if (!profile) {
            return res.status(404).json({
                message: 'Profile not found',
            });
        }

        return res.status(200).json({
            profile,
        });
    } catch (error) {
        console.error('Get my profile error:', error);

        return res.status(500).json({
            message: 'Internal server error',
        });
    }
}

export async function updateMyUserProfile(
    req: AuthRequest,
    res: Response
) {
    try {
        const userId = req.user?.id;

        if (!userId) {
            return res.status(401).json({
                message: 'Unauthorized',
            });
        }

        const validation = updateProfileSchema.safeParse(req.body);

        if (!validation.success) {
            return res.status(400).json({
                message: 'Invalid profile data',
                errors: validation.error.flatten(),
            });
        }

        const profile = await editMyProfile(
            userId,
            validation.data
        );

        if (!profile) {
            return res.status(404).json({
                message: 'Profile not found',
            });
        }

        return res.status(200).json({
            message: 'Profile updated successfully',
            profile,
        });
    } catch (error) {
        console.error('Update my profile error:', error);

        return res.status(500).json({
            message: 'Internal server error',
        });
    }
}