<template>
    <div class="sign-ins">
        <p class="sign-ins__intro">
            Sign-ins to your account in the last 30 days, including refused
            ones. If you do not recognize one, sign out all other sessions and
            tell an admin.
        </p>

        <div v-if="isError" class="sign-ins__error" role="alert">
            <q-icon name="sym_o_error" size="20px" />
            <span>Could not load your recent sign-ins.</span>
            <q-btn
                flat
                dense
                no-caps
                color="link-primary"
                label="Try again"
                :loading="isFetching"
                @click="retry"
            />
        </div>

        <app-table
            v-else
            table-id="my-sign-ins"
            flat
            bordered
            :rows="events"
            :columns="columns"
            row-key="uuid"
            :loading="isLoading"
            wrap-cells
            no-data-label="No sign-ins in the last 30 days"
        >
            <template #body-cell-event="props">
                <q-td :props="props">
                    <div class="sign-ins__event">
                        <q-icon
                            :name="iconOf(props.row)"
                            :class="{
                                'sign-ins__icon--failed':
                                    props.row.type ===
                                    AuthEventType.SIGN_IN_FAILED,
                            }"
                            size="20px"
                        />
                        <div>
                            <div>
                                {{ describe(props.row) }}
                                <span
                                    v-if="props.row.newDevice"
                                    class="sign-ins__badge"
                                >
                                    New device
                                </span>
                            </div>
                            <div
                                v-if="props.row.device"
                                class="sign-ins__secondary"
                            >
                                {{ props.row.device }}
                            </div>
                        </div>
                    </div>
                </q-td>
            </template>
        </app-table>
    </div>
</template>

<script setup lang="ts">
import type { SignInEventDto } from '@kleinkram/api-dto/types/user/sign-in-event.dto';
import { AuthEventType } from '@kleinkram/shared';
import { useQuery } from '@tanstack/vue-query';
import AppTable from 'components/common/app-table.vue';
import type { QTableColumn } from 'quasar';
import { formatDate } from 'src/services/date-formating';
import { getMySignIns } from 'src/services/queries/user';
import {
    signInFailureLabel,
    signInMethodLabel,
} from 'src/services/sign-in-labels';
import { computed } from 'vue';

const { data, isLoading, isError, isFetching, refetch } = useQuery({
    queryKey: ['my-sign-ins'],
    queryFn: getMySignIns,
});

const retry = (): void => {
    void refetch();
};

const events = computed(() => data.value?.events ?? []);

const describe = (event: SignInEventDto): string => {
    switch (event.type) {
        case AuthEventType.SIGN_IN_SUCCEEDED: {
            return `Signed in with ${signInMethodLabel(event.method)}`;
        }
        case AuthEventType.SIGN_IN_FAILED: {
            return `Sign-in with ${signInMethodLabel(event.method)} refused: ${signInFailureLabel(event.reason)}`;
        }
        case AuthEventType.SIGNED_OUT: {
            return 'Signed out';
        }
        case AuthEventType.SESSION_REVOKED: {
            // only Kleinkram ends a single session of someone else: after
            // its refresh token was used twice
            return event.byOtherUser
                ? 'A session ended: its refresh token was used twice'
                : 'Signed out a session';
        }
        case AuthEventType.SESSIONS_REVOKED: {
            return event.byOtherUser
                ? 'An admin signed you out everywhere'
                : 'Signed out all other sessions';
        }
        case AuthEventType.DEVICE_AUTHORIZATION_APPROVED: {
            return 'Approved a CLI login';
        }
        case AuthEventType.DEVICE_AUTHORIZATION_DENIED: {
            return 'Denied a CLI login';
        }
    }
};

const iconOf = (event: SignInEventDto): string => {
    if (event.type === AuthEventType.SIGN_IN_FAILED) return 'sym_o_block';
    if (
        event.type === AuthEventType.DEVICE_AUTHORIZATION_APPROVED ||
        event.type === AuthEventType.DEVICE_AUTHORIZATION_DENIED ||
        event.method === 'device-authorization'
    ) {
        return 'sym_o_terminal';
    }
    if (event.type === AuthEventType.SIGN_IN_SUCCEEDED) return 'sym_o_login';
    return 'sym_o_logout';
};

const columns: QTableColumn<SignInEventDto>[] = [
    { name: 'event', label: 'Event', field: 'type', align: 'left' },
    {
        name: 'createdAt',
        label: 'Time',
        field: 'createdAt',
        align: 'left',
        format: (value: Date) => formatDate(new Date(value)),
    },
    {
        name: 'ip',
        label: 'Address',
        field: 'ip',
        align: 'left',
        format: (value: string | undefined) => value ?? '',
    },
];
</script>

<style scoped>
.sign-ins {
    display: flex;
    flex-direction: column;
    gap: 16px;
}

.sign-ins__intro {
    color: #525252;
    margin: 0;
    max-width: 640px;
}

.sign-ins__event {
    align-items: flex-start;
    display: flex;
    gap: 12px;
}

.sign-ins__icon--failed {
    color: #da1e28;
}

.sign-ins__secondary {
    color: #6f6f6f;
    font-size: 12px;
}

.sign-ins__badge {
    background: #e0e0e0;
    color: #161616;
    font-size: 12px;
    margin-left: 8px;
    padding: 1px 8px;
}

.sign-ins__error {
    align-items: center;
    background: #fff1f1;
    border-left: 3px solid #da1e28;
    color: #161616;
    display: flex;
    gap: 12px;
    padding: 12px 16px;
}

.sign-ins__error .q-icon {
    color: #da1e28;
}
</style>
