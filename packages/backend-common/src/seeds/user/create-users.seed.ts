import { loadAccessConfig } from '@backend-common/access-config';
import { AccessGroupEntity } from '@backend-common/entities/auth/access-group.entity';
import { GroupMembershipEntity } from '@backend-common/entities/auth/group-membership.entity';
import { UserEntity } from '@backend-common/entities/user/user.entity';
import { AffiliationGroupService } from '@backend-common/services/affiliation-group.service';
import { AccessGroupConfig, UserRole } from '@kleinkram/shared';

import { systemUser } from '@backend-common/consts';
import { DataSource, Not } from 'typeorm';
import { Seeder, SeederFactoryManager } from 'typeorm-extension';
import { seedActionTemplates } from './seed-action-templates';
import { seedFiles } from './seed-files';
import { seedLichtblickLayouts } from './seed-lichtblick-layouts';
import { seedProjects } from './seed-projects';
import { seedUsers } from './seed-users';

export default class CreateUsers implements Seeder {
    public async run(
        dataSource: DataSource,
        factoryManager: SeederFactoryManager,
    ): Promise<void> {
        if (!process.env.SEED || process.env.SEED !== 'true') {
            // eslint-disable-next-line no-console
            console.log('Skipping seeding (SEED env var not set to true)');
            return;
        }

        const userCount = await dataSource.getRepository(UserEntity).count({
            where: { uuid: Not(systemUser.uuid) },
        });
        if (userCount > 0) {
            // eslint-disable-next-line no-console
            console.log('Users exist in DB, skipping seeding.');
            // Templates added since the database was seeded (like the MCAP
            // recovery), their project triggers and the Lichtblick demo
            // layouts are still filled in.
            const adminUser = await dataSource
                .getRepository(UserEntity)
                .findOne({ where: { role: UserRole.ADMIN } });
            if (adminUser) {
                await seedActionTemplates(dataSource, adminUser);
                await seedLichtblickLayouts(dataSource, adminUser);
            }
            return;
        }

        // eslint-disable-next-line no-console
        console.log('\n\n »» Seeding Users and Data...\n\n');

        // Create Access Groups first
        const accessGroupRepository =
            dataSource.getRepository(AccessGroupEntity);
        const groupMembershipRepository = dataSource.getRepository(
            GroupMembershipEntity,
        );
        const affiliationGroupService = new AffiliationGroupService(
            accessGroupRepository,
            groupMembershipRepository,
        );

        let config: AccessGroupConfig | undefined;
        try {
            config = loadAccessConfig();
            await affiliationGroupService.upsertAccessGroups(config);
        } catch (error: unknown) {
            console.warn('Seeding without access config:', error);
        }

        const { adminUser, internalUser } = await seedUsers(
            factoryManager,
            dataSource,
            affiliationGroupService,
            config,
        );

        const { createdMissions, metadataTypes } = await seedProjects(
            factoryManager,
            dataSource,
            adminUser,
            internalUser,
        );

        await seedActionTemplates(dataSource, adminUser);

        await seedFiles(
            factoryManager,
            dataSource,
            adminUser,
            createdMissions,
            metadataTypes,
        );

        await seedLichtblickLayouts(dataSource, adminUser);
    }
}
