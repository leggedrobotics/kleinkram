/* eslint-disable complexity */
import { PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { CategoryEntity } from '@backend-common/entities/category/category.entity';
import { FileEventEntity } from '@backend-common/entities/file/file-event.entity';
import { insertFile } from '@backend-common/entities/file/file-version.helpers';
import { FileEntity } from '@backend-common/entities/file/file.entity';
import { MetadataTypeEntity } from '@backend-common/entities/metadata/metadata-type.entity';
import { MetadataEntity } from '@backend-common/entities/metadata/metadata.entity';
import { MissionEntity } from '@backend-common/entities/mission/mission.entity';
import { TopicEntity } from '@backend-common/entities/topic/topic.entity';
import { UserEntity } from '@backend-common/entities/user/user.entity';
import { MetadataContext } from '@backend-common/factories/metadata/metadata.factory';
import { extendedFaker } from '@backend-common/faker-extended';
import {
    DataType,
    FileEventType,
    FileOrigin,
    FileType,
} from '@kleinkram/shared';
import { execSync } from 'node:child_process';
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';

import path from 'node:path';
import { DataSource } from 'typeorm';
import { SeederFactoryManager } from 'typeorm-extension';

/**
 * Seed metadata value based on metadata type
 *
 * @param metadataType
 * @param metadataProperties
 */
function seedMetadataValue(
    metadataType: MetadataTypeEntity,
    metadataProperties: Partial<MetadataContext>,
) {
    switch (metadataType.datatype) {
        case DataType.BOOLEAN: {
            metadataProperties.valueBoolean = extendedFaker.datatype.boolean();
            break;
        }
        case DataType.NUMBER: {
            metadataProperties.valueNumber = extendedFaker.number.int();
            break;
        }
        case DataType.DATE: {
            metadataProperties.valueDate = extendedFaker.date.past();
            break;
        }
        case DataType.LOCATION: {
            metadataProperties.valueLocation = `${String(extendedFaker.location.latitude())}, ${String(extendedFaker.location.longitude())}`;
            break;
        }
        case DataType.LINK: {
            metadataProperties.valueString = extendedFaker.internet.url();
            break;
        }
        default: {
            // STRING
            switch (metadataType.name) {
                case 'coordinates': {
                    metadataProperties.valueString = `${String(extendedFaker.location.latitude())}, ${String(extendedFaker.location.longitude())}`;

                    break;
                }
                case 'location': {
                    metadataProperties.valueString =
                        extendedFaker.location.city();

                    break;
                }
                case 'robot_name': {
                    metadataProperties.valueString =
                        extendedFaker.animal.type();

                    break;
                }
                default: {
                    metadataProperties.valueString = metadataType.name.includes(
                        'description',
                    )
                        ? extendedFaker.lorem.sentence()
                        : extendedFaker.lorem.words(3);
                }
            }
        }
    }
}

export const seedFiles = async (
    factoryManager: SeederFactoryManager,

    dataSource: DataSource,
    adminUser: UserEntity,
    createdMissions: MissionEntity[],
    metadataTypes: MetadataTypeEntity[],
): Promise<void> => {
    // eslint-disable-next-line no-console
    console.log('4. Generate and Upload Data...');
    let rootDirectory = '/app';
    if (
        !fs.existsSync(
            path.join(rootDirectory, 'cli/tests/generate_test_data.py'),
        )
    ) {
        let currentDirectory = __dirname;
        while (currentDirectory !== path.dirname(currentDirectory)) {
            if (
                fs.existsSync(
                    path.join(
                        currentDirectory,
                        'cli/tests/generate_test_data.py',
                    ),
                )
            ) {
                rootDirectory = currentDirectory;
                break;
            }
            currentDirectory = path.dirname(currentDirectory);
        }
    }
    const generateScriptPath = path.join(
        rootDirectory,
        'cli/tests/generate_test_data.py',
    );
    const pythonExecutable = fs.existsSync(
        path.join(rootDirectory, 'cli/.venv/bin/python3'),
    )
        ? path.join(rootDirectory, 'cli/.venv/bin/python3')
        : 'python3';
    try {
        execSync(`"${pythonExecutable}" "${generateScriptPath}"`);
    } catch (error) {
        console.error('Failed to generate test data', error);
    }

    // S3 Client Setup
    let s3Endpoint =
        process.env.S3_ENDPOINT_INTERNAL ??
        process.env.S3_ENDPOINT ??
        'seaweedfs';
    if (!s3Endpoint.startsWith('http')) {
        s3Endpoint = `http://${s3Endpoint}`;
    }
    if (!s3Endpoint.includes(':', 7)) {
        s3Endpoint = `${s3Endpoint}:9000`;
    }

    const s3Client = new S3Client({
        endpoint: s3Endpoint,
        region: 'us-east-1',
        credentials: {
            accessKeyId: process.env.S3_ACCESS_KEY ?? '',
            secretAccessKey: process.env.S3_SECRET_KEY ?? '',
        },
        forcePathStyle: true,
    });

    const bucketName = process.env.S3_DATA_BUCKET_NAME ?? 'data';
    const dataDirectory = path.join(rootDirectory, 'cli/tests/data');

    if (fs.existsSync(dataDirectory)) {
        const files = fs.readdirSync(dataDirectory);
        let missionIndex = 0;

        // Mapping for meaningful filenames

        const meaningfulNames: Record<string, string[]> = {
            // eslint-disable-next-line @typescript-eslint/naming-convention
            '10_KB.bag': ['highway_drive_01.bag', 'urban_nav_test_01.bag'],
            // eslint-disable-next-line @typescript-eslint/naming-convention
            '50_KB.bag': ['pick_place_demo.bag', 'assembly_run_01.bag'],
            // eslint-disable-next-line @typescript-eslint/naming-convention
            '1_MB.bag': ['perimeter_scan_01.bag', 'rescue_mission_alpha.bag'],
            // eslint-disable-next-line @typescript-eslint/naming-convention
            '17_MB.bag': ['highway_long_drive.bag', 'urban_heavy_traffic.bag'],
            // eslint-disable-next-line @typescript-eslint/naming-convention
            '125_MB.bag': ['full_system_test.bag', 'endurance_run.bag'],
            // eslint-disable-next-line @typescript-eslint/naming-convention
            'frontend_test.bag': ['frontend_viewer_test.bag'],
            // eslint-disable-next-line @typescript-eslint/naming-convention
            'test.mcap': ['test_data.mcap'],
            // eslint-disable-next-line @typescript-eslint/naming-convention
            'test.yaml': ['config_test.yaml'],
        };

        // Common categories
        const categoryNames = [
            'Test Data',
            'Simulation',
            'Real World',
            'Calibration',
        ];

        for (const fileName of files) {
            // Include .bag, .mcap, .yaml
            if (
                !fileName.endsWith('.bag') &&
                !fileName.endsWith('.mcap') &&
                !fileName.endsWith('.yaml')
            )
                continue;

            const filePath = path.join(dataDirectory, fileName);
            const fileSize = fs.statSync(filePath).size;
            const fileBuffer = fs.readFileSync(filePath);
            const fileHash = crypto
                .createHash('md5')
                .update(fileBuffer)
                .digest('base64');

            // We will create multiple files from one source file to distribute them
            // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
            const targetNames = meaningfulNames[fileName] || [fileName];

            for (const targetName of targetNames) {
                if (createdMissions.length === 0) break;

                const mission =
                    createdMissions[missionIndex % createdMissions.length];
                missionIndex++;

                // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
                if (!mission?.project) continue;

                // Create Category for this project if not exists
                const randomCategoryName =
                    categoryNames[
                        Math.floor(Math.random() * categoryNames.length)
                    ];
                let category = await dataSource
                    .getRepository(CategoryEntity)
                    .findOne({
                        where: {
                            // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
                            name: randomCategoryName ?? '',
                            project: { uuid: mission.project.uuid },
                        },
                        relations: {
                            project: true,
                        },
                    });
                // eslint-disable-next-line @typescript-eslint/prefer-nullish-coalescing
                if (!category) {
                    category = await factoryManager
                        .get(CategoryEntity)
                        .setMeta({
                            name: randomCategoryName,
                            project: mission.project,
                            creator: adminUser,
                        })
                        .save();
                }

                let fileType = FileType.BAG;
                if (targetName.endsWith('.mcap')) fileType = FileType.MCAP;
                else if (targetName.endsWith('.yaml')) fileType = FileType.YAML;

                const fileEntity = await insertFile(
                    dataSource.manager,
                    await factoryManager
                        .get(FileEntity)
                        .setMeta({
                            mission: mission,
                            user: adminUser,
                            filename: targetName,
                            size: fileSize,
                            type: fileType,
                            origin: FileOrigin.UPLOAD,
                            hash: fileHash,
                            categories: [category],
                        })
                        .make(),
                );

                if (!fileEntity.uuid) {
                    console.error(
                        'ERROR: File Entity was created but has no UUID!',
                    );
                    continue;
                }

                // Create Topics (only for bag files for now, maybe mcap later if we parse it)
                if (fileType === FileType.BAG) {
                    let topics = [
                        {
                            name: '/test_topic',
                            type: 'std_msgs/msg/String',
                            frequency: 1,
                        },
                    ];

                    if (targetName === 'frontend_viewer_test.bag') {
                        topics = [
                            {
                                name: '/rosout',
                                type: 'rosgraph_msgs/msg/Log',
                                frequency: 10,
                            },
                            {
                                name: '/sensors/temperature',
                                type: 'sensor_msgs/msg/Temperature',
                                frequency: 10,
                            },
                            {
                                name: '/time_ref',
                                type: 'sensor_msgs/msg/TimeReference',
                                frequency: 10,
                            },
                            {
                                name: '/cmd_vel',
                                type: 'geometry_msgs/msg/TwistStamped',
                                frequency: 10,
                            },
                            {
                                name: '/tf',
                                type: 'tf2_msgs/msg/TFMessage',
                                frequency: 10,
                            },
                        ];
                    }

                    for (const topicDefinition of topics) {
                        await factoryManager
                            .get(TopicEntity)
                            .setMeta({
                                file: fileEntity,
                                name: topicDefinition.name,
                                type: topicDefinition.type,
                                frequency: topicDefinition.frequency,
                                nrMessages: 1000n,
                                messageEncoding: 'cdr',
                            })
                            .save();
                    }

                    // Create File Event (Topics Extracted)
                    await factoryManager
                        .get(FileEventEntity)
                        .setMeta({
                            file: fileEntity,
                            mission: mission,
                            actor: adminUser,
                            type: FileEventType.TOPICS_EXTRACTED,
                            details: {
                                topicCount: topics.length,
                                method: 'seeded',
                                extractedAt: new Date(),
                                durationMs: 100,
                            },
                        })
                        .save();
                }

                // Create File Event (Upload Completed)
                await factoryManager
                    .get(FileEventEntity)
                    .setMeta({
                        file: fileEntity,
                        mission: mission,
                        actor: adminUser,
                        type: FileEventType.UPLOAD_COMPLETED,
                        details: {
                            origin: FileOrigin.UPLOAD,
                            source: 'Seeding Script',
                        },
                    })
                    .save();

                // Create Metadata for Mission (if not exists)
                // Iterate over the project's metadata types to ensure coverage
                const projectMetadataTypes = metadataTypes.filter(
                    (metadataType) =>
                        metadataType.project?.uuid === mission.project?.uuid,
                );
                for (const metadataType of projectMetadataTypes) {
                    // Check if mission already has this metadata
                    const existingMetadata = await dataSource
                        .getRepository(MetadataEntity)
                        .findOne({
                            where: {
                                mission: { uuid: mission.uuid },
                                metadataType: { uuid: metadataType.uuid },
                            },
                        });
                    if (!existingMetadata) {
                        const metadataProperties = {
                            mission: mission,
                            metadataType: metadataType,
                            creator: adminUser,
                        } as Partial<MetadataContext>;

                        seedMetadataValue(metadataType, metadataProperties);

                        await factoryManager
                            .get(MetadataEntity)
                            .setMeta(metadataProperties)
                            .save();
                    }
                }

                const objectName = fileEntity.uuid;

                // eslint-disable-next-line no-console
                console.log(
                    `[INFO] Mapping: ${fileName} -> ${targetName} (DB ID: ${fileEntity.uuid})`,
                );

                try {
                    await s3Client.send(
                        new PutObjectCommand({
                            Bucket: bucketName,
                            Key: objectName,
                            Body: fs.createReadStream(filePath),
                            ContentType: 'application/octet-stream',
                            Metadata: {
                                // eslint-disable-next-line @typescript-eslint/naming-convention
                                'Original-Filename': targetName,
                            },
                        }),
                    );
                    // eslint-disable-next-line no-console
                    console.log(
                        `[SUCCESS] File available at: ${bucketName}/${objectName}`,
                    );
                } catch (error) {
                    console.error(
                        `Failed to upload ${fileName} to storage!`,
                        error,
                    );
                }
            }
        }
    }
};
