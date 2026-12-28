import {
    getCategories,
    createCategory,
} from './categoryRepository.ts';

export async function listCategories(
    search: string | null,
    page: number,
    limit: number
) {
    return getCategories(search, page, limit);
}

export async function addCategory(
    userId: string,
    name: string
) {
    return createCategory(userId, name);
}
