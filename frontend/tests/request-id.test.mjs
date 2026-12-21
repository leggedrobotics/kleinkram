import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import {
    getRequestId,
    isRequestId,
    shortRequestId,
    withRequestIdCaption,
} from '../src/services/request-id.ts';

const ID = '4bf92f3577b34da6a3ce929d0e0e4736';

const axiosError = (response) => ({ isAxiosError: true, response });

describe('Request ID of a failed request', () => {
    test('should read the request ID from the X-Request-Id header', () => {
        const error = axiosError({ headers: { 'x-request-id': ID }, data: {} });
        assert.equal(getRequestId(error), ID);
    });

    test('if the header is missing, should read the requestId of the body', () => {
        const error = axiosError({ headers: {}, data: { requestId: ID } });
        assert.equal(getRequestId(error), ID);
    });

    test('should prefer the header over the body', () => {
        const other = 'a'.repeat(32);
        const error = axiosError({
            headers: { 'x-request-id': ID },
            data: { requestId: other },
        });
        assert.equal(getRequestId(error), ID);
    });

    test('should ignore values that are not 32 lowercase hex characters', () => {
        for (const value of [
            '<img src=x onerror=alert(1)>',
            ID.toUpperCase(),
            ID.slice(1),
            `${ID} `,
            42,
        ]) {
            const error = axiosError({
                headers: { 'x-request-id': value },
                data: { requestId: value },
            });
            assert.equal(getRequestId(error), undefined, String(value));
        }
    });

    test('should return undefined for network errors and non-axios errors', () => {
        assert.equal(getRequestId(axiosError(undefined)), undefined);
        assert.equal(getRequestId(new Error('boom')), undefined);
        assert.equal(getRequestId(undefined), undefined);
        assert.equal(
            getRequestId({ response: { data: { requestId: ID } } }),
            undefined,
        );
    });

    test('should show the first 8 characters', () => {
        assert.equal(shortRequestId(ID), '4bf92f35');
        assert.equal(isRequestId(ID), true);
    });
});

describe('Request ID in an error toast', () => {
    test('should add a caption with a button that copies the full ID', () => {
        const toast = withRequestIdCaption({ message: 'Failed' }, ID);

        assert.equal(toast.html, true);
        assert.equal(toast.message, 'Failed');
        assert.match(
            toast.caption,
            /^ID <button type="button" class="notify-request-id"/,
        );
        assert.match(toast.caption, new RegExp(`data-request-id="${ID}"`));
        assert.match(toast.caption, /aria-label="Copy request ID"/);
        assert.match(toast.caption, />4bf92f35</);
    });

    test('should escape the message and the caption, which are text', () => {
        const toast = withRequestIdCaption(
            { message: '<img src=x onerror=alert(1)>', caption: 'a & "b"' },
            ID,
        );

        assert.equal(toast.message, '&lt;img src=x onerror=alert(1)&gt;');
        assert.match(toast.caption, /^a &amp; &quot;b&quot;<br>ID <button/);
    });

    test('if the toast is already HTML, should keep its markup', () => {
        const toast = withRequestIdCaption(
            { message: '<b>run.mcap</b>', html: true },
            ID,
        );
        assert.equal(toast.message, '<b>run.mcap</b>');
    });

    test('should keep the other options of the toast', () => {
        const toast = withRequestIdCaption(
            { message: 'Failed', group: false },
            ID,
        );
        assert.equal(toast.group, false);
    });

    test('without a valid request ID, should leave the toast as it is', () => {
        const original = { message: '<b>x</b>', caption: 'c' };
        assert.equal(withRequestIdCaption(original, undefined), original);
        assert.equal(withRequestIdCaption(original, '"><script>'), original);
    });
});
