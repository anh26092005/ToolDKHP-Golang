/**
 * Event discovery & registration synchronized directly with Portal UTH APIs:
 * - GET /notification/getNote -> auto-discover active events (/event/<id>)
 * - GET /eventWeb/getDetail/<id>
 * - GET /eventWeb/getDate?eventId=<id>
 * - GET /eventWeb/getObject?eventId=<id> (optional per event: filled when available, omitted when empty)
 * - GET /eventWeb/getInfo?eventId=<id>
 * - POST /eventWeb/register?eventId=<id> & DELETE /eventWeb/cancel/<id>
 */

const EVENT_AUTO_DEFAULTS = Object.freeze({
    delayMin: '250',
    delayMax: '650',
    timer: ''
});

const EVENT_AUTO_FIELDS = Object.freeze({
    delayMin: 'event-delay-min-input',
    delayMax: 'event-delay-max-input',
    timer: 'event-timer-input'
});

let portalEventsList = [];
let portalNotesList = [];
let eventsLoadedOnce = false;
let eventsLoadingPromise = null;
let eventDetailLoadSeq = 0;
let currentEventState = null;

let eventAutoRun = null;
let eventRequestInFlight = null;
let eventManualBusy = false;

function el(id) {
    return document.getElementById(id);
}

function getEventDraftKey() {
    const account = api.studentInfo?.maSinhVien || api.getCredentials()?.username;
    return account ? `dkhp_event_auto_settings_v2:${encodeURIComponent(account)}` : null;
}

function readEventAutoForm() {
    const state = {};
    for (const [key, id] of Object.entries(EVENT_AUTO_FIELDS)) {
        const node = el(id);
        state[key] = node ? String(node.value ?? '').trim() : EVENT_AUTO_DEFAULTS[key];
    }
    return state;
}

function getEventDelayRange(min, max) {
    const delayMin = api.parsePositiveInteger(min, 'Delay Min (ms)');
    const delayMax = api.parsePositiveInteger(max, 'Delay Max (ms)');
    if (delayMin > delayMax) throw new Error('Delay Min phải nhỏ hơn hoặc bằng Delay Max (ms)');
    return { delayMin, delayMax };
}

function saveEventFormState() {
    try {
        const key = getEventDraftKey();
        if (key) sessionStorage.setItem(key, JSON.stringify(readEventAutoForm()));
    } catch (_) { /* Storage is optional */ }
}

function restoreEventFormState() {
    let state = { ...EVENT_AUTO_DEFAULTS };
    let saved = null;
    try {
        const key = getEventDraftKey();
        saved = key && JSON.parse(sessionStorage.getItem(key) || 'null');
        if (saved && typeof saved === 'object') {
            for (const keyName of Object.keys(EVENT_AUTO_DEFAULTS)) {
                if (saved[keyName] !== undefined) state[keyName] = String(saved[keyName]);
            }
        }
    } catch (_) { }

    try {
        getEventDelayRange(saved?.delayMin, saved?.delayMax);
    } catch (_) {
        state.delayMin = EVENT_AUTO_DEFAULTS.delayMin;
        state.delayMax = EVENT_AUTO_DEFAULTS.delayMax;
    }

    for (const [key, id] of Object.entries(EVENT_AUTO_FIELDS)) {
        const node = el(id);
        if (node) node.value = String(state[key] ?? EVENT_AUTO_DEFAULTS[key]);
    }
    updateEventPayloadPreview();
}

function setupEventForm() {
    const tab = el('tab-events');
    if (tab && typeof tab.addEventListener === 'function') {
        tab.addEventListener('input', e => {
            if (e?.target?.id && Object.values(EVENT_AUTO_FIELDS).includes(e.target.id)) {
                saveEventFormState();
            }
        });
        tab.addEventListener('change', e => {
            if (e?.target?.id && Object.values(EVENT_AUTO_FIELDS).includes(e.target.id)) {
                saveEventFormState();
            }
        });
    }
    const quickInput = el('event-quick-url-input');
    if (quickInput && typeof quickInput.addEventListener === 'function') {
        quickInput.addEventListener('keydown', e => {
            if (e.key === 'Enter') {
                e.preventDefault();
                handleQuickOpenEvent();
            }
        });
    }
    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
        window.addEventListener('pagehide', stopAutoEvent);
    }
    updateEventButtons();
    updateEventPayloadPreview();
}

function initEventsModule() {
    restoreEventFormState();
    if (api.token) {
        loadPortalEvents({ autoSelect: true, silent: true });
    }
}

function onEventsTabOpened() {
    if (!eventsLoadedOnce && !eventsLoadingPromise && api.token) {
        loadPortalEvents({ autoSelect: true, silent: false });
    }
}

function resetEventsModuleOnLogout() {
    stopAutoEvent();
    eventDetailLoadSeq++;
    portalEventsList = [];
    portalNotesList = [];
    eventsLoadedOnce = false;
    eventsLoadingPromise = null;
    currentEventState = null;
    updateEventsTabBadge(0);
    renderEventNotesList();
    renderSelectedEventDetail();
}

function safeEventMessage(message) {
    let text = String(message || 'Portal không cung cấp thông báo');
    const credentials = api.getCredentials();
    for (const secret of [api.token, credentials?.password]) {
        if (secret) text = text.split(secret).join('[đã ẩn]');
    }
    return text.replace(/\bBearer\s+[A-Za-z0-9._~+/-]+=*/gi, 'Bearer [đã ẩn]')
        .replace(/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g, '[đã ẩn]')
        .replace(/((?:access_token|refresh_token|token|password|mật khẩu)["']?\s*[:=]\s*["']?)[^\s"',;<>}]+/gi, '$1[đã ẩn]');
}

function addEventLog(message, type = 'info') {
    addLog('event-log', escapeHtml(safeEventMessage(message)), type);
}

function setEventStatus(text) {
    const statusEl = el('event-run-status');
    if (statusEl) statusEl.textContent = text;
    updateStatus(text);
}

function clearEventLog() {
    const logEl = el('event-log');
    if (logEl) logEl.innerHTML = '';
}

function updateEventsTabBadge(count) {
    const badge = el('events-tab-badge');
    if (!badge) return;
    const total = Number(count) || 0;
    badge.textContent = String(total);
    badge.hidden = total <= 0;
}

// ==================== Normalization Helpers ====================

function pickFirstString(obj, keys) {
    if (!obj || typeof obj !== 'object') return '';
    for (const key of keys) {
        const val = obj[key];
        if (typeof val === 'string' && val.trim()) return val.trim();
    }
    return '';
}

function formatPortalTimestamp(raw) {
    if (raw === null || raw === undefined || raw === '') return '';
    const str = String(raw).trim();
    if (!str) return '';
    // Keep already human-formatted Vietnamese dates such as "27/11/2026 16:00"
    if (/^\d{1,2}\/\d{1,2}\/\d{4}/.test(str)) return str;
    const parsed = typeof raw === 'number' ? new Date(raw) : new Date(str);
    if (Number.isNaN(parsed.getTime())) return str;
    const pad = n => String(n).padStart(2, '0');
    return `${pad(parsed.getDate())}/${pad(parsed.getMonth() + 1)}/${parsed.getFullYear()} ${pad(parsed.getHours())}:${pad(parsed.getMinutes())}`;
}

function resolvePortalBannerUrl(rawUrl) {
    const text = String(rawUrl ?? '').trim();
    if (!text) return '';
    if (/^https?:\/\//i.test(text)) return text;
    if (text.startsWith('/') && !text.startsWith('//')) {
        return `https://portal.ut.edu.vn${text}`;
    }
    return '';
}

function normalizeEventDetail(rawDetail, eventId, fallback = null) {
    const base = Array.isArray(rawDetail)
        ? (rawDetail[0] || {})
        : (rawDetail && typeof rawDetail === 'object' ? (rawDetail.event && typeof rawDetail.event === 'object' ? rawDetail.event : rawDetail) : {});

    const rawTitle = pickFirstString(base, ['name', 'tenSuKien', 'title', 'tieuDe', 'eventName', 'ten', 'summary'])
        || fallback?.title
        || `Sự kiện #${eventId}`;
    const title = api.stripHtmlToText(rawTitle) || `Sự kiện #${eventId}`;

    const rawDesc = pickFirstString(base, ['content', 'description', 'noiDung', 'moTa', 'chiTiet', 'detail', 'htmlContent']);
    const description = api.stripHtmlToText(rawDesc, true);

    let locationTitle = '';
    let locationSub = '';
    if (base.location && typeof base.location === 'object') {
        locationTitle = api.stripHtmlToText(pickFirstString(base.location, ['name', 'tenDiaDiem', 'title', 'place']));
        locationSub = api.stripHtmlToText(pickFirstString(base.location, ['address', 'diaChi', 'description']));
    } else {
        locationTitle = api.stripHtmlToText(pickFirstString(base, ['location', 'diaDiem', 'place', 'venue', 'tenDiaDiem', 'coSo']));
        locationSub = api.stripHtmlToText(pickFirstString(base, ['address', 'diaChi', 'locationAddress', 'placeAddress', 'moTaDiaDiem']));
    }

    const startReg = formatPortalTimestamp(
        base.startRegister ?? base.registerStart ?? base.startTimeRegister ?? base.thoiGianBatDauDangKy ??
        base.ngayBatDauDangKy ?? base.tuNgay ?? base.openTime ?? base.startDate ?? base.startTime ?? ''
    );
    const endReg = formatPortalTimestamp(
        base.endRegister ?? base.registerEnd ?? base.endTimeRegister ?? base.thoiGianKetThucDangKy ??
        base.ngayKetThucDangKy ?? base.denNgay ?? base.closeTime ?? base.endDate ?? base.endTime ?? ''
    );

    const bannerUrl = resolvePortalBannerUrl(
        pickFirstString(base, ['banner', 'image', 'bannerUrl', 'imageUrl', 'thumbnail', 'anhBia', 'hinhAnh', 'poster'])
    );

    let statusText = '● Đang mở đăng ký';
    if (base.isOpen === false || base.allowRegister === false || base.canRegister === false) {
        statusText = '⏳ Chưa mở / Đã đóng cổng trên Portal (Vẫn có thể bật Tự động săn vé)';
    } else if (typeof base.statusText === 'string' && base.statusText.trim()) {
        statusText = `● ${api.stripHtmlToText(base.statusText)}`;
    }

    return {
        title,
        description,
        locationTitle,
        locationSub,
        startReg,
        endReg,
        bannerUrl,
        statusText
    };
}

function normalizeEventDates(rawDates) {
    const list = Array.isArray(rawDates) ? rawDates : [];
    const normalized = [];
    const seen = new Set();
    for (const item of list) {
        if (!item || typeof item !== 'object') continue;
        const rawId = item.id ?? item.dateId ?? item.eventDateId;
        let id = null;
        try { id = api.parsePositiveInteger(rawId, 'dateId'); } catch (_) { id = null; }
        if (!id || seen.has(id)) continue;
        seen.add(id);
        const label = api.stripHtmlToText(
            item.date ?? item.ngay ?? item.dateStr ?? item.name ?? item.title ?? item.label ?? `Ngày #${id}`
        ) || `Ngày #${id}`;
        const sub = api.stripHtmlToText(item.time ?? item.gio ?? item.session ?? item.buoi ?? item.note ?? '');
        normalized.push({ id, label, sub });
    }
    return normalized;
}

function normalizeEventObjects(rawObjects) {
    const list = Array.isArray(rawObjects) ? rawObjects : [];
    const normalized = [];
    const seen = new Set();
    for (const item of list) {
        if (!item || typeof item !== 'object') continue;
        const rawId = item.id ?? item.objectId ?? item.eventObjectId ?? item.doiTuongId;
        let id = null;
        try { id = api.parsePositiveInteger(rawId, 'objectId'); } catch (_) { id = null; }
        if (!id || seen.has(id)) continue;
        seen.add(id);
        const label = api.stripHtmlToText(
            item.name ?? item.objectName ?? item.object ?? item.tenDoiTuong ?? item.doiTuong ??
            item.ten ?? item.title ?? item.label ?? item.description ?? `Đối tượng #${id}`
        ) || `Đối tượng #${id}`;
        normalized.push({ id, label });
    }
    return normalized;
}

function pickDefaultObjectId(objects) {
    if (!Array.isArray(objects) || objects.length === 0) return null;
    const preferred = objects.find(o => /sinh\s*viên.*chính\s*quy|chính\s*quy/i.test(o.label))
        || objects.find(o => /sinh\s*viên/i.test(o.label));
    return (preferred || objects[0]).id;
}

function checkEventAlreadyRegisteredFromInfo(infoData, detailData) {
    if (detailData && typeof detailData === 'object' && !Array.isArray(detailData)) {
        if (detailData.isRegistered === true || detailData.daDangKy === true || detailData.registered === true) {
            return true;
        }
    }
    if (!infoData) return false;
    if (Array.isArray(infoData)) return infoData.length > 0;
    if (typeof infoData === 'object') {
        if (infoData.isRegistered === false || infoData.daDangKy === false || infoData.registered === false) {
            return false;
        }
        return Boolean(infoData.id || infoData.eventId || infoData.ticketCode || infoData.qrCode || infoData.dateId || infoData.isRegistered === true || infoData.daDangKy === true);
    }
    return false;
}

// ==================== Portal Feed & Event Loading ====================

async function loadPortalEvents({ autoSelect = true, force = false, silent = false } = {}) {
    if (eventsLoadingPromise && !force) return eventsLoadingPromise;

    const refreshBtn = el('event-refresh-notes-btn');
    const notesStatus = el('event-notes-status');
    if (refreshBtn) refreshBtn.disabled = true;
    if (notesStatus) notesStatus.textContent = '⏳ Đang tải thông báo & sự kiện từ Portal (GET /notification/getNote)...';

    const pending = (async () => {
        try {
            const res = await api.getNotificationNotes();
            if (!res.success) {
                if (notesStatus) {
                    notesStatus.textContent = `⚠️ ${safeEventMessage(res.message)}`;
                }
                if (!silent) showToast(escapeHtml(safeEventMessage(res.message)), 'error');
                renderEventNotesList();
                return res;
            }

            portalEventsList = res.events || [];
            portalNotesList = res.notes || [];
            eventsLoadedOnce = true;
            updateEventsTabBadge(portalEventsList.length);
            renderEventNotesList();

            if (portalEventsList.length > 0) {
                if (notesStatus) {
                    notesStatus.textContent = `✅ Đã phát hiện ${portalEventsList.length} sự kiện đang mở từ Portal. Nhấn vào sự kiện để xem hoặc bấm ĐĂNG KÝ NGAY.`;
                }
                const keepCurrent = currentEventState && portalEventsList.some(ev => ev.eventId === currentEventState.eventId);
                if (autoSelect && !keepCurrent) {
                    const first = portalEventsList[0];
                    await selectPortalEvent(first.eventId, first, { silent });
                } else if (keepCurrent && force) {
                    const matched = portalEventsList.find(ev => ev.eventId === currentEventState.eventId);
                    await selectPortalEvent(currentEventState.eventId, matched, { silent });
                }
            } else {
                if (notesStatus) {
                    notesStatus.textContent = portalNotesList.length > 0
                        ? `ℹ️ Có ${portalNotesList.length} ghi chú từ Portal nhưng chưa có link sự kiện mới chờ đăng ký.`
                        : 'ℹ️ Hiện chưa có sự kiện mới chờ đăng ký trong mục Ghi chú, nhắc nhở trên Portal.';
                }
                renderSelectedEventDetail();
            }
            return res;
        } finally {
            if (eventsLoadingPromise === pending) eventsLoadingPromise = null;
            if (refreshBtn) refreshBtn.disabled = false;
        }
    })();

    eventsLoadingPromise = pending;
    return pending;
}

function renderEventNotesList() {
    const listEl = el('event-notes-list');
    if (!listEl) return;

    if (!portalNotesList || portalNotesList.length === 0) {
        listEl.innerHTML = `<div class="uth-note-empty">Hiện không có thông báo sự kiện mới nào chờ đăng ký trên Portal.</div>`;
        return;
    }

    const activeEventId = currentEventState?.eventId || null;
    const cardsHtml = portalNotesList.map((note, idx) => {
        const indexLabel = `${idx + 1}. ${escapeHtml(note.tieuDe || 'Thông báo')}`;
        if (Array.isArray(note.events) && note.events.length > 0) {
            const firstId = note.events[0].eventId;
            const isActive = note.events.some(ev => ev.eventId === activeEventId);
            const linksHtml = note.events.map(ev => `
                <div style="margin-top: 4px; display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap;">
                    <button type="button" class="uth-note-event-link" onclick="event.stopPropagation(); selectPortalEvent(${ev.eventId})">
                        <span>${escapeHtml(ev.title)}</span>
                    </button>
                    <span class="uth-event-id-chip">Sự kiện #${ev.eventId}</span>
                </div>
            `).join('');
            return `
                <div class="uth-note-item is-clickable ${isActive ? 'is-active' : ''}" onclick="selectPortalEvent(${firstId})">
                    <div class="uth-note-header-row">
                        <div class="uth-note-heading">${indexLabel}</div>
                    </div>
                    ${linksHtml}
                </div>
            `;
        }

        return `
            <div class="uth-note-item">
                <div class="uth-note-header-row">
                    <div class="uth-note-heading">${indexLabel}</div>
                </div>
                <div style="font-size: 13.5px; color: #475569;">${escapeHtml(note.text || '')}</div>
            </div>
        `;
    }).join('');

    listEl.innerHTML = cardsHtml;
}

async function handleQuickOpenEvent() {
    const input = el('event-quick-url-input');
    const raw = input ? input.value.trim() : '';
    const eventId = api.extractEventIdFromUrl(raw);
    if (!eventId) {
        showToast('Vui lòng nhập link sự kiện hợp lệ (VD: https://portal.ut.edu.vn/event/121 hoặc 121)', 'error');
        return;
    }
    const existing = portalEventsList.find(ev => ev.eventId === eventId) || null;
    await selectPortalEvent(eventId, existing);
}

async function reloadSelectedEvent() {
    if (!currentEventState?.eventId) {
        return loadPortalEvents({ force: true });
    }
    const existing = portalEventsList.find(ev => ev.eventId === currentEventState.eventId)
        || { eventId: currentEventState.eventId, title: currentEventState.detail?.title };
    return selectPortalEvent(currentEventState.eventId, existing);
}

async function selectPortalEvent(eventId, fallbackMeta = null, { silent = false } = {}) {
    let id;
    try {
        id = api.parsePositiveInteger(eventId, 'eventId');
    } catch (error) {
        if (!silent) showToast(escapeHtml(error.message), 'error');
        return null;
    }

    const meta = fallbackMeta || portalEventsList.find(ev => ev.eventId === id) || null;
    const previousForSameEvent = currentEventState && currentEventState.eventId === id ? currentEventState : null;
    const seq = ++eventDetailLoadSeq;

    const loadingEl = el('event-detail-loading');
    const emptyEl = el('event-detail-empty');
    const cardEl = el('event-detail-card');
    if (loadingEl) loadingEl.hidden = false;
    if (emptyEl) emptyEl.hidden = true;
    if (cardEl && !previousForSameEvent) cardEl.hidden = true;

    const [detailRes, datesRes, objectsRes, infoRes] = await Promise.all([
        api.getEventDetail(id),
        api.getEventDates(id),
        api.getEventObjects(id),
        api.getEventInfo(id).catch(() => ({ success: false, data: null }))
    ]);

    if (seq !== eventDetailLoadSeq) return null;
    if (loadingEl) loadingEl.hidden = true;

    if (!detailRes.success && !datesRes.success && !objectsRes.success) {
        const errMsg = detailRes.message || datesRes.message || objectsRes.message || `Không thể tải chi tiết sự kiện #${id}`;
        if (!silent) showToast(escapeHtml(safeEventMessage(errMsg)), 'error');
        renderSelectedEventDetail();
        return null;
    }

    const detail = normalizeEventDetail(detailRes.data, id, meta);
    const dates = normalizeEventDates(datesRes.data);
    const objects = normalizeEventObjects(objectsRes.data);
    const isRegistered = checkEventAlreadyRegisteredFromInfo(infoRes.data, detailRes.data);

    let selectedDateId = null;
    if (dates.length > 0) {
        const kept = previousForSameEvent && dates.some(d => d.id === previousForSameEvent.selectedDateId);
        selectedDateId = kept ? previousForSameEvent.selectedDateId : dates[0].id;
    }

    let selectedObjectId = null;
    if (objects.length > 0) {
        const kept = previousForSameEvent && objects.some(o => o.id === previousForSameEvent.selectedObjectId);
        selectedObjectId = kept ? previousForSameEvent.selectedObjectId : pickDefaultObjectId(objects);
    }

    currentEventState = {
        eventId: id,
        detail,
        dates,
        objects,
        selectedDateId,
        selectedObjectId,
        isRegistered
    };

    renderEventNotesList();
    renderSelectedEventDetail();
    updateEventButtons();
    return currentEventState;
}

function selectEventDate(dateId) {
    if (!currentEventState) return;
    let id;
    try { id = api.parsePositiveInteger(dateId, 'dateId'); } catch (_) { return; }
    if (!currentEventState.dates.some(d => d.id === id)) return;
    currentEventState.selectedDateId = id;
    renderEventDatesCards();
    updateEventPayloadPreview();
}

function selectEventObject(objectId) {
    if (!currentEventState) return;
    let id;
    try { id = api.parsePositiveInteger(objectId, 'objectId'); } catch (_) { return; }
    if (!currentEventState.objects.some(o => o.id === id)) return;
    currentEventState.selectedObjectId = id;
    renderEventObjectsCards();
    updateEventPayloadPreview();
}

function renderEventDatesCards() {
    const section = el('event-dates-section');
    const listEl = el('event-dates-list');
    if (!section || !listEl) return;

    const dates = currentEventState?.dates || [];
    if (dates.length === 0) {
        section.hidden = true;
        listEl.innerHTML = '';
        return;
    }

    section.hidden = false;
    const selectedId = currentEventState.selectedDateId;
    listEl.innerHTML = dates.map(d => {
        const selected = d.id === selectedId;
        return `
            <button type="button" class="uth-choice-card ${selected ? 'selected' : ''}"
                data-date-id="${d.id}" onclick="selectEventDate(${d.id})">
                <span class="uth-choice-main">
                    <span class="uth-choice-title">${escapeHtml(d.label)}</span>
                    ${d.sub ? `<span class="uth-choice-sub">${escapeHtml(d.sub)}</span>` : ''}
                </span>
                <span class="uth-choice-check">✓</span>
            </button>
        `;
    }).join('');
}

function renderEventObjectsCards() {
    const section = el('event-objects-section');
    const listEl = el('event-objects-list');
    if (!section || !listEl) return;

    const objects = currentEventState?.objects || [];
    if (objects.length === 0) {
        section.hidden = true;
        listEl.innerHTML = '';
        return;
    }

    section.hidden = false;
    const selectedId = currentEventState.selectedObjectId;
    listEl.innerHTML = objects.map(o => {
        const selected = o.id === selectedId;
        return `
            <button type="button" class="uth-choice-card ${selected ? 'selected' : ''}"
                data-object-id="${o.id}" onclick="selectEventObject(${o.id})">
                <span class="uth-choice-main">
                    <span class="uth-choice-title">${escapeHtml(o.label)}</span>
                </span>
                <span class="uth-choice-check">✓</span>
            </button>
        `;
    }).join('');
}

function renderSelectedEventDetail() {
    const emptyEl = el('event-detail-empty');
    const cardEl = el('event-detail-card');
    if (!currentEventState) {
        if (emptyEl) emptyEl.hidden = false;
        if (cardEl) cardEl.hidden = true;
        updateEventPayloadPreview();
        updateEventButtons();
        return;
    }

    if (emptyEl) emptyEl.hidden = true;
    if (cardEl) cardEl.hidden = false;

    const { eventId, detail, isRegistered } = currentEventState;

    const bannerBox = el('event-banner-box');
    const bannerImg = el('event-banner-img');
    if (bannerBox && bannerImg) {
        if (detail.bannerUrl) {
            bannerImg.src = detail.bannerUrl;
            bannerImg.onerror = () => { bannerBox.hidden = true; };
            bannerBox.hidden = false;
        } else {
            bannerImg.removeAttribute?.('src');
            bannerBox.hidden = true;
        }
    }

    const openPill = el('event-open-pill');
    if (openPill) openPill.textContent = detail.statusText || '● Đang mở đăng ký';

    const regPill = el('event-registered-pill');
    if (regPill) regPill.hidden = !isRegistered;

    const idLabel = el('event-id-label');
    if (idLabel) idLabel.textContent = `SỰ KIỆN • #${eventId}`;

    const portalLink = el('event-portal-link');
    if (portalLink) portalLink.href = `https://portal.ut.edu.vn/event/${eventId}`;

    const titleEl = el('event-detail-title');
    if (titleEl) titleEl.textContent = detail.title;

    const descEl = el('event-detail-content');
    if (descEl) {
        descEl.textContent = detail.description || 'Sự kiện đang mở đăng ký trên hệ thống Portal UTH.';
    }

    const metaGrid = el('event-meta-grid');
    const locBox = el('event-location-box');
    const regBox = el('event-regtime-box');
    const hasLoc = Boolean(detail.locationTitle || detail.locationSub);
    const hasRegTime = Boolean(detail.startReg || detail.endReg);

    if (locBox) {
        locBox.hidden = !hasLoc;
        const locTitle = el('event-location-title');
        const locSub = el('event-location-sub');
        if (locTitle) locTitle.textContent = detail.locationTitle || 'Trường ĐH Giao thông vận tải TP.HCM';
        if (locSub) locSub.textContent = detail.locationSub || '';
    }

    if (regBox) {
        regBox.hidden = !hasRegTime;
        const startEl = el('event-regtime-start');
        const endEl = el('event-regtime-end');
        if (startEl) startEl.textContent = detail.startReg ? `Từ: ${detail.startReg}` : '';
        if (endEl) endEl.textContent = detail.endReg ? `Đến: ${detail.endReg}` : '';
    }

    if (metaGrid) metaGrid.hidden = !hasLoc && !hasRegTime;

    renderEventDatesCards();
    renderEventObjectsCards();
    updateEventPayloadPreview();
}

// ==================== Validation & Registration Execution ====================

function getEventData(silent = false) {
    try {
        if (!currentEventState || !currentEventState.eventId) {
            throw new Error('Chưa có sự kiện nào được chọn. Hãy nhấn vào sự kiện ở trên hoặc bấm Tải sự kiện mới.');
        }
        const { eventId, dates, objects, selectedDateId, selectedObjectId } = currentEventState;
        if (dates.length > 0 && !selectedDateId) {
            throw new Error('Vui lòng chọn một ngày tham gia');
        }
        const effectiveDateId = dates.length > 0 ? selectedDateId : null;
        const effectiveObjectId = objects.length > 0 ? selectedObjectId : null;
        return api.buildEventRegistration(eventId, effectiveDateId, effectiveObjectId);
    } catch (error) {
        if (!silent) showToast(escapeHtml(error.message), 'error');
        return null;
    }
}

function updateEventPayloadPreview() {
    const summaryEl = el('event-payload-summary');
    if (!summaryEl) return;
    const data = getEventData(true);
    if (!data) {
        summaryEl.textContent = 'Chưa chọn sự kiện.';
        return;
    }
    const dateObj = currentEventState?.dates?.find(d => d.id === data.payload.dateId);
    const objItem = currentEventState?.objects?.find(o => o.id === data.payload.objectId);
    const datePart = data.payload.dateId != null
        ? `dateId=${data.payload.dateId}${dateObj ? ` (${dateObj.label})` : ''}`
        : 'dateId=(không yêu cầu)';
    const objectPart = data.payload.objectId != null
        ? `objectId=${data.payload.objectId}${objItem ? ` (${objItem.label})` : ''}`
        : 'objectId=(trống)';
    summaryEl.textContent = `Tự động đồng bộ: POST /api/v1${data.endpoint} • ${datePart} • ${objectPart}`;
}

function updateEventButtons() {
    const hasEvent = Boolean(currentEventState?.eventId);
    const autoBtn = el('event-auto-btn');
    const stopBtn = el('event-stop-btn');
    const regBtn = el('event-register-btn');
    const cancelBtn = el('event-cancel-btn');

    if (autoBtn) autoBtn.disabled = !hasEvent || !!eventAutoRun || eventManualBusy;
    if (stopBtn) stopBtn.disabled = !eventAutoRun;
    if (regBtn) regBtn.disabled = !hasEvent || !!eventAutoRun || !!eventRequestInFlight || eventManualBusy;
    if (cancelBtn) cancelBtn.disabled = !hasEvent || !!eventAutoRun || !!eventRequestInFlight || eventManualBusy;
}

function isCurrentEventRun(run) {
    return eventAutoRun === run;
}

// Keep the in-flight request serialized even across Stop -> Start.
async function sendEventRequest(action, run = null) {
    while (eventRequestInFlight) {
        await eventRequestInFlight;
        if (run && !isCurrentEventRun(run)) return null;
    }
    if (run && !isCurrentEventRun(run)) return null;
    const pending = (async () => {
        try {
            return await action();
        } catch (_) {
            return { success: false, isNetworkError: true, message: 'Không thể hoàn tất yêu cầu; vui lòng kiểm tra kết nối' };
        }
    })();
    eventRequestInFlight = pending;
    updateEventButtons();
    try {
        return await pending;
    } finally {
        if (eventRequestInFlight === pending) eventRequestInFlight = null;
        updateEventButtons();
    }
}

function markCurrentEventRegisteredIfMatch(eventId) {
    if (currentEventState && currentEventState.eventId === eventId) {
        currentEventState.isRegistered = true;
        const regPill = el('event-registered-pill');
        if (regPill) regPill.hidden = false;
    }
}

async function handleRegisterEvent() {
    if (eventAutoRun || eventRequestInFlight || eventManualBusy) return;
    const data = getEventData();
    if (!data) return;
    saveEventFormState();
    eventManualBusy = true;
    setEventStatus(`Đang đăng ký sự kiện #${data.eventId}...`);
    addEventLog(`🎟 Đăng ký ngay: eventId=${data.eventId}, payload=${JSON.stringify(data.payload)}`);
    try {
        const result = await sendEventRequest(() => api.registerEvent(data.eventId, data.payload.dateId, data.payload.objectId));
        const done = result.success === true || result.alreadyRegistered === true;
        addEventLog(`${done ? '✅' : '❌'} ${result.message}`, done ? 'success' : 'error');
        showToast(escapeHtml(safeEventMessage(result.message)), done ? 'success' : 'error');
        if (done) {
            markCurrentEventRegisteredIfMatch(data.eventId);
            if (typeof playSuccessSound === 'function') playSuccessSound();
        }
        setEventStatus(done ? 'Đăng ký sự kiện thành công' : 'Đăng ký chưa thành công');
    } finally {
        eventManualBusy = false;
        updateEventButtons();
    }
}

async function handleCancelEvent() {
    if (eventAutoRun || eventRequestInFlight || eventManualBusy) return;
    if (!currentEventState?.eventId) {
        showToast('Chưa có sự kiện nào được chọn để hủy', 'error');
        return;
    }
    const eventId = currentEventState.eventId;
    if (!confirm(`Bạn có chắc muốn hủy đăng ký sự kiện #${eventId}?`)) return;
    eventManualBusy = true;
    setEventStatus(`Đang hủy đăng ký sự kiện #${eventId}...`);
    addEventLog(`Đang hủy đăng ký eventId=${eventId}`);
    try {
        const result = await sendEventRequest(() => api.cancelEvent(eventId));
        const success = result.success === true;
        addEventLog(`${success ? '✅' : '❌'} ${result.message}`, success ? 'success' : 'error');
        showToast(escapeHtml(safeEventMessage(result.message)), success ? 'success' : 'error');
        if (success && currentEventState && currentEventState.eventId === eventId) {
            currentEventState.isRegistered = false;
            const regPill = el('event-registered-pill');
            if (regPill) regPill.hidden = true;
        }
        setEventStatus(success ? 'Đã hủy đăng ký sự kiện' : 'Hủy đăng ký chưa thành công');
    } finally {
        eventManualBusy = false;
        updateEventButtons();
    }
}

function getEventAutoSettings() {
    const state = readEventAutoForm();
    const range = getEventDelayRange(state.delayMin, state.delayMax);
    let targetTime = null;
    if (state.timer) {
        if (!/^([01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?$/.test(state.timer)) throw new Error('Giờ hẹn không hợp lệ');
        const now = new Date();
        const [hours, minutes, seconds = 0] = state.timer.split(':').map(Number);
        const target = new Date(now.getFullYear(), now.getMonth(), now.getDate(), hours, minutes, seconds);
        if (target <= now) target.setDate(target.getDate() + 1);
        targetTime = target.getTime();
    }
    return { ...range, targetTime };
}

function startAutoEvent() {
    if (eventAutoRun || eventManualBusy) return;
    const data = getEventData();
    if (!data) return;
    let settings;
    try {
        settings = getEventAutoSettings();
    } catch (error) {
        showToast(escapeHtml(error.message), 'error');
        return;
    }
    saveEventFormState();
    const run = {
        data: Object.freeze({ ...data, payload: Object.freeze({ ...data.payload }) }),
        ...settings,
        attempts: 0,
        requests: 0,
        timeout: null,
        cancelWait: null
    };
    eventAutoRun = run;
    const cfgEl = el('event-run-config');
    if (cfgEl) {
        cfgEl.textContent = `Đang săn tự động: eventId=${data.eventId}, payload=${JSON.stringify(data.payload)}, delay=${settings.delayMin}–${settings.delayMax} ms (liên tục đến khi thành công).`;
    }
    updateEventButtons();
    return runLocalEventLoop(run);
}

function waitForEventRun(run, milliseconds) {
    return new Promise(resolve => {
        if (!isCurrentEventRun(run)) return resolve(false);
        let remaining = milliseconds;
        const finish = value => {
            if (run.timeout !== null) clearTimeout(run.timeout);
            run.timeout = null;
            run.cancelWait = null;
            resolve(value);
        };
        run.cancelWait = () => finish(false);
        const schedule = () => {
            const chunk = Math.min(remaining, 2147483647);
            run.timeout = setTimeout(() => {
                if (!isCurrentEventRun(run)) return finish(false);
                remaining -= chunk;
                if (remaining > 0) schedule();
                else finish(true);
            }, chunk);
        };
        schedule();
    });
}

function finishEventRun(run, status) {
    if (!isCurrentEventRun(run)) return;
    eventAutoRun = null;
    if (run.cancelWait) run.cancelWait();
    updateEventButtons();
    setEventStatus(status);
}

function stopAutoEvent() {
    const run = eventAutoRun;
    if (!run) return;
    finishEventRun(run, `Đã dừng (${run.attempts} lượt nghiệp vụ; ${run.requests} request)${eventRequestInFlight ? ' — chờ phản hồi request hiện tại' : ''}`);
    addEventLog('🛑 Đã dừng tự động săn vé sự kiện.', 'warning');
}

async function runLocalEventLoop(run) {
    if (run.targetTime !== null && run.targetTime > Date.now()) {
        const time = new Date(run.targetTime).toLocaleString('vi-VN');
        addEventLog(`⏳ Hẹn giờ mở cổng đến ${time}. Giữ tab và trình duyệt hoạt động.`);
        setEventStatus(`Đang chờ giờ hẹn ${time}`);
        if (!await waitForEventRun(run, run.targetTime - Date.now())) return;
    }
    if (!isCurrentEventRun(run)) return;
    addEventLog(`🚀 Bắt đầu tự động săn sự kiện #${run.data.eventId}: payload=${JSON.stringify(run.data.payload)}`);
    let consecutiveErrors = 0;

    while (isCurrentEventRun(run)) {
        const result = await sendEventRequest(() => {
            run.requests++;
            setEventStatus(`Đang gửi request #${run.requests} (lượt nghiệp vụ ${run.attempts + 1})...`);
            addEventLog(`🔄 Lượt #${run.attempts + 1} — request ${run.requests}`);
            return api.registerEvent(
                run.data.eventId,
                run.data.payload.dateId,
                run.data.payload.objectId,
                () => isCurrentEventRun(run),
                message => {
                    if (!isCurrentEventRun(run)) return;
                    setEventStatus(message);
                    addEventLog(message, 'warning');
                }
            );
        }, run);

        if (!isCurrentEventRun(run) || !result) return;

        if (result.isAuthenticationFailed || (result.isUnauthorized && !api.getCredentials())) {
            addEventLog(`❌ ${result.message} Cần đăng nhập lại để tiếp tục.`, 'error');
            finishEventRun(run, 'Cần đăng nhập lại — kiểm tra tài khoản/mật khẩu và bật Ghi nhớ');
            return;
        }

        const transient = result.isUnauthorized || result.isServerError || result.isNetworkError || result.isRateLimit || result.statusCode >= 500;
        if (!transient) run.attempts++;

        if (result.success === true || result.alreadyRegistered === true) {
            const msg = result.alreadyRegistered
                ? `✅ ĐÃ ĐĂNG KÝ TRƯỚC ĐÓ: ${result.message}`
                : `✅ THÀNH CÔNG: ${result.message}`;
            addEventLog(msg, 'success');
            markCurrentEventRegisteredIfMatch(run.data.eventId);
            finishEventRun(run, `Đăng ký thành công sau ${run.attempts} lượt (${run.requests} request)`);
            showToast(result.alreadyRegistered ? 'Sự kiện này đã được đăng ký!' : 'Đăng ký sự kiện thành công!', 'success');
            if (typeof playSuccessSound === 'function') playSuccessSound();
            return;
        }

        addEventLog(`❌ Lượt #${run.attempts}: ${result.message} — Tiếp tục săn...`, 'error');

        if (transient) {
            consecutiveErrors++;
            const baseBackoff = result.isUnauthorized ? 5000 : Math.min(2000 + consecutiveErrors * 500, 5000);
            const backoff = Math.max(baseBackoff + Math.floor(Math.random() * 501), result.retryAfterMs || 0);
            addEventLog(`⚠️ Backoff lỗi Portal/phiên/kết nối: ${backoff} ms. Sẽ tự tiếp tục khi Portal hồi phục.`, 'warning');
            setEventStatus(`Portal/phiên chưa sẵn sàng — thử lại sau ${backoff} ms`);
            if (!await waitForEventRun(run, backoff)) return;
        } else {
            consecutiveErrors = 0;
        }

        const { delayMin, delayMax } = run;
        const delay = Math.floor(Math.random() * (delayMax - delayMin + 1)) + delayMin;
        setEventStatus(`Đang chờ ${delay} ms trước lượt tiếp theo (đã thử ${run.attempts} lượt)`);
        if (!await waitForEventRun(run, delay)) return;
    }
}
