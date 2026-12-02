import { ActionTemplateEntity } from '@backend-common/entities/action/action-template.entity';
import { ActionTriggerEntity } from '@backend-common/entities/action/action-trigger.entity';
import { ProjectEntity } from '@backend-common/entities/project/project.entity';
import { UserEntity } from '@backend-common/entities/user/user.entity';
import {
    AccessGroupRights,
    RECOVER_MCAP_TEMPLATE_NAME,
    RECOVER_MCAP_TEMPLATE_UUID,
    RECOVER_MCAP_TRIGGER_NAME,
    SCRIPT_RUNNER_TEMPLATE_NAME,
    SCRIPT_RUNNER_TEMPLATE_UUID,
    TriggerType,
} from '@kleinkram/shared';
import { DataSource } from 'typeorm';

export const seedActionTemplates = async (
    dataSource: DataSource,
    adminUser: UserEntity,
): Promise<void> => {
    // eslint-disable-next-line no-console
    console.log('3. Creating Action Templates...');
    const tag = 'latest';

    const actionTemplates = [
        {
            name: 'validate-data',
            description: 'Validates data integrity',
        },
        {
            name: 'extract-metadata',
            description: 'Extracts metadata from files',
        },
        {
            name: 'convert-formats',
            description: 'Converts file formats',
        },
        {
            name: 'python-template',
            description: 'Basic Python action template',
        },
        {
            name: 'gpu-example',
            description: 'Example action utilizing GPU resources',
        },
        {
            name: SCRIPT_RUNNER_TEMPLATE_NAME,
            description:
                'Runs a single Python file submitted with `klein action run-script`. Managed by Kleinkram.',
            // Same row SeedScriptRunnerTemplate1790081400000 writes, so a
            // database built by synchronize + seed matches a migrated one.
            overrides: {
                uuid: SCRIPT_RUNNER_TEMPLATE_UUID,
                isSystem: true,
                cpuCores: 2,
                cpuMemory: 4,
                maxRuntime: 0.25,
                accessRights: AccessGroupRights.WRITE,
            },
        },
        {
            name: RECOVER_MCAP_TEMPLATE_NAME,
            description:
                'Recovers corrupted MCAP files with mcap doctor and mcap recover. Managed by Kleinkram.',
            // Same row AutoRecoverMcap1796300000000 writes.
            overrides: {
                uuid: RECOVER_MCAP_TEMPLATE_UUID,
                isSystem: true,
                accessRights: AccessGroupRights.WRITE,
            },
        },
    ];

    const actionTemplateRepo = dataSource.getRepository(ActionTemplateEntity);
    const actionTriggerRepo = dataSource.getRepository(ActionTriggerEntity);
    const projectRepo = dataSource.getRepository(ProjectEntity);

    // eslint-disable-next-line no-console
    console.log('Checking action templates...');
    for (const templateDefinition of actionTemplates) {
        const existing = await actionTemplateRepo.findOne({
            where: { name: templateDefinition.name, version: 1 },
        });

        if (!existing) {
            const template = actionTemplateRepo.create({
                name: templateDefinition.name,
                description: templateDefinition.description,

                // eslint-disable-next-line @typescript-eslint/naming-convention
                image_name: `rslethz/action:${templateDefinition.name}-${tag}`,
                version: 1,
                creator: adminUser,
                cpuCores: 1,
                cpuMemory: 1,
                gpuMemory: -1,
                maxRuntime: 1,
                accessRights: 0,
                ...('overrides' in templateDefinition
                    ? templateDefinition.overrides
                    : {}),
            });
            await actionTemplateRepo.save(template);
        }
    }

    // Projects with automatic recovery get its trigger, as a migrated
    // database does.
    const projects = await projectRepo.find({
        where: { autoRecoverMcap: true },
    });
    for (const project of projects) {
        const exists = await actionTriggerRepo.exists({
            where: {
                projectUuid: project.uuid,
                type: TriggerType.CORRUPTED_FILE,
            },
        });
        if (!exists) {
            await actionTriggerRepo.save(
                actionTriggerRepo.create({
                    name: RECOVER_MCAP_TRIGGER_NAME,
                    description:
                        'Recovers corrupted MCAP files uploaded to this project',
                    templateUuid: RECOVER_MCAP_TEMPLATE_UUID,
                    projectUuid: project.uuid,
                    type: TriggerType.CORRUPTED_FILE,
                    config: { patterns: ['*.mcap'] },
                    creator: adminUser,
                }),
            );
        }
    }
};
