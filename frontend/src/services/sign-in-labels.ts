import { SignInFailureReason } from '@kleinkram/shared';

/** How a sign-in happened, by the `method` the API records. */
export const SIGN_IN_METHOD_LABELS: Record<string, string> = {
    google: 'Google',
    github: 'GitHub',
    'fake-oauth': 'fake OAuth',
    'device-authorization': 'a CLI login code',
};

export const signInMethodLabel = (method: unknown): string =>
    typeof method === 'string'
        ? (SIGN_IN_METHOD_LABELS[method] ?? method)
        : 'an unknown method';

export const SIGN_IN_FAILURE_LABELS: Record<SignInFailureReason, string> = {
    [SignInFailureReason.LOGIN_NOT_STARTED]:
        'not started in this browser or took too long',
    [SignInFailureReason.PROVIDER_DENIED]: 'canceled or denied at the provider',
    [SignInFailureReason.PROVIDER_ERROR]: 'the provider returned an error',
    [SignInFailureReason.NO_EMAIL]: 'the provider shared no email address',
    [SignInFailureReason.EMAIL_NOT_VERIFIED]: 'no verified email address',
    [SignInFailureReason.DOMAIN_NOT_ALLOWED]: 'email domain not allowed',
    [SignInFailureReason.STORED_EMAIL_NOT_VERIFIED]:
        'the account email is no longer verified',
    [SignInFailureReason.ACCOUNT_LINKED_ELSEWHERE]:
        'the account signs in with another provider',
    [SignInFailureReason.EMAIL_CHANGED_DURING_SIGN_IN]:
        'the email changed during the sign-in',
    [SignInFailureReason.USER_DISABLED]: 'the account is disabled',
    [SignInFailureReason.OTHER]: 'other error',
};

export const signInFailureLabel = (reason: unknown): string =>
    typeof reason === 'string' && reason in SIGN_IN_FAILURE_LABELS
        ? SIGN_IN_FAILURE_LABELS[reason as SignInFailureReason]
        : 'unknown reason';
