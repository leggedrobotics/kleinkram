import { UserOffboardingService } from '@/services/user-offboarding.service';
import { AccessControlModule } from '@kleinkram/backend-common';
import { StorageModule } from '@kleinkram/backend-common/modules/storage/storage.module';
import { Module } from '@nestjs/common';
import { AccessModule } from '../access/access.module';
import { ActionModule } from '../action/action.module';
import { SystemSettingsModule } from '../system/system-settings.module';
import { UserModule } from '../user/user.module';
import { UserOffboardingController } from './user-offboarding.controller';

@Module({
    imports: [
        UserModule,
        ActionModule,
        AccessModule,
        AccessControlModule,
        StorageModule,
        SystemSettingsModule,
    ],
    controllers: [UserOffboardingController],
    providers: [UserOffboardingService],
})
// eslint-disable-next-line @typescript-eslint/no-extraneous-class
export class UserOffboardingModule {}
