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
    return {
        values,
        getItem: key => values.get(key) ?? null,
        setItem: (key, value) => values.set(key, String(value)),
        removeItem: key => values.delete(key)
    };
}

function defaultPortalRouter(overrides = {}) {
    return async (payload, count) => {
        if (typeof overrides === 'function') {
            const custom = await overrides(payload, count);
            if (custom !== undefined) return custom;
        }
        const { method, endpoint } = payload;
        if (method === 'GET' && endpoint === '/notification/getNote') {
            return {
                success: true,
                status: 200,
                body: [
                    {
                        id: null,
                        tieuDe: 'Đang có sự kiện mới chờ đăng ký',
                        noiDung: "<a style='color: #008689;' href='/event/121'>Đăng ký tham gia cổ vũ Chung kết cuộc thi Tìm kiếm tài năng MC UTH 2026 MIC'S RACE 2026</a>",
                        url: null
                    }
                ]
            };
        }
        if (method === 'GET' && endpoint === '/eventWeb/getDetail/121') {
            return {
                success: true,
                status: 200,
                body: {
                    id: 121,
                    title: "Đăng ký tham gia cổ vũ Chung kết cuộc thi Tìm kiếm tài năng MC UTH 2026 MIC'S RACE 2026",
                    content: '<p>CHUNG KẾT - CUỘC THI TÌM KIẾM TÀI NĂNG MC UTH 2026</p><p>1. Đối tượng: Sinh viên chính quy UTH.</p>',
                    location: 'Hội Trường hội nhập Cơ sở 1',
                    address: 'số 2, đường Võ Oanh, P. Thạnh Mỹ Tây, TP. HCM',
                    startRegister: '27/11/2026 16:00',
                    endRegister: '28/11/2026 12:00'
                }
            };
        }
        if (method === 'GET' && endpoint === '/eventWeb/getDate?eventId=121') {
            return {
                success: true,
                status: 200,
                message: null,
                body: [{ id: 196, date: '29/11/2026' }]
            };
        }
        if (method === 'GET' && endpoint === '/eventWeb/getObject?eventId=121') {
            return {
                success: true,
                status: 200,
                message: null,
                body: []
            };
        }
        if (method === 'GET' && endpoint.startsWith('/eventWeb/getInfo?eventId=')) {
            return {
                success: true,
                status: 200,
                message: null,
                body: null
            };
        }
        if (method === 'GET' && endpoint.startsWith('/eventWeb/getDetail/')) {
            const id = Number(endpoint.split('/').pop());
            return { success: true, status: 200, body: { id, title: `Sự kiện #${id}` } };
        }
        if (method === 'GET' && endpoint.startsWith('/eventWeb/getDate?eventId=')) {
            return { success: true, status: 200, body: [{ id: 196, date: '29/11/2026' }] };
        }
        if (method === 'GET' && endpoint.startsWith('/eventWeb/getObject?eventId=')) {
            return { success: true, status: 200, body: [] };
        }
        return { success: false, message: 'Chưa mở đăng ký' };
    };
}

function browser({ reply, session = storage(), random = () => 0, fetch } = {}) {
    const portalReply = defaultPortalRouter(reply);
    const nodes = new Map([...html.matchAll(/id="([^"]+)"/g)].map(match => [match[1], {
        value: '',
        textContent: '',
        innerHTML: '',
        href: '',
        src: '',
        disabled: false,
        hidden: false,
        listeners: {},
        addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); },
        removeAttribute(attr) { this[attr] = ''; }
    }]));
    for (const match of html.matchAll(/<(?:input|button|div|span|p)\b[^>]*\bid="([^"]+)"[^>]*>/g)) {
        const tag = match[0];
        const node = nodes.get(match[1]);
        if (node) {
            node.value = tag.match(/\bvalue="([^"]*)"/)?.[1] || node.value;
            node.disabled = /\bdisabled\b/.test(tag);
            node.hidden = /\bhidden\b/.test(tag);
        }
    }
    const now = new Date(2026, 10, 28, 8, 0, 0).getTime();
    const clock = { now, timers: new Map(), history: [], next: 1 };
    const requests = [], logs = [], toasts = [];
    const local = storage(new Map([['dkhp_token', 'test-token'], ['dkhp_student', '{"maSinhVien":"student-A"}']]));
    const context = {
        localStorage: local,
        sessionStorage: session,
        window: { addEventListener() {}, location: {} },
        document: {
            getElementById: id => nodes.get(id) || null,
            querySelector: () => null,
            querySelectorAll: () => []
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
        updateStatus() {},
        playSuccessSound() {},
        confirm: () => true,
        AbortSignal,
        Response,
        console: { log() {}, warn() {}, error() {} },
        btoa, atob, encodeURIComponent, decodeURIComponent, escape, unescape,
        fetch: fetch || (async (url, options) => {
            assert.equal(url, '/api/gateway', 'Event actions only use the Cloudflare gateway');
            const payload = JSON.parse(Buffer.from(JSON.parse(options.body).p, 'base64').toString());
            requests.push({ ...payload, at: clock.now });
            const result = await portalReply(payload, requests.length);
            return result instanceof Response ? result : new Response(JSON.stringify({ r: Buffer.from(JSON.stringify(result)).toString('base64') }));
        })
    };
    vm.createContext(context);
    vm.runInContext(apiSource + '\n' + eventsSource + '\nsetupEventForm();\nthis.client = api;', context);
    return {
        context, nodes, clock, requests, logs, toasts, local, session,
        value: (id, value) => { nodes.get(id).value = String(value); },
        registerCalls: () => requests.filter(r => r.method === 'POST' && r.endpoint.startsWith('/eventWeb/register')),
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

test('auto-discovers MC UTH event 121 from getNote, loads detail/date/empty-object through Cloudflare proxy, and registers immediately without manual IDs', async () => {
    assert.ok(!html.includes('id="event-preset-select"'), 'Old manual preset dropdown must be removed');
    assert.ok(!html.includes('id="event-id-input"'), 'Old manual eventId input must be removed');

    const worker = fs.readFileSync('functions/api/[[path]].js', 'utf8');
    const { onRequest } = await import(`data:text/javascript;base64,${Buffer.from(worker).toString('base64')}`);
    const originalFetch = global.fetch;
    const upstream = [];
    const defaultRouter = defaultPortalRouter((payload) => {
        if (payload.method === 'POST' && payload.endpoint === '/eventWeb/register?eventId=121') {
            return { success: true, message: 'Đăng ký tham gia sự kiện thành công' };
        }
    });
    global.fetch = async (url, options) => {
        upstream.push({ url, options });
        const parsed = new URL(url);
        const endpoint = parsed.pathname.replace(/^\/api\/v1/, '') + parsed.search;
        const data = options.body ? JSON.parse(options.body) : null;
        const reply = await defaultRouter({ method: options.method, endpoint, data }, upstream.length);
        return new Response(JSON.stringify(reply));
    };
    try {
        const h = browser({
            fetch: (url, options) => onRequest({
                request: new Request('https://example.workers.dev' + url, options),
                params: { path: ['gateway'] },
                env: {}
            })
        });
        await h.context.loadPortalEvents();
        assert.equal(h.nodes.get('events-tab-badge').textContent, '1');
        assert.equal(h.nodes.get('events-tab-badge').hidden, false);
        assert.match(h.nodes.get('event-notes-list').innerHTML, /MC UTH 2026 MIC&#039;S RACE 2026/);
        assert.equal(h.nodes.get('event-detail-card').hidden, false);
        assert.match(h.nodes.get('event-detail-title').textContent, /MC UTH 2026/);
        assert.equal(h.nodes.get('event-dates-section').hidden, false);
        assert.match(h.nodes.get('event-dates-list').innerHTML, /29\/11\/2026/);
        assert.equal(h.nodes.get('event-objects-section').hidden, true, 'Empty getObject must hide object section');
        assert.deepEqual(plain(h.context.getEventData()), {
            eventId: 121,
            endpoint: '/eventWeb/register?eventId=121',
            payload: { dateId: 196 }
        });

        await h.context.handleRegisterEvent();
        const regCall = upstream.at(-1);
        assert.equal(regCall.url, 'https://portal.ut.edu.vn/api/v1/eventWeb/register?eventId=121');
        assert.equal(regCall.options.method, 'POST');
        assert.equal(regCall.options.headers.get('Authorization'), 'Bearer test-token');
        assert.deepEqual(JSON.parse(regCall.options.body), { dateId: 196 });
        assert.equal(h.nodes.get('event-registered-pill').hidden, false);
    } finally {
        global.fetch = originalFetch;
    }
});

test('handles events WITH objects and multiple dates, events WITHOUT dates/objects, and multiple events in getNote', async () => {
    const h = browser({
        reply: (payload) => {
            if (payload.endpoint === '/notification/getNote') {
                return {
                    success: true,
                    body: [
                        {
                            tieuDe: 'Nhắc nhở học phí',
                            noiDung: '<p>Sinh viên kiểm tra công nợ học kỳ.</p>',
                            url: null
                        },
                        {
                            tieuDe: 'Đang có sự kiện mới chờ đăng ký',
                            noiDung: '<a href="/event/130">Ngày hội việc làm UTH 2026</a> và <a href="https://portal.ut.edu.vn/event/140?src=note">Tọa đàm Khởi nghiệp</a>',
                            url: null
                        }
                    ]
                };
            }
            if (payload.endpoint === '/eventWeb/getDate?eventId=130') {
                return { success: true, body: [{ id: 201, date: '05/12/2026' }, { id: 202, date: '06/12/2026' }] };
            }
            if (payload.endpoint === '/eventWeb/getObject?eventId=130') {
                return {
                    success: true,
                    body: [
                        { id: 9, name: 'Cán bộ giảng viên' },
                        { id: 12, name: 'Sinh viên hệ đào tạo chính quy' }
                    ]
                };
            }
            if (payload.endpoint === '/eventWeb/getDate?eventId=140') {
                return { success: true, body: [] };
            }
            if (payload.endpoint === '/eventWeb/getObject?eventId=140') {
                return { success: true, body: null };
            }
            if (payload.method === 'POST') {
                return { success: true, message: 'Đã đăng ký' };
            }
        }
    });

    await h.context.loadPortalEvents();
    assert.equal(h.nodes.get('events-tab-badge').textContent, '2');
    // Auto-selects event 130, first date 201, and prefers "Sinh viên hệ đào tạo chính quy" (12)
    assert.equal(h.nodes.get('event-dates-section').hidden, false);
    assert.equal(h.nodes.get('event-objects-section').hidden, false);
    assert.deepEqual(plain(h.context.getEventData()).payload, { dateId: 201, objectId: 12 });

    // User clicks second date and another object
    h.context.selectEventDate(202);
    h.context.selectEventObject(9);
    await h.context.handleRegisterEvent();
    assert.equal(h.registerCalls().at(-1).endpoint, '/eventWeb/register?eventId=130');
    assert.deepEqual(h.registerCalls().at(-1).data, { dateId: 202, objectId: 9 });

    // User clicks event 140 (neither date nor object required)
    await h.context.selectPortalEvent(140);
    assert.equal(h.nodes.get('event-dates-section').hidden, true);
    assert.equal(h.nodes.get('event-objects-section').hidden, true);
    await h.context.handleRegisterEvent();
    assert.equal(h.registerCalls().at(-1).endpoint, '/eventWeb/register?eventId=140');
    assert.deepEqual(h.registerCalls().at(-1).data, {});
});

test('quick-open URL/ID loads event detail and rejects invalid inputs', async () => {
    const h = browser();
    for (const invalid of ['', '0', '-5', 'https://portal.ut.edu.vn/home', 'abc']) {
        h.value('event-quick-url-input', invalid);
        await h.context.handleQuickOpenEvent();
    }
    assert.equal(h.requests.length, 0);

    h.value('event-quick-url-input', 'https://portal.ut.edu.vn/event/121');
    await h.context.handleQuickOpenEvent();
    assert.deepEqual(plain(h.context.getEventData()), {
        eventId: 121,
        endpoint: '/eventWeb/register?eventId=121',
        payload: { dateId: 196 }
    });
});

test('auto-event spams continuously past 10 failures until registered or already-registered, and snapshots payload', async () => {
    let regAttempts = 0;
    const h = browser({
        reply: (payload) => {
            if (payload.endpoint === '/eventWeb/getDate?eventId=121') {
                return { success: true, body: [{ id: 196, date: '29/11/2026' }, { id: 197, date: '30/11/2026' }] };
            }
            if (payload.method === 'POST' && payload.endpoint.startsWith('/eventWeb/register')) {
                regAttempts++;
                if (regAttempts < 18) return { success: false, message: 'Chưa đến thời gian đăng ký' };
                return { success: true, message: 'Đăng ký thành công' };
            }
        }
    });
    await h.context.selectPortalEvent(121);
    const running = h.context.startAutoEvent();
    h.context.startAutoEvent();
    await flush();

    // Mutate UI selection & delays mid-run: active run must keep original snapshot (dateId=196, 250..650ms)
    h.context.selectEventDate(197);
    h.value('event-delay-min-input', 5000);
    h.value('event-delay-max-input', 6000);

    await h.advance(6000);
    await running;

    assert.equal(regAttempts, 18);
    for (const call of h.registerCalls()) {
        assert.equal(call.endpoint, '/eventWeb/register?eventId=121');
        assert.deepEqual(call.data, { dateId: 196 });
    }
    assert.match(h.nodes.get('event-run-status').textContent, /thành công.*18 lượt/);

    // Also stops immediately when Portal reports event is already registered
    const h2 = browser({
        reply: (payload) => {
            if (payload.method === 'POST') {
                return { success: false, message: 'Bạn đã đăng ký tham gia sự kiện này rồi' };
            }
        }
    });
    await h2.context.selectPortalEvent(121);
    await h2.context.startAutoEvent();
    assert.equal(h2.registerCalls().length, 1);
    assert.equal(h2.nodes.get('event-registered-pill').hidden, false);
    assert.match(h2.nodes.get('event-run-status').textContent, /thành công/);
});

test('250 and 650 ms are actual post-response delays, without overlapping slow requests', async () => {
    const first = deferred();
    let randomCalls = 0;
    let postCount = 0;
    const h = browser({
        random: () => randomCalls++ === 0 ? 0 : 0.999999,
        reply: (payload) => {
            if (payload.method === 'POST') {
                postCount++;
                if (postCount === 1) return first.promise;
                if (postCount === 2) return { success: false, message: 'Chưa mở' };
                return { success: true, message: 'Đã mở' };
            }
        }
    });
    assert.equal(h.nodes.get('event-delay-min-input').value, '250');
    assert.equal(h.nodes.get('event-delay-max-input').value, '650');
    await h.context.selectPortalEvent(121);
    const running = h.context.startAutoEvent();
    await h.advance(1200);
    assert.equal(h.registerCalls().length, 1);
    assert.equal(h.clock.timers.size, 0, 'No next timer exists before the request finishes');
    first.resolve({ success: false, message: 'Chưa mở' });
    await flush();
    assert.equal(h.clock.history.at(-1).ms, 250);
    await h.advance(249);
    assert.equal(h.registerCalls().length, 1);
    await h.advance(1);
    assert.equal(h.registerCalls().length, 2);
    assert.equal(h.clock.history.at(-1).ms, 650);
    await h.advance(649);
    assert.equal(h.registerCalls().length, 2);
    await h.advance(1);
    await running;
    assert.equal(h.registerCalls().length, 3);
    assert.equal(h.clock.timers.size, 0);
});

test('delay validation rejects blanks, fractions, nonpositive numbers and reversed ranges', async () => {
    const h = browser();
    await h.context.selectPortalEvent(121);
    for (const [min, max] of [['', 650], [0, 650], [-1, 650], [250.5, 650], ['1e2', 650], [651, 650], [250, ''], [250, 0]]) {
        h.value('event-delay-min-input', min);
        h.value('event-delay-max-input', max);
        await h.context.startAutoEvent();
    }
    assert.equal(h.registerCalls().length, 0);
});

test('Stop cancels delay and Stop -> Start waits for old in-flight request while ignoring late success', async () => {
    const first = deferred();
    let postCount = 0;
    const h = browser({
        reply: (payload) => {
            if (payload.method === 'POST') {
                postCount++;
                return postCount === 1 ? first.promise : { success: false, message: 'Chưa mở' };
            }
        }
    });
    await h.context.selectPortalEvent(121);
    const old = h.context.startAutoEvent();
    h.context.stopAutoEvent();
    await h.context.selectPortalEvent(556);
    const current = h.context.startAutoEvent();
    await h.advance(10000);
    assert.equal(h.registerCalls().length, 1);
    first.resolve({ success: true, message: 'Kết quả cũ' });
    await flush();
    assert.equal(h.registerCalls().length, 2);
    assert.equal(h.registerCalls()[1].endpoint, '/eventWeb/register?eventId=556');
    assert.ok(!h.logs.some(log => log.message.includes('Kết quả cũ')));
    h.context.stopAutoEvent();
    await Promise.all([old, current]);
});

test('scheduled start uses snapshot once; cancelled schedule cannot fire later', async () => {
    const h = browser({
        reply: (payload) => {
            if (payload.method === 'POST') return { success: true };
        }
    });
    await h.context.selectPortalEvent(121);
    h.value('event-timer-input', '08:00:10');
    const scheduled = h.context.startAutoEvent();
    assert.equal(h.clock.timers.size, 1);
    await h.advance(9999);
    assert.equal(h.registerCalls().length, 0);
    await h.advance(1);
    await scheduled;
    assert.equal(h.registerCalls().length, 1);
    assert.deepEqual(h.registerCalls()[0].data, { dateId: 196 });

    h.value('event-timer-input', '08:00:20');
    const cancelled = h.context.startAutoEvent();
    const stale = h.clock.history.at(-1).callback;
    h.context.stopAutoEvent();
    stale();
    await h.advance(20000);
    await cancelled;
    assert.equal(h.registerCalls().length, 1);
});

test('event auto recovers through a simulated 30-minute Portal outage, 429 Retry-After, and 401 token refresh', async () => {
    const outageEnd = new Date(2026, 10, 28, 8, 30, 0).getTime();
    const h = browser({
        reply: (payload) => {
            if (payload.method !== 'POST') return undefined;
            return h.clock.now < outageEnd
                ? new Response('<html>Unavailable</html>', { status: 503 })
                : { success: true, message: 'Recovered' };
        }
    });
    await h.context.selectPortalEvent(121);
    const running = h.context.startAutoEvent();
    await flush();
    await h.advance(30 * 60 * 1000 + 10000);
    await running;
    assert.ok(h.registerCalls().length > 300);
    assert.match(h.nodes.get('event-run-status').textContent, /thành công/);

    // 429 Retry-After
    let rateCount = 0;
    const h429 = browser({
        reply: (payload) => {
            if (payload.method !== 'POST') return undefined;
            return ++rateCount === 1
                ? new Response('{}', { status: 429, headers: { 'Retry-After': '10' } })
                : { success: true };
        }
    });
    await h429.context.selectPortalEvent(121);
    const run429 = h429.context.startAutoEvent();
    await flush();
    assert.equal(h429.clock.history.at(-1).ms, 10000);
    await h429.advance(10300);
    await run429;
    assert.equal(h429.registerCalls().length, 2);

    // 401 refresh recovery
    let logins = 0;
    const defaultRouter = defaultPortalRouter();
    const hAuth = browser({
        fetch: async (url, options) => {
            if (url === '/api/user/login') {
                logins++;
                return logins < 2
                    ? new Response('{}', { status: 503 })
                    : new Response('{"success":true,"token":"fresh-token"}');
            }
            const payload = JSON.parse(Buffer.from(JSON.parse(options.body).p, 'base64').toString());
            if (payload.method !== 'POST') {
                const res = await defaultRouter(payload, 1);
                return new Response(JSON.stringify({ r: Buffer.from(JSON.stringify(res)).toString('base64') }));
            }
            return new Response(payload.token === 'fresh-token' ? '{"success":true}' : '{}', {
                status: payload.token === 'fresh-token' ? 200 : 401
            });
        }
    });
    hAuth.context.client.saveCredentials('student-A', 'test-password');
    await hAuth.context.selectPortalEvent(121);
    const runAuth = hAuth.context.startAutoEvent();
    await flush();
    await hAuth.advance(15000);
    await runAuth;
    assert.equal(logins, 2);
    assert.match(hAuth.nodes.get('event-run-status').textContent, /thành công/);
});

test('cancellation uses selected eventId, logs/toasts/notes escape HTML & redact secrets, and simultaneous 401s share one login', async () => {
    const h = browser({
        reply: (payload) => {
            if (payload.endpoint === '/notification/getNote') {
                return {
                    success: true,
                    body: [{
                        tieuDe: '<b>Thông báo</b> <img src=x onerror=alert(1)>',
                        noiDung: "<a href='/event/121'><script>alert(1)</script>MC UTH</a>"
                    }]
                };
            }
            if (payload.method === 'POST') {
                return { success: false, message: '<img src=x> test-token test-password Bearer other-secret token=unknown-secret' };
            }
            if (payload.method === 'DELETE') {
                return { success: true, message: 'Đã hủy' };
            }
        }
    });
    h.context.client.saveCredentials('student-A', 'test-password');
    await h.context.loadPortalEvents();
    assert.ok(!h.nodes.get('event-notes-list').innerHTML.includes('<script>'));
    assert.ok(!h.nodes.get('event-notes-list').innerHTML.includes('<img'));

    await h.context.handleRegisterEvent();
    const output = JSON.stringify([...h.logs, ...h.toasts]);
    for (const secret of ['test-token', 'test-password', 'other-secret', 'unknown-secret', '<img']) {
        assert.ok(!output.includes(secret));
    }

    await h.context.handleCancelEvent();
    const delCall = h.requests.at(-1);
    assert.equal(delCall.method, 'DELETE');
    assert.equal(delCall.endpoint, '/eventWeb/cancel/121');

    // Simultaneous 401 refresh deduplication
    const login = deferred();
    let logins = 0;
    const hShared = browser({
        fetch: async (url, options) => {
            if (url === '/api/user/login') {
                logins++;
                return login.promise;
            }
            const payload = JSON.parse(Buffer.from(JSON.parse(options.body).p, 'base64').toString());
            return new Response(payload.token === 'fresh' ? '{"success":true}' : '{}', {
                status: payload.token === 'fresh' ? 200 : 401
            });
        }
    });
    hShared.context.client.saveCredentials('student-A', 'test-password');
    const pending = Array.from({ length: 30 }, (_, i) => hShared.context.client.registerEvent(i + 1));
    await flush();
    assert.equal(logins, 1);
    login.resolve(new Response('{"success":true,"token":"fresh"}'));
    const results = await Promise.all(pending);
    assert.equal(results.filter(r => r.success).length, 30);
    assert.equal(logins, 1);
});
