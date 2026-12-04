const DEFAULT_PEAK_SOLVE_URL = 'https://api.peak.fo/solve';
const DEFAULT_SOLVERCF_BASE_URL = 'https://solvercf.com';
const DEFAULT_TURNSTILE_SITEKEY = '0x4AAAAAAGd32OKhCqk1NV_D';
const DEFAULT_TURNSTILE_PAGE_URL = 'https://portal.ut.edu.vn/';

function fakeCaptcha(length = 32) {
    const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
    const bytes = crypto.getRandomValues(new Uint8Array(length));
    let value = '';
    for (let i = 0; i < length; i++) value += chars[bytes[i] % chars.length];
    return value;
}

function solverProvider(env) {
    const configured = String((env && env.TURNSTILE_PROVIDER) || '').trim().toLowerCase();
    if (configured === 'peak' || configured === 'solvercf') return configured;
    return String((env && env.SOLVERCF_CLIENT_KEY) || '').trim() ? 'solvercf' : 'peak';
}

function providerError(message, statusCode = 502) {
    const error = new Error(message);
    error.statusCode = statusCode;
    return error;
}

function solverCFPollMs(env) {
    const value = Number((env && env.SOLVERCF_POLL_MS) || 1500);
    return Number.isFinite(value) && value >= 10 ? value : 1500;
}

async function solveWithPeak(env) {
    const apiKey = String((env && env.PEAK_API_KEY) || '').trim();
    if (!apiKey) {
        throw providerError('Server chưa cấu hình PEAK_API_KEY để giải Turnstile (lấy key tại peak.fo).', 503);
    }

    const payload = {
        task_type: 'turnstiletask',
        sitekey: (env && env.TURNSTILE_SITEKEY) || DEFAULT_TURNSTILE_SITEKEY,
        url: (env && env.TURNSTILE_PAGE_URL) || DEFAULT_TURNSTILE_PAGE_URL
    };
    if (env && env.PEAK_PROXY) payload.proxy = env.PEAK_PROXY;
    if (env && env.TURNSTILE_ACTION) payload.action = env.TURNSTILE_ACTION;
    if (env && env.TURNSTILE_CDATA) payload.cdata = env.TURNSTILE_CDATA;

    const configuredTimeout = Number((env && env.PEAK_TIMEOUT_MS) || 20000);
    const timeout = Number.isFinite(configuredTimeout) && configuredTimeout >= 5000 ? configuredTimeout : 20000;
    const response = await fetch((env && env.PEAK_SOLVE_URL) || DEFAULT_PEAK_SOLVE_URL, {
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

async function solveWithSolverCF(env) {
    const clientKey = String((env && env.SOLVERCF_CLIENT_KEY) || '').trim();
    if (!clientKey) {
        throw providerError('Server chưa cấu hình SOLVERCF_CLIENT_KEY (lấy tại solvercf.com/dashboard).', 503);
    }

    const base = String((env && env.SOLVERCF_BASE_URL) || DEFAULT_SOLVERCF_BASE_URL).replace(/\/+$/, '');
    const configuredTimeout = Number((env && env.SOLVERCF_TIMEOUT_MS) || 20000);
    const timeout = Number.isFinite(configuredTimeout) && configuredTimeout >= 5000 ? configuredTimeout : 20000;
    const deadline = Date.now() + timeout;

    const task = {
        type: 'TurnstileTask',
        websiteUrl: (env && env.TURNSTILE_PAGE_URL) || DEFAULT_TURNSTILE_PAGE_URL,
        websiteKey: (env && env.TURNSTILE_SITEKEY) || DEFAULT_TURNSTILE_SITEKEY
    };
    if (env && env.SOLVERCF_PROXY) task.proxy = env.SOLVERCF_PROXY;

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
        await new Promise(resolve => setTimeout(resolve, Math.min(solverCFPollMs(env), Math.max(0, deadline - Date.now()))));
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

async function solveTurnstile(env) {
    if (solverProvider(env) === 'solvercf') return solveWithSolverCF(env);
    return solveWithPeak(env);
}

export async function onRequest(context) {
    const { request, params, env } = context;
    const url = new URL(request.url);
    const targetBaseUrl = 'https://portal.ut.edu.vn/api/v1';
    const pathStr = Array.isArray(params.path) ? params.path.join('/') : params.path;
    const jsonResponse = (data, status = 200) => new Response(JSON.stringify(data), {
        status,
        headers: { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' }
    });

    // Do not forward former key-management endpoints to the Portal.
    if (pathStr === 'keys' || pathStr.startsWith('keys/')) {
        return jsonResponse({ success: false, message: 'API không tồn tại' }, 404);
    }
    // Retain this endpoint for older cached frontend versions.
    if (pathStr === 'license/config') return jsonResponse({ required: false });

    if (pathStr === 'gateway' && request.method === 'POST') {
        let payload;
        try {
            const body = await request.json();
            const bytes = Uint8Array.from(atob(body.p), char => char.charCodeAt(0));
            payload = JSON.parse(new TextDecoder().decode(bytes));
        } catch (_) {
            return jsonResponse({ success: false, message: 'Gateway payload không hợp lệ' }, 400);
        }
        const method = String(payload.method || 'GET').toUpperCase();
        const endpoint = typeof payload.endpoint === 'string' ? payload.endpoint : '';
        if (!['GET', 'POST', 'PUT', 'DELETE'].includes(method) ||
            !/^\/(dkhp|dkhpdk|eventWeb|notification)\//.test(endpoint) ||
            /[\\#%]/.test(endpoint.split('?')[0]) || endpoint.includes('#') ||
            endpoint.split('?')[0].split('/').some(part => part === '.' || part === '..')) {
            return jsonResponse({ success: false, message: 'Endpoint không hợp lệ' }, 400);
        }
        let target;
        try {
            target = new URL(`${targetBaseUrl}${endpoint}`);
            if (target.origin !== 'https://portal.ut.edu.vn' || !target.pathname.startsWith('/api/v1/')) throw new Error();
        } catch (_) {
            return jsonResponse({ success: false, message: 'Endpoint không hợp lệ' }, 400);
        }
        const headers = new Headers({
            'Accept': 'application/json, text/plain, */*',
            'Content-Type': 'application/json',
            'Origin': 'https://portal.ut.edu.vn',
            'Referer': 'https://portal.ut.edu.vn/'
        });
        if (payload.token) headers.set('Authorization', `Bearer ${payload.token}`);
        try {
            const options = { method, headers };
            if (method !== 'GET' && payload.data != null) options.body = JSON.stringify(payload.data);
            else if (method === 'POST') options.body = '{}';
            const response = await fetch(target.toString(), options);
            const bytes = new Uint8Array(await response.arrayBuffer());
            let binary = '';
            for (let i = 0; i < bytes.length; i += 0x8000) {
                binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
            }
            return jsonResponse({ r: btoa(binary) }, response.status);
        } catch (_) {
            return jsonResponse({ success: false, message: 'Không thể kết nối Portal' }, 502);
        }
    }

    if (pathStr.startsWith('registration/') || pathStr.startsWith('events/')) {
        return jsonResponse({
            success: false,
            message: 'Tính năng chạy ngầm (Server-side) chỉ hỗ trợ trên Render hoặc khi dùng bản .EXE. Trên Cloudflare, vui lòng giữ mở tab trình duyệt để hệ thống đếm ngược trực tiếp.'
        });
    }

    const isLogin = pathStr === 'user/login' && request.method === 'POST';
    let turnstile = { token: '', userAgent: '' };
    if (isLogin) {
        try {
            turnstile = await solveTurnstile(env);
        } catch (err) {
            return jsonResponse({ success: false, isServerError: true, message: err.message }, err.statusCode || 503);
        }
    }

    await new Promise(resolve => setTimeout(resolve, 800));
    let targetUrl = `${targetBaseUrl}/${pathStr}${url.search}`;
    if (isLogin) {
        const separator = targetUrl.includes('?') ? '&' : '?';
        targetUrl += `${separator}g-recaptcha-response=${fakeCaptcha()}`;
    }
    const targetHeaders = new Headers(request.headers);
    targetHeaders.set('Origin', 'https://portal.ut.edu.vn');
    targetHeaders.set('Referer', 'https://portal.ut.edu.vn/');
    targetHeaders.set('Host', 'portal.ut.edu.vn');
    if (turnstile.token) targetHeaders.set('X-Turnstile-Token', turnstile.token);
    // SolverCF gắn token với User-Agent lúc giải; phải gửi đúng UA khi login.
    if (turnstile.userAgent) targetHeaders.set('User-Agent', turnstile.userAgent);
    for (const name of ['cf-connecting-ip', 'cf-ipcountry', 'cf-ray', 'cf-visitor', 'x-forwarded-proto', 'x-real-ip']) targetHeaders.delete(name);
    let fetchBody = null;
    if (request.method !== 'GET' && request.method !== 'HEAD') {
        try {
            fetchBody = await request.arrayBuffer();
            if (fetchBody.byteLength === 0) fetchBody = null;
            targetHeaders.set('Content-Length', fetchBody ? fetchBody.byteLength.toString() : '0');
        } catch (_) {
            targetHeaders.set('Content-Length', '0');
        }
    }
    try {
        const response = await fetch(targetUrl, { method: request.method, headers: targetHeaders, body: fetchBody });
        const newHeaders = new Headers(response.headers);
        newHeaders.set('Access-Control-Allow-Origin', '*');
        newHeaders.set('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
        newHeaders.set('Access-Control-Allow-Headers', '*');
        return new Response(response.body, { status: response.status, statusText: response.statusText, headers: newHeaders });
    } catch (err) {
        return jsonResponse({ error: err.message }, 500);
    }
}

export async function onRequestOptions() {
    return new Response(null, {
        status: 204,
        headers: {
            'Access-Control-Allow-Origin': '*',
            'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
            'Access-Control-Allow-Headers': '*',
            'Access-Control-Max-Age': '86400',
        },
    });
}
