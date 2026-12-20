import { EmailLookupLimiter } from '@/services/email-lookup-limiter.service';
import { UserEmailService } from '@/services/user-email.service';
import { UserSignOutService } from '@/services/user-sign-out.service';
import { UserService } from '@/services/user.service';
import {
    AccountEntity,
    ApiKeyEntity,
    ProjectAccessViewEntity,
    UserEntity,
} from '@kleinkram/backend-common';
import { Global, Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { SystemSettingsModule } from '../system/system-settings.module';
import { UserController } from './user.controller';

@Global()
@Module({
    imports: [
        TypeOrmModule.forFeature([
            UserEntity,
            ApiKeyEntity,
            AccountEntity,
            ProjectAccessViewEntity,
        ]),
        SystemSettingsModule,
    ],
    controllers: [UserController],
    providers: [
        UserService,
        UserEmailService,
        UserSignOutService,
        EmailLookupLimiter,
    ],
    exports: [
        UserService,
        UserSignOutService,
        TypeOrmModule.forFeature([
            UserEntity,
            ApiKeyEntity,
            ProjectAccessViewEntity,
        ]),
    ],
})
// eslint-disable-next-line @typescript-eslint/no-extraneous-class
export class UserModule {}
