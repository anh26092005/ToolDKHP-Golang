const PORTAL_BASE = 'https://portal.ut.edu.vn/api/v1';
const PORTAL_ORIGIN = 'https://portal.ut.edu.vn';

const DEFAULT_PEAK_SOLVE_URL = 'https://api.peak.fo/solve';
const DEFAULT_SOLVERCF_BASE_URL = 'https://solvercf.com';
const DEFAULT_TURNSTILE_SITEKEY = '0x4AAAAAAGd32OKhCqk1NV_D';
const DEFAULT_TURNSTILE_PAGE_URL = 'https://portal.ut.edu.vn/';

function fakeCaptcha(length = 32) {
    const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
    let value = '';
    for (let i = 0; i < length; i++) value += chars[Math.floor(Math.random() * chars.length)];
    return value;
}

function solverProvider() {
    const configured = (process.env.TURNSTILE_PROVIDER || '').trim().toLowerCase();
    if (configured === 'peak' || configured === 'solvercf') return configured;
    return (process.env.SOLVERCF_CLIENT_KEY || '').trim() ? 'solvercf' : 'peak';
}

function providerError(message, statusCode = 502) {
    const error = new Error(message);
    error.statusCode = statusCode;
    return error;
}

function solverCFPollMs() {
    const value = Number(process.env.SOLVERCF_POLL_MS || 1500);
    return Number.isFinite(value) && value >= 10 ? value : 1500;
}

async function solveWithPeak() {
    const apiKey = (process.env.PEAK_API_KEY || '').trim();
    if (!apiKey) {
        throw providerError('Server chưa cấu hình PEAK_API_KEY để giải Turnstile (lấy key tại peak.fo).', 503);
    }

    const payload = {
        task_type: 'turnstiletask',
        sitekey: process.env.TURNSTILE_SITEKEY || DEFAULT_TURNSTILE_SITEKEY,
        url: process.env.TURNSTILE_PAGE_URL || DEFAULT_TURNSTILE_PAGE_URL
    };
    if (process.env.PEAK_PROXY) payload.proxy = process.env.PEAK_PROXY;
    if (process.env.TURNSTILE_ACTION) payload.action = process.env.TURNSTILE_ACTION;
    if (process.env.TURNSTILE_CDATA) payload.cdata = process.env.TURNSTILE_CDATA;

    const configuredTimeout = Number(process.env.PEAK_TIMEOUT_MS || 60000);
    const timeout = Number.isFinite(configuredTimeout) && configuredTimeout >= 5000 ? configuredTimeout : 60000;
    const response = await fetch(process.env.PEAK_SOLVE_URL || DEFAULT_PEAK_SOLVE_URL, {
        method: 'POST',
        headers: { 'X-API-Key': apiKey, 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(timeout)
    });
    const data = await response.json().catch(() => ({}));
    const token = (data && data.data && data.data.token) || (data && data.token);
    if (!response.ok || !data.success || !token) {
        const error = new Error(data.error || data.message || `Peak trả lỗi HTTP ${response.status}`);
        error.statusCode = response.status >= 400 && response.status < 500 ? 502 : 503;
        throw error;
    }
    return { token, userAgent: '' };
}

async function solveWithSolverCF() {
    const clientKey = (process.env.SOLVERCF_CLIENT_KEY || '').trim();
    if (!clientKey) {
        throw providerError('Server chưa cấu hình SOLVERCF_CLIENT_KEY (lấy tại solvercf.com/dashboard).', 503);
    }

    const base = (process.env.SOLVERCF_BASE_URL || DEFAULT_SOLVERCF_BASE_URL).replace(/\/+$/, '');
    const configuredTimeout = Number(process.env.SOLVERCF_TIMEOUT_MS || 60000);
    const timeout = Number.isFinite(configuredTimeout) && configuredTimeout >= 5000 ? configuredTimeout : 60000;
    const deadline = Date.now() + timeout;

    const task = {
        type: 'TurnstileTask',
        websiteUrl: process.env.TURNSTILE_PAGE_URL || DEFAULT_TURNSTILE_PAGE_URL,
        websiteKey: process.env.TURNSTILE_SITEKEY || DEFAULT_TURNSTILE_SITEKEY
    };
    if (process.env.SOLVERCF_PROXY) task.proxy = process.env.SOLVERCF_PROXY;

    let createResponse;
    try {
        createResponse = await fetch(`${base}/token/extension/createTask`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ clientKey, task }),
            signal: AbortSignal.timeout(Math.min(timeout, 15000))
        });
    } catch (err) {
        throw providerError(`Không kết nối được SolverCF: ${err.message}`, 503);
    }
    const created = await createResponse.json().catch(() => ({}));
    if (!createResponse.ok || (created.errorId && created.errorId !== 0) || !created.taskId) {
        throw providerError(created.errorDescription || created.errorCode || `SolverCF trả lỗi HTTP ${createResponse.status}`, 502);
    }

    let lastError = null;
    while (Date.now() < deadline) {
        await new Promise(resolve => setTimeout(resolve, Math.min(solverCFPollMs(), Math.max(0, deadline - Date.now()))));
        if (Date.now() >= deadline) break;

        let resultResponse;
        try {
            resultResponse = await fetch(`${base}/token/extension/getTaskResult`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ clientKey, taskId: created.taskId }),
                signal: AbortSignal.timeout(Math.min(15000, Math.max(1000, deadline - Date.now())))
            });
        } catch (err) {
            lastError = err;
            continue;
        }
        const result = await resultResponse.json().catch(() => ({}));
        if (!resultResponse.ok) {
            lastError = new Error(`SolverCF HTTP ${resultResponse.status}`);
            continue;
        }
        if (result.errorId && result.errorId !== 0) {
            throw providerError(result.errorDescription || result.errorCode || 'SolverCF trả lỗi', 502);
        }
        if (result.status === 'ready' || result.status === 'success') {
            if (!result.solution || !result.solution.token) {
                lastError = new Error('SolverCF báo ready nhưng thiếu token');
                continue;
            }
            return { token: result.solution.token, userAgent: result.solution.userAgent || '' };
        }
        if (result.status === 'failed' || result.status === 'expired') {
            throw providerError(`SolverCF task ${result.status}`, 502);
        }
    }
    throw providerError(`SolverCF timeout${lastError ? `: ${lastError.message}` : ''}`, 503);
}

async function solveTurnstileSolution() {
    if (solverProvider() === 'solvercf') return solveWithSolverCF();
    return solveWithPeak();
}

// Giữ hàm cũ trả về token string cho các test/consumer cũ.
async function solveTurnstile() {
    const solution = await solveTurnstileSolution();
    return solution.token;
}

function json(res, status, value) {
    res.status(status).setHeader('Content-Type', 'application/json; charset=utf-8');
    res.end(JSON.stringify(value));
}

function gatewayResult(res, status, value) {
    json(res, status, { r: Buffer.from(value, 'utf8').toString('base64') });
}

function bodyObject(body) {
    if (typeof body === 'string' || Buffer.isBuffer(body)) return JSON.parse(body.toString());
    return body;
}

function portalPath(endpoint) {
    if (typeof endpoint !== 'string' || !/^\/(dkhp|dkhpdk|eventWeb|notification)(?:\/|\?|$)/.test(endpoint)) return null;
    // Reject normalization, fragments and backslashes so the endpoint cannot escape the API prefix.
    const path = endpoint.split('?')[0];
    if (/[\\#%]/.test(path) || path.split('/').some(part => part === '.' || part === '..') || endpoint.includes('#')) return null;
    return endpoint;
}

async function proxy(res, method, endpoint, data, token, gateway, turnstileToken, turnstileUserAgent) {
    const headers = {
        'Accept': 'application/json, text/plain, */*',
        'Accept-Language': 'vi-VN,vi;q=0.9,en-US;q=0.8,en;q=0.7',
        'Origin': PORTAL_ORIGIN,
        'Referer': `${PORTAL_ORIGIN}/`,
        'Content-Type': 'application/json'
    };
    if (token) headers.Authorization = `Bearer ${token}`;
    if (turnstileToken) headers['X-Turnstile-Token'] = turnstileToken;
    // SolverCF gắn token với User-Agent lúc giải; phải gửi đúng UA khi login.
    if (turnstileUserAgent) headers['User-Agent'] = turnstileUserAgent;

    let target = PORTAL_BASE + endpoint;
    if (endpoint === '/user/login') {
        const separator = target.includes('?') ? '&' : '?';
        target += `${separator}g-recaptcha-response=${encodeURIComponent(fakeCaptcha())}`;
    }

    try {
        const options = { method, headers, redirect: 'manual', signal: AbortSignal.timeout(15000) };
        if (data != null && method !== 'GET' && method !== 'HEAD') options.body = JSON.stringify(data);
        else if (method === 'POST') options.body = '{}';
        const upstream = await fetch(target, options);
        const text = await upstream.text();
        // A redirect or non-JSON response is not a successful Portal API response.
        let result = text;
        try { JSON.parse(text); } catch (_) {
            result = JSON.stringify({ success: false, message: 'Phản hồi không hợp lệ từ Portal' });
        }
        const status = upstream.status >= 300 && upstream.status < 400 ? 502 : upstream.status;
        if (gateway) return gatewayResult(res, status, result);
        res.status(status).setHeader('Content-Type', 'application/json; charset=utf-8');
        return res.end(result);
    } catch (_) {
        const error = { success: false, message: 'Không thể kết nối đến Portal' };
        if (gateway) return gatewayResult(res, 502, JSON.stringify(error));
        return json(res, 502, error);
    }
}

module.exports = async function handler(req, res) {
    const url = new URL(req.url, 'http://localhost');
    // Vercel rewrites nested routes to this single function using __route.
    const rewrittenPath = req.query && req.query.__route;
    const path = typeof rewrittenPath === 'string' ? rewrittenPath : url.pathname.replace(/^\/api\/?/, '');
    const token = (req.headers.authorization || '').replace(/^Bearer\s+/i, '');

    if (path === 'license/config' && req.method === 'GET') return json(res, 200, { required: false });
    if (/^(registration|events)\//.test(path)) {
        return json(res, 200, { success: false, message: 'Vercel không hỗ trợ chạy tự động ngầm; vui lòng giữ mở trình duyệt để chạy trực tiếp.' });
    }
    if (path === 'gateway' && req.method === 'POST') {
        let payload;
        try {
            const body = bodyObject(req.body);
            if (!body || typeof body.p !== 'string' || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(body.p)) throw new Error();
            payload = JSON.parse(Buffer.from(body.p, 'base64').toString('utf8'));
        } catch (_) {
            return json(res, 400, { success: false, message: 'Gateway payload không hợp lệ' });
        }
        const endpoint = portalPath(payload && payload.endpoint);
        const method = payload && payload.method;
        if (!endpoint || !['GET', 'POST', 'PUT', 'DELETE'].includes(method) || (payload.token != null && typeof payload.token !== 'string')) {
            return json(res, 400, { success: false, message: 'Gateway endpoint hoặc method không hợp lệ' });
        }
        return proxy(res, method, endpoint, payload.data, payload.token || token, true);
    }
    if (path === 'user/login' && req.method === 'POST') {
        let body;
        try { body = bodyObject(req.body); } catch (_) { /* invalid JSON */ }
        if (!body || typeof body.username !== 'string' || !body.username || typeof body.password !== 'string' || !body.password) {
            return json(res, 400, { success: false, message: 'Vui lòng nhập tên đăng nhập và mật khẩu' });
        }
        let turnstile;
        try {
            turnstile = await solveTurnstileSolution();
        } catch (err) {
            return json(res, err.statusCode || 503, {
                success: false,
                isServerError: true,
                message: err.message
            });
        }
        return proxy(res, 'POST', '/user/login', { username: body.username, password: body.password }, '', false, turnstile.token, turnstile.userAgent);
    }
    if (path === 'user/getSummaryProfile' && req.method === 'GET') {
        if (!/^Bearer\s+\S+/i.test(req.headers.authorization || '')) return json(res, 401, { success: false, message: 'Chưa đăng nhập' });
        return proxy(res, 'GET', '/user/getSummaryProfile', null, token, false);
    }
    return json(res, 404, { success: false, message: 'API không tồn tại' });
};

module.exports.solveTurnstile = solveTurnstile;
module.exports.solveTurnstileSolution = solveTurnstileSolution;
module.exports.fakeCaptcha = fakeCaptcha;
