export interface AvailableProvidersDto {
    google: boolean;
    github: boolean;
    /** the OpenID Connect provider configured with `OIDC_ISSUER` */
    oidc: boolean;
    /** name of the OpenID Connect provider for the login button */
    oidcDisplayName: string;
    fakeOauth: boolean;
}
