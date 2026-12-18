import { RouteRecordRaw } from 'vue-router';
import { ActionDrawerMode } from './enums';
import { routeWithLayout } from './routes-utilities';

/**
 *
 * Defines all the routes in the application.
 *
 * The name must be unique among all routes,
 * as we use it to identify the route in the application.
 *
 */
const ROUTES = {
    DASHBOARD: routeWithLayout({
        name: 'DashboardPage',
        path: '/dashboard',
        component: () => import('pages/dashboard-page.vue'),
        layout: () => import('layouts/main-layout/main-layout.vue'),
    }),

    LOGIN: routeWithLayout({
        name: 'LoginPage',
        path: '/login',
        component: () => import('pages/login-page.vue'),
        layout: () => import('layouts/no-top-nav-layout.vue'),
    }),

    DATATABLE: routeWithLayout({
        name: 'DataTablePage',
        path: '/datatable',
        breadcrumbs: [{ displayName: 'All data', to: undefined }],
        component: () => import('pages/data-table-page.vue'),
        layout: () => import('layouts/main-layout/main-layout.vue'),
    }),

    UPLOAD: routeWithLayout({
        name: 'UploadPage',
        path: '/upload',
        breadcrumbs: [{ displayName: 'All uploads', to: undefined }],
        component: () => import('pages/upload-page.vue'),
        layout: () => import('layouts/main-layout/main-layout.vue'),
    }),

    ACTION_TEMPLATE_EDIT: {
        name: 'ActionTemplateEditLayout',
        routeName: 'ActionTemplateEdit',
    },
    ACTION_TEMPLATE_HISTORY: {
        name: 'ActionTemplateHistoryLayout',
        routeName: 'ActionTemplateHistory',
    },
    ACTION_TEMPLATE_LAUNCH: {
        name: 'ActionTemplateLaunchLayout',
        routeName: 'ActionTemplateLaunch',
    },

    ACTION: {
        name: 'ActionPageTabsLayout',
        path: '/actions',
        routeName: 'ActionPageTabsChild',
        breadcrumbs: [
            { displayName: 'Actions', to: '/actions' },
            { displayName: ':tab_name', to: undefined },
        ],
        component: () => import('layouts/main-layout/main-layout.vue'),
        children: [
            {
                name: 'ActionPageTabsChild',
                path: ':tab?',
                component: () => import('pages/action-page.vue'),
            },
            {
                name: 'ActionTemplateEdit',
                path: 'template/:templateId/edit',
                component: () => import('pages/action-page.vue'),
                meta: { drawerAction: ActionDrawerMode.ACTION_EDIT },
            },
            {
                name: 'ActionTemplateHistory',
                path: 'template/:templateId/history',
                component: () => import('pages/action-page.vue'),
                meta: { drawerAction: ActionDrawerMode.ACTION_HISTORY },
            },
            {
                name: 'ActionTemplateLaunch',
                path: 'template/:templateId/launch',
                component: () => import('pages/action-page.vue'),
                meta: { drawerAction: ActionDrawerMode.ACTION_LAUNCH },
            },
        ],
    },

    ANALYSIS_DETAILS: routeWithLayout({
        name: 'AnalysisDetailsPage',
        path: '/action/:id',
        breadcrumbs: [
            { displayName: 'Actions', to: '/actions' },
            { displayName: 'Executions', to: '/actions/runs' },
            { displayName: 'Action details', to: undefined },
        ],
        component: () => import('pages/action-details-page.vue'),
        layout: () => import('layouts/main-layout/main-layout.vue'),
    }),

    LANDING: routeWithLayout({
        name: 'LandingPage',
        path: '/landing',
        component: () => import('pages/landing-page.vue'),
        layout: () => import('layouts/main-layout/main-layout.vue'),
    }),

    PROJECTS: routeWithLayout({
        name: 'ProjectsPage',
        path: '/projects',
        breadcrumbs: [{ displayName: 'All projects', to: '/projects' }],
        component: () => import('pages/projects-explorer-page.vue'),
        layout: () => import('layouts/main-layout/main-layout.vue'),
    }),

    MISSIONS: routeWithLayout({
        name: 'MissionsPage',
        breadcrumbs: [
            { displayName: 'All projects', to: '/projects' },
            { displayName: ':project_name', to: undefined },
        ],
        // not `tab`: the router hands optional parameters of the same name on
        // to the mission page, whose tabs are different ones
        path: '/project/:projectUuid/:projectTab(info|missions|audit-log)?',
        component: () => import('pages/missions-explorer-page.vue'),
        layout: () => import('layouts/main-layout/main-layout.vue'),
    }),

    FILES: routeWithLayout({
        name: 'FilesPage',
        breadcrumbs: [
            { displayName: 'All projects', to: '/projects' },
            {
                displayName: ':project_name',
                to: '/project/:projectUuid/missions',
            },
            { displayName: ':mission_name', to: undefined },
        ],
        path: '/project/:projectUuid/mission/:missionUuid/:tab(info|files|actions|preview|audit-log)?',
        component: () => import('pages/files-explorer-page.vue'),
        layout: () => import('layouts/main-layout/main-layout.vue'),
    }),

    FILE: routeWithLayout({
        name: 'FilePage',
        breadcrumbs: [
            { displayName: 'All projects', to: '/projects' },
            {
                displayName: ':project_name',
                to: '/project/:projectUuid/missions',
            },
            {
                displayName: ':mission_name',
                to: '/project/:projectUuid/mission/:missionUuid/files',
            },
            { displayName: ':file_name', to: undefined },
        ],
        path: '/project/:projectUuid/mission/:missionUuid/file/:file_uuid',
        component: () => import('pages/file-info-page.vue'),
        layout: () => import('layouts/main-layout/main-layout.vue'),
    }),

    CLI_ACTIVATE: routeWithLayout({
        name: 'CliActivatePage',
        path: '/cli/activate',
        component: () => import('pages/cli-activate-page.vue'),
        layout: () => import('layouts/no-top-nav-layout.vue'),
    }),

    ERROR_404: routeWithLayout({
        name: 'Error404Page',
        path: '/:catchAll(.*)',
        component: () => import('pages/error-404-page.vue'),
        layout: () => import('layouts/no-top-nav-layout.vue'),
    }),

    ERROR_403: routeWithLayout({
        name: 'Error403Page',
        path: '/error-403',
        component: () => import('pages/error-403-page.vue'),
        layout: () => import('layouts/main-layout/main-layout.vue'),
    }),

    USER_PROFILE: routeWithLayout({
        name: 'UserProfilePage',
        path: '/user-profile',
        breadcrumbs: [{ displayName: 'Profile', to: undefined }],
        component: () => import('pages/user-profile-page.vue'),
        layout: () => import('layouts/main-layout/main-layout.vue'),
    }),

    ACCESS_GROUPS: routeWithLayout({
        breadcrumbs: [
            { displayName: 'Access control', to: '/access-groups' },
            { displayName: ':access_groups_tab', to: undefined },
        ],
        name: 'AccessGroupsPage',
        path: '/access-groups',
        component: () => import('pages/access-groups-page.vue'),
        layout: () => import('layouts/main-layout/main-layout.vue'),
    }),

    ACCESS_GROUP: routeWithLayout({
        breadcrumbs: [
            { displayName: 'Access control', to: '/access-groups' },
            {
                displayName: ':group_type',
                to: '/access-groups?tab=:group_type_tab',
            },
            { displayName: ':access_group_name', to: undefined },
        ],
        name: 'AccessGroupDetailPage',
        path: '/access-group/:uuid',
        component: () => import('pages/access-group-details-page.vue'),
        layout: () => import('layouts/main-layout/main-layout.vue'),
    }),

    SYSTEM: routeWithLayout({
        breadcrumbs: [{ displayName: 'System', to: undefined }],
        name: 'SystemPage',
        path: '/system',
        component: () => import('pages/system-page.vue'),
        layout: () => import('layouts/main-layout/main-layout.vue'),
    }),

    HOME: routeWithLayout({
        name: 'HomePage',
        path: '/',
        component: () => import('pages/index-page.vue'),
        layout: () => import('layouts/main-layout/main-layout.vue'),
    }),
};

// Routes that can be accessed without being logged in
export const PUBLIC_ROUTES: RouteRecordRaw[] = [
    ROUTES.LOGIN,
    ROUTES.HOME,
    ROUTES.ERROR_404,
    ROUTES.ERROR_403,
];

// check if all routes have unique names
const routeNames = Object.values(ROUTES).map((route) => route.name);
if (new Set(routeNames).size !== routeNames.length) {
    throw new Error('Route names must be unique');
}

export default ROUTES;
