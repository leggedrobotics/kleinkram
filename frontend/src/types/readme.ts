/**
 * What identifies a saved README: the version number of a project's, the
 * uuid of the file version of a mission's.
 */
export type ReadmeVersion = number | string;

/** The README of a project or mission. */
export interface Readme {
    content: string;
    version: ReadmeVersion;
    /** Set when `content` is only the start of it. */
    truncated: boolean;
    updatedAt: Date | undefined;
    /** Name of the user who saved it, where known. */
    updatedBy: string | undefined;
}
