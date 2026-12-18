import assert from 'node:assert/strict';
import { test } from 'node:test';
import { effectScope, nextTick, ref } from 'vue';
import { awaitsNewVersion } from '../src/composables/awaits-new-version.ts';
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

test('should keep polling until a confirmed newer version becomes current', () => {
    const v = (versionNumber, state) => ({ versionNumber, state });
    assert.equal(awaitsNewVersion(undefined), false);
    assert.equal(
        awaitsNewVersion({ versionNumber: 1, versions: [v(1, 'OK')] }),
        false,
    );
    assert.equal(
        awaitsNewVersion({
            versionNumber: 1,
            pendingVersion: v(2, 'UPLOADING'),
            versions: [v(1, 'OK')],
        }),
        true,
    );
    assert.equal(
        awaitsNewVersion({
            versionNumber: 1,
            pendingVersion: null,
            versions: [v(2, 'OK'), v(1, 'OK')],
        }),
        true,
    );
    assert.equal(
        awaitsNewVersion({
            versionNumber: 1,
            versions: [v(2, 'CORRUPTED'), v(1, 'OK')],
        }),
        false,
    );
    assert.equal(
        awaitsNewVersion({
            versionNumber: 3,
            versions: [v(3, 'OK'), v(2, 'OK')],
        }),
        false,
    );
});
