import { ActionGuardService } from '@/endpoints/auth/action-guard.service';
import { isAdmin } from '@/endpoints/auth/key-scope';
import { MissionGuardService } from '@/endpoints/auth/mission-guard.service';
import { TemplateAccessService, UserEntity } from '@kleinkram/backend-common';
import { ActionTemplateEntity } from '@kleinkram/backend-common/entities/action/action-template.entity';
import { ActionTriggerEntity } from '@kleinkram/backend-common/entities/action/action-trigger.entity';
import { ActionEntity } from '@kleinkram/backend-common/entities/action/action.entity';
import {
    AccessGroupRights,
    isTerminalActionState,
    KeyTypes,
    rightsRequiredToRunAction,
    SCRIPT_RUNNER_TEMPLATE_NAME,
    UserRole,
} from '@kleinkram/shared';
import { normalizeUuid } from '@kleinkram/validation';
import {
    BadRequestException,
    ExecutionContext,
    ForbiddenException,
    Injectable,
    NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { FindOptionsRelations, Repository } from 'typeorm';
import { BaseGuard } from './base.guards';
import { readUuidArray } from './body-fields';

interface ActionBody {
    missionUUID?: string;
    templateUUID?: string;
    actionUUID?: string;
    missionUUIDs?: string[];
}

/**
 * Guards changing a trigger: only its creator, while they hold Write on the
 * mission, the right it took to create it, and on the mission they move it
 * to. A trigger runs its actions as its creator, so nobody else may change
 * what it runs.
 */
@Injectable()
export class CanModifyTriggerGuard extends BaseGuard {
    /** The rights on the mission that let others than the creator pass. */
    protected readonly othersNeed: AccessGroupRights | undefined = undefined;
    /** Whether the request may name a mission to move the trigger to. */
    protected readonly readsTarget: boolean = true;

    constructor(
        @InjectRepository(ActionTriggerEntity)
        private actionTriggerRepository: Repository<ActionTriggerEntity>,
        private missionGuardService: MissionGuardService,
    ) {
        super();
    }

    async canActivate(context: ExecutionContext): Promise<boolean> {
        const { user, apiKey, request } = await this.getUser(context);

        const params = request.params as { uuid?: string } | undefined;
        const triggerUUID = params?.uuid;

        if (!triggerUUID) {
            return false;
        }

        const trigger = await this.actionTriggerRepository.findOne({
            where: { uuid: triggerUUID },
        });

        // project triggers follow the project's `autoRecoverMcap` setting
        if (!trigger?.missionUuid) {
            return false;
        }

        const required =
            trigger.creatorUuid === user.uuid
                ? AccessGroupRights.WRITE
                : this.othersNeed;
        if (required === undefined) return false;

        // Moving a trigger creates it in the target mission, which takes
        // Write there, as creating it does.
        const checks: [string, AccessGroupRights][] = [
            [trigger.missionUuid, required],
        ];
        const body = this.readsTarget
            ? (request.body as { missionUuid?: unknown } | undefined)
            : undefined;
        if (body?.missionUuid !== undefined) {
            if (typeof body.missionUuid !== 'string') return false;
            const target = normalizeUuid(body.missionUuid);
            if (target !== trigger.missionUuid) {
                checks.push([target, AccessGroupRights.WRITE]);
            }
        }

        for (const [missionUuid, rights] of checks) {
            // A key acts only within its own mission and with its own
            // rights, whatever its owner may do elsewhere.
            const allowed = apiKey
                ? this.missionGuardService.canKeyAccessMission(
                      apiKey,
                      missionUuid,
                      rights,
                  )
                : await this.missionGuardService.canAccessMission(
                      user,
                      missionUuid,
                      rights,
                  );
            if (!allowed) return false;
        }
        return true;
    }
}

/**
 * Guards creating and changing a trigger: the caller needs the rights to run
 * the trigger's template on its mission, as when starting the action by hand
 * ({@link CreateActionGuard}). The trigger later runs the template as its
 * creator, so a key's or a user's lower right must not reach further through it.
 */
@Injectable()
export class CanRunTriggerTemplateGuard extends BaseGuard {
    constructor(
        @InjectRepository(ActionTriggerEntity)
        private actionTriggerRepository: Repository<ActionTriggerEntity>,
        @InjectRepository(ActionTemplateEntity)
        private actionTemplateRepository: Repository<ActionTemplateEntity>,
        private missionGuardService: MissionGuardService,
    ) {
        super();
    }

    async canActivate(context: ExecutionContext): Promise<boolean> {
        const { user, apiKey, request } = await this.getUser(context);
        const body = request.body as
            { missionUuid?: unknown; templateUuid?: unknown } | undefined;
        const triggerUuid = (request.params as { uuid?: string } | undefined)
            ?.uuid;
        const trigger = triggerUuid
            ? await this.actionTriggerRepository.findOneBy({
                  uuid: triggerUuid,
              })
            : null;

        const missionUuid = body?.missionUuid ?? trigger?.missionUuid;
        const templateUuid = body?.templateUuid ?? trigger?.templateUuid;
        if (typeof missionUuid !== 'string' || typeof templateUuid !== 'string')
            return false;

        // an unknown template is answered with 404 by the service
        const template = await this.actionTemplateRepository.findOneBy({
            uuid: normalizeUuid(templateUuid),
        });
        if (!template) return true;

        const required = rightsRequiredToRunAction(template.accessRights);
        return apiKey
            ? this.missionGuardService.canKeyAccessMission(
                  apiKey,
                  normalizeUuid(missionUuid),
                  required,
              )
            : this.missionGuardService.canAccessMission(
                  user,
                  normalizeUuid(missionUuid),
                  required,
              );
    }
}

/**
 * Guards deleting a trigger: its creator as for changing it, and anyone with
 * Delete on the mission, so the triggers of users who left can be removed.
 */
@Injectable()
export class CanDeleteTriggerGuard extends CanModifyTriggerGuard {
    protected override readonly othersNeed = AccessGroupRights.DELETE;
    protected override readonly readsTarget = false;
}

/**
 * Allows a running action container to report on itself.
 *
 * The only credential accepted is the disposable action key the runner minted
 * for this exact action, so an action can never write diagnostics onto another
 * action, and no human token works here at all. The key is revoked when the
 * container exits, which closes the route for that action automatically.
 */
@Injectable()
export class ReportActionDiagnosticGuard extends BaseGuard {
    constructor(
        @InjectRepository(ActionEntity)
        private actionRepository: Repository<ActionEntity>,
    ) {
        super();
    }

    async canActivate(context: ExecutionContext): Promise<boolean> {
        const { apiKey, request } = await this.getUser(context);

        // KeyTypes currently has a single member, so this reads as redundant to
        // the type checker. It is not: it is what keeps this route closed to
        // any future key type that is not an action key.
        if (apiKey?.key_type !== KeyTypes.ACTION) {
            return false;
        }

        const params = request.params as { uuid?: string } | undefined;
        const actionUUID = params?.uuid;

        if (!actionUUID) {
            return false;
        }

        const action = await this.actionRepository.findOne({
            where: { uuid: actionUUID },
            relations: { key: true },
            select: { uuid: true },
        });

        return action?.key?.uuid === apiKey.uuid;
    }
}

@Injectable()
export class CanReadTriggerGuard extends BaseGuard {
    constructor(
        @InjectRepository(ActionTriggerEntity)
        private actionTriggerRepository: Repository<ActionTriggerEntity>,
        private missionGuardService: MissionGuardService,
    ) {
        super();
    }

    async canActivate(context: ExecutionContext): Promise<boolean> {
        const { user, apiKey, request } = await this.getUser(context);

        const params = request.params as { uuid?: string } | undefined;
        const triggerUUID = params?.uuid;

        if (!triggerUUID) {
            return false;
        }

        const trigger = await this.actionTriggerRepository.findOne({
            where: { uuid: triggerUUID },
            select: { uuid: true, missionUuid: true },
        });

        // Project triggers (the MCAP recovery) are managed by Kleinkram
        // through the project settings, not through the trigger API.
        if (!trigger?.missionUuid) {
            throw new NotFoundException('Trigger not found');
        }

        // An API key is scoped to exactly one mission, so it is resolved before
        // anything else: neither the key owner's authorship of the trigger nor
        // their admin role may widen the key beyond that mission. `GET /triggers`
        // scopes keys the same way, and `AdminOnlyGuard` states the invariant
        // outright ('CLI Keys are never admins').
        if (apiKey) {
            if (
                !this.missionGuardService.canKeyAccessMission(
                    apiKey,
                    trigger.missionUuid,
                    AccessGroupRights.READ,
                )
            ) {
                throw new ForbiddenException('Forbidden resource');
            }
            return true;
        }

        if (isAdmin(user)) {
            return true;
        }

        const hasAccess = await this.missionGuardService.canAccessMission(
            user,
            trigger.missionUuid,
            AccessGroupRights.READ,
        );
        if (!hasAccess) {
            throw new ForbiddenException('Forbidden resource');
        }
        return true;
    }
}

@Injectable()
export class ReadActionGuard extends BaseGuard {
    constructor(private actionGuardService: ActionGuardService) {
        super();
    }

    async canActivate(context: ExecutionContext): Promise<boolean> {
        const { user, apiKey, request } = await this.getUser(context);

        // Every route using this guard addresses the action through the route
        // parameter (`/actions/:uuid/...`); query and body are never consulted.
        const params = request.params as { uuid?: string } | undefined;
        const actionUUID = params?.uuid;

        if (!actionUUID) {
            return false; // Deny access if UUID not provided
        }

        if (apiKey) {
            return this.actionGuardService.canKeyAccessAction(
                apiKey,
                actionUUID,
                AccessGroupRights.READ,
            );
        }

        return this.actionGuardService.canAccessAction(user, actionUUID);
    }
}

/**
 * Whether the caller may use `template`. An API key acts for its user but is
 * never an admin, so it only reaches templates its user could use otherwise.
 */
const canUseTemplate = (
    templateAccessService: TemplateAccessService,
    user: UserEntity,
    apiKey: unknown,
    template: ActionTemplateEntity,
): Promise<boolean> =>
    templateAccessService.canUse(
        apiKey ? { uuid: user.uuid, role: UserRole.USER } : user,
        template,
    );

/**
 * Guards `POST /actions`.
 *
 * Running an action is a write operation on the mission, so the caller needs at
 * least Write there, or the template's own level if that is higher. See
 * {@link rightsRequiredToRunAction}. The caller must also be allowed to use
 * the template (its visibility). The queue consumer checks both again when the
 * action starts, so access lost in between still stops it.
 */
@Injectable()
export class CreateActionGuard extends BaseGuard {
    constructor(
        private missionGuardService: MissionGuardService,
        private templateAccessService: TemplateAccessService,
        @InjectRepository(ActionTemplateEntity)
        private actionTemplateRepository: Repository<ActionTemplateEntity>,
    ) {
        super();
    }

    async canActivate(context: ExecutionContext): Promise<boolean> {
        const { user, apiKey, request } = await this.getUser(context);

        const body = request.body as ActionBody | undefined;
        const missionUUID = body?.missionUUID;
        const actionTemplateUUID = body?.templateUUID;

        if (!missionUUID || !actionTemplateUUID) {
            return false; // Deny access if required parameters not provided
        }

        const actionTemplate =
            await this.actionTemplateRepository.findOneOrFail({
                where: { uuid: actionTemplateUUID },
            });

        if (
            !(await canUseTemplate(
                this.templateAccessService,
                user,
                apiKey,
                actionTemplate,
            ))
        ) {
            return false;
        }

        if (apiKey) {
            return this.missionGuardService.canKeyAccessMission(
                apiKey,
                missionUUID,
                rightsRequiredToRunAction(actionTemplate.accessRights),
            );
        }
        return this.missionGuardService.canAccessMission(
            user,
            missionUUID,
            rightsRequiredToRunAction(actionTemplate.accessRights),
        );
    }
}

/**
 * Guards `POST /actions/script`.
 *
 * Same check as {@link CreateActionGuard}, except that the caller does not name
 * a template: a script action always runs on the shared `script-runner`
 * template, so the rights required are that template's.
 */
@Injectable()
export class CreateScriptActionGuard extends BaseGuard {
    constructor(
        private missionGuardService: MissionGuardService,
        @InjectRepository(ActionTemplateEntity)
        private actionTemplateRepository: Repository<ActionTemplateEntity>,
    ) {
        super();
    }

    async canActivate(context: ExecutionContext): Promise<boolean> {
        const { user, apiKey, request } = await this.getUser(context);

        const body = request.body as ActionBody | undefined;
        const missionUUID = body?.missionUUID;

        if (!missionUUID) {
            return false; // Deny access if required parameters not provided
        }

        const actionTemplate = await this.actionTemplateRepository.findOne({
            // Only the platform-owned template qualifies. Matching the name alone
            // would hand every submitted script to whatever image a same-named,
            // user-made template happens to point at.
            where: {
                name: SCRIPT_RUNNER_TEMPLATE_NAME,
                isSystem: true,
                isArchived: false,
            },
            order: { version: 'DESC' },
        });

        if (!actionTemplate) {
            // The deployment has no script runner installed. The service turns
            // this into a readable error; here it is simply nothing to grant
            // access to.
            return false;
        }

        if (apiKey) {
            return this.missionGuardService.canKeyAccessMission(
                apiKey,
                missionUUID,
                rightsRequiredToRunAction(actionTemplate.accessRights),
            );
        }
        return this.missionGuardService.canAccessMission(
            user,
            missionUUID,
            rightsRequiredToRunAction(actionTemplate.accessRights),
        );
    }
}

const DEFAULT_ACTION_RELATIONS: FindOptionsRelations<ActionEntity> = {
    mission: true,
    creator: true,
};

export abstract class BaseActionModificationGuard extends BaseGuard {
    constructor(
        protected missionGuardService: MissionGuardService,
        protected actionRepository: Repository<ActionEntity>,
    ) {
        super();
    }

    protected async validateAndGetAction(
        context: ExecutionContext,
        relations: FindOptionsRelations<ActionEntity> = DEFAULT_ACTION_RELATIONS,
    ) {
        const { user, apiKey, request } = await this.getUser(context);

        // `DELETE /actions/:uuid` and `POST /actions/:uuid/cancel` address the
        // action through the route parameter. The body is only honored when the
        // route has no parameter, so a body value can never override the path.
        const body = request.body as ActionBody | undefined;
        const params = request.params as { uuid?: string } | undefined;
        const actionUUID = params?.uuid ?? body?.actionUUID;

        if (!actionUUID) {
            return null;
        }

        const action = await this.actionRepository.findOneOrFail({
            where: { uuid: actionUUID },
            relations,
        });

        if (action.mission === undefined)
            throw new BadRequestException('Action does not have a mission');
        if (action.creator === undefined)
            throw new BadRequestException('Action does not have a creator');

        if (apiKey) {
            throw new BadRequestException(
                `apiKey in ${this.constructor.name} is not supported`,
            );
        }

        return {
            user,
            action: action as ActionEntity & {
                mission: NonNullable<ActionEntity['mission']>;
                creator: NonNullable<ActionEntity['creator']>;
                template?: NonNullable<ActionEntity['template']>;
            },
        };
    }
}

@Injectable()
export class DeleteActionGuard extends BaseActionModificationGuard {
    constructor(
        missionGuardService: MissionGuardService,
        @InjectRepository(ActionEntity)
        actionRepository: Repository<ActionEntity>,
    ) {
        super(missionGuardService, actionRepository);
    }

    async canActivate(context: ExecutionContext): Promise<boolean> {
        const validationResult = await this.validateAndGetAction(context, {
            mission: true,
            creator: true,
            template: true,
        });
        if (!validationResult) {
            return false;
        }

        const { user, action } = validationResult;

        if (!isTerminalActionState(action.state)) {
            throw new BadRequestException(
                "can't delete action unless its DONE, FAILED, UNPROCESSABLE or CANCELED",
            );
        }
        if (action.template === undefined)
            throw new BadRequestException('Action does not have a template');

        // its creator, while they still have the rights it took to launch it
        return this.missionGuardService.canAccessMission(
            user,
            action.mission.uuid,
            action.creator.uuid === user.uuid
                ? rightsRequiredToRunAction(action.template.accessRights)
                : AccessGroupRights.DELETE,
        );
    }
}

@Injectable()
export class CancelActionGuard extends BaseActionModificationGuard {
    constructor(
        missionGuardService: MissionGuardService,
        @InjectRepository(ActionEntity)
        actionRepository: Repository<ActionEntity>,
    ) {
        super(missionGuardService, actionRepository);
    }

    async canActivate(context: ExecutionContext): Promise<boolean> {
        const validationResult = await this.validateAndGetAction(context, {
            mission: true,
            creator: true,
            template: true,
        });
        if (!validationResult) {
            return false;
        }

        const { user, action } = validationResult;

        if (action.template === undefined)
            throw new BadRequestException('Action does not have a template');

        if (isAdmin(user)) {
            return true;
        }

        // Whoever could launch the action may stop it, its creator included.
        const missionUUID = action.mission.uuid;
        return this.missionGuardService.canAccessMission(
            user,
            missionUUID,
            rightsRequiredToRunAction(action.template.accessRights),
        );
    }
}

/**
 * Guards `POST /actions/batch`: the {@link CreateActionGuard} check, applied to
 * every mission in the batch.
 */
@Injectable()
export class CreateActionsGuard extends BaseGuard {
    constructor(
        private missionGuardService: MissionGuardService,
        private templateAccessService: TemplateAccessService,
        @InjectRepository(ActionTemplateEntity)
        private actionTemplateRepository: Repository<ActionTemplateEntity>,
    ) {
        super();
    }

    async canActivate(context: ExecutionContext): Promise<boolean> {
        const { user, apiKey, request } = await this.getUser(context);

        const body = request.body as ActionBody | undefined;
        const missionUUIDs = readUuidArray(body, 'missionUUIDs');
        const actionTemplateUUID = body?.templateUUID;

        if (!missionUUIDs || missionUUIDs.length === 0 || !actionTemplateUUID) {
            return false; // Deny access if required parameters not provided
        }

        const actionTemplate =
            await this.actionTemplateRepository.findOneOrFail({
                where: { uuid: actionTemplateUUID },
            });

        if (
            !(await canUseTemplate(
                this.templateAccessService,
                user,
                apiKey,
                actionTemplate,
            ))
        ) {
            return false;
        }

        if (apiKey) {
            // canKeyAccessMission is synchronous, use .every() directly
            return missionUUIDs.every((missionUUID: string) =>
                this.missionGuardService.canKeyAccessMission(
                    apiKey,
                    missionUUID,
                    rightsRequiredToRunAction(actionTemplate.accessRights),
                ),
            );
        }

        const userCanAccessResults = missionUUIDs.map((missionUUID: string) =>
            this.missionGuardService.canAccessMission(
                user,
                missionUUID,
                rightsRequiredToRunAction(actionTemplate.accessRights),
            ),
        );
        const allCanAccess = await Promise.all(userCanAccessResults);
        return allCanAccess.every(Boolean);
    }
}
