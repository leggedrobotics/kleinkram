import { addAccessConstraints } from '@/endpoints/auth/auth-helper';
import { topicEntityToDto } from '@/serialization';
import { TopicNamesDto, TopicsDto, TopicTypesDto } from '@kleinkram/api-dto';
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
    ) {}

    async findAllNames(userUuid: string): Promise<TopicNamesDto> {
        const baseQuery = this.topicRepository
            .createQueryBuilder('topic')
            .select('DISTINCT topic.name', 'name')
            .orderBy('name');

        const user = await this.userRepository.findOneOrFail({
            where: { uuid: userUuid },
        });

        const topicsQuery =
            user.role === UserRole.ADMIN
                ? baseQuery
                : addAccessConstraints(
                      baseQuery
                          .leftJoin('topic.fileVersion', 'version')
                          .leftJoin('version.file', 'file')
                          .leftJoin('file.mission', 'mission')
                          .leftJoin('mission.project', 'project'),
                      userUuid,
                  );

        const topics = await topicsQuery.getRawMany();
        // the number of distinct values; `getCount` would count topic rows
        const count = topics.length;

        return {
            count,

            // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-member-access
            data: topics.map((topic) => topic.name),
            take: count,
            skip: 0,
        };
    }

    async findAllTypes(userUuid: string): Promise<TopicTypesDto> {
        const baseQuery = this.topicRepository
            .createQueryBuilder('topic')
            .select('DISTINCT topic.type', 'type')
            .orderBy('type');

        const user = await this.userRepository.findOneOrFail({
            where: { uuid: userUuid },
        });

        const topicsQuery =
            user.role === UserRole.ADMIN
                ? baseQuery
                : addAccessConstraints(
                      baseQuery
                          .leftJoin('topic.fileVersion', 'version')
                          .leftJoin('version.file', 'file')
                          .leftJoin('file.mission', 'mission')
                          .leftJoin('mission.project', 'project'),
                      userUuid,
                  );

        const topics = await topicsQuery.getRawMany();
        // the number of distinct values; `getCount` would count topic rows
        const count = topics.length;

        return {
            count,
            data: topics.map((topic: TopicEntity) => topic.type),
            take: count,
            skip: 0,
        };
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
