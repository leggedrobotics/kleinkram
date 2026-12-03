import type { AsyncComponentLoader, Component } from 'vue';
import { defineAsyncComponent } from 'vue';

export enum PreviewType {
    IMAGE = 'IMAGE',
    TF = 'TF',
    CAMERA_INFO = 'CAMERA_INFO',
    TWIST = 'TWIST',
    TEMPERATURE = 'TEMPERATURE',
    ROS_LOG = 'ROS_LOG',
    TIME_REFERENCE = 'TIME_REFERENCE',
    POINT_CLOUD = 'POINT_CLOUD',
    STRING = 'STRING',
    JSON = 'JSON',
    IMU = 'IMU',
    GRID_MAP = 'GRID_MAP',
    STATISTICS = 'STATISTICS',
    ODOMETRY = 'ODOMETRY',
    POSE_STAMPED = 'POSE_STAMPED',
    PATH = 'PATH',
    TRANSFORM_STAMPED = 'TRANSFORM_STAMPED',
    NAV_SAT_FIX = 'NAV_SAT_FIX',
    POINT_STAMPED = 'POINT_STAMPED',
    ANYMAL_STATE = 'ANYMAL_STATE',
    DIAGNOSTICS = 'DIAGNOSTICS',
}

/**
 * Each viewer is its own chunk, loaded the first time a topic of its kind is
 * opened. `preloadViewers` loads them ahead of that.
 */
const viewerLoaders: Record<PreviewType, AsyncComponentLoader> = {
    [PreviewType.IMAGE]: () =>
        import('../components/inspect-file/viewers/image-sequence-viewer.vue'),
    [PreviewType.JSON]: () =>
        import('../components/inspect-file/viewers/json-log-viewer.vue'),
    [PreviewType.TF]: () =>
        import('../components/inspect-file/viewers/tf-log-viewer.vue'),
    [PreviewType.CAMERA_INFO]: () =>
        import('../components/inspect-file/viewers/camera-info-viewer.vue'),
    [PreviewType.TWIST]: () =>
        import('../components/inspect-file/viewers/twist-stamped-viewer.vue'),
    [PreviewType.TEMPERATURE]: () =>
        import('../components/inspect-file/viewers/temperature-viewer.vue'),
    [PreviewType.ROS_LOG]: () =>
        import('../components/inspect-file/viewers/ros-log-viewer.vue'),
    [PreviewType.TIME_REFERENCE]: () =>
        import('../components/inspect-file/viewers/time-reference-viewer.vue'),
    [PreviewType.POINT_CLOUD]: () =>
        import('../components/inspect-file/viewers/point-cloud-viewer.vue'),
    [PreviewType.STRING]: () =>
        import('../components/inspect-file/viewers/string-viewer.vue'),
    [PreviewType.IMU]: () =>
        import('../components/inspect-file/viewers/imu-viewer.vue'),
    [PreviewType.GRID_MAP]: () =>
        import('../components/inspect-file/viewers/grid-map-viewer.vue'),
    [PreviewType.STATISTICS]: () =>
        import('../components/inspect-file/viewers/statistics-viewer.vue'),
    [PreviewType.ODOMETRY]: () =>
        import('../components/inspect-file/viewers/odometry-viewer.vue'),
    [PreviewType.POSE_STAMPED]: () =>
        import('../components/inspect-file/viewers/pose-stamped-viewer.vue'),
    [PreviewType.PATH]: () =>
        import('../components/inspect-file/viewers/path-viewer.vue'),
    [PreviewType.TRANSFORM_STAMPED]: () =>
        import('../components/inspect-file/viewers/transform-stamped-viewer.vue'),
    [PreviewType.NAV_SAT_FIX]: () =>
        import('../components/inspect-file/viewers/nav-sat-fix-viewer.vue'),
    [PreviewType.POINT_STAMPED]: () =>
        import('../components/inspect-file/viewers/point-stamped-viewer.vue'),
    [PreviewType.ANYMAL_STATE]: () =>
        import('../components/inspect-file/viewers/anymal-state-viewer.vue'),
    [PreviewType.DIAGNOSTICS]: () =>
        import('../components/inspect-file/viewers/diagnostics-viewer.vue'),
};

const viewers = Object.fromEntries(
    Object.entries(viewerLoaders).map(([type, loader]) => [
        type,
        defineAsyncComponent(loader),
    ]),
) as Record<PreviewType, Component>;

export const detectPreviewType = (
    messageType: string,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    sampleData?: any,

    // eslint-disable-next-line complexity
): PreviewType => {
    const typeLower = messageType.toLowerCase().replace('/msg/', '/');

    // Explicit Matches
    if (typeLower.includes('std_msgs/string')) return PreviewType.STRING; // Explicit
    if (
        typeLower.includes('sensor_msgs/image') ||
        typeLower.includes('sensor_msgs/compressedimage')
    )
        return PreviewType.IMAGE;
    if (typeLower.includes('sensor_msgs/pointcloud2'))
        return PreviewType.POINT_CLOUD;
    if (typeLower.includes('geometry_msgs/twist')) return PreviewType.TWIST;
    if (typeLower.includes('sensor_msgs/camerainfo'))
        return PreviewType.CAMERA_INFO;
    if (typeLower.includes('sensor_msgs/temperature'))
        return PreviewType.TEMPERATURE;
    // rosgraph_msgs/Log is ROS 1, rcl_interfaces/Log is its ROS 2 counterpart
    if (
        typeLower.includes('rosgraph_msgs/log') ||
        typeLower.includes('rcl_interfaces/log')
    )
        return PreviewType.ROS_LOG;
    if (typeLower.includes('sensor_msgs/timereference'))
        return PreviewType.TIME_REFERENCE;
    if (typeLower === 'tf2_msgs/tfmessage' || typeLower === 'tf/tfmessage')
        return PreviewType.TF;
    if (typeLower.includes('sensor_msgs/imu')) return PreviewType.IMU;
    if (typeLower.includes('grid_map_msgs/gridmap'))
        return PreviewType.GRID_MAP;
    if (typeLower.includes('elevation_map_msgs/statistics'))
        return PreviewType.STATISTICS;
    if (typeLower.includes('nav_msgs/odometry')) return PreviewType.ODOMETRY;
    // PoseWithCovarianceStamped nests the pose one level deeper
    // (`pose.pose.position`); the viewer reads both shapes.
    if (
        typeLower.includes('geometry_msgs/posestamped') ||
        typeLower.includes('geometry_msgs/posewithcovariancestamped')
    )
        return PreviewType.POSE_STAMPED;
    // PoseArray holds bare poses where Path holds stamped ones; the path
    // viewer reads both.
    if (
        typeLower.includes('nav_msgs/path') ||
        typeLower.includes('geometry_msgs/posearray')
    )
        return PreviewType.PATH;
    if (typeLower.includes('geometry_msgs/transformstamped'))
        return PreviewType.TRANSFORM_STAMPED;
    if (typeLower.includes('sensor_msgs/navsatfix'))
        return PreviewType.NAV_SAT_FIX;
    if (typeLower.includes('geometry_msgs/pointstamped'))
        return PreviewType.POINT_STAMPED;
    if (typeLower.includes('anymal_msgs/anymalstate'))
        return PreviewType.ANYMAL_STATE;
    if (typeLower.includes('diagnostic_msgs/diagnosticarray'))
        return PreviewType.DIAGNOSTICS;

    // Heuristics
    if (sampleData) {
        // String Heuristic (simple object with just data: string)
        if (
            // eslint-disable-next-line @typescript-eslint/no-unsafe-argument
            Object.keys(sampleData).length === 1 &&
            // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access
            typeof sampleData.data === 'string'
        )
            return PreviewType.STRING;

        if ('fields' in sampleData && 'point_step' in sampleData)
            return PreviewType.POINT_CLOUD;
        if ('time_ref' in sampleData && 'source' in sampleData)
            return PreviewType.TIME_REFERENCE;
        // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access
        if (sampleData.level && sampleData.file) return PreviewType.ROS_LOG;
        if (
            // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access
            (sampleData.linear && sampleData.angular) ||
            // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access
            sampleData.twist?.linear
        )
            return PreviewType.TWIST;
        if ('temperature' in sampleData && 'variance' in sampleData)
            return PreviewType.TEMPERATURE;
        if (
            'orientation' in sampleData &&
            'angular_velocity' in sampleData &&
            'linear_acceleration' in sampleData
        )
            return PreviewType.IMU;

        const hasDim = 'width' in sampleData && 'height' in sampleData;
        if ('encoding' in sampleData && hasDim) return PreviewType.IMAGE;

        if (
            'info' in sampleData &&
            'layers' in sampleData &&
            'data' in sampleData
        )
            return PreviewType.GRID_MAP;

        if ('pointcloud_process_fps' in sampleData)
            return PreviewType.STATISTICS;

        if (
            'latitude' in sampleData &&
            'longitude' in sampleData &&
            'altitude' in sampleData &&
            'position_covariance' in sampleData
        )
            return PreviewType.NAV_SAT_FIX;

        if (
            'point' in sampleData &&
            'header' in sampleData &&
            // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access
            'x' in sampleData.point &&
            // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access
            'y' in sampleData.point &&
            // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access
            'z' in sampleData.point
        )
            return PreviewType.POINT_STAMPED;

        if (
            'state' in sampleData &&
            'pose' in sampleData &&
            'twist' in sampleData &&
            'joints' in sampleData &&
            'contacts' in sampleData
        )
            return PreviewType.ANYMAL_STATE;
    }

    return PreviewType.JSON;
};

export const getViewerComponent = (type: PreviewType): Component =>
    // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
    viewers[type] ?? viewers[PreviewType.JSON];

/**
 * Loads the viewers for these message types, and the raw JSON viewer that
 * every preview falls back to, before a topic is opened.
 *
 * A deployment replaces the viewer chunks. A tab that loaded the file page
 * before it would only find out when a topic is opened, and the reload that
 * follows (see `boot/router.ts`) closes the preview again. Loading them when
 * the file page opens moves that reload to before anything is expanded.
 */
/**
 * Viewers `detectPreviewType` can pick from a message's fields when its type
 * name is unknown, e.g. a custom message with `temperature` and `variance`.
 */
const VIEWERS_FROM_SAMPLE: readonly PreviewType[] = [
    PreviewType.STRING,
    PreviewType.POINT_CLOUD,
    PreviewType.TIME_REFERENCE,
    PreviewType.ROS_LOG,
    PreviewType.TWIST,
    PreviewType.TEMPERATURE,
    PreviewType.IMU,
    PreviewType.IMAGE,
    PreviewType.GRID_MAP,
    PreviewType.STATISTICS,
    PreviewType.NAV_SAT_FIX,
    PreviewType.POINT_STAMPED,
    PreviewType.ANYMAL_STATE,
];

export const preloadViewers = (messageTypes: readonly string[]): void => {
    const types = new Set<PreviewType>([PreviewType.JSON]);
    for (const messageType of messageTypes) {
        const type = detectPreviewType(messageType);
        types.add(type);
        // An unknown type gets its viewer once the first messages are read
        if (type === PreviewType.JSON) {
            for (const each of VIEWERS_FROM_SAMPLE) types.add(each);
        }
    }
    for (const type of types) {
        // A failed load also raises `vite:preloadError`, which reloads the
        // page if a deployment replaced the chunk.
        viewerLoaders[type]().catch((error: unknown) => {
            console.warn(`Could not preload the ${type} viewer`, error);
        });
    }
};
