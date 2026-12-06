import {
    addAccessConstraints,
    addAccessConstraintsToMissionQuery,
} from '@/endpoints/auth/auth-helper';
import { topicEntityToDto } from '@/serialization';
import { TopicNamesDto, TopicsDto, TopicTypesDto } from '@kleinkram/api-dto';
import { MissionEntity } from '@kleinkram/backend-common/entities/mission/mission.entity';
import { TopicEntity } from '@kleinkram/backend-common/entities/topic/topic.entity';
import { UserEntity } from '@kleinkram/backend-common/entities/user/user.entity';
import { UserRole } from '@kleinkram/shared';
import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';

@Injectable()
export class TopicService {
    constructor(
        @InjectRepository(TopicEntity)
        private topicRepository: Repository<TopicEntity>,
        @InjectRepository(UserEntity)
        private userRepository: Repository<UserEntity>,
        @InjectRepository(MissionEntity)
        private missionRepository: Repository<MissionEntity>,
    ) {}

    async findAllNames(userUuid: string): Promise<TopicNamesDto> {
        const names = await this.findDistinctValues('name', userUuid);
        return {
            count: names.length,
            data: names,
            take: names.length,
            skip: 0,
        };
    }

    async findAllTypes(userUuid: string): Promise<TopicTypesDto> {
        const types = await this.findDistinctValues('type', userUuid);
        return {
            count: types.length,
            data: types,
            take: types.length,
            skip: 0,
        };
    }

    /**
     * The distinct topic names or types in the missions the user can access.
     *
     * For non-admins, the accessible missions are resolved first and passed
     * as an array: joined directly with the access views, the planner expects
     * a handful of accessible projects even for users who see hundreds, and
     * picks plans that read every topic.
     */
    private async findDistinctValues(
        column: 'name' | 'type',
        userUuid: string,
    ): Promise<string[]> {
        const user = await this.userRepository.findOneOrFail({
            where: { uuid: userUuid },
        });

        const query = this.topicRepository
            .createQueryBuilder('topic')
            .select(`DISTINCT topic.${column}`, 'value')
            .orderBy('value');

        if (user.role !== UserRole.ADMIN) {
            const missionUuids =
                await this.findAccessibleMissionUuids(userUuid);
            if (missionUuids.length === 0) return [];
            query
                .innerJoin('topic.fileVersion', 'version')
                .innerJoin('version.file', 'file')
                .where('file.missionUuid = ANY(:missionUuids)', {
                    missionUuids,
                });
        }

        const rows = await query.getRawMany<{ value: string }>();
        return rows.map((row) => row.value);
    }

    private async findAccessibleMissionUuids(
        userUuid: string,
    ): Promise<string[]> {
        const missions = await addAccessConstraintsToMissionQuery(
            this.missionRepository
                .createQueryBuilder('mission')
                .select('mission.uuid', 'uuid')
                .leftJoin('mission.project', 'project'),
            userUuid,
        ).getRawMany<{ uuid: string }>();
        return missions.map((mission) => mission.uuid);
    }

    async findAll(
        userUUID: string,
        skip: number,
        take: number,
    ): Promise<TopicsDto> {
        const user = await this.userRepository.findOneOrFail({
            where: { uuid: userUUID },
        });
        if (user.role === UserRole.ADMIN) {
            const [topics, count] = await this.topicRepository.findAndCount({
                skip,
                take,
            });
            return {
                data: topics.map((element) => topicEntityToDto(element)),
                count,
                take,
                skip,
            };
        }
        const [topics, count] = await addAccessConstraints(
            this.topicRepository
                .createQueryBuilder('topic')
                .leftJoin('topic.fileVersion', 'version')
                .leftJoin('version.file', 'file')
                .leftJoin('file.mission', 'mission')
                .leftJoin('mission.project', 'project')
                .take(take)
                .skip(skip),
            userUUID,
        ).getManyAndCount();

        return {
            // eslint-disable-next-line @typescript-eslint/no-unsafe-argument
            data: topics.map((element) => topicEntityToDto(element)),
            count,
            take,
            skip,
        };
    }

    async create(
        name: string,
        type: string,
        messageCount: bigint,
        frequency: number,
    ): Promise<TopicEntity> {
        const newTopic = this.topicRepository.create({
            name,
            type,
            nrMessages: messageCount,
            frequency,
        });
        await this.topicRepository.save(newTopic);

        return this.topicRepository.findOneOrFail({ where: { name: name } });
    }
}
