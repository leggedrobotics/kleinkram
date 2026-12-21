// src/boot/wasm-polyfill.ts
import { defineBoot } from '#q-app';

export default defineBoot(() => {
    // The Foxglove libraries are CommonJS written for webpack. vite-plugins/foxglove-wasm.ts rewrites the
    // `require` calls in their WASM glue; this stub catches any `require` left in other browser code.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unnecessary-condition
    if (globalThis.window !== undefined && !(globalThis as any).require) {
        // eslint-disable-next-line @typescript-eslint/naming-convention, @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-member-access
        (globalThis as any).require = (module_: string) => {
            console.warn(`Blocked require call for: ${module_}`);
            return {};
        };
    }
});
