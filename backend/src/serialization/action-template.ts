import type { ActionTemplateDto, TemplateOwnerDto } from '@kleinkram/api-dto';
import type { ActionTemplateEntity } from '@kleinkram/backend-common/entities/action/action-template.entity';
import { userEntityToDto } from './index';

/** What a template DTO needs beyond the entity: counts and the caller's view. */
export interface ActionTemplateDtoExtras {
    executionCount: number;
    triggerCount: number;
    canEdit: boolean;
    owner: TemplateOwnerDto | null;
}

export const actionTemplateEntityToDto = (
    actionTemplate: ActionTemplateEntity,
    { executionCount, triggerCount, canEdit, owner }: ActionTemplateDtoExtras,
): ActionTemplateDto => {
    return {
        uuid: actionTemplate.uuid,
        description: actionTemplate.description,
        archived: actionTemplate.isArchived,
        isSystem: actionTemplate.isSystem,
        accessRights: actionTemplate.accessRights,
        command: actionTemplate.command ?? '',
        cpuCores: actionTemplate.cpuCores,
        cpuMemory: actionTemplate.cpuMemory,
        entrypoint: actionTemplate.entrypoint ?? '',
        gpuMemory: actionTemplate.gpuMemory,
        imageName: actionTemplate.image_name,
        maxRuntime: actionTemplate.maxRuntime,
        // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
        createdAt: actionTemplate.createdAt ?? new Date(),
        name: actionTemplate.name,
        version: actionTemplate.version.toString(),

        // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
        creator: actionTemplate.creator
            ? userEntityToDto(actionTemplate.creator)
            : undefined,

        owner,
        visibility: actionTemplate.visibility,
        canEdit,
        executionCount,
        triggerCount,
    };
};
