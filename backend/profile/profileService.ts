import {
    getPublicProfile,
    getOwnProfile,
    updateOwnProfile,
} from './profileRepository.ts';

import type { UpdateProfileInput,
} from './profileValidation.ts';

export async function getUserProfile(userId: string) {
    return getPublicProfile(userId);
}

export async function getMyProfile(userId: string) {
    return getOwnProfile(userId);
}

export async function editMyProfile(
    userId: string,
    data: UpdateProfileInput
) {
    return updateOwnProfile(userId, data);
}