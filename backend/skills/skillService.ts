import * as skillRepository from './skillRepository.ts';

export async function listSkills(
    search: string | null,
    page: number,
    limit: number
) {
    return skillRepository.getSkills(search, page, limit);
}

export async function createSkill(
    userId: string,
    name: string
) {
    return skillRepository.createSkill(userId, name);
}

export async function listUserSkills(userId: string) {
    return skillRepository.getUserSkills(userId);
}

export async function addSkillToUser(
    userId: string,
    skillId: string
) {
    return skillRepository.addUserSkill(userId, skillId);
}

export async function removeSkillFromUser(
    userId: string,
    skillId: string
) {
    return skillRepository.removeUserSkill(userId, skillId);
}