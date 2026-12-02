/**
 * Constants of the system action that recovers corrupted MCAP files
 * (`system-actions/recover-mcap`).
 */

/** Name of the platform-owned template the recovery runs on. */
export const RECOVER_MCAP_TEMPLATE_NAME = 'recover-mcap';

/**
 * Fixed uuid of the seeded template, so every deployment agrees on it. The
 * migration that seeds it carries its own copy, as migrations must not change
 * when shared code does.
 */
export const RECOVER_MCAP_TEMPLATE_UUID =
    '00000000-0000-4000-8000-0000000ec0e7';

/** Name of the project trigger that runs the recovery on corrupted files. */
export const RECOVER_MCAP_TRIGGER_NAME = 'Auto-recover MCAP';
