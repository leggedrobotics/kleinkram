// Resolves imports as Vite does, so tests can import modules that use the
// `src/…` alias or relative imports without the `.ts` extension.
const sourceRoot = new URL('../../src/', import.meta.url);

const withExtension = (path) =>
    /\.[cm]?[jt]s$|\.vue$/.test(path) ? path : `${path}.ts`;

export const resolve = async (specifier, context, nextResolve) => {
    if (specifier.startsWith('src/')) {
        const path = specifier.slice('src/'.length);
        return nextResolve(
            new URL(withExtension(path), sourceRoot).href,
            context,
        );
    }
    const fromSource = context.parentURL?.startsWith(sourceRoot.href) ?? false;
    if (fromSource && specifier.startsWith('.'))
        return nextResolve(withExtension(specifier), context);
    return nextResolve(specifier, context);
};
