import { AccessModificationService } from '@/services/access-modification.service';
import { AccessQueryService } from '@/services/access-query.service';
import { MyAccessService } from '@/services/my-access.service';
import {
    AccessGroupAuditService,
    AccessGroupEntity,
    AccessGroupEventEntity,
    ProjectEntity,
} from '@kleinkram/backend-common';
import { GroupMembershipEntity } from '@kleinkram/backend-common/entities/auth/group-membership.entity';
import { MissionAccessEntity } from '@kleinkram/backend-common/entities/auth/mission-access.entity';
import { ProjectAccessEntity } from '@kleinkram/backend-common/entities/auth/project-access.entity';
import { MissionEntity } from '@kleinkram/backend-common/entities/mission/mission.entity';
import { UserEntity } from '@kleinkram/backend-common/entities/user/user.entity';
import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { SystemSettingsModule } from '../system/system-settings.module';
import { UserModule } from '../user/user.module';
import { AccessController } from './access.controller';
import { MyAccessGroupsController } from './my-access-groups.controller';
import { MyAccessController } from './my-access.controller';

@Module({
    imports: [
        TypeOrmModule.forFeature([
            UserEntity,
            AccessGroupEntity,
            AccessGroupEventEntity,
            GroupMembershipEntity,
            ProjectEntity,
            ProjectAccessEntity,
            MissionEntity,
            MissionAccessEntity,
        ]),
        SystemSettingsModule,
        UserModule,
    ],
    providers: [
        AccessQueryService,
        AccessModificationService,
        AccessGroupAuditService,
        MyAccessService,
    ],
    controllers: [
        AccessController,
        MyAccessGroupsController,
        MyAccessController,
    ],
    exports: [
        AccessQueryService,
        AccessModificationService,
        AccessGroupAuditService,
    ],
})
// eslint-disable-next-line @typescript-eslint/no-extraneous-class
export class AccessModule {}
