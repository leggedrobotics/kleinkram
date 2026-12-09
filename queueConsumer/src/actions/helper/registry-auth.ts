/**
 * The Docker Hub login the runner uses for an image, as dockerode's
 * `authconfig`. Pulls and the registry digest check both need it, since
 * images in a private repository answer neither without it.
 *
 * Undefined when no login is configured: empty credentials would make
 * Docker Hub reject requests for public images that work anonymously.
 */
export interface RegistryAuth {
    username: string;
    password: string;
    serveraddress: string;
}

export const dockerHubAuth = (): RegistryAuth | undefined => {
    const username = process.env.DOCKER_HUB_USERNAME;
    const password = process.env.DOCKER_HUB_PASSWORD;
    if (!username || !password) return undefined;
    return {
        username,
        password,
        serveraddress: 'https://index.docker.io/v1',
    };
};
