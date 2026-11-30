const test = require('node:test');
const assert = require('node:assert/strict');
const { startFakeFnMedia, json, ok } = require('./helpers/fakeFnMedia.cjs');
const { MEDIA, startProxy, get, sessionInput, until } = require('./helpers/proxyService.cjs');

const LIST = '/v/api/v1/stream/list/item-1';
const STREAM = '/v/api/v1/stream';

function count(nas, path) {
    return nas.requests.filter((request) => request.path === path).length;
}

async function afterLaterPrefetchReachesNas(service, nas) {
    service.createPlaybackSession(sessionInput(nas, { itemGuids: ['later'], prefetch: { itemGuid: 'later', sourceIndex: 0 } }));
    await until(() => count(nas, '/v/api/v1/stream/list/later') === 1);
}

function streamedMedia(nas) {
    return nas.requests.filter((request) => request.path === STREAM).map((request) => JSON.parse(request.body).media_guid);
}

test('a playback session with a prefetch asks the NAS for the stream list and the chosen source before MPV asks', async (t) => {
    const nas = await startFakeFnMedia(t, { media: { 'media-0': MEDIA, 'media-1': MEDIA }, streams: { 'item-1': ['media-0', 'media-1'] } });
    const { service } = await startProxy(t);

    service.createPlaybackSession(sessionInput(nas, { prefetch: { itemGuid: 'item-1', sourceIndex: 1 } }));

    await until(() => count(nas, STREAM) === 1);
    assert.equal(count(nas, LIST), 1);
    assert.deepEqual(streamedMedia(nas), ['media-1']);
    assert.equal(nas.mediaRequests().length, 0);
});

test('playvideo after the prefetch has finished does not ask the NAS for the stream again', async (t) => {
    const nas = await startFakeFnMedia(t, { media: { 'media-1': MEDIA }, streams: { 'item-1': ['media-1'] } });
    const { service } = await startProxy(t);
    const session = service.createPlaybackSession(sessionInput(nas, { prefetch: { itemGuid: 'item-1', sourceIndex: 0 } }));
    await until(() => count(nas, STREAM) === 1);

    const response = await get(service, `/api/v1/playvideo/item-1?session=${session}`);

    assert.equal(response.status, 200);
    assert.deepEqual(response.body, MEDIA);
    assert.equal(count(nas, LIST), 1);
    assert.equal(count(nas, STREAM), 1);
});

test('playvideo arriving while the prefetch is still waiting on the NAS joins it instead of asking again', async (t) => {
    let releaseList;
    const listHeld = new Promise((resolve) => { releaseList = resolve; });
    const nas = await startFakeFnMedia(t, {
        media: { 'media-1': MEDIA },
        handlers: {
            streamList: async (req, res) => {
                await listHeld;
                json(res, ok({ video_streams: [{ media_guid: 'media-1' }] }));
            },
        },
    });
    const { service, logs } = await startProxy(t);
    const session = service.createPlaybackSession(sessionInput(nas, { prefetch: { itemGuid: 'item-1', sourceIndex: 0 } }));
    await until(() => count(nas, LIST) === 1);

    const playing = get(service, `/api/v1/playvideo/item-1?session=${session}`);
    await until(() => logs.includes('debug 复用进行中的请求: getStreamList'));
    releaseList();
    const response = await playing;

    assert.equal(response.status, 200);
    assert.equal(count(nas, LIST), 1);
    assert.equal(count(nas, STREAM), 1);
});

test('a failed prefetch is not cached, logs a warning without the NAS host, and playvideo asks the NAS again', async (t) => {
    let streamCalls = 0;
    const nas = await startFakeFnMedia(t, {
        media: { 'media-1': MEDIA },
        streams: { 'item-1': ['media-1'] },
        handlers: {
            stream: (req, res) => {
                streamCalls += 1;
                json(res, streamCalls === 1 ? { code: 1, msg: 'busy', data: null } : ok({ header: {}, cloud_storage_info: null, direct_link_qualities: [] }));
            },
        },
    });
    const { service, logs } = await startProxy(t);
    const session = service.createPlaybackSession(sessionInput(nas, { prefetch: { itemGuid: 'item-1', sourceIndex: 0 } }));
    await until(() => logs.some((line) => line.includes('预取')));

    const response = await get(service, `/api/v1/playvideo/item-1?session=${session}`);

    assert.equal(response.status, 200);
    assert.deepEqual(response.body, MEDIA);
    assert.equal(count(nas, STREAM), 2);
    const warnings = logs.filter((line) => line.includes('预取'));
    assert.equal(warnings.length, 1);
    assert.match(warnings[0], /^warn /);
    assert.doesNotMatch(warnings[0], /127\.0\.0\.1/);
});

test('a prefetch for an item outside the playlist asks the NAS for nothing and grants nothing', async (t) => {
    const nas = await startFakeFnMedia(t, { media: { 'media-1': MEDIA }, streams: { 'item-1': ['media-1'], 'item-2': ['media-1'], later: ['media-1'] } });
    const { service } = await startProxy(t);

    const outside = service.createPlaybackSession(sessionInput(nas, { prefetch: { itemGuid: 'item-2', sourceIndex: 0 } }));
    await afterLaterPrefetchReachesNas(service, nas);

    assert.equal(count(nas, '/v/api/v1/stream/list/item-2'), 0);
    assert.equal((await get(service, `/api/v1/playvideo/item-2?session=${outside}`)).status, 401);
});

test('a playback session without a prefetch asks the NAS for nothing until MPV asks', async (t) => {
    const nas = await startFakeFnMedia(t, { media: { 'media-1': MEDIA }, streams: { 'item-1': ['media-1'], later: ['media-1'] } });
    const { service } = await startProxy(t);

    const session = service.createPlaybackSession(sessionInput(nas, { itemGuids: ['item-1', 'item-2'] }));
    await afterLaterPrefetchReachesNas(service, nas);

    assert.equal(count(nas, LIST), 0);
    assert.equal((await get(service, `/api/v1/playvideo/item-1?session=${session}`)).status, 200);
    assert.equal(count(nas, LIST), 1);
});

for (const [shape, prefetch] of [
    ['an empty item', { itemGuid: '', sourceIndex: 0 }],
    ['a non-string item', { itemGuid: 1, sourceIndex: 0 }],
    ['a negative source', { itemGuid: 'item-1', sourceIndex: -1 }],
    ['a fractional source', { itemGuid: 'item-1', sourceIndex: 0.5 }],
    ['a string source', { itemGuid: 'item-1', sourceIndex: '0' }],
    ['a missing source', { itemGuid: 'item-1' }],
]) {
    test(`a prefetch with ${shape} is ignored and the playback session still plays`, async (t) => {
        const nas = await startFakeFnMedia(t, { media: { 'media-1': MEDIA }, streams: { 'item-1': ['media-1'], later: ['media-1'] } });
        const { service } = await startProxy(t);

        const session = service.createPlaybackSession(sessionInput(nas, { prefetch }));
        await afterLaterPrefetchReachesNas(service, nas);

        assert.equal(count(nas, LIST), 0);
        const response = await get(service, `/api/v1/playvideo/item-1?session=${session}`);
        assert.equal(response.status, 200);
        assert.deepEqual(response.body, MEDIA);
    });
}
