import assert from 'node:assert/strict';
import { test } from 'node:test';
import { effectScope, nextTick, ref } from 'vue';
import { watchFilePreview } from '../src/composables/watch-file-preview.ts';

test('should reopen a ready reader on restore but keep it on metadata refresh', async (t) => {
    const scope = effectScope();
    t.after(() => scope.stop());
    const file = ref({ uuid: 'bag', versionUuid: 'v2' });
    const opened = [];
    let ready = false;
    scope.run(() =>
        watchFilePreview(
            file,
            () => {
                ready = false;
            },
            async (current) => {
                if (ready) return;
                opened.push(current.versionUuid);
                ready = true;
            },
        ),
    );

    file.value = { ...file.value };
    await nextTick();
    assert.deepEqual(opened, ['v2']);
    file.value = { ...file.value, versionUuid: 'restored' };
    await nextTick();
    assert.deepEqual(opened, ['v2', 'restored']);
});

test('should discard late text after switching versions of the same file', async (t) => {
    const scope = effectScope();
    t.after(() => scope.stop());
    const file = ref({ uuid: 'log', versionUuid: 'first' });
    const pending = Promise.withResolvers();
    let text;
    scope.run(() =>
        watchFilePreview(
            file,
            () => {
                text = undefined;
            },
            async ({ versionUuid }, isStale) => {
                if (versionUuid === 'first') await pending.promise;
                if (!isStale()) text = versionUuid;
            },
        ),
    );

    file.value.versionUuid = 'second';
    await nextTick();
    pending.resolve();
    await pending.promise;
    assert.equal(text, 'second');
    file.value = undefined;
    await nextTick();
    assert.equal(text, undefined);
});
