const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const html = fs.readFileSync('public/index.html', 'utf8');
const apiSource = fs.readFileSync('public/js/api.js', 'utf8');
const eventsSource = fs.readFileSync('public/js/events.js', 'utf8');
const plain = value => JSON.parse(JSON.stringify(value));
const deferred = () => {
    let resolve;
    const promise = new Promise(done => { resolve = done; });
    return { promise, resolve };
};
async function flush() {
    for (let i = 0; i < 60; i++) await Promise.resolve();
}
function storage(values = new Map()) {
    return { values, getItem: key => values.get(key) ?? null,
        setItem: (key, value) => values.set(key, String(value)), removeItem: key => values.delete(key) };
}

function browser({ reply = () => ({ success: false, message: 'Chưa mở đăng ký' }), session = storage(), random = () => 0, fetch } = {}) {
    const nodes = new Map([...html.matchAll(/id="([^"]+)"/g)].map(match => [match[1], {
        value: '', textContent: '', innerHTML: '', href: '', src: '', className: '',
        disabled: false, hidden: false, listeners: new Map(),
        addEventListener(type, fn) {
            if (!this.listeners.has(type)) this.listeners.set(type, []);
            this.listeners.get(type).push(fn);
        },
        dispatch(type, event) {
            for (const fn of this.listeners.get(type) || []) fn(event);
        }
    }]));
    for (const match of html.matchAll(/<(?:div|span|p|fieldset)\b[^>]*\bid="([^"]+)"[^>]*\bhidden\b[^>]*>/g)) {
        nodes.get(match[1]).hidden = true;
    }
    for (const match of html.matchAll(/<input\b[^>]*\bid="([^"]+)"[^>]*>/g)) {
        const tag = match[0];
        Object.assign(nodes.get(match[1]), { value: tag.match(/\bvalue="([^"]*)"/)?.[1] || '', disabled: /\bdisabled\b/.test(tag) });
    }
    const now = new Date(2026, 10, 28, 8, 0, 0).getTime();
    const clock = { now, timers: new Map(), history: [], next: 1 };
    const requests = [], logs = [], toasts = [];
    const local = storage(new Map([['dkhp_token', 'test-token'], ['dkhp_student', '{"maSinhVien":"student-A"}']]));
    const context = {
        localStorage: local, sessionStorage: session, window: { addEventListener() {}, location: {} },
        document: {
            getElementById: id => nodes.get(id) || null,
            querySelector: () => null, querySelectorAll: () => []
        },
        Date: class extends Date {
            constructor(...args) { super(...(args.length ? args : [clock.now])); }
            static now() { return clock.now; }
        },
        Math: Object.assign(Object.create(Math), { random }),
        setTimeout(callback, ms) {
            const timer = { id: clock.next++, callback, ms, due: clock.now + ms };
            clock.timers.set(timer.id, timer);
            clock.history.push(timer);
            return timer.id;
        },
        clearTimeout: id => clock.timers.delete(id),
        setInterval() { throw new Error('Event requests must not use setInterval'); },
        addLog: (container, message, type) => logs.push({ container, message, type }),
        showToast: (message, type) => toasts.push({ message, type }),
        escapeHtml: text => String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#039;'),
        updateStatus() {}, playSuccessSound() {}, confirm: () => true,
        AbortSignal, Response, console: { log() {}, warn() {}, error() {} },
        btoa, atob, encodeURIComponent, decodeURIComponent, escape, unescape,
        fetch: fetch || (async (url, options) => {
            assert.equal(url, '/api/gateway', 'Event actions only use the Cloudflare gateway');
            const payload = JSON.parse(Buffer.from(JSON.parse(options.body).p, 'base64').toString());
            requests.push({ ...payload, at: clock.now });
            const result = await reply(payload, requests.length);
            return result instanceof Response ? result : new Response(JSON.stringify({ r: Buffer.from(JSON.stringify(result)).toString('base64') }));
        })
    };
    vm.createContext(context);
    vm.runInContext(apiSource + '\n' + eventsSource + '\nthis.client = api;', context);
    return {
        context, nodes, clock, requests, logs, toasts, local, session,
        value: (id, value) => { nodes.get(id).value = String(value); },
        async advance(ms) {
            const end = clock.now + ms;
            for (;;) {
                const next = [...clock.timers.values()].filter(timer => timer.due <= end).sort((a, b) => a.due - b.due)[0];
                if (!next) break;
                clock.now = next.due;
                clock.timers.delete(next.id);
                next.callback();
                await flush();
            }
            clock.now = end;
            await flush();
        }
    };
}

test('parseEventNotes extracts event IDs and titles from Portal getNote HTML and deduplicates', () => {
    const h = browser();
    const parsed = plain(h.context.parseEventNotes([
        {
            id: null,
            tieuDe: 'Đang có sự kiện mới chờ đăng ký',
            noiDung: "<a style='color: #008689;' href='/event/121'>Đăng ký tham gia cổ vũ Chung kết cuộc thi Tìm kiếm tài năng MC UTH 2026 MIC'S RACE 2026</a>",
            url: null
        },
        {
            id: null,
            tieuDe: 'Trùng sự kiện 121',
            noiDung: '<a href="https://portal.ut.edu.vn/event/121">Trùng</a>',
            url: null
        },
        {
            id: null,
            tieuDe: 'Sự kiện qua trường url',
            noiDung: 'Ngày hội sinh viên UTH 2026',
            url: '/event/125'
        },
        {
            id: null,
            tieuDe: 'Thông báo thường không có sự kiện',
            noiDung: 'Lịch nghỉ lễ',
            url: null
        }
    ]));
    assert.deepEqual(parsed, [
        {
            eventId: 121,
            title: "Đăng ký tham gia cổ vũ Chung kết cuộc thi Tìm kiếm tài năng MC UTH 2026 MIC'S RACE 2026",
            noteTitle: 'Đang có sự kiện mới chờ đăng ký',
            portalUrl: 'https://portal.ut.edu.vn/event/121'
        },
        {
            eventId: 125,
            title: 'Ngày hội sinh viên UTH 2026',
            noteTitle: 'Sự kiện qua trường url',
            portalUrl: 'https://portal.ut.edu.vn/event/125'
        }
    ]);
});

test('auto-discovers MC UTH event 121 via real Cloudflare gateway, omits null objectId, and registers with one click', async () => {
    const worker = fs.readFileSync('functions/api/[[path]].js', 'utf8');
    const { onRequest } = await import(`data:text/javascript;base64,${Buffer.from(worker).toString('base64')}`);
    const originalFetch = global.fetch;
    const upstream = [];
    global.fetch = async (url, options) => {
        upstream.push({ url, options });
        if (url === 'https://portal.ut.edu.vn/api/v1/notification/getNote') {
            return new Response(JSON.stringify({
                success: true, status: 200, message: null,
                body: [{
                    id: null,
                    tieuDe: 'Đang có sự kiện mới chờ đăng ký',
                    noiDung: "<a style='color: #008689;' href='/event/121'>Đăng ký tham gia cổ vũ Chung kết cuộc thi Tìm kiếm tài năng MC UTH 2026 MIC'S RACE 2026</a>",
                    url: null
                }]
            }));
        }
        if (url === 'https://portal.ut.edu.vn/api/v1/eventWeb/getDetail/121') {
            return new Response(JSON.stringify({
                success: true, status: 200,
                body: {
                    tenSuKien: "Đăng ký tham gia cổ vũ Chung kết cuộc thi Tìm kiếm tài năng MC UTH 2026 MIC'S RACE 2026",
                    diaDiem: 'Hội Trường hội nhập Cơ sở 1',
                    tuNgay: '27/11/2026 16:00',
                    denNgay: '28/11/2026 12:00'
                }
            }));
        }
        if (url === 'https://portal.ut.edu.vn/api/v1/eventWeb/getDate?eventId=121') {
            return new Response(JSON.stringify({
                success: true, status: 200, message: null,
                body: [{ id: 196, date: '29/11/2026' }]
            }));
        }
        if (url === 'https://portal.ut.edu.vn/api/v1/eventWeb/getObject?eventId=121') {
            return new Response(JSON.stringify({ success: true, status: 200, message: null, body: null }));
        }
        if (url === 'https://portal.ut.edu.vn/api/v1/eventWeb/getInfo?eventId=121') {
            return new Response(JSON.stringify({ success: true, status: 200, message: null, body: null }));
        }
        if (url === 'https://portal.ut.edu.vn/api/v1/eventWeb/register?eventId=121') {
            return new Response(JSON.stringify({ success: true, message: 'Đăng ký tham gia thành công' }));
        }
        throw new Error('Unexpected upstream URL: ' + url);
    };
    try {
        const h = browser({
            fetch: (url, options) => onRequest({
                request: new Request('https://example.workers.dev' + url, options), params: { path: ['gateway'] }, env: {}
            })
        });
        await h.context.loadEventNotes(true);
        // Top banner & tab badge appear immediately, while detail/auto workspace stays hidden until user clicks an event
        assert.equal(h.nodes.get('event-top-banner').hidden, false);
        assert.equal(h.nodes.get('events-tab-badge').hidden, false);
        assert.equal(h.nodes.get('events-tab-badge').textContent, '1');
        assert.equal(h.nodes.get('event-workspace').hidden, true);

        // User clicks on event 121 -> workspace opens and auto-fills eventId/dateId, omitting null objectId
        await h.context.selectEvent(121);
        assert.equal(h.nodes.get('event-workspace').hidden, false);
        assert.equal(h.nodes.get('event-id-input').value, '121');
        assert.equal(h.nodes.get('event-date-id-input').value, '196');
        assert.equal(h.nodes.get('event-object-id-input').value, '');
        assert.equal(h.nodes.get('event-dates-section').hidden, false);
        assert.equal(h.nodes.get('event-objects-section').hidden, true);
        assert.match(h.nodes.get('event-date-options').innerHTML, /29\/11\/2026/);

        // User just clicks "ĐĂNG KÝ NGAY" with zero manual typing
        await h.context.handleRegisterEvent();
        const regCall = upstream.find(call => call.url === 'https://portal.ut.edu.vn/api/v1/eventWeb/register?eventId=121');
        assert.ok(regCall, 'Register request must be sent');
        assert.equal(regCall.options.method, 'POST');
        assert.equal(regCall.options.headers.get('Authorization'), 'Bearer test-token');
        assert.deepEqual(JSON.parse(regCall.options.body), { dateId: 196 });
        assert.equal(upstream.at(-1).url, 'https://portal.ut.edu.vn/api/v1/eventWeb/getInfo?eventId=121');
        // Ticket UI appears immediately even when getInfo returns null right after register
        assert.equal(h.nodes.get('event-registered-ticket').hidden, false);
        assert.match(h.nodes.get('event-registered-ticket').innerHTML, /29/);
        assert.match(h.nodes.get('event-registered-ticket').innerHTML, /NOV/);
        assert.match(h.nodes.get('event-registered-ticket').innerHTML, /29\/11\/2026/);
        assert.equal(h.nodes.get('event-register-btn').hidden, true);
        assert.equal(h.nodes.get('event-cancel-btn').textContent, 'HỦY ĐĂNG KÝ');
    } finally {
        global.fetch = originalFetch;
    }
});

test('event with both getDate and getObject auto-populates both and allows changing selection', async () => {
    const h = browser({
        reply: (payload) => {
            if (payload.endpoint === '/notification/getNote') {
                return { success: true, body: [{ tieuDe: 'Sự kiện mới', noiDung: "<a href='/event/114'>Ngày hội sinh viên</a>" }] };
            }
            if (payload.endpoint === '/eventWeb/getDetail/114') {
                return { success: true, body: { tenSuKien: 'Ngày hội sinh viên 2026' } };
            }
            if (payload.endpoint === '/eventWeb/getDate?eventId=114') {
                return { success: true, body: [{ id: 183, date: '16/11/2026' }, { id: 184, date: '17/11/2026' }] };
            }
            if (payload.endpoint === '/eventWeb/getObject?eventId=114') {
                return { success: true, body: [{ id: 12, name: 'Sinh viên chính quy' }, { id: 15, name: 'Cán bộ' }] };
            }
            if (payload.endpoint === '/eventWeb/getInfo?eventId=114') {
                return { success: true, body: null };
            }
            return { success: true, message: 'OK' };
        }
    });
    h.context.setupEventForm();
    await h.context.loadEventNotes(true);
    await h.context.selectEvent(114);
    assert.equal(h.nodes.get('event-id-input').value, '114');
    assert.equal(h.nodes.get('event-date-id-input').value, '183');
    assert.equal(h.nodes.get('event-object-id-input').value, '12');
    assert.equal(h.nodes.get('event-objects-section').hidden, false);
    assert.equal(h.nodes.get('event-object-empty-note').hidden, true);

    // Simulate user choosing second date & second object radio
    h.nodes.get('tab-events').dispatch('change', { target: { name: 'event-date-option', value: '184' } });
    h.nodes.get('tab-events').dispatch('change', { target: { name: 'event-object-option', value: '15' } });
    await h.context.handleRegisterEvent();
    const regReq = h.requests.find(req => req.endpoint === '/eventWeb/register?eventId=114');
    assert.ok(regReq);
    assert.deepEqual(regReq.data, { dateId: 184, objectId: 15 });
    assert.equal(h.requests.at(-1).endpoint, '/eventWeb/getInfo?eventId=114');
    assert.equal(h.nodes.get('event-registered-ticket').hidden, false);
    assert.match(h.nodes.get('event-registered-ticket').innerHTML, /17\/11\/2026/);
    assert.match(h.nodes.get('event-registered-ticket').innerHTML, /Cán bộ/);
});

test('manual and auto share validation, omit empty optional IDs, and snapshot all IDs/settings', async () => {
    const h = browser({ reply: (_, count) => ({ success: count >= 3, message: 'Kết quả' }) });
    h.value('event-id-input', 114);
    h.value('event-date-id-input', 184);
    h.value('event-object-id-input', 27);
    h.value('event-retry-input', 2);
    await h.context.handleRegisterEvent();
    const running = h.context.startAutoEvent();
    h.context.startAutoEvent();
    h.context.startAutoEvent();
    await flush();
    assert.equal(h.requests.length, 2);
    h.value('event-id-input', 999);
    h.value('event-date-id-input', '');
    h.value('event-object-id-input', '');
    h.value('event-delay-min-input', 5000);
    h.value('event-delay-max-input', 6000);
    h.value('event-retry-input', 50);
    await h.advance(360);
    await running;
    assert.equal(h.requests.length, 3);
    for (const request of h.requests) {
        assert.equal(request.endpoint, '/eventWeb/register?eventId=114');
        assert.deepEqual(request.data, { dateId: 184, objectId: 27 });
    }
    assert.equal(h.requests[2].at - h.requests[1].at, 360);
    assert.match(h.nodes.get('event-run-status').textContent, /thành công.*2\/2/);
    assert.equal(h.nodes.get('event-auto-btn').disabled, false);
    assert.equal(h.nodes.get('event-stop-btn').disabled, true);
    await h.context.startAutoEvent(); // New run picks up the edited values (empty dateId/objectId -> {})
    assert.equal(h.requests.at(-1).endpoint, '/eventWeb/register?eventId=999');
    assert.deepEqual(h.requests.at(-1).data, {});
});

test('invalid IDs cannot reach either registration path', async () => {
    const h = browser();
    for (const id of ['', '0', '-1', '1.5', '1e2', '12junk', '9007199254740992']) {
        h.value('event-id-input', id);
        await h.context.handleRegisterEvent();
        await h.context.startAutoEvent();
    }
    h.value('event-id-input', 114);
    for (const bad of ['0', '-1', '1.5', '12junk']) {
        h.value('event-date-id-input', bad);
        h.value('event-object-id-input', '');
        await h.context.handleRegisterEvent();
        await h.context.startAutoEvent();
        h.value('event-date-id-input', '');
        h.value('event-object-id-input', bad);
        await h.context.handleRegisterEvent();
        await h.context.startAutoEvent();
    }
    assert.equal(h.requests.length, 0);
    assert.equal(h.clock.timers.size, 0);
});

test('360 and 800 ms are actual post-response delays, without overlapping slow requests', async () => {
    const first = deferred();
    let randomCalls = 0;
    const h = browser({ random: () => randomCalls++ === 0 ? 0 : 0.999999,
        reply: (_, count) => count === 1 ? first.promise : { success: false, message: 'Chưa mở' } });
    h.value('event-id-input', 121);
    h.value('event-date-id-input', 196);
    h.value('event-retry-input', 3);
    const running = h.context.startAutoEvent();
    await h.advance(1200);
    assert.equal(h.requests.length, 1);
    assert.equal(h.clock.timers.size, 0, 'No next timer exists before the request finishes');
    first.resolve({ success: false, message: 'Chưa mở' });
    await flush();
    assert.equal(h.clock.history.at(-1).ms, 360);
    await h.advance(359);
    assert.equal(h.requests.length, 1);
    await h.advance(1);
    assert.equal(h.requests.length, 2);
    assert.equal(h.requests[1].at, h.clock.now);
    assert.equal(h.clock.history.at(-1).ms, 800);
    await h.advance(799);
    assert.equal(h.requests.length, 2);
    await h.advance(1);
    await running;
    assert.equal(h.requests.length, 3);
    assert.equal(h.clock.timers.size, 0);
    assert.match(h.nodes.get('event-run-status').textContent, /hết lượt.*3\/3/);
});

test('delay/retry validation rejects blanks, fractions, negative numbers and reversed ranges; 0 means hunt until success', async () => {
    const h = browser({ reply: (_, count) => ({ success: count >= 5, message: count >= 5 ? 'Thành công' : 'Chưa mở' }) });
    h.value('event-id-input', 121);
    for (const [min, max] of [['', 150], [0, 150], [-1, 150], [100.5, 150], ['1e2', 150], [151, 150], [100, ''], [100, 0]]) {
        h.value('event-delay-min-input', min);
        h.value('event-delay-max-input', max);
        await h.context.startAutoEvent();
    }
    assert.equal(h.requests.length, 0);
    h.value('event-delay-min-input', 1);
    h.value('event-delay-max-input', 1);
    for (const retries of ['', -1, 1.5]) {
        h.value('event-retry-input', retries);
        await h.context.startAutoEvent();
    }
    assert.equal(h.requests.length, 0);
    // Default 0 = unlimited retries until success
    h.value('event-retry-input', 0);
    const running = h.context.startAutoEvent();
    await flush();
    await h.advance(10);
    await running;
    assert.equal(h.requests.length, 5);
    assert.match(h.nodes.get('event-run-status').textContent, /thành công.*5 lượt \(không giới hạn\)/);
});

test('Stop cancels delay and stale callbacks cannot send or affect the next run', async () => {
    const h = browser();
    h.value('event-id-input', 121);
    const old = h.context.startAutoEvent();
    await flush();
    const stale = h.clock.history.at(-1).callback;
    h.context.stopAutoEvent();
    assert.equal(h.clock.timers.size, 0);
    h.value('event-id-input', 555);
    const current = h.context.startAutoEvent();
    await flush();
    stale();
    await flush();
    assert.equal(h.requests.length, 2);
    assert.equal(h.nodes.get('event-auto-btn').disabled, true);
    h.context.stopAutoEvent();
    await h.advance(10000);
    await Promise.all([old, current]);
    assert.equal(h.requests.length, 2);
});

test('Stop -> Start waits for the old in-flight request and ignores its late success', async () => {
    const first = deferred();
    const h = browser({ reply: (_, count) => count === 1 ? first.promise : { success: false, message: 'Chưa mở' } });
    h.value('event-id-input', 121);
    const old = h.context.startAutoEvent();
    h.context.stopAutoEvent();
    h.value('event-id-input', 556);
    const current = h.context.startAutoEvent();
    h.context.startAutoEvent();
    await h.advance(10000);
    assert.equal(h.requests.length, 1);
    first.resolve({ success: true, message: 'Kết quả cũ' });
    await flush();
    assert.equal(h.requests.length, 2);
    assert.equal(h.requests[1].endpoint, '/eventWeb/register?eventId=556');
    assert.equal(h.nodes.get('event-auto-btn').disabled, true);
    assert.ok(!h.logs.some(log => log.message.includes('Kết quả cũ')));
    h.context.stopAutoEvent();
    await Promise.all([old, current]);
});

test('scheduled start uses the original snapshot once; cancelled schedule cannot fire later', async () => {
    const h = browser({ reply: () => ({ success: true }) });
    h.value('event-id-input', 121);
    h.value('event-date-id-input', 196);
    h.value('event-timer-input', '08:00:10');
    const scheduled = h.context.startAutoEvent();
    h.context.startAutoEvent();
    h.value('event-object-id-input', 77);
    assert.equal(h.clock.timers.size, 1);
    await h.advance(9999);
    assert.equal(h.requests.length, 0);
    await h.advance(1);
    await scheduled;
    assert.equal(h.requests.length, 1);
    assert.deepEqual(h.requests[0].data, { dateId: 196 });
    h.value('event-timer-input', '08:00:20');
    const cancelled = h.context.startAutoEvent();
    const stale = h.clock.history.at(-1).callback;
    h.context.stopAutoEvent();
    stale();
    await h.advance(20000);
    await cancelled;
    assert.equal(h.requests.length, 1);
    h.value('event-timer-input', '07:59:59');
    const tomorrow = h.context.startAutoEvent();
    assert.ok(h.clock.history.at(-1).ms > 23 * 60 * 60 * 1000);
    h.context.stopAutoEvent();
    await tomorrow;
});

test('only explicit Portal success:true stops auto, including when message contains the word lỗi', async () => {
    const results = [{ success: 'true' }, { message: 'Unknown' }, new Response(''), { success: true, message: 'Không có lỗi' }];
    const h = browser({ reply: (_, count) => results[count - 1] });
    h.value('event-id-input', 121);
    const running = h.context.startAutoEvent();
    await flush();
    await h.advance(3 * 360);
    await running;
    assert.equal(h.requests.length, 4);
    assert.equal(h.clock.timers.size, 0);
    assert.match(h.nodes.get('event-run-status').textContent, /thành công/);
});

test('Portal failures preserve error flags and use a separate cancellable backoff before normal delay', async () => {
    for (const status of [429, 500, 502, 503]) {
        const h = browser({ reply: () => new Response('{}', { status }) });
        h.value('event-id-input', 121);
        const running = h.context.startAutoEvent();
        await flush();
        assert.equal(h.clock.history.at(-1).ms, 2500);
        await h.advance(2500);
        assert.equal(h.requests.length, 1);
        assert.equal(h.clock.history.at(-1).ms, 360);
        await h.advance(360);
        assert.equal(h.requests.length, 2);
        h.context.stopAutoEvent();
        await running;
        assert.equal(h.clock.timers.size, 0);
    }
});

test('event auth refresh retries the same payload; Stop during refresh prevents an old retry', async () => {
    for (const stopDuringRefresh of [false, true]) {
        const login = deferred();
        const requests = [];
        const h = browser({ fetch: async (url, options) => {
            if (url === '/api/user/login') return login.promise;
            assert.equal(url, '/api/gateway');
            const payload = JSON.parse(Buffer.from(JSON.parse(options.body).p, 'base64').toString());
            requests.push(payload);
            return requests.length === 1 ? new Response('{}', { status: 401 })
                : new Response('{"success":true,"message":"Refreshed"}');
        } });
        h.context.client.saveCredentials('student-A', 'test-password');
        h.value('event-id-input', 121);
        h.value('event-date-id-input', 196);
        const running = h.context.startAutoEvent();
        await flush();
        if (stopDuringRefresh) h.context.stopAutoEvent();
        login.resolve(new Response('{"success":true,"token":"refreshed-token"}'));
        await running;
        assert.equal(requests.length, stopDuringRefresh ? 1 : 2);
        if (!stopDuringRefresh) {
            assert.equal(requests[1].token, 'refreshed-token');
            assert.deepEqual(requests[1].data, { dateId: 196 });
        }
    }
});

test('drafts restore valid delays per account/tab; invalid or missing ranges use 360/800', () => {
    const h = browser();
    h.context.restoreEventFormState();
    assert.equal(h.nodes.get('event-id-input').value, '');
    assert.equal(h.nodes.get('event-retry-input').value, '0');
    assert.equal(h.nodes.get('event-delay-min-input').value, '360');
    assert.equal(h.nodes.get('event-delay-max-input').value, '800');
    h.value('event-id-input', 121);
    h.value('event-date-id-input', 196);
    h.value('event-delay-min-input', 1000);
    h.value('event-delay-max-input', 2000);
    h.context.saveEventFormState();
    const reloaded = browser({ session: h.session });
    reloaded.context.restoreEventFormState();
    assert.deepEqual(plain(reloaded.context.getEventData()).payload, { dateId: 196 });
    assert.equal(reloaded.nodes.get('event-delay-min-input').value, '1000');
    assert.equal(reloaded.nodes.get('event-delay-max-input').value, '2000');
    reloaded.context.client.studentInfo = { maSinhVien: 'student-B' };
    reloaded.context.restoreEventFormState();
    assert.equal(reloaded.nodes.get('event-id-input').value, '');
    for (const range of [{}, { delayMin: '20' }, { delayMax: '999' }, { delayMin: '0', delayMax: '800' }, { delayMin: '801', delayMax: '800' }, { v: 2, delayMin: '360', delayMax: '560' }]) {
        h.session.setItem('dkhp_event_form_state:student-A', JSON.stringify({ eventId: '121', ...range }));
        h.context.restoreEventFormState();
        assert.equal(h.nodes.get('event-delay-min-input').value, '360');
        assert.equal(h.nodes.get('event-delay-max-input').value, '800');
    }
    h.session.setItem('dkhp_event_form_state:student-A', '{broken');
    h.context.restoreEventFormState();
    assert.equal(h.nodes.get('event-id-input').value, '');
});

test('cancellation only validates eventId and duplicate manual clicks are serialized', async () => {
    const response = deferred();
    const h = browser({ reply: () => response.promise });
    h.value('event-id-input', 121);
    h.value('event-object-id-input', '');
    h.value('event-date-id-input', 'bad');
    const cancel = h.context.handleCancelEvent();
    h.context.handleCancelEvent();
    h.context.handleRegisterEvent();
    h.context.startAutoEvent();
    assert.equal(h.requests.length, 1);
    assert.equal(h.requests[0].method, 'DELETE');
    assert.equal(h.requests[0].endpoint, '/eventWeb/cancel/121');
    response.resolve({ success: true, message: 'Đã hủy thành công' });
    await cancel;
    assert.equal(h.nodes.get('event-auto-btn').disabled, false);
    assert.equal(h.logs.at(-1).type, 'error');
    assert.equal(h.toasts.at(-1).type, 'error');
});

test('event logs/toasts redact secrets and escape Portal HTML; drafts contain no credentials', async () => {
    const h = browser({ reply: () => ({ success: false, message: '<img src=x> test-token test-password Bearer other-secret token=unknown-secret' }) });
    h.context.client.saveCredentials('student-A', 'test-password');
    h.value('event-id-input', 121);
    await h.context.handleRegisterEvent();
    const output = JSON.stringify([...h.logs, ...h.toasts]);
    for (const secret of ['test-token', 'test-password', 'other-secret', 'unknown-secret', '<img']) assert.ok(!output.includes(secret));
    assert.ok(output.includes('&lt;img'));
    const draft = h.session.getItem('dkhp_event_form_state:student-A');
    assert.ok(!/token|password|credentials/.test(draft));
});

test('event auto keeps its single retry through a simulated 30-minute Portal outage', async () => {
    const outageEnd = new Date(2026, 10, 28, 8, 30, 0).getTime();
    const h = browser({ reply: () => h.clock.now < outageEnd
        ? new Response('<html>Unavailable</html>', { status: 503 }) : { success: true, message: 'Recovered' } });
    h.value('event-id-input', 121);
    h.value('event-retry-input', 1);
    const running = h.context.startAutoEvent();
    await flush();
    await h.advance(30 * 60 * 1000 + 10000);
    await running;
    assert.ok(h.requests.length > 300);
    assert.match(h.nodes.get('event-run-status').textContent, /thành công.*1\/1/);
    assert.equal(h.clock.timers.size, 0);
});

test('event recovery retries login until Portal recovers, then resumes the original event payload', async () => {
    const actions = [];
    let logins = 0;
    const h = browser({ fetch: async (url, options) => {
        if (url === '/api/user/login') {
            actions.push('login');
            logins++;
            if (logins === 1) throw new Error('dial tcp: i/o timeout');
            if (logins === 2) return new Response('{}', { status: 504 });
            return new Response('{"success":true,"token":"fresh-token"}');
        }
        const payload = JSON.parse(Buffer.from(JSON.parse(options.body).p, 'base64').toString());
        actions.push(payload);
        return new Response(payload.token === 'fresh-token' ? '{"success":true}' : '{}',
            { status: payload.token === 'fresh-token' ? 200 : 401 });
    } });
    h.context.client.saveCredentials('student-A', 'test-password');
    h.value('event-id-input', 121);
    h.value('event-date-id-input', 196);
    h.value('event-retry-input', 1);
    const running = h.context.startAutoEvent();
    await flush();
    await h.advance(15000);
    await running;
    assert.equal(logins, 3);
    assert.equal(actions.length, 5);
    assert.deepEqual(actions.slice(1, 4), ['login', 'login', 'login']);
    assert.deepEqual(actions.at(-1).data, { dateId: 196 });
    assert.equal(actions.at(-1).token, 'fresh-token');
    assert.match(h.nodes.get('event-run-status').textContent, /thành công.*1\/1/);
    assert.ok(h.logs.some(log => log.message.includes('Đang đăng nhập lại')));
});

test('event auth stops with a useful status for missing credentials or a rejected password', async () => {
    for (const remember of [false, true]) {
        let loginCalls = 0;
        const h = browser({ fetch: async url => {
            if (url === '/api/user/login') loginCalls++;
            return new Response('{"success":false}', { status: 401 });
        } });
        if (remember) h.context.client.saveCredentials('student-A', 'wrong-password');
        h.value('event-id-input', 121);
        await h.context.startAutoEvent();
        assert.equal(loginCalls, remember ? 1 : 0);
        assert.match(h.nodes.get('event-run-status').textContent, /Cần đăng nhập lại/);
        assert.equal(h.nodes.get('event-auto-btn').disabled, false);
        assert.equal(h.clock.timers.size, 0);
    }
});

test('a delayed login refresh displays recovery status; Stop cancels the following backoff', async () => {
    const login = deferred();
    const h = browser({ fetch: async url => url === '/api/user/login'
        ? login.promise : new Response('{}', { status: 401 }) });
    h.context.client.saveCredentials('student-A', 'test-password');
    h.value('event-id-input', 121);
    const running = h.context.startAutoEvent();
    await flush();
    assert.match(h.nodes.get('event-run-status').textContent, /Đang đăng nhập lại.*20 giây/);
    login.resolve(new Response('{}', { status: 503 }));
    await flush();
    assert.match(h.nodes.get('event-run-status').textContent, /thử lại sau/);
    h.context.stopAutoEvent();
    await running;
    assert.equal(h.clock.timers.size, 0);
});

test('Portal rate limits respect Retry-After without spending the event retry budget', async () => {
    const h = browser({ reply: (_, count) => count === 1
        ? new Response('{}', { status: 429, headers: { 'Retry-After': '10' } }) : { success: true } });
    h.value('event-id-input', 121);
    h.value('event-retry-input', 1);
    const running = h.context.startAutoEvent();
    await flush();
    assert.equal(h.clock.history.at(-1).ms, 10000);
    await h.advance(10400);
    await running;
    assert.equal(h.requests.length, 2);
    assert.match(h.nodes.get('event-run-status').textContent, /thành công.*1\/1/);
});

test('a late 401 from the old token reuses the refreshed token without another login', async () => {
    const late = deferred();
    let logins = 0;
    const h = browser({ fetch: async (url, options) => {
        if (url === '/api/user/login') {
            logins++;
            return new Response('{"success":true,"token":"fresh"}');
        }
        const payload = JSON.parse(Buffer.from(JSON.parse(options.body).p, 'base64').toString());
        if (payload.token === 'fresh') return new Response('{"success":true}');
        if (payload.endpoint.endsWith('eventId=2')) return late.promise;
        return new Response('{}', { status: 401 });
    } });
    h.context.client.saveCredentials('student-A', 'test-password');
    const second = h.context.client.registerEvent(2);
    assert.equal((await h.context.client.registerEvent(1)).success, true);
    late.resolve(new Response('{}', { status: 401 }));
    assert.equal((await second).success, true);
    assert.equal(logins, 1);
});

test('simultaneous expired requests share one login refresh', async () => {
    const login = deferred();
    let logins = 0;
    const h = browser({ fetch: async (url, options) => {
        if (url === '/api/user/login') {
            logins++;
            return login.promise;
        }
        const payload = JSON.parse(Buffer.from(JSON.parse(options.body).p, 'base64').toString());
        return new Response(payload.token === 'fresh' ? '{"success":true}' : '{}',
            { status: payload.token === 'fresh' ? 200 : 401 });
    } });
    h.context.client.saveCredentials('student-A', 'test-password');
    const pending = Array.from({ length: 60 }, (_, i) => h.context.client.registerEvent(i + 1));
    await flush();
    assert.equal(logins, 1);
    login.resolve(new Response('{"success":true,"token":"fresh"}'));
    const results = await Promise.all(pending);
    assert.equal(results.filter(result => result.success).length, 60);
    assert.equal(logins, 1);
});

test('an expired-token JSON response with HTTP 200 also refreshes the session', async () => {
    let logins = 0;
    const h = browser({ fetch: async (url, options) => {
        if (url === '/api/user/login') {
            logins++;
            return new Response('{"success":true,"token":"fresh"}');
        }
        const payload = JSON.parse(Buffer.from(JSON.parse(options.body).p, 'base64').toString());
        return new Response(JSON.stringify(payload.token === 'fresh'
            ? { success: true } : { success: false, message: 'Token đã hết hạn' }));
    } });
    h.context.client.saveCredentials('student-A', 'test-password');
    assert.equal((await h.context.client.registerEvent(121, 196)).success, true);
    assert.equal(logins, 1);
});

test('successful registration renders UTH ticket card from getInfo and cancel restores registration form', async () => {
    let registered = false;
    const h = browser({
        reply: (payload) => {
            if (payload.endpoint === '/notification/getNote') {
                return {
                    success: true,
                    body: [{
                        tieuDe: 'Đang có sự kiện mới chờ đăng ký',
                        noiDung: "<a href='/event/122'>Đăng ký khám sức khỏe định kỳ sinh viên năm học 2026 - 2027</a>"
                    }]
                };
            }
            if (payload.endpoint === '/eventWeb/getDetail/122') {
                return {
                    success: true,
                    body: {
                        tenSuKien: 'Đăng ký khám sức khỏe định kỳ sinh viên năm học 2026 - 2027',
                        diaDiem: 'Giảng đường Võ Oanh',
                        diaChi: 'số 2, đường Võ Oanh, P. Thạnh Mỹ Tây, TP. HCM'
                    }
                };
            }
            if (payload.endpoint === '/eventWeb/getDate?eventId=122') {
                return { success: true, body: [{ id: 205, date: '07/12/2026' }] };
            }
            if (payload.endpoint === '/eventWeb/getObject?eventId=122') {
                return { success: true, body: null };
            }
            if (payload.endpoint === '/eventWeb/getInfo?eventId=122') {
                return {
                    success: true,
                    body: registered ? {
                        eventName: 'Đăng ký khám sức khỏe định kỳ sinh viên năm học 2026 - 2027',
                        status: 'Đã Duyệt',
                        date: '07/12/2026',
                        startTime: '07:00:00',
                        endTime: '17:00:00',
                        location: 'Giảng đường Võ Oanh',
                        address: 'số 2, đường Võ Oanh, P. Thạnh Mỹ Tây, TP. HCM'
                    } : null
                };
            }
            if (payload.endpoint === '/eventWeb/register?eventId=122') {
                registered = true;
                return { success: true, status: 200, message: 'Đã đăng ký sự kiện thành công', body: null };
            }
            if (payload.endpoint === '/eventWeb/cancel/122') {
                registered = false;
                return { success: true, status: 200, message: 'Đã hủy đăng ký sự kiện thành công', body: null };
            }
            return { success: false, message: 'Unexpected endpoint' };
        }
    });

    await h.context.loadEventNotes(true);
    await h.context.selectEvent(122);

    // Before registering: ticket hidden, register CTA & date options visible
    assert.equal(h.nodes.get('event-registered-ticket').hidden, true);
    assert.equal(h.nodes.get('event-register-btn').hidden, false);
    assert.equal(h.nodes.get('event-dates-section').hidden, false);
    assert.equal(h.nodes.get('event-cancel-btn').textContent, 'Hủy đăng ký');

    // Register via auto loop -> syncs getInfo and renders the UTH ticket UI
    const running = h.context.startAutoEvent();
    await flush();
    await running;

    const ticket = h.nodes.get('event-registered-ticket');
    assert.equal(ticket.hidden, false);
    assert.match(ticket.innerHTML, /class="event-ticket-day">07</);
    assert.match(ticket.innerHTML, /class="event-ticket-month">DEC</);
    assert.match(ticket.innerHTML, /class="event-ticket-year">2026</);
    assert.match(ticket.innerHTML, /Đăng ký khám sức khỏe định kỳ sinh viên năm học 2026 - 2027/);
    assert.match(ticket.innerHTML, /Đã Duyệt/);
    assert.match(ticket.innerHTML, /07\/12\/2026/);
    assert.match(ticket.innerHTML, /07:00:00 — 17:00:00/);
    assert.match(ticket.innerHTML, /Giảng đường Võ Oanh/);
    assert.match(ticket.innerHTML, /số 2, đường Võ Oanh, P\. Thạnh Mỹ Tây, TP\. HCM/);

    assert.equal(h.nodes.get('event-register-btn').hidden, true);
    assert.equal(h.nodes.get('event-dates-section').hidden, true);
    assert.equal(h.nodes.get('event-detail-header').hidden, true);
    assert.equal(h.nodes.get('event-cancel-btn').textContent, 'HỦY ĐĂNG KÝ');
    assert.match(h.nodes.get('event-cancel-btn').className, /event-cancel-cta-primary/);
    assert.match(h.nodes.get('event-detail-status').textContent, /Bạn đã đăng ký sự kiện này/);
    assert.match(h.nodes.get('event-notes-list').innerHTML, /Đã ĐK/);

    // Cancel registration -> ticket disappears, registration form & CTA return
    await h.context.handleCancelEvent();
    assert.equal(ticket.hidden, true);
    assert.equal(ticket.innerHTML, '');
    assert.equal(h.nodes.get('event-register-btn').hidden, false);
    assert.equal(h.nodes.get('event-dates-section').hidden, false);
    assert.equal(h.nodes.get('event-detail-header').hidden, false);
    assert.equal(h.nodes.get('event-cancel-btn').textContent, 'Hủy đăng ký');
    assert.ok(!h.nodes.get('event-notes-list').innerHTML.includes('Đã ĐK'));
});

test('already-registered event loaded via selectEvent renders ticket immediately and escapes Portal HTML', async () => {
    const h = browser({
        reply: (payload) => {
            if (payload.endpoint === '/eventWeb/getDetail/123') {
                return { success: true, body: { tenSuKien: 'Sự kiện <script>alert(1)</script>' } };
            }
            if (payload.endpoint === '/eventWeb/getDate?eventId=123') {
                return { success: true, body: [] };
            }
            if (payload.endpoint === '/eventWeb/getObject?eventId=123') {
                return { success: true, body: [] };
            }
            if (payload.endpoint === '/eventWeb/getInfo?eventId=123') {
                return {
                    success: true,
                    body: {
                        tenSuKien: 'Sự kiện <b>An toàn</b>',
                        trangThai: 'PENDING',
                        ngayThamGia: '2026-12-07',
                        diaDiem: '<img src=x onerror=alert(1)> Hội trường'
                    }
                };
            }
            return { success: true, body: null };
        }
    });

    await h.context.selectEvent(123);
    const ticket = h.nodes.get('event-registered-ticket');
    assert.equal(ticket.hidden, false);
    assert.match(ticket.innerHTML, /07/);
    assert.match(ticket.innerHTML, /DEC/);
    assert.match(ticket.innerHTML, /2026/);
    assert.match(ticket.innerHTML, /Chờ duyệt/);
    assert.match(ticket.innerHTML, /event-ticket-status-pill pending/);
    assert.ok(!ticket.innerHTML.includes('<img'));
    assert.ok(!ticket.innerHTML.includes('<script'));
});

test('scheduled event runs 3.5-minute keep-alive and 45s pre-open warm-up, refreshing expired token before opening time', async () => {
    const startMs = new Date(2026, 10, 28, 8, 0, 0).getTime();
    let keepAliveHits = 0;
    let logins = 0;
    const registerTokens = [];
    const h = browser({
        fetch: async (url, options) => {
            if (url === '/api/user/login') {
                logins++;
                return new Response('{"success":true,"token":"fresh-before-open"}');
            }
            const payload = JSON.parse(Buffer.from(JSON.parse(options.body).p, 'base64').toString());
            if (payload.endpoint === '/dkhp/getHocPhanHocMoi?idDot=0') {
                keepAliveHits++;
                // Simulate token expiring at the 2nd keep-alive (+7 minutes) before 08:10:00
                if (keepAliveHits === 2 && payload.token === 'test-token') {
                    return new Response('{}', { status: 401 });
                }
                return new Response(JSON.stringify({ success: true, body: [] }));
            }
            if (payload.endpoint === '/eventWeb/register?eventId=121') {
                registerTokens.push({ token: payload.token, at: h.clock.now - startMs });
                return new Response(JSON.stringify({ success: true, message: 'Đăng ký thành công' }));
            }
            return new Response(JSON.stringify({ success: true, body: null }));
        }
    });
    h.context.client.saveCredentials('student-A', 'test-password');
    h.value('event-id-input', 121);
    h.value('event-date-id-input', 196);
    h.value('event-timer-input', '08:10:00');

    const running = h.context.startAutoEvent();
    // +3.5 minutes: first keep-alive ping
    await h.advance(210000);
    assert.equal(keepAliveHits, 1);
    assert.equal(logins, 0);
    assert.equal(registerTokens.length, 0);

    // +7 minutes: second keep-alive detects 401 and refreshes token BEFORE opening time
    await h.advance(210000);
    assert.equal(logins, 1);
    assert.equal(h.context.client.token, 'fresh-before-open');
    assert.equal(registerTokens.length, 0);

    // +9m15s (45s before 08:10:00): final warm-up check runs with fresh token
    await h.advance(135000);
    assert.ok(h.logs.some(l => l.message.includes('Warm-up trước 45s')));
    assert.equal(registerTokens.length, 0);

    // Reach 08:10:00: fires registration immediately with the already-refreshed token
    await h.advance(45000);
    await running;
    assert.equal(registerTokens.length, 1);
    assert.equal(registerTokens[0].token, 'fresh-before-open');
    assert.equal(registerTokens[0].at, 10 * 60 * 1000);
    assert.equal(h.clock.timers.size, 0);
});

test('stopping a long scheduled event cancels both countdown and 3.5-minute keep-alive timers', async () => {
    const h = browser();
    h.value('event-id-input', 121);
    h.value('event-timer-input', '08:30:00');
    const running = h.context.startAutoEvent();
    assert.equal(h.clock.timers.size, 2);
    h.context.stopAutoEvent();
    assert.equal(h.clock.timers.size, 0);
    await h.advance(35 * 60 * 1000);
    await running;
    assert.equal(h.requests.length, 0);
});

test('global session keep-alive pings after 3.5 minutes idle and stops cleanly on stopSessionKeepAlive', async () => {
    const h = browser({ reply: () => ({ success: true, body: [] }) });
    h.context.client.startSessionKeepAlive(210000);
    await h.advance(209999);
    assert.equal(h.requests.length, 0);
    await h.advance(1);
    assert.equal(h.requests.length, 1);
    assert.equal(h.requests[0].endpoint, '/dkhp/getHocPhanHocMoi?idDot=0');
    h.context.client.stopSessionKeepAlive();
    assert.equal(h.clock.timers.size, 0);
    await h.advance(10 * 60 * 1000);
    assert.equal(h.requests.length, 1);
});

test('loginWithToken strips Bearer prefix and quotes, clears saved password credentials, and validates profile', async () => {
    const authHeaders = [];
    const h = browser({
        fetch: async (url, options) => {
            assert.equal(url, '/api/user/getSummaryProfile');
            authHeaders.push(options.headers.Authorization);
            if (options.headers.Authorization === 'Bearer valid-jwt-token') {
                return new Response(JSON.stringify({ success: true, body: { maSinhVien: 'SV001', hoTen: 'Nguyen Van A' } }));
            }
            return new Response(JSON.stringify({ success: false, message: 'Token hết hạn' }), { status: 401 });
        }
    });
    h.context.client.saveCredentials('old-user', 'old-pass');

    const emptyRes = await h.context.client.loginWithToken('   ');
    assert.equal(emptyRes.success, false);
    assert.equal(authHeaders.length, 0);

    const okRes = await h.context.client.loginWithToken('  "Bearer valid-jwt-token"  ');
    assert.equal(okRes.success, true);
    assert.equal(authHeaders[0], 'Bearer valid-jwt-token');
    assert.equal(h.local.getItem('dkhp_token'), 'valid-jwt-token');
    assert.equal(h.local.getItem('dkhp_credentials'), null);
    assert.equal(h.context.client.studentInfo.maSinhVien, 'SV001');

    const badRes = await h.context.client.loginWithToken('Bearer expired-jwt');
    assert.equal(badRes.success, false);
    assert.equal(h.context.client.token, null);
    assert.equal(h.local.getItem('dkhp_token'), null);
});
