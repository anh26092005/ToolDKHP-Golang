const { test, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const handler = require('../api/index.js');

const originalFetch = global.fetch;
afterEach(() => { global.fetch = originalFetch; });

async function request(path, method = 'GET', body, authorization) {
    const res = {
        status(code) { this.statusCode = code; return this; },
        setHeader(name, value) { (this.headers ||= {})[name] = value; return this; },
        end(value) { this.body = JSON.parse(value); }
    };
    await handler({ url: path, method, body, headers: authorization ? { authorization } : {} }, res);
    return res;
}

test('static output and fallback configuration', async () => {
    const config = require('../vercel.json');
    assert.equal(config.outputDirectory, 'public');
    assert.equal(require('node:fs').existsSync('public/index.html'), true);
    assert.deepEqual((await request('/api/license/config')).body, { required: false });
    for (const path of ['/api/registration/auto/start', '/api/events/auto/start']) {
        const res = await request(path, 'POST');
        assert.equal(res.body.success, false);
        assert.match(res.body.message, /trình duyệt/);
    }
});

test('nested rewritten API routes reach the handler', async () => {
    const res = {
        status(code) { this.statusCode = code; return this; },
        setHeader() { return this; },
        end(value) { this.body = JSON.parse(value); }
    };
    await handler({ url: '/api/index?__route=license/config', method: 'GET', query: { __route: 'license/config' }, headers: {} }, res);
    assert.equal(res.statusCode, 200);
    assert.deepEqual(res.body, { required: false });
});

test('login and profile forward credentials, Turnstile token and bearer token to Portal', async () => {
    const calls = [];
    const previousKey = process.env.PEAK_API_KEY;
    const previousProvider = process.env.TURNSTILE_PROVIDER;
    const previousSolverKey = process.env.SOLVERCF_CLIENT_KEY;
    process.env.PEAK_API_KEY = 'pk_test';
    process.env.TURNSTILE_PROVIDER = 'peak';
    delete process.env.SOLVERCF_CLIENT_KEY;
    global.fetch = async (url, options) => {
        calls.push({ url: String(url), options });
        if (String(url).includes('api.peak.fo')) {
            return new Response(JSON.stringify({ success: true, data: { token: '1.TEST.TOKEN' } }));
        }
        return new Response(JSON.stringify(String(url).includes('/user/login')
            ? { success: true, token: 'abc' }
            : { success: true, body: { hoTen: 'Nguyễn An' } }));
    };
    try {
        const login = await request('/api/user/login', 'POST', { username: 'sv', password: 'pw' });
        assert.equal(login.body.token, 'abc');

        const loginCall = calls.find(call => call.url.includes('/user/login'));
        assert.ok(loginCall, 'login request was not sent');
        assert.match(loginCall.url, /g-recaptcha-response=[A-Za-z0-9]{32}/);
        assert.equal(loginCall.options.headers['X-Turnstile-Token'], '1.TEST.TOKEN');
        assert.deepEqual(JSON.parse(loginCall.options.body), { username: 'sv', password: 'pw' });

        const profile = await request('/api/user/getSummaryProfile', 'GET', null, 'Bearer abc');
        assert.equal(profile.body.body.hoTen, 'Nguyễn An');
        const profileCall = calls.find(call => call.url.includes('/getSummaryProfile'));
        assert.equal(profileCall.options.headers.Authorization, 'Bearer abc');
        assert.equal((await request('/api/user/getSummaryProfile')).statusCode, 401);
    } finally {
        if (previousKey === undefined) delete process.env.PEAK_API_KEY;
        else process.env.PEAK_API_KEY = previousKey;
        if (previousProvider === undefined) delete process.env.TURNSTILE_PROVIDER;
        else process.env.TURNSTILE_PROVIDER = previousProvider;
        if (previousSolverKey === undefined) delete process.env.SOLVERCF_CLIENT_KEY;
        else process.env.SOLVERCF_CLIENT_KEY = previousSolverKey;
    }
});

test('login explains when the server has no PEAK_API_KEY', async () => {
    const previousKey = process.env.PEAK_API_KEY;
    const previousProvider = process.env.TURNSTILE_PROVIDER;
    const previousSolverKey = process.env.SOLVERCF_CLIENT_KEY;
    delete process.env.PEAK_API_KEY;
    process.env.TURNSTILE_PROVIDER = 'peak';
    delete process.env.SOLVERCF_CLIENT_KEY;
    let called = false;
    global.fetch = async () => { called = true; return new Response('{}'); };
    try {
        const res = await request('/api/user/login', 'POST', { username: 'sv', password: 'pw' });
        assert.equal(res.statusCode, 503);
        assert.match(res.body.message, /PEAK_API_KEY/);
        assert.equal(called, false);
    } finally {
        if (previousKey !== undefined) process.env.PEAK_API_KEY = previousKey;
        if (previousProvider === undefined) delete process.env.TURNSTILE_PROVIDER;
        else process.env.TURNSTILE_PROVIDER = previousProvider;
        if (previousSolverKey === undefined) delete process.env.SOLVERCF_CLIENT_KEY;
        else process.env.SOLVERCF_CLIENT_KEY = previousSolverKey;
    }
});

test('login uses SolverCF token and matching User-Agent', async () => {
    const calls = [];
    const previous = {
        peak: process.env.PEAK_API_KEY,
        provider: process.env.TURNSTILE_PROVIDER,
        solverKey: process.env.SOLVERCF_CLIENT_KEY,
        base: process.env.SOLVERCF_BASE_URL,
        poll: process.env.SOLVERCF_POLL_MS
    };
    delete process.env.PEAK_API_KEY;
    process.env.TURNSTILE_PROVIDER = 'solvercf';
    process.env.SOLVERCF_CLIENT_KEY = 'ck_test';
    process.env.SOLVERCF_BASE_URL = 'https://solvercf.test';
    process.env.SOLVERCF_POLL_MS = '10';
    global.fetch = async (url, options) => {
        calls.push({ url: String(url), options });
        if (String(url).includes('solvercf.test/token/extension/createTask')) {
            return new Response(JSON.stringify({ errorId: 0, taskId: 'task-1', status: 'created' }));
        }
        if (String(url).includes('solvercf.test/token/extension/getTaskResult')) {
            return new Response(JSON.stringify({
                errorId: 0,
                status: 'ready',
                solution: { token: '1.SOLVER.TOKEN', userAgent: 'UA-SOLVER' }
            }));
        }
        if (String(url).includes('/user/login')) {
            return new Response(JSON.stringify({ success: true, token: 'abc' }));
        }
        throw new Error(`unexpected URL ${url}`);
    };
    try {
        const login = await request('/api/user/login', 'POST', { username: 'sv', password: 'pw' });
        assert.equal(login.body.token, 'abc');

        const createCall = calls.find(call => call.url.includes('/token/extension/createTask'));
        assert.ok(createCall, 'SolverCF createTask was not called');
        const createBody = JSON.parse(createCall.options.body);
        assert.equal(createBody.clientKey, 'ck_test');
        assert.equal(createBody.task.type, 'TurnstileTask');
        assert.ok(createBody.task.websiteUrl && createBody.task.websiteKey);

        const loginCall = calls.find(call => call.url.includes('/user/login'));
        assert.equal(loginCall.options.headers['X-Turnstile-Token'], '1.SOLVER.TOKEN');
        assert.equal(loginCall.options.headers['User-Agent'], 'UA-SOLVER');
    } finally {
        if (previous.peak === undefined) delete process.env.PEAK_API_KEY; else process.env.PEAK_API_KEY = previous.peak;
        if (previous.provider === undefined) delete process.env.TURNSTILE_PROVIDER; else process.env.TURNSTILE_PROVIDER = previous.provider;
        if (previous.solverKey === undefined) delete process.env.SOLVERCF_CLIENT_KEY; else process.env.SOLVERCF_CLIENT_KEY = previous.solverKey;
        if (previous.base === undefined) delete process.env.SOLVERCF_BASE_URL; else process.env.SOLVERCF_BASE_URL = previous.base;
        if (previous.poll === undefined) delete process.env.SOLVERCF_POLL_MS; else process.env.SOLVERCF_POLL_MS = previous.poll;
    }
});

test('gateway preserves method, query, body, token, UTF-8 and status', async () => {
    let call;
    global.fetch = async (url, options) => {
        call = { url, options };
        return new Response(JSON.stringify({ success: false, message: 'Lớp đã đầy' }), { status: 409 });
    };
    const payload = { method: 'POST', endpoint: '/dkhp/dangKyLopHocPhan?idLopHocPhan=123', data: { ghiChu: 'Đăng ký' }, token: 'payload-token' };
    const res = await request('/api/gateway', 'POST', { p: Buffer.from(JSON.stringify(payload)).toString('base64') }, 'Bearer header-token');
    assert.equal(res.statusCode, 409);
    assert.equal(call.url, 'https://portal.ut.edu.vn/api/v1/dkhp/dangKyLopHocPhan?idLopHocPhan=123');
    assert.equal(call.options.method, 'POST');
    assert.equal(call.options.headers.Authorization, 'Bearer payload-token');
    assert.deepEqual(JSON.parse(call.options.body), payload.data);
    assert.equal(JSON.parse(Buffer.from(res.body.r, 'base64').toString()).message, 'Lớp đã đầy');
});

test('rejects malformed or escaping gateway requests and reports Portal failures', async () => {
    let called = false;
    global.fetch = async () => { called = true; throw new Error('offline'); };
    assert.equal((await request('/api/gateway', 'POST', { p: 'bad!' })).statusCode, 400);
    for (const endpoint of ['/dkhp/../user/login', '/dkhp/%2e%2e/user/login', '//evil.test/x']) {
        const p = Buffer.from(JSON.stringify({ method: 'GET', endpoint })).toString('base64');
        assert.equal((await request('/api/gateway', 'POST', { p })).statusCode, 400);
    }
    assert.equal(called, false);
    const p = Buffer.from(JSON.stringify({ method: 'GET', endpoint: '/eventWeb/list' })).toString('base64');
    const res = await request('/api/gateway', 'POST', { p });
    assert.equal(res.statusCode, 502);
    assert.equal(JSON.parse(Buffer.from(res.body.r, 'base64').toString()).success, false);
    const noteP = Buffer.from(JSON.stringify({ method: 'GET', endpoint: '/notification/getNote' })).toString('base64');
    const noteRes = await request('/api/gateway', 'POST', { p: noteP });
    assert.equal(noteRes.statusCode, 502);
});
