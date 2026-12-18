/* eslint-disable @typescript-eslint/naming-convention -- Lichtblick names panels "<type>!<id>" */
import { LichtblickLayoutEntity } from '@backend-common/entities/lichtblick/lichtblick-layout.entity';
import { ProjectEntity } from '@backend-common/entities/project/project.entity';
import { UserEntity } from '@backend-common/entities/user/user.entity';
import { DataSource } from 'typeorm';

/**
 * Layouts shared with every seeded project, so the Lichtblick preview shows
 * the seeded recordings right away. The topics are those of the bags written
 * by `cli/tests/generate_test_data.py`.
 */
const DEMO_LAYOUTS: {
    layoutId: string;
    name: string;
    data: Record<string, unknown>;
}[] = [
    {
        // Fits `frontend_viewer_test.bag`.
        layoutId: '6f1c2d3e-4b5a-4c6d-8e7f-0a1b2c3d4e5f',
        name: 'Demo: robot overview',
        data: {
            configById: {
                '3D!demo': {
                    followTf: 'base_link',
                    followMode: 'follow-position',
                },
                'Plot!temperature': {
                    paths: [
                        {
                            value: '/sensors/temperature.temperature',
                            enabled: true,
                            timestampMethod: 'receiveTime',
                        },
                    ],
                    showLegend: true,
                    legendDisplay: 'floating',
                    isSynced: true,
                    xAxisVal: 'timestamp',
                    yAxisLabel: '°C',
                },
                'Plot!velocity': {
                    paths: [
                        {
                            value: '/cmd_vel.twist.linear.x',
                            enabled: true,
                            timestampMethod: 'receiveTime',
                        },
                        {
                            value: '/cmd_vel.twist.angular.z',
                            enabled: true,
                            timestampMethod: 'receiveTime',
                        },
                    ],
                    showLegend: true,
                    legendDisplay: 'floating',
                    isSynced: true,
                    xAxisVal: 'timestamp',
                },
                'RosOut!log': { searchTerms: [], minLogLevel: 1 },
            },
            layout: {
                direction: 'row',
                first: '3D!demo',
                second: {
                    direction: 'column',
                    first: {
                        direction: 'column',
                        first: 'Plot!temperature',
                        second: 'Plot!velocity',
                    },
                    second: 'RosOut!log',
                    splitPercentage: 66,
                },
                splitPercentage: 50,
            },
            globalVariables: {},
            userNodes: {},
            playbackConfig: { speed: 1 },
        },
    },
    {
        // Fits every seeded bag: they all carry `/test_topic`.
        layoutId: '7a2b3c4d-5e6f-4a7b-9c8d-1e2f3a4b5c6d',
        name: 'Demo: message inspector',
        data: {
            configById: {
                'RawMessages!test-topic': {
                    topicPath: '/test_topic',
                    diffEnabled: false,
                    diffMethod: 'custom',
                    diffTopicPath: '',
                    showFullMessageForDiff: false,
                },
                'SourceInfo!demo': {},
            },
            layout: {
                direction: 'row',
                first: 'RawMessages!test-topic',
                second: 'SourceInfo!demo',
                splitPercentage: 50,
            },
            globalVariables: {},
            userNodes: {},
            playbackConfig: { speed: 1 },
        },
    },
];

/** Adds the demo layouts to every project that lacks them. */
export const seedLichtblickLayouts = async (
    dataSource: DataSource,
    adminUser: UserEntity,
): Promise<void> => {
    // eslint-disable-next-line no-console
    console.log('5. Creating Lichtblick demo layouts...');
    const layoutRepository = dataSource.getRepository(LichtblickLayoutEntity);
    const projects = await dataSource.getRepository(ProjectEntity).find();

    for (const project of projects) {
        for (const layout of DEMO_LAYOUTS) {
            const exists = await layoutRepository.exists({
                where: {
                    layoutId: layout.layoutId,
                    project: { uuid: project.uuid },
                },
            });
            if (exists) continue;
            await layoutRepository.save(
                layoutRepository.create({
                    ...layout,
                    project,
                    creator: adminUser,
                }),
            );
        }
    }
};
