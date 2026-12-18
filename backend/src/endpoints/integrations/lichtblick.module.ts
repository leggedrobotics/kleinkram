import { LichtblickService } from '@/services/lichtblick.service';
import { LichtblickLayoutFavoriteEntity } from '@kleinkram/backend-common/entities/lichtblick/lichtblick-layout-favorite.entity';
import { LichtblickLayoutEntity } from '@kleinkram/backend-common/entities/lichtblick/lichtblick-layout.entity';
import { MissionEntity } from '@kleinkram/backend-common/entities/mission/mission.entity';
import { UserEntity } from '@kleinkram/backend-common/entities/user/user.entity';
import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { LichtblickTokenGuard } from './lichtblick-token.guard';
import {
    LichtblickLayoutController,
    LichtblickTokenController,
} from './lichtblick.controller';

@Module({
    imports: [
        TypeOrmModule.forFeature([
            LichtblickLayoutEntity,
            LichtblickLayoutFavoriteEntity,
            MissionEntity,
            UserEntity,
        ]),
    ],
    providers: [LichtblickService, LichtblickTokenGuard],
    controllers: [LichtblickTokenController, LichtblickLayoutController],
})
// eslint-disable-next-line @typescript-eslint/no-extraneous-class
export class LichtblickModule {}
