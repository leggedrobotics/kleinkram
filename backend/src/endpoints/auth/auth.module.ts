import { AuthAuditService } from '@/services/auth-audit.service';
import { AuthService } from '@/services/auth.service';
import { OAuthLoginStateService } from '@/services/oauth-login-state.service';
import { SessionService } from '@/services/session.service';
import { AuthEventEntity } from '@kleinkram/backend-common/entities/auth/auth-event.entity';
import { SessionEntity } from '@kleinkram/backend-common/entities/auth/session.entity';
import { Global, Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { PassportModule } from '@nestjs/passport';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AuthController } from './auth.controller';
import { GoogleStrategy } from './google.strategy';
import { AdminOnlyGuard, LoggedInUserGuard } from './guards';
import { JwtStrategy } from './jwt.strategy';

import { ProjectGuardService } from '@/services/project-guard.service';
import { signingKey } from '@/services/signing-keys';
import {
    AccessGroupEntity,
    AccountEntity,
    AffiliationGroupService,
    GroupMembershipEntity,
    MissionAccessEntity,
    ProjectAccessEntity,
} from '@kleinkram/backend-common';
import { FileEntity } from '@kleinkram/backend-common/entities/file/file.entity';
import { MetadataEntity } from '@kleinkram/backend-common/entities/metadata/metadata.entity';
import { MissionEntity } from '@kleinkram/backend-common/entities/mission/mission.entity';
import { ProjectEntity } from '@kleinkram/backend-common/entities/project/project.entity';
import { MissionAccessViewEntity } from '@kleinkram/backend-common/viewEntities/mission-access-view.entity';
import { ProjectAccessViewEntity } from '@kleinkram/backend-common/viewEntities/project-access-view.entity';

import { AuthGuardService } from './auth-guard.service';
import { FakeOauthStrategy } from './fake-oauth.strategy';
import { GitHubStrategy } from './github.strategy';
import { MissionGuardService } from './mission-guard.service';
import {
    OidcAuthGuard,
    OidcCallbackGuard,
    OidcLoginService,
} from './oidc.strategy';

@Global()
@Module({
    imports: [
        TypeOrmModule.forFeature([
            AccessGroupEntity,
            AccountEntity,
            ProjectEntity,
            MissionEntity,
            MetadataEntity,
            ProjectAccessEntity,
            MissionAccessEntity,
            ProjectAccessViewEntity,
            MissionAccessViewEntity,
            FileEntity,
            GroupMembershipEntity,
            SessionEntity,
            AuthEventEntity,
        ]),
        PassportModule.register({ defaultStrategy: 'jwt' }),
        JwtModule.registerAsync({
            useFactory: () => ({
                secret: signingKey('access-token'),
                signOptions: { expiresIn: '60m', algorithm: 'HS256' },
                verifyOptions: { algorithms: ['HS256'] },
            }),
        }),
    ],
    providers: [
        AuthService,
        SessionService,
        AuthAuditService,
        AffiliationGroupService,
        OAuthLoginStateService,

        GoogleStrategy,
        GitHubStrategy,
        OidcLoginService,
        OidcAuthGuard,
        OidcCallbackGuard,
        FakeOauthStrategy,
        ProjectGuardService,
        MissionGuardService,
        AuthGuardService,
        JwtStrategy,
        AdminOnlyGuard,
        LoggedInUserGuard,
    ],
    controllers: [AuthController],
    exports: [
        // used by the CLI device login and the user endpoints
        AuthService,
        SessionService,
        // records sign-ins of the CLI device login and session revocations
        AuthAuditService,
        // used to re-sync a user's groups after an admin changed the email
        AffiliationGroupService,
        // Re-exported (this module is @Global) so that `AuthModuleOptions` can be
        // resolved wherever a guard derived from passport's `AuthGuard()` mixin is
        // used. @nestjs/core v12 reads the mixin's `@Optional()` constructor marker
        // with `Reflect.getOwnMetadata` instead of `Reflect.getMetadata`, so
        // subclasses no longer inherit it and Nest treats `AuthModuleOptions` as a
        // required dependency of every such guard.
        PassportModule,
        AdminOnlyGuard,
        LoggedInUserGuard,
        ProjectGuardService,
        MissionGuardService,
        AuthGuardService,
        TypeOrmModule.forFeature([
            ProjectAccessViewEntity,
            MissionAccessViewEntity,
        ]),
    ],
})
// eslint-disable-next-line @typescript-eslint/no-extraneous-class
export class AuthModule {}
