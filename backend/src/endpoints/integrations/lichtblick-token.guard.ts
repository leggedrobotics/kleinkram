import {
    LichtblickCaller,
    LichtblickService,
} from '@/services/lichtblick.service';
import {
    CanActivate,
    createParamDecorator,
    ExecutionContext,
    Injectable,
} from '@nestjs/common';
import { Request } from 'express';

type RequestWithCaller = Request & { lichtblickCaller?: LichtblickCaller };

/**
 * Admits requests that carry a Lichtblick token (`Authorization: Bearer`).
 * Lichtblick sends no cookies, so the session guards do not apply here.
 */
@Injectable()
export class LichtblickTokenGuard implements CanActivate {
    constructor(private readonly lichtblickService: LichtblickService) {}

    async canActivate(context: ExecutionContext): Promise<boolean> {
        const request = context.switchToHttp().getRequest<RequestWithCaller>();
        request.lichtblickCaller = await this.lichtblickService.authenticate(
            request.headers.authorization,
        );
        return true;
    }
}

/** The caller the `LichtblickTokenGuard` authenticated. */
export const AddLichtblickCaller = createParamDecorator(
    (_, context: ExecutionContext): LichtblickCaller => {
        const request = context.switchToHttp().getRequest<RequestWithCaller>();
        if (!request.lichtblickCaller) {
            throw new Error('LichtblickTokenGuard did not run');
        }
        return request.lichtblickCaller;
    },
);
