import dotenv from 'dotenv';
import * as process from 'node:process';
import { DataSourceOptions } from 'typeorm';
import { migrations } from '../index';

dotenv.config({ path: './migration/.env' });

const databasePort: string | undefined = process.env.dev_port;

export function getConfig(): DataSourceOptions {
    return {
        type: 'postgres',
        host: process.env.dev_dbhost,
        port: Number.parseInt(databasePort ?? '5432', 10),
        ssl: process.env.dev_ssl === 'true',
        username: process.env.dev_dbuser,
        password: process.env.dev_dbpassword,
        database: process.env.dev_dbname,
        synchronize: false,
        migrations,
        entities: [
            '../packages/backend-common/src/entities/**/*.entity{.ts,.js}',
            '../packages/backend-common/src/viewEntities/**/*.entity{.ts,.js}',
        ],
    } as DataSourceOptions;
}
