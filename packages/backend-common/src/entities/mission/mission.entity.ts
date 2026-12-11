import { ActionEntity } from '@backend-common/entities/action/action.entity';
import { ApiKeyEntity } from '@backend-common/entities/auth/api-key.entity';
import { MissionAccessEntity } from '@backend-common/entities/auth/mission-access.entity';
import { BaseEntity } from '@backend-common/entities/base-entity.entity';
import { FileEntity } from '@backend-common/entities/file/file.entity';
import { IngestionJobEntity } from '@backend-common/entities/file/ingestion-job.entity';
import { MetadataEntity } from '@backend-common/entities/metadata/metadata.entity';
import { ProjectEntity } from '@backend-common/entities/project/project.entity';
import { UserEntity } from '@backend-common/entities/user/user.entity';
import {
    Column,
    Entity,
    Index,
    JoinColumn,
    ManyToOne,
    OneToMany,
} from 'typeorm';

@Index('unique_mission_name_per_project', ['name', 'project'], {
    where: '"deletedAt" IS NULL',
    unique: true,
})
// Missions of a project. Named like TypeORM's generated name, which the index
// had before migration 1767946605375 dropped it.
@Index('IDX_6d71c0142267fbeaba6cae0e5d', ['project'])
// Missions of a project by recording time, for sorting and filtering by it.
@Index(
    'IDX_mission_project_recording_start',
    ['project', 'recordingStartDate'],
    {
        where: '"deletedAt" IS NULL',
    },
)
// Missions that show a file as their README. A purged file clears the mark
// through the foreign key, which looks the missions up here.
@Index('IDX_mission_readme_file', ['readmeFileUuid'], {
    where: '"readmeFileUuid" IS NOT NULL',
})
@Entity({ name: 'mission' })
export class MissionEntity extends BaseEntity {
    @Column()
    name!: string;

    @ManyToOne(
        () => ProjectEntity,
        (project: ProjectEntity) => project.missions,
        {
            nullable: false,
            onDelete: 'CASCADE',
        },
    )
    project?: ProjectEntity;

    @OneToMany(() => FileEntity, (file: FileEntity) => file.mission)
    files?: FileEntity[];

    @OneToMany(() => ActionEntity, (action: ActionEntity) => action.mission)
    actions?: ActionEntity[];

    @OneToMany(
        () => IngestionJobEntity,
        (queue: IngestionJobEntity) => queue.mission,
    )
    ingestionJobs?: IngestionJobEntity[];

    @ManyToOne(() => UserEntity, (user: UserEntity) => user.missions, {
        nullable: false,
    })
    creator?: UserEntity;

    @OneToMany(() => ApiKeyEntity, (apiKey: ApiKeyEntity) => apiKey.mission)

    // eslint-disable-next-line @typescript-eslint/naming-convention
    api_keys?: ApiKeyEntity[];

    @OneToMany(
        () => MissionAccessEntity,
        (missionAccess: MissionAccessEntity) => missionAccess.mission,
    )
    // eslint-disable-next-line @typescript-eslint/naming-convention
    mission_accesses?: MissionAccessEntity[];

    @OneToMany(
        () => MetadataEntity,
        (metadata: MetadataEntity) => metadata.mission,
    )
    metadata?: MetadataEntity[];

    /**
     * The file shown as the README of the mission, a Markdown file or a PDF
     * of the mission. Null: the file called `README.md` is shown, if any.
     */
    @ManyToOne(() => FileEntity, {
        nullable: true,
        onDelete: 'SET NULL',
    })
    @JoinColumn({ name: 'readmeFileUuid' })
    readmeFile?: FileEntity | null;

    @Column({ type: 'uuid', nullable: true })
    readmeFileUuid?: string | null;

    /**
     * First message timestamp over the current versions of the files of the
     * mission, null when none of them has one. Derived data, written only by
     * `recomputeMissionRecordingRange`, so that the mission list can sort and
     * filter by it without reading every file.
     */
    @Column({ type: 'timestamptz', nullable: true })
    recordingStartDate?: Date | null;

    /** Last message timestamp, see {@link recordingStartDate}. */
    @Column({ type: 'timestamptz', nullable: true })
    recordingEndDate?: Date | null;

    fileCount?: number;
    size?: number;
}
