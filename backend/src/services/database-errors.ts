import { QueryFailedError } from 'typeorm';

/** Whether a query failed because the row already exists. */
export const isUniqueViolation = (error: unknown): boolean =>
    error instanceof QueryFailedError &&
    (error.driverError as { code?: string }).code === '23505';
