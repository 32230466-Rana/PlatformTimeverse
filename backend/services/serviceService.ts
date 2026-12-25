import * as serviceRepository from './serviceRepository.ts';

// Get services with filters and pagination.
export async function listServices(
    categoryId: string | null,
    providerId: string | null,
    search: string | null,
    minCost: number | null,
    maxCost: number | null,
    page: number,
    limit: number
) {
    return serviceRepository.getServices(
        categoryId,
        providerId,
        search,
        minCost,
        maxCost,
        page,
        limit
    );
}

// Get service details.
export async function getService(serviceId: string) {
    return serviceRepository.getServiceById(serviceId);
}

// Create a service.
export async function addService(
    userId: string,
    data: {
        categoryId: string;
        title: string;
        description: string;
        durationMinutes: number;
        costMinutes: number;
    }
) {
    return serviceRepository.createService(
        userId,
        data.categoryId,
        data.title,
        data.description,
        data.durationMinutes,
        data.costMinutes
    );
}

// Update an owned service.
export async function editService(
    userId: string,
    serviceId: string,
    changes: Record<string, unknown>
) {
    return serviceRepository.updateService(
        userId,
        serviceId,
        changes
    );
}

// Change service activation status.
export async function changeServiceStatus(
    userId: string,
    serviceId: string,
    isActive: boolean
) {
    return serviceRepository.setServiceStatus(
        userId,
        serviceId,
        isActive
    );
}