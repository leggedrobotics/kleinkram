import environment from '@kleinkram/backend-common/environment';
import {
    isImageInDockerNamespace,
    normalizeDockerNamespace,
} from '@kleinkram/validation';

describe('isImageInDockerNamespace', () => {
    it.each([
        [undefined, 'any.registry.io/x'],
        ['', 'any.registry.io/x'],
        ['rslethz', 'rslethz/x'],
        ['rslethz', 'rslethz/x:1.0'],
        ['rslethz/', 'rslethz/x'],
        [' rslethz ', 'rslethz/x'],
        ['my-org_1', 'my-org_1/x'],
    ])('allows namespace %p with image %p', (namespace, image) => {
        expect(isImageInDockerNamespace(image, namespace)).toBe(true);
    });

    it.each([
        ['rslethz', 'rslethzevil/x'],
        ['rslethz', 'rslethz.evil.io/x'],
        ['rslethz', 'rslethz'],
        ['rslethz', 'evil.io/rslethz/x'],
        ['evil.io/org', 'evil.io/org/x'],
        ['evil.io', 'evil.io/x'],
        ['host:5000', 'host:5000/x'],
        ['localhost', 'localhost/x'],
    ])('rejects namespace %p with image %p', (namespace, image) => {
        expect(isImageInDockerNamespace(image, namespace)).toBe(false);
    });
});

describe('normalizeDockerNamespace', () => {
    it.each([
        [undefined, ''],
        ['  ', ''],
        ['rslethz', 'rslethz'],
        ['rslethz//', 'rslethz'],
    ])('normalizes %p to %p', (namespace, expected) => {
        expect(normalizeDockerNamespace(namespace)).toBe(expected);
    });
});

describe('environment.DOCKER_HUB_NAMESPACE', () => {
    const original = process.env;

    afterEach(() => {
        process.env = original;
    });

    it.each([
        [undefined, undefined, ''],
        ['rslethz', undefined, 'rslethz'],
        [' rslethz/ ', undefined, 'rslethz'],
        // the old name still restricts, also while the new one is blank
        [undefined, 'rslethz', 'rslethz'],
        ['', 'rslethz', 'rslethz'],
        [' ', 'rslethz', 'rslethz'],
        ['new', 'old', 'new'],
    ])(
        'should read %p (old name: %p) as %p',
        (namespace, oldNamespace, expected) => {
            process.env = {
                ...original,
                DOCKER_HUB_NAMESPACE: namespace,
                VITE_DOCKER_HUB_NAMESPACE: oldNamespace,
            };

            expect(environment.DOCKER_HUB_NAMESPACE).toBe(expected);
        },
    );
});
