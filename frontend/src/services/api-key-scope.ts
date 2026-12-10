/** A project or mission a new API key starts out limited to. */
export type ApiKeyScopeTarget =
    | { kind: 'project'; uuid: string; name: string }
    | { kind: 'mission'; uuid: string; name: string; projectName: string };
