import type { ActionDiagnosticsDto } from '@kleinkram/api-dto/types/actions/action-diagnostic.dto';
import type { ActionLogsDto } from '@kleinkram/api-dto/types/actions/action-logs.dto';
import type { ActionStateHistoryDto } from '@kleinkram/api-dto/types/actions/action-state-history.dto';
import type { TemplateOwnerOptionsDto } from '@kleinkram/api-dto/types/actions/action-template.dto';
import type { ActionTemplatesDto } from '@kleinkram/api-dto/types/actions/action-templates.dto';
import type { ActionDto } from '@kleinkram/api-dto/types/actions/action.dto';
import type { ActionsDto } from '@kleinkram/api-dto/types/actions/actions.dto';
import type { FileEventsDto } from '@kleinkram/api-dto/types/file/file-event.dto';
import type { ActionQuery } from '@kleinkram/api-dto/types/submit-action.dto';
import { ActionState } from '@kleinkram/shared';
import { useQuery, UseQueryReturnType } from '@tanstack/vue-query';
import { actionKeys } from 'src/api/keys/action-keys';
import { ActionService } from 'src/api/services/action.service';
import { computed, ComputedRef, MaybeRef, unref } from 'vue';

export function useActionDetails(
    uuid: MaybeRef<string>,
): UseQueryReturnType<ActionDto, Error> {
    return useQuery({
        queryKey: computed(() => actionKeys.detail(uuid)),
        queryFn: ({ queryKey }) => {
            const _uuid = queryKey[2];
            return ActionService.getOne(_uuid);
        },
        enabled: computed(() => !!unref(uuid)),
        // stops while the action cannot be loaded at all; Try again starts it
        refetchInterval: (query) =>
            query.state.status === 'error' && query.state.data === undefined
                ? false
                : 5000,
    });
}

export function useActionList(
    filters: MaybeRef<ActionQuery> | ComputedRef<ActionQuery>,
): UseQueryReturnType<ActionsDto, Error> {
    return useQuery({
        queryKey: computed(() => actionKeys.list(unref(filters))),

        queryFn: ({ queryKey }) => {
            const _filters = queryKey[2];
            return ActionService.getAll(_filters);
        },
    });
}

const MAX_TEMPLATES = 1000;

/** The owners the signed-in user may give a template. */
export function useTemplateOwnerOptions(
    enabled: MaybeRef<boolean> = true,
): UseQueryReturnType<TemplateOwnerOptionsDto, Error> {
    return useQuery({
        queryKey: actionKeys.templates.ownerOptions(),
        queryFn: () => ActionService.getTemplateOwnerOptions(),
        enabled: computed(() => unref(enabled)),
    });
}

export function useTemplateList(
    parameters: MaybeRef<{ search?: string; includeArchived?: boolean }>,
    enabled: MaybeRef<boolean> = true,
): UseQueryReturnType<ActionTemplatesDto, Error> {
    return useQuery({
        enabled,
        queryKey: computed(() => actionKeys.templates.list(unref(parameters))),
        queryFn: () => {
            const p = unref(parameters);
            // The template list pages on the client, so fetch all of them
            // (the backend's limit) instead of the first page only.
            return ActionService.listTemplates(
                p.search,
                p.includeArchived,
                0,
                MAX_TEMPLATES,
            );
        },
    });
}

export function useRunningActions(): UseQueryReturnType<ActionsDto, Error> {
    const filters = computed<ActionQuery>(() => ({
        skip: 0,
        take: 10,
        states: [ActionState.PROCESSING],
    }));

    const { data, refetch, isLoading, error, isFetched } =
        useActionList(filters);

    // We need to return the same structure as useQuery
    return {
        data,
        refetch,
        isLoading,
        error,
        isFetched,
    } as UseQueryReturnType<ActionsDto, Error>;
}

export function useActionLogs(
    uuid: MaybeRef<string>,
    skip: MaybeRef<number> = 0,
    take: MaybeRef<number> = 1000,
    search?: MaybeRef<string | undefined>,
    level?: MaybeRef<string | undefined>,
): UseQueryReturnType<ActionLogsDto, Error> {
    return useQuery({
        queryKey: computed(() => [
            ...actionKeys.detail(unref(uuid)),
            'logs',
            String(unref(skip)),
            String(unref(take)),
            unref(search) ?? 'all',
            unref(level) ?? 'all',
        ]),
        queryFn: () =>
            ActionService.getLogs(
                unref(uuid),
                unref(skip),
                unref(take),
                unref(search),
                unref(level),
            ),
        enabled: computed(() => !!unref(uuid)),
    });
}

/**
 * The diagnostics an action reported about itself.
 *
 * Polled while the action is still running, because a container reports as it
 * goes rather than only at the end.
 */
export function useActionDiagnostics(
    uuid: MaybeRef<string>,
    isRunning: MaybeRef<boolean> = false,
): UseQueryReturnType<ActionDiagnosticsDto, Error> {
    return useQuery({
        queryKey: computed(() => [
            ...actionKeys.detail(unref(uuid)),
            'diagnostics',
        ]),
        queryFn: () => ActionService.getDiagnostics(unref(uuid)),
        enabled: computed(() => !!unref(uuid)),
        refetchInterval: computed(() => (unref(isRunning) ? 5000 : false)),
    });
}

/**
 * Every state an action went through, and why.
 *
 * Keyed by the current state and cause code: an entry is added exactly when
 * one of them changes, so the timeline catches up whenever the polled action
 * does.
 */
export function useActionStateHistory(
    uuid: MaybeRef<string>,
    state: MaybeRef<ActionState>,
    causeCode: MaybeRef<string | null>,
): UseQueryReturnType<ActionStateHistoryDto, Error> {
    return useQuery({
        queryKey: computed(() => [
            ...actionKeys.detail(unref(uuid)),
            'state-history',
            unref(state),
            unref(causeCode),
        ]),
        queryFn: () => ActionService.getStateHistory(unref(uuid)),
        enabled: computed(() => !!unref(uuid)),
    });
}

export function useActionFileEvents(
    uuid: MaybeRef<string>,
): UseQueryReturnType<FileEventsDto, Error> {
    return useQuery({
        queryKey: computed(() => [
            ...actionKeys.detail(unref(uuid)),
            'file-events',
        ]),
        queryFn: () => ActionService.getActionFileEvents(unref(uuid)),
        enabled: computed(() => !!unref(uuid)),
    });
}
