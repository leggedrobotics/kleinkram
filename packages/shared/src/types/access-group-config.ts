/** An entry of `emails`: which logins join which affiliation groups. */
export interface AccessGroupEmailEntry {
    /** the mail domain of the login email, e.g. "example.com" */
    email: string;
    // eslint-disable-next-line @typescript-eslint/naming-convention
    access_groups: string[];
    /**
     * If set, the entry only matches Google logins of accounts managed by
     * the Google Workspace (or Cloud Identity) organization with this
     * primary domain (the `hd` claim). A verified email alone does not show
     * that the organization manages the account: anyone can create a
     * personal Google account with an existing company address.
     */
    // eslint-disable-next-line @typescript-eslint/naming-convention
    google_hosted_domain?: string;
}

export interface AccessGroupConfig {
    emails: AccessGroupEmailEntry[];
    // eslint-disable-next-line @typescript-eslint/naming-convention
    access_groups: { name: string; uuid: string; rights: number }[];
    /**
     * Whether users whose login matches no entry in `emails` can sign in.
     * Defaults to `true`. With `false`, only users with a verified email on
     * one of these domains (and the hosted domain an entry requires) can
     * sign in or stay signed in.
     */
    // eslint-disable-next-line @typescript-eslint/naming-convention
    allow_external_users?: boolean;
}
