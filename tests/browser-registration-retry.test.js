const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

test('Step 2 keeps its retry budget and selected classes through a Portal outage', async () => {
    const source = fs.readFileSync('public/js/app.js', 'utf8');
    const start = source.indexOf('async function runStep2LiveAutoRegister()');
    const end = source.indexOf('\nfunction stopStep2AutoRegister()', start);
    const groups = [{ maHocPhan: 'A', tenHocPhan: 'Course', classIds: ['123'], type: 'main', status: 'waiting' }];
    let calls = 0;
    const context = {
        _activeCourseGroups: groups, _step2ModalLoopCount: 1, _step2AutoRegisterRunning: false,
        _spamRequestCount: 0, document: { getElementById: () => null },
        api: {
            registerMainClass: async () => ++calls < 4
                ? { success: false, isServerError: true, statusCode: 500 }
                : { success: true }, getCredentials: () => ({ username: 'user', password: 'password' })
        },
        setTimeout: callback => callback(), addStep2ModalLog() { }, updateCourseSpamMsg() { },
        showToast() { }, getRandomSpamDelay: () => 1
    };
    vm.createContext(context);
    vm.runInContext(source.slice(start, end), context);
    await context.runStep2LiveAutoRegister();
    assert.equal(calls, 4);
    assert.equal(groups[0].status, 'success');
    assert.equal(groups[0].successfulClassId, '123');
});

test('Portal 401 preserves the browser session when relogin fails', async () => {
    const source = fs.readFileSync('public/js/api.js', 'utf8');
    const values = new Map([['dkhp_token', 'old-token']]);
    const storage = { getItem: key => values.get(key) || null, setItem: (key, value) => values.set(key, value), removeItem: key => values.delete(key) };
    const context = {
        localStorage: storage, window: { location: { href: 'unchanged' } },
        fetch: async () => new Response('{"message":"expired"}', { status: 401 }),
        AbortSignal, Response, console, btoa, atob, encodeURIComponent, decodeURIComponent, escape, unescape
    };
    vm.createContext(context);
    vm.runInContext(source + '\nthis.client = api;', context);
    const result = await context.client.request('POST', '/dkhp/test');
    assert.equal(result.isUnauthorized, true);
    assert.equal(values.get('dkhp_token'), 'old-token');
    assert.equal(context.window.location.href, 'unchanged');
});

test('Portal requests resume after a later successful automatic login', async () => {
    const source = fs.readFileSync('public/js/api.js', 'utf8');
    const credentials = btoa(encodeURIComponent(JSON.stringify({ username: 'student', password: 'secret' })));
    const values = new Map([['dkhp_token', 'old-token'], ['dkhp_credentials', credentials]]);
    const storage = { getItem: key => values.get(key) || null, setItem: (key, value) => values.set(key, value), removeItem: key => values.delete(key) };
    let loginCalls = 0;
    const context = {
        localStorage: storage, window: { location: { href: 'unchanged' } },
        fetch: async (url, options) => {
            if (url.endsWith('/user/login')) {
                loginCalls++;
                return loginCalls === 1 ? new Response('{}', { status: 500 })
                    : new Response(JSON.stringify({ success: true, token: 'new-token' }));
            }
            return options.headers.Authorization === 'Bearer new-token'
                ? new Response(JSON.stringify({ success: true }))
                : new Response('{}', { status: 401 });
        },
        AbortSignal, Response, console: { error() { }, warn() { }, log() { } }, btoa, atob, encodeURIComponent, decodeURIComponent, escape, unescape
    };
    vm.createContext(context);
    vm.runInContext(source + '\nthis.client = api;', context);
    assert.equal((await context.client.request('POST', '/dkhp/test')).isUnauthorized, true);
    assert.equal((await context.client.request('POST', '/dkhp/test')).success, true);
    assert.equal(values.get('dkhp_token'), 'new-token');
});

test('Cloudflare gateway and browser recover after a simulated 30-minute Portal outage', async () => {
    const workerSource = fs.readFileSync('functions/api/[[path]].js', 'utf8');
    const { onRequest } = await import(`data:text/javascript;base64,${Buffer.from(workerSource).toString('base64')}`);
    const apiSource = fs.readFileSync('public/js/api.js', 'utf8');
    const appSource = fs.readFileSync('public/js/app.js', 'utf8');
    const start = appSource.indexOf('async function runStep2LiveAutoRegister()');
    const end = appSource.indexOf('\nfunction stopStep2AutoRegister()', start);
    const groups = [{ maHocPhan: 'A', tenHocPhan: 'Course', classIds: ['123'], type: 'main', status: 'waiting' }];
    const values = new Map([['dkhp_token', 'token']]);
    const storage = { getItem: key => values.get(key) || null, setItem: (key, value) => values.set(key, value), removeItem: key => values.delete(key) };
    const originalFetch = global.fetch;
    let elapsed = 0;
    let portalCalls = 0;
    let gatewayCalls = 0;
    try {
        global.fetch = async (url, options) => {
            assert.equal(url, 'https://portal.ut.edu.vn/api/v1/dkhp/dangKyLopHocPhan?idLopHocPhan=123');
            assert.equal(options.headers.get('Authorization'), 'Bearer token');
            portalCalls++;
            return elapsed < 30 * 60 * 1000
                ? new Response(JSON.stringify({ success: false, message: 'Portal unavailable' }), { status: 500 })
                : new Response(JSON.stringify({ success: true, message: 'Registered' }));
        };
        const context = {
            localStorage: storage, window: { location: {} }, AbortSignal, Response, console,
            btoa, atob, encodeURIComponent, decodeURIComponent, escape, unescape,
            fetch: async (url, options) => {
                assert.equal(url, '/api/gateway');
                gatewayCalls++;
                const request = new Request('https://example.workers.dev' + url, options);
                return onRequest({ request, params: { path: ['gateway'] }, env: {} });
            },
            _activeCourseGroups: groups, _step2ModalLoopCount: 1, _step2AutoRegisterRunning: false,
            _spamRequestCount: 0, document: { getElementById: () => null },
            setTimeout: (callback, ms) => { elapsed += ms; callback(); },
            addStep2ModalLog() { }, updateCourseSpamMsg() { }, showToast() { }, getRandomSpamDelay: () => 1
        };
        vm.createContext(context);
        vm.runInContext(apiSource + '\n' + appSource.slice(start, end), context);
        await context.runStep2LiveAutoRegister();
        assert.ok(elapsed >= 30 * 60 * 1000);
        assert.equal(portalCalls, 363);
        assert.equal(gatewayCalls, portalCalls);
        assert.equal(groups[0].status, 'success');
        assert.equal(groups[0].successfulClassId, '123');
    } finally {
        global.fetch = originalFetch;
    }
});

test('60 browser sessions recover independently after a simulated 30-minute outage', async () => {
    const workerSource = fs.readFileSync('functions/api/[[path]].js', 'utf8');
    const { onRequest } = await import(`data:text/javascript;base64,${Buffer.from(workerSource).toString('base64')}`);
    const apiSource = fs.readFileSync('public/js/api.js', 'utf8');
    const appSource = fs.readFileSync('public/js/app.js', 'utf8');
    const start = appSource.indexOf('async function runStep2LiveAutoRegister()');
    const end = appSource.indexOf('\nfunction stopStep2AutoRegister()', start);
    const elapsed = Array(60).fill(0);
    const calls = Array(60).fill(0);
    const originalFetch = global.fetch;
    try {
        global.fetch = async (url, options) => {
            const token = options.headers.get('Authorization');
            const user = Number(token.replace('Bearer user-', ''));
            assert.ok(Number.isInteger(user) && user >= 0 && user < 60);
            assert.equal(new URL(url).searchParams.get('idLopHocPhan'), String(100000 + user));
            calls[user]++;
            return elapsed[user] < 30 * 60 * 1000
                ? new Response('{"success":false}', { status: 500 })
                : new Response('{"success":true}');
        };
        await Promise.all(Array.from({ length: 60 }, async (_, user) => {
            const groups = [{ maHocPhan: 'A', tenHocPhan: 'Course', classIds: [String(100000 + user)], type: 'main', status: 'waiting' }];
            const values = new Map([['dkhp_token', `user-${user}`]]);
            const context = {
                localStorage: { getItem: key => values.get(key) || null, setItem: (key, value) => values.set(key, value), removeItem: key => values.delete(key) },
                window: { location: {} }, AbortSignal, Response, console,
                btoa, atob, encodeURIComponent, decodeURIComponent, escape, unescape,
                fetch: async (url, options) => onRequest({ request: new Request('https://example.workers.dev' + url, options), params: { path: ['gateway'] }, env: {} }),
                _activeCourseGroups: groups, _step2ModalLoopCount: 1, _step2AutoRegisterRunning: false,
                _spamRequestCount: 0, document: { getElementById: () => null },
                setTimeout: (callback, ms) => { elapsed[user] += ms; callback(); },
                addStep2ModalLog() { }, updateCourseSpamMsg() { }, showToast() { }, getRandomSpamDelay: () => 1
            };
            vm.createContext(context);
            vm.runInContext(apiSource + '\n' + appSource.slice(start, end), context);
            await context.runStep2LiveAutoRegister();
            assert.equal(groups[0].status, 'success');
            assert.equal(groups[0].successfulClassId, String(100000 + user));
            assert.equal(calls[user], 363);
        }));
    } finally {
        global.fetch = originalFetch;
    }
});

test('20 logged-in users start one registration each at the same scheduled time', async () => {
    const workerSource = fs.readFileSync('functions/api/[[path]].js', 'utf8');
    const { onRequest } = await import(`data:text/javascript;base64,${Buffer.from(workerSource).toString('base64')}`);
    const apiSource = fs.readFileSync('public/js/api.js', 'utf8');
    const originalFetch = global.fetch;
    let active = 0;
    let maxActive = 0;
    const registered = new Set();
    let release;
    const scheduledTime = new Promise(resolve => { release = resolve; });
    try {
        global.fetch = async (url, options) => {
            const target = new URL(url);
            if (target.pathname.endsWith('/user/login')) {
                const credentials = JSON.parse(Buffer.from(options.body).toString());
                return new Response(JSON.stringify({ success: true, token: `token-${credentials.username}` }));
            }
            if (target.pathname.endsWith('/user/getSummaryProfile')) {
                return new Response(JSON.stringify({ success: true, body: { maSinhVien: 'student' } }));
            }
            assert.ok(target.pathname.endsWith('/dkhp/dangKyLopHocPhan'));
            const classId = target.searchParams.get('idLopHocPhan');
            const token = options.headers.get('Authorization');
            assert.equal(token, `Bearer token-user${classId}`);
            active++;
            maxActive = Math.max(maxActive, active);
            await new Promise(resolve => setTimeout(resolve, 50));
            active--;
            registered.add(classId);
            return new Response('{"success":true,"message":"Registered"}');
        };
        const users = Array.from({ length: 20 }, (_, user) => {
            const values = new Map();
            const context = {
                localStorage: { getItem: key => values.get(key) || null, setItem: (key, value) => values.set(key, value), removeItem: key => values.delete(key) },
                window: { location: {} }, AbortSignal, Response, console,
                btoa, atob, encodeURIComponent, decodeURIComponent, escape, unescape,
                fetch: async (url, options) => onRequest({ request: new Request('https://example.workers.dev' + url, options), params: { path: url.slice('/api/'.length).split('/') }, env: {} })
            };
            vm.createContext(context);
            vm.runInContext(apiSource + '\nthis.client = api;', context);
            return context.client;
        });
        const logins = await Promise.all(users.map((client, user) => client.login(`user${user}`, 'test-password')));
        assert.equal(logins.filter(result => result.success).length, 20);
        const registrations = users.map(async (client, user) => {
            await scheduledTime;
            return client.registerMainClass(String(user));
        });
        release();
        const results = await Promise.all(registrations);
        assert.equal(results.filter(result => result.success).length, 20);
        assert.equal(registered.size, 20);
        assert.ok(maxActive > 1, `expected concurrent upstream requests, got ${maxActive}`);
    } finally {
        global.fetch = originalFetch;
    }
});

test('Step 2 spam NEVER stops on "Lớp học phần không cho phép đăng ký" or full/conflict errors, and stops ONLY on success or already-registered', async () => {
    const apiSource = fs.readFileSync('public/js/api.js', 'utf8');
    const appSource = fs.readFileSync('public/js/app.js', 'utf8');
    const start = appSource.indexOf('async function runStep2LiveAutoRegister()');
    const end = appSource.indexOf('\nfunction stopStep2AutoRegister()', start);

    const groups = [
        { maHocPhan: 'HP_ALREADY', tenHocPhan: 'Môn đã ĐK sẵn', classIds: ['219010', '219011'], type: 'main', status: 'waiting' },
        { maHocPhan: 'HP_LOCKED', tenHocPhan: 'Môn chưa mở cổng', classIds: ['219016'], type: 'main', status: 'waiting' }
    ];
    const classCalls = new Map();
    const nonTerminalMessages = [
        'Lớp học phần không cho phép đăng ký',
        'Lớp học phần đã đầy',
        'Chưa đến thời gian đăng ký',
        'Trùng lịch học với lớp học phần đã đăng ký'
    ];

    const context = {
        localStorage: { getItem: key => key === 'dkhp_token' ? 'tok' : null, setItem() { }, removeItem() { } },
        window: { location: {} }, AbortSignal, Response, console,
        btoa, atob, encodeURIComponent, decodeURIComponent, escape, unescape,
        fetch: async (_url, options) => {
            const payload = JSON.parse(Buffer.from(JSON.parse(options.body).p, 'base64').toString());
            const id = new URL('https://portal.ut.edu.vn' + payload.endpoint).searchParams.get('idLopHocPhan');
            const n = (classCalls.get(id) || 0) + 1;
            classCalls.set(id, n);
            if (id === '219010') {
                return new Response(JSON.stringify({
                    r: Buffer.from(JSON.stringify({
                        success: false,
                        message: 'Học phần đã được đăng ký'
                    })).toString('base64')
                }));
            }
            if (id === '219016') {
                const body = n < 25
                    ? { success: false, message: nonTerminalMessages[(n - 1) % nonTerminalMessages.length] }
                    : { success: true, message: 'Đăng ký lớp học phần thành công' };
                return new Response(JSON.stringify({ r: Buffer.from(JSON.stringify(body)).toString('base64') }));
            }
            throw new Error(`Unexpected request for backup class ${id}`);
        },
        _activeCourseGroups: groups,
        _step2ModalLoopCount: 1,
        _step2AutoRegisterRunning: false,
        _spamRequestCount: 0,
        document: { getElementById: () => null },
        setTimeout: callback => callback(),
        addStep2ModalLog() { },
        updateCourseSpamMsg() { },
        showToast() { },
        getRandomSpamDelay: () => 1
    };
    vm.createContext(context);
    vm.runInContext(apiSource + '\n' + appSource.slice(start, end), context);
    await context.runStep2LiveAutoRegister();

    assert.equal(classCalls.get('219010'), 1, 'Course already registered stops immediately after 1 check');
    assert.equal(classCalls.get('219011'), undefined, 'Backup class of already-registered course is never spammed');
    assert.equal(classCalls.get('219016'), 25, 'Locked class keeps spamming past 1 and 10 loops until registered');
    assert.equal(groups[0].status, 'success');
    assert.equal(groups[1].status, 'success');
});

test('Tab 2 runLocalRegisterLoop keeps spamming hidden classes on "Lớp học phần không cho phép đăng ký" even when loop=1, and stops on success / already-registered', async () => {
    const apiSource = fs.readFileSync('public/js/api.js', 'utf8');
    const appSource = fs.readFileSync('public/js/app.js', 'utf8');
    const start = appSource.indexOf('async function runLocalRegisterLoop(');
    const end = appSource.indexOf('\nfunction stopAutoRegisterLocally(', start);

    const calls = new Map();
    const logs = [];
    const textarea = { value: '219016\n219017\n219088' };
    const context = {
        localStorage: { getItem: key => key === 'dkhp_token' ? 'tok' : null, setItem() { }, removeItem() { } },
        window: { location: {} }, AbortSignal, Response, console,
        btoa, atob, encodeURIComponent, decodeURIComponent, escape, unescape,
        fetch: async (_url, options) => {
            const payload = JSON.parse(Buffer.from(JSON.parse(options.body).p, 'base64').toString());
            const id = new URL('https://portal.ut.edu.vn' + payload.endpoint).searchParams.get('idLopHocPhan');
            const count = (calls.get(id) || 0) + 1;
            calls.set(id, count);
            let reply;
            if (id === '219016') {
                reply = count < 15
                    ? { success: false, message: 'Lớp học phần không cho phép đăng ký' }
                    : { success: true, message: 'Đăng ký thành công' };
            } else if (id === '219017') {
                reply = count < 15
                    ? { success: false, message: 'Lớp học phần không cho phép đăng ký' }
                    : { success: false, message: 'Sinh viên đã đăng ký học phần này' };
            } else {
                reply = count < 20
                    ? { success: false, message: 'Lớp học phần đã đầy' }
                    : { success: false, message: 'Lớp học phần đã được đăng ký' };
            }
            return new Response(JSON.stringify({ r: Buffer.from(JSON.stringify(reply)).toString('base64') }));
        },
        autoRegisterRunning: true,
        _activeCourseGroups: [],
        document: { getElementById: id => id === 'class-ids' ? textarea : null },
        setTimeout: callback => callback(),
        addLog: (_id, message, type) => logs.push({ message, type }),
        updateStatus() { },
        saveRegisterFormState() { },
        showToast() { },
        stopAutoRegisterLocally() { context.autoRegisterRunning = false; },
        escapeHtml: s => String(s)
    };
    vm.createContext(context);
    vm.runInContext(apiSource + '\n' + appSource.slice(start, end), context);

    await context.runLocalRegisterLoop(['219016', '219017', '219088'], 'main', 1, 1, 2);
    assert.equal(calls.get('219016'), 15);
    assert.equal(calls.get('219017'), 15);
    assert.equal(calls.get('219088'), 20);
    assert.equal(textarea.value, '');
    assert.equal(context.autoRegisterRunning, false);
});

test('isCourseAlreadyRegistered and isEventAlreadyRegistered accurately distinguish terminal vs retryable Portal messages', () => {
    const apiSource = fs.readFileSync('public/js/api.js', 'utf8');
    const context = {
        localStorage: { getItem: () => null, setItem() { }, removeItem() { } },
        AbortSignal, Response, console, btoa, atob, encodeURIComponent, decodeURIComponent, escape, unescape
    };
    vm.createContext(context);
    vm.runInContext(apiSource + '\nthis.client = api;', context);

    const mustKeepSpamming = [
        '',
        'Lớp học phần không cho phép đăng ký',
        'Không cho phép đăng ký lớp này',
        'Chưa đến thời gian đăng ký',
        'Ngoài thời gian đăng ký học phần',
        'Lớp học phần đã đầy',
        'Lớp đã đủ sĩ số',
        'Đã hết chỗ trống',
        'Trùng lịch học với lớp học phần đã đăng ký',
        'Trùng tiết với môn học đã đăng ký',
        'Bạn chưa đăng ký học phần tiên quyết',
        'Vượt quá số tín chỉ tối đa cho phép',
        'Cổng trường quá tải, vui lòng thử lại'
    ];
    for (const msg of mustKeepSpamming) {
        assert.equal(context.client.isCourseAlreadyRegistered(msg), false, `Must NOT stop spam on: ${msg}`);
    }

    const mustStopCourseSpam = [
        'Học phần đã được đăng ký',
        'Môn học đã được đăng ký',
        'Lớp học phần đã được đăng ký',
        'Học phần này đã được đăng ký!',
        'Bạn đã đăng ký học phần này',
        'Bạn đã đăng ký lớp học phần này rồi',
        'Sinh viên đã đăng ký học phần này trong đợt',
        'Sinh viên đã đăng ký môn học này',
        'Học phần đã có trong danh sách đăng ký',
        'Học phần đã tồn tại trong danh sách đăng ký',
        'Trùng học phần đã đăng ký',
        'Course already registered'
    ];
    for (const msg of mustStopCourseSpam) {
        assert.equal(context.client.isCourseAlreadyRegistered(msg), true, `Must recognize already-registered: ${msg}`);
    }
});
