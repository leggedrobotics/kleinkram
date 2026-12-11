import type { ActionDiagnosticsDto } from '@kleinkram/api-dto/types/actions/action-diagnostic.dto';
import type { ActionLogsDto } from '@kleinkram/api-dto/types/actions/action-logs.dto';
import type { ActionScriptDto } from '@kleinkram/api-dto/types/actions/action-script.dto';
import type { ActionStateHistoryDto } from '@kleinkram/api-dto/types/actions/action-state-history.dto';
import type { ActionTemplateAvailabilityDto } from '@kleinkram/api-dto/types/actions/action-template-availability.dto';
import type {
    ActionTemplateDto,
    TemplateOwnerOptionsDto,
} from '@kleinkram/api-dto/types/actions/action-template.dto';
import type { ActionTemplatesDto } from '@kleinkram/api-dto/types/actions/action-templates.dto';
import type { ActionTriggerDto } from '@kleinkram/api-dto/types/actions/action-trigger.dto';
import type { ActionDto } from '@kleinkram/api-dto/types/actions/action.dto';
import type { ActionsDto } from '@kleinkram/api-dto/types/actions/actions.dto';
import type { CreateActionTriggerDto } from '@kleinkram/api-dto/types/actions/create-action-trigger.dto';
import type {
    ChangeTemplateOwnerDto,
    CreateTemplateDto,
} from '@kleinkram/api-dto/types/actions/create-template.dto';
import type { UpdateActionTriggerDto } from '@kleinkram/api-dto/types/actions/update-action-trigger.dto';
import type { UpdateTemplateDto } from '@kleinkram/api-dto/types/actions/update-template.dto';
import type { FileEventsDto } from '@kleinkram/api-dto/types/file/file-event.dto';
import type {
    ActionSubmitResponseDto,
    SubmitActionDto,
} from '@kleinkram/api-dto/types/submit-action-response.dto';
import type {
    ActionQuery,
    SubmitActionMulti,
} from '@kleinkram/api-dto/types/submit-action.dto';
import type { TemplateVisibility } from '@kleinkram/shared';
import axios from 'src/api/axios';

export const ActionService = {
    /**
     * Trigger a single action execution
     */
    async createAnalysis(
        payload: SubmitActionDto,
    ): Promise<ActionSubmitResponseDto> {
        const { data } = await axios.post<ActionSubmitResponseDto>(
            '/actions',
            payload,
        );
        return data;
    },

    /**
     * Trigger multiple action executions (Batch)
     */
    async createMultipleAnalysis(
        payload: SubmitActionMulti,
    ): Promise<ActionSubmitResponseDto[]> {
        const { data } = await axios.post<ActionSubmitResponseDto[]>(
            '/actions/batch',
            payload,
        );
        return data;
    },

    async getAll(queryParameters: ActionQuery): Promise<ActionsDto> {
        const { data } = await axios.get<ActionsDto>('/actions', {
            params: queryParameters,
        });
        return data;
    },

    async getOne(uuid: string): Promise<ActionDto> {
        const { data } = await axios.get<ActionDto>(`/actions/${uuid}`);
        return data;
    },

    async delete(uuid: string): Promise<void> {
        await axios.delete(`/actions/${uuid}`);
    },

    async cancel(uuid: string): Promise<void> {
        await axios.post(`/actions/${uuid}/cancel`);
    },

    async createTemplate(
        payload: CreateTemplateDto,
    ): Promise<ActionTemplateDto> {
        const { data } = await axios.post<ActionTemplateDto>(
            '/templates',
            payload,
        );
        return data;
    },

    async createTemplateVersion(
        payload: UpdateTemplateDto,
    ): Promise<ActionTemplateDto> {
        const { data } = await axios.post<ActionTemplateDto>(
            `/templates/${payload.uuid}/versions`,
            payload,
        );
        return data;
    },

    async listTemplates(
        search?: string,
        includeArchived = false,
        skip = 0,
        take = 20,
    ): Promise<ActionTemplatesDto> {
        const { data } = await axios.get<ActionTemplatesDto>('/templates', {
            params: { search, includeArchived, skip, take },
        });
        return data;
    },

    async getTemplateRevisions(
        uuid: string,
        skip = 0,
        take = 20,
    ): Promise<ActionTemplatesDto> {
        const { data } = await axios.get<ActionTemplatesDto>(
            `/templates/${uuid}/revisions`,
            {
                params: { skip, take },
            },
        );
        return data;
    },

    async getTemplate(uuid: string): Promise<ActionTemplateDto> {
        const { data } = await axios.get<ActionTemplatesDto>(
            `/templates/${uuid}/revisions`,
            {
                params: { skip: 0, take: 1 },
            },
        );
        // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
        const latest = data.data?.[0];
        if (!latest) {
            throw new Error(`Template with uuid ${uuid} not found`);
        }
        return latest;
    },

    async checkNameAvailability(name: string): Promise<boolean> {
        const { data } = await axios.get<ActionTemplateAvailabilityDto>(
            '/templates/availability',
            { params: { name } },
        );
        return data.available;
    },

    async deleteTemplate(uuid: string): Promise<void> {
        await axios.delete(`/templates/${uuid}`);
    },

    async getTemplateOwnerOptions(): Promise<TemplateOwnerOptionsDto> {
        const { data } = await axios.get<TemplateOwnerOptionsDto>(
            '/templates/owner-options',
        );
        return data;
    },

    async changeTemplateOwner(
        uuid: string,
        owner: ChangeTemplateOwnerDto,
    ): Promise<ActionTemplateDto> {
        const { data } = await axios.put<ActionTemplateDto>(
            `/templates/${uuid}/owner`,
            owner,
        );
        return data;
    },

    async changeTemplateVisibility(
        uuid: string,
        visibility: TemplateVisibility,
    ): Promise<ActionTemplateDto> {
        const { data } = await axios.put<ActionTemplateDto>(
            `/templates/${uuid}/visibility`,
            { visibility },
        );
        return data;
    },

    async getLogs(
        uuid: string,
        skip = 0,
        take = 100,
        search?: string,
        level?: string,
    ): Promise<ActionLogsDto> {
        const { data } = await axios.get<ActionLogsDto>(
            `/actions/${uuid}/logs`,
            {
                params: { skip, take, search, level },
            },
        );
        return data;
    },

    /**
     * Read back the Python file a script action ran.
     *
     * 404 for actions that ran a Docker image; callers gate on
     * `action.hasScript` rather than treating that as an error.
     */
    async getScript(uuid: string): Promise<ActionScriptDto> {
        const { data } = await axios.get<ActionScriptDto>(
            `/actions/${uuid}/script`,
        );
        return data;
    },

    async getDiagnostics(uuid: string): Promise<ActionDiagnosticsDto> {
        const { data } = await axios.get<ActionDiagnosticsDto>(
            `/actions/${uuid}/diagnostics`,
        );
        return data;
    },

    async getStateHistory(uuid: string): Promise<ActionStateHistoryDto> {
        const { data } = await axios.get<ActionStateHistoryDto>(
            `/actions/${uuid}/state-history`,
        );
        return data;
    },

    async getActionFileEvents(uuid: string): Promise<FileEventsDto> {
        const { data } = await axios.get<FileEventsDto>(
            `/actions/${uuid}/file-events`,
        );
        return data;
    },

    async getTriggers(missionUuid?: string): Promise<ActionTriggerDto[]> {
        const { data } = await axios.get<ActionTriggerDto[]>('/triggers', {
            params: { missionUuid },
        });
        return data;
    },

    async getTrigger(uuid: string): Promise<ActionTriggerDto> {
        const { data } = await axios.get<ActionTriggerDto>(`/triggers/${uuid}`);
        return data;
    },

    async createTrigger(
        payload: CreateActionTriggerDto,
    ): Promise<ActionTriggerDto> {
        const { data } = await axios.post<ActionTriggerDto>(
            '/triggers',
            payload,
        );
        return data;
    },

    async updateTrigger(
        uuid: string,
        payload: UpdateActionTriggerDto,
    ): Promise<ActionTriggerDto> {
        const { data } = await axios.patch<ActionTriggerDto>(
            `/triggers/${uuid}`,
            payload,
        );
        return data;
    },

    async deleteTrigger(uuid: string): Promise<void> {
        await axios.delete(`/triggers/${uuid}`);
    },
};
