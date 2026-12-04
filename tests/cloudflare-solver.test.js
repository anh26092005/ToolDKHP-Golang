const { test, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');

const originalFetch = global.fetch;
afterEach(() => { global.fetch = originalFetch; });

async function loadWorker() {
    const source = fs.readFileSync('functions/api/[[path]].js', 'utf8');
    return import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}`);
}

test('Cloudflare login uses SolverCF token and matching User-Agent', async () => {
    const { onRequest } = await loadWorker();
    const calls = [];
    global.fetch = async (url, options) => {
        const target = String(url);
        calls.push({ url: target, options });
        if (target.includes('solvercf.test/token/extension/createTask')) {
            return new Response(JSON.stringify({ errorId: 0, taskId: 'task-1', status: 'created' }));
        }
        if (target.includes('solvercf.test/token/extension/getTaskResult')) {
            return new Response(JSON.stringify({
                errorId: 0,
                status: 'ready',
                solution: { token: '1.SOLVER.TOKEN', userAgent: 'UA-SOLVER' }
            }));
        }
        if (target.includes('/user/login')) {
            return new Response(JSON.stringify({ success: true, token: 'abc' }));
        }
        throw new Error(`unexpected URL ${target}`);
    };

    const request = new Request('https://example.workers.dev/api/user/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: 'sv', password: 'pw' })
    });
    const response = await onRequest({
        request,
        params: { path: ['user', 'login'] },
        env: {
            TURNSTILE_PROVIDER: 'solvercf',
            SOLVERCF_CLIENT_KEY: 'ck_test',
            SOLVERCF_BASE_URL: 'https://solvercf.test',
            SOLVERCF_POLL_MS: '10'
        }
    });

    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { success: true, token: 'abc' });

    const createCall = calls.find(call => call.url.includes('/token/extension/createTask'));
    assert.ok(createCall, 'SolverCF createTask was not called');
    const createBody = JSON.parse(createCall.options.body);
    assert.equal(createBody.clientKey, 'ck_test');
    assert.equal(createBody.task.type, 'TurnstileTask');

    const loginCall = calls.find(call => call.url.includes('/user/login'));
    assert.ok(loginCall, 'Portal login was not called');
    assert.equal(loginCall.options.headers.get('X-Turnstile-Token'), '1.SOLVER.TOKEN');
    assert.equal(loginCall.options.headers.get('User-Agent'), 'UA-SOLVER');
});
