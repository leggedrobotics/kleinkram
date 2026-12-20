import { createRequire } from 'module';
import { withMermaid } from 'vitepress-plugin-mermaid';

const require = createRequire(import.meta.url);

export default withMermaid({
    lang: 'en-US',
    cleanUrls: true,

    title: 'Kleinkram',
    description: 'A structured bag and mcap dataset storage.',
    titleTemplate: ':title - Kleinkram',

    mermaidPlugin: {
        class: 'mermaid',
    },
    vite: {
        envDir: '..',
        envPrefix: ['VITE_', 'BACKEND_URL'],
        esbuild: {
            target: 'es2022',
        },
        // force use of esm version of dayjs
        resolve: {
            alias: {
                // legacy alias to force esm version of dayjs for main entry only
                // using exact match to allow plugins (which are files in root) to resolve correctly
                '^dayjs$': require.resolve('dayjs/esm/index.js'),
            },
        },
        optimizeDeps: {
            include: ['mermaid'],
            esbuildOptions: {
                target: 'es2022',
            },
        },
        build: {
            target: 'es2022',
        },
    },
    head: [
        [
            'link',
            {
                rel: 'stylesheet',
                href: 'https://fonts.googleapis.com/icon?family=Material+Symbols+Outlined',
            },
        ],
    ],
    ignoreDeadLinks: false,
    themeConfig: {
        nav: [
            {
                text: 'For Users',
                link: '/usage/getting-started.md',
            },
            {
                text: 'For Developers',
                link: '/development/getting-started.md',
            },
        ],

        sidebar: {
            '/usage/': [
                {
                    text: 'Introduction for Users',
                    items: [
                        {
                            text: 'How to Use Kleinkram?',
                            link: '/usage/getting-started.md',
                        },
                        {
                            text: 'FAQ',
                            link: '/usage/faq.md',
                        },
                    ],
                    collapsed: false,
                },
                {
                    text: 'CLI & Python',
                    items: [
                        {
                            text: 'Setup & Installation',
                            link: '/usage/python/setup.md',
                        },
                        {
                            text: 'CLI Reference',
                            link: '/usage/python/cli.md',
                        },
                        {
                            text: 'Python SDK Reference',
                            link: '/usage/python/sdk.md',
                        },
                    ],
                    collapsed: false,
                },
                {
                    text: 'Data Organization',
                    items: [
                        {
                            text: 'File Formats',
                            link: '/usage/files/files',
                        },
                        {
                            text: 'Partial Download',
                            link: '/usage/files/partial-download',
                        },
                        {
                            text: 'Preview in Foxglove',
                            link: '/usage/files/foxglove-preview',
                        },
                        {
                            text: 'MCAP Chunking & Compression',
                            link: '/usage/files/compression',
                        },
                        {
                            text: 'Audit Log',
                            link: '/usage/files/audit-log',
                        },
                        {
                            text: 'Access Control',
                            link: '/usage/access-control/base-concepts',
                            items: [
                                {
                                    text: 'Project Level',
                                    link: '/usage/access-control/project',
                                },
                                {
                                    text: 'Mission Level',
                                    link: '/usage/access-control/mission',
                                },
                                {
                                    text: 'File Level',
                                    link: '/usage/access-control/file',
                                },
                                {
                                    text: 'Action Level',
                                    link: '/usage/access-control/action',
                                },
                                {
                                    text: 'Access Groups',
                                    link: '/usage/access-control/access-group',
                                },
                                {
                                    text: 'API Keys',
                                    link: '/usage/access-control/api-keys',
                                },
                                {
                                    text: 'Disabling Users',
                                    link: '/usage/access-control/disabling-users',
                                },
                                {
                                    text: 'Example',
                                    link: '/usage/access-control/example',
                                },
                            ],
                            collapsed: true,
                        },
                    ],
                    collapsed: false,
                },
                {
                    text: 'Actions & Automation',
                    items: [
                        {
                            text: 'Use Actions',
                            link: '/usage/actions/use-actions.md',
                        },
                        {
                            text: 'Run a Python Script',
                            link: '/usage/actions/run-script.md',
                        },
                        {
                            text: 'Action Triggers',
                            link: '/usage/actions/triggers.md',
                        },
                        {
                            text: 'Write Actions',
                            link: '/usage/actions/write-actions.md',
                        },
                        {
                            text: 'Example Actions',
                            link: '/usage/actions/examples.md',
                        },
                    ],
                    collapsed: false,
                },
            ],
            '/development/': [
                {
                    text: 'Introduction for Devs',
                    items: [
                        {
                            text: 'Try Kleinkram Locally',
                            link: '/development/try-locally.md',
                        },
                        {
                            text: 'How to Use Kleinkram?',
                            link: '/usage/getting-started.md',
                        },
                        {
                            text: 'Contributing',
                            link: '/development/contributing.md',
                        },
                        {
                            text: 'Start Development',
                            link: '/development/getting-started.md',
                        },
                        {
                            text: 'Self-Hosting',
                            link: '/development/self-hosting.md',
                        },
                    ],
                    collapsed: false,
                },
                {
                    text: 'System Architecture',
                    items: [
                        {
                            text: 'Overview',
                            link: '/development/application-structure',
                        },
                        {
                            text: 'Services',
                            items: [
                                {
                                    text: 'Frontend',
                                    link: '/development/application-structure/frontend',
                                },
                                {
                                    text: 'API Server',
                                    link: '/development/application-structure/api-server',
                                },
                                {
                                    text: 'Queue Processor',
                                    link: '/development/application-structure/queue-processor',
                                },
                            ],
                            collapsed: false,
                        },
                        {
                            text: 'Infrastructure',
                            link: '/development/application-structure/infrastructure',
                        },
                        {
                            text: 'Database Schema',
                            link: '/development/application-structure/database-schema',
                        },
                        {
                            text: 'Access Control',
                            items: [
                                {
                                    text: 'Base Concepts',
                                    link: '/development/access-control/base-concepts',
                                },
                                {
                                    text: 'Implementation',
                                    link: '/development/access-control/implementation',
                                },
                                {
                                    text: 'Filtering Listings',
                                    link: '/development/access-control/addAccessConstraints',
                                },
                            ],
                            collapsed: true,
                        },
                    ],
                    collapsed: false,
                },
                {
                    text: 'Guides & Reference',
                    items: [
                        {
                            text: 'API Development',
                            link: '/development/api/Introduction',
                        },
                        {
                            text: 'CLI & Python SDK',
                            link: '/development/python/getting-started.md',
                        },
                        {
                            text: 'Database Migrations',
                            link: '/development/migrations/migrations',
                        },
                        {
                            text: 'Testing',
                            link: '/development/testing/getting-started.md',
                        },
                        {
                            text: 'Cronjobs',
                            link: '/development/cron/CronJobs',
                        },
                        {
                            text: 'Environment Variables',
                            link: '/development/environment-variables.md',
                        },
                        {
                            text: 'GitHub Actions',
                            link: '/development/github-actions.md',
                        },
                    ],
                    collapsed: true,
                },
                {
                    text: 'Design Proposals',
                    items: [
                        {
                            text: 'User Offboarding',
                            link: '/development/design/user-offboarding.md',
                        },
                    ],
                    collapsed: true,
                },
            ],
        },

        editLink: {
            pattern:
                'https://github.com/leggedrobotics/kleinkram/edit/dev/docs/:path',
            text: 'Edit this page on GitHub',
        },

        socialLinks: [
            {
                icon: 'github',
                link: 'https://github.com/leggedrobotics/kleinkram',
            },
        ],

        search: {
            provider: 'local',
        },

        footer: {
            message: 'Released under the MIT License.',
            copyright: 'Copyright © 2026 - Robotic Systems Lab',
        },
    },
});
