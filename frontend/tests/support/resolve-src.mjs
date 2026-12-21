// Resolves the `src/…` alias as Vite does, so tests can import modules that
// use it.
const sourceRoot = new URL('../../src/', import.meta.url);

export const resolve = async (specifier, context, nextResolve) => {
    if (!specifier.startsWith('src/')) return nextResolve(specifier, context);
    const path = specifier.slice('src/'.length);
    const url = new URL(
        /\.[cm]?[jt]s$/.test(path) ? path : `${path}.ts`,
        sourceRoot,
    );
    return nextResolve(url.href, context);
};
