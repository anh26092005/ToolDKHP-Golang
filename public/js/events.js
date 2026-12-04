/** Event registration on Cloudflare/Go: auto-discovered from Portal notifications + cancellable browser loop. */
const EVENT_FORM_DEFAULTS = Object.freeze({
    eventId: '', dateId: '', objectId: '',
    retries: '0', delayMin: '360', delayMax: '800', timer: ''
});
const EVENT_FORM_FIELDS = {
    eventId: 'event-id-input',
    dateId: 'event-date-id-input',
    objectId: 'event-object-id-input',
    retries: 'event-retry-input',
    delayMin: 'event-delay-min-input',
    delayMax: 'event-delay-max-input',
    timer: 'event-timer-input'
};

let eventAutoRun = null;
let eventRequestInFlight = null;
let eventManualBusy = false;
let discoveredEvents = [];
let selectedEventId = null;
let selectedEventDetail = null;
let selectedEventDates = [];
let selectedEventObjects = [];
let selectedEventInfo = null;
let eventNotesLoaded = false;
let eventLoadSequence = 0;
let eventBannerDismissed = false;
const registeredEventIds = new Set();
const EVENT_TICKET_MONTHS = Object.freeze(['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC']);

function parseEventRetries(value) {
    const text = String(value ?? '').trim();
    const number = Number(text);
    if (!/^\d+$/.test(text) || !Number.isSafeInteger(number) || number < 0) {
        throw new Error('Số lượt thử phải là số nguyên >= 0 (0 = săn đến khi thành công)');
    }
    return number;
}

function getEventDraftKey() {
    const account = api.studentInfo?.maSinhVien || api.getCredentials()?.username;
    return account ? `dkhp_event_form_state:${encodeURIComponent(account)}` : null;
}

function readEventForm() {
    const state = {};
    for (const [key, id] of Object.entries(EVENT_FORM_FIELDS)) {
        const el = document.getElementById(id);
        state[key] = el ? String(el.value || '').trim() : '';
    }
    return state;
}

const EVENT_DRAFT_VERSION = 3;

function saveEventFormState() {
    try {
        const key = getEventDraftKey();
        if (key) sessionStorage.setItem(key, JSON.stringify({ ...readEventForm(), v: EVENT_DRAFT_VERSION }));
    } catch (_) { /* Registration still works when browser storage is unavailable. */ }
}

function getEventDelayRange(min, max) {
    const delayMin = api.parsePositiveInteger(min, 'Delay Min (ms)');
    const delayMax = api.parsePositiveInteger(max, 'Delay Max (ms)');
    if (delayMin > delayMax) throw new Error('Delay Min phải nhỏ hơn hoặc bằng Delay Max (ms)');
    return { delayMin, delayMax };
}

function restoreEventFormState() {
    let state = { ...EVENT_FORM_DEFAULTS };
    let saved = null;
    try {
        const key = getEventDraftKey();
        saved = key && JSON.parse(sessionStorage.getItem(key) || 'null');
        if (saved && typeof saved === 'object') {
            state = { ...state, ...saved };
            // Migrate old pre-v3 drafts that still carry previous defaults (10 / 100-150 / 360-560)
            if (saved.v !== EVENT_DRAFT_VERSION) {
                if (state.retries === '10') state.retries = EVENT_FORM_DEFAULTS.retries;
                if ((state.delayMin === '100' && state.delayMax === '150') ||
                    (state.delayMin === '360' && state.delayMax === '560')) {
                    state.delayMin = EVENT_FORM_DEFAULTS.delayMin;
                    state.delayMax = EVENT_FORM_DEFAULTS.delayMax;
                }
            }
        }
    } catch (_) { }
    try {
        getEventDelayRange(saved?.delayMin, saved?.delayMax);
    } catch (_) {
        state.delayMin = EVENT_FORM_DEFAULTS.delayMin;
        state.delayMax = EVENT_FORM_DEFAULTS.delayMax;
    }
    try {
        parseEventRetries(state.retries);
    } catch (_) {
        state.retries = EVENT_FORM_DEFAULTS.retries;
    }
    for (const [key, id] of Object.entries(EVENT_FORM_FIELDS)) {
        const el = document.getElementById(id);
        if (el) el.value = String(state[key] ?? EVENT_FORM_DEFAULTS[key]);
    }
    updateEventForm();
}

function setupEventForm() {
    const form = document.getElementById('tab-events');
    if (form) {
        form.addEventListener('input', event => {
            if (event?.target?.id && Object.values(EVENT_FORM_FIELDS).includes(event.target.id)) {
                updateEventForm();
                saveEventFormState();
            }
        });
        form.addEventListener('change', event => {
            const target = event?.target;
            if (target?.name === 'event-date-option') {
                const dateInput = document.getElementById('event-date-id-input');
                if (dateInput) dateInput.value = target.value;
            } else if (target?.name === 'event-object-option') {
                const objectInput = document.getElementById('event-object-id-input');
                if (objectInput) objectInput.value = target.value;
            }
            updateEventForm();
            saveEventFormState();
        });
    }
    window.addEventListener('pagehide', stopAutoEvent);
    updateEventForm();
}

// ==================== Event Discovery from /notification/getNote ====================

function decodeBasicHtmlEntities(text) {
    return String(text || '')
        .replace(/&nbsp;/gi, ' ')
        .replace(/&amp;/gi, '&')
        .replace(/&lt;/gi, '<')
        .replace(/&gt;/gi, '>')
        .replace(/&quot;/gi, '"')
        .replace(/&#0*39;|&#x0*27;/gi, "'");
}

function stripHtmlTags(html) {
    return decodeBasicHtmlEntities(
        String(html || '')
            .replace(/<br\s*\/?>/gi, '\n')
            .replace(/<\/(?:p|div|li|h[1-6])>/gi, '\n')
            .replace(/<[^>]*>/g, ' ')
    )
        .replace(/[ \t]+\n/g, '\n')
        .replace(/\n{3,}/g, '\n\n')
        .replace(/[ \t]{2,}/g, ' ')
        .trim();
}

function parseEventNotes(notes) {
    if (!Array.isArray(notes)) return [];
    const seen = new Set();
    const events = [];

    const addEvent = (rawId, title, noteTitle) => {
        const eventId = Number(rawId);
        if (!Number.isSafeInteger(eventId) || eventId <= 0 || seen.has(eventId)) return;
        seen.add(eventId);
        const cleanTitle = stripHtmlTags(title) || stripHtmlTags(noteTitle) || `Sự kiện #${eventId}`;
        events.push({
            eventId,
            title: cleanTitle,
            noteTitle: stripHtmlTags(noteTitle) || 'Thông báo sự kiện',
            portalUrl: `https://portal.ut.edu.vn/event/${eventId}`
        });
    };

    for (const item of notes) {
        if (!item || typeof item !== 'object') continue;
        const noteTitle = item.tieuDe || item.title || '';
        const content = String(item.noiDung || item.content || '');
        let foundInItem = false;

        // Match anchor tags pointing to /event/{id} or https://portal.ut.edu.vn/event/{id}
        const anchorRegex = /<a\b[^>]*\bhref\s*=\s*["']([^"']*\/event\/(\d+)[^"']*)["'][^>]*>([\s\S]*?)<\/a>/gi;
        let match;
        while ((match = anchorRegex.exec(content)) !== null) {
            foundInItem = true;
            addEvent(match[2], match[3], noteTitle);
        }

        // Fallback: check url field or plain /event/{id} link in content
        if (!foundInItem) {
            const urlText = String(item.url || '');
            const urlMatch = urlText.match(/\/event\/(\d+)/i) || content.match(/\/event\/(\d+)/i);
            if (urlMatch) {
                addEvent(urlMatch[1], stripHtmlTags(content) || noteTitle, noteTitle);
            }
        }
    }
    return events;
}

function normalizeEventDates(list) {
    if (!Array.isArray(list)) return [];
    return list
        .map(item => {
            const id = Number(item?.id ?? item?.dateId);
            if (!Number.isSafeInteger(id) || id <= 0) return null;
            const label = String(item?.date || item?.ngay || item?.ten || item?.name || `Ngày #${id}`).trim();
            return { id, label, raw: item };
        })
        .filter(Boolean);
}

function normalizeEventObjects(list) {
    if (!Array.isArray(list)) return [];
    return list
        .map(item => {
            const id = Number(item?.id ?? item?.objectId);
            if (!Number.isSafeInteger(id) || id <= 0) return null;
            const label = String(item?.name || item?.ten || item?.tenDoiTuong || item?.objectName || item?.title || item?.label || `Đối tượng #${id}`).trim();
            return { id, label, raw: item };
        })
        .filter(Boolean);
}

function renderEventNotesList() {
    const container = document.getElementById('event-notes-list');
    if (!container) return;
    if (discoveredEvents.length === 0) {
        container.innerHTML = '<div class="event-empty-state">Hiện chưa có sự kiện nào đang mở đăng ký trên Portal.</div>';
        return;
    }
    container.innerHTML = discoveredEvents.map((ev, index) => {
        const activeClass = Number(selectedEventId) === ev.eventId ? ' active' : '';
        const registeredBadge = registeredEventIds.has(ev.eventId)
            ? '<span class="event-note-registered-pill">✓ Đã ĐK</span>'
            : '';
        return `
            <button type="button" class="event-note-item${activeClass}" data-event-id="${ev.eventId}" onclick="selectEvent(${ev.eventId})">
                <div class="event-note-main">
                    <div class="event-note-kicker">${index + 1}. ${escapeHtml(ev.noteTitle)}</div>
                    <div class="event-note-title">${escapeHtml(ev.title)}</div>
                </div>
                ${registeredBadge}
                <span class="event-note-chevron" aria-hidden="true">›</span>
            </button>
        `;
    }).join('');
}

function renderEventOptions(containerId, sectionId, inputName, items, selectedId) {
    const section = document.getElementById(sectionId);
    const container = document.getElementById(containerId);
    if (!section || !container) return;
    if (!items || items.length === 0) {
        section.hidden = true;
        container.innerHTML = '';
        return;
    }
    section.hidden = false;
    container.innerHTML = items.map(item => {
        const checked = String(item.id) === String(selectedId) ? ' checked' : '';
        return `
            <label class="event-date-card">
                <input type="radio" name="${inputName}" value="${item.id}"${checked} hidden>
                <strong>${escapeHtml(item.label)}</strong>
                <span class="event-option-check" aria-hidden="true">✓</span>
            </label>
        `;
    }).join('');
}

function formatEventDescriptionHtml(text) {
    const lines = String(text || '').split(/\n+/).map(l => l.trim()).filter(Boolean);
    return lines.map(line => {
        const escaped = escapeHtml(line);
        const formatted = escaped.replace(/^(\d+\.\s*[^:]{2,40}:)/, '<strong>$1</strong>');
        return `<p>${formatted}</p>`;
    }).join('');
}

function setNodeText(id, text) {
    const el = document.getElementById(id);
    if (el) el.textContent = text;
}

function setNodeHidden(id, hidden) {
    const el = document.getElementById(id);
    if (el) el.hidden = !!hidden;
}

function isRegisteredEventInfo(info) {
    if (!info) return false;
    if (Array.isArray(info)) {
        return info.some(item => isRegisteredEventInfo(item));
    }
    if (typeof info !== 'object') return false;
    const keys = Object.keys(info);
    if (keys.length === 0) return false;
    if (info.isRegistered === false || info.registered === false || info.daDangKy === false) {
        return Boolean(info.id || info.date || info.eventDate || info.ngayThamGia);
    }
    return true;
}

function getPrimaryEventInfoRecord(info) {
    if (!info) return {};
    if (Array.isArray(info)) {
        return info.find(item => item && typeof item === 'object' && Object.keys(item).length > 0) || {};
    }
    return typeof info === 'object' ? info : {};
}

function pickFirstEventText(source, keys) {
    if (!source || typeof source !== 'object') return '';
    for (const key of keys) {
        const value = source[key];
        if (typeof value === 'string' && value.trim()) {
            const clean = stripHtmlTags(value);
            if (clean) return clean;
        }
    }
    return '';
}

function parseEventTicketDate(raw) {
    const text = stripHtmlTags(raw);
    if (!text) return null;

    let day, month, year;
    let match = text.match(/(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{4})/);
    if (match) {
        day = Number(match[1]);
        month = Number(match[2]);
        year = Number(match[3]);
    } else {
        match = text.match(/(\d{4})[\/\-](\d{1,2})[\/\-](\d{1,2})/);
        if (match) {
            year = Number(match[1]);
            month = Number(match[2]);
            day = Number(match[3]);
        }
    }

    if (!day || !month || !year || month < 1 || month > 12 || day < 1 || day > 31) {
        return null;
    }

    const dayStr = String(day).padStart(2, '0');
    const monthStr = String(month).padStart(2, '0');
    return {
        day: dayStr,
        monthShort: EVENT_TICKET_MONTHS[month - 1],
        year: String(year),
        formatted: `${dayStr}/${monthStr}/${year}`
    };
}

function resolveEventTicketStatus(record) {
    const rawText = pickFirstEventText(record, [
        'statusName', 'tenTrangThai', 'trangThaiText', 'trangThaiDuyet',
        'approvalStatus', 'stateName'
    ]) || (typeof record?.trangThai === 'string' ? stripHtmlTags(record.trangThai) : '')
      || (typeof record?.status === 'string' ? stripHtmlTags(record.status) : '');

    if (rawText) {
        const normalized = rawText.toLowerCase();
        if (normalized === 'approved' || normalized === 'da_duyet') {
            return { label: 'Đã Duyệt', tone: 'approved' };
        }
        if (normalized === 'pending' || normalized === 'cho_duyet' || normalized.includes('chờ')) {
            return {
                label: (normalized === 'pending' || normalized === 'cho_duyet') ? 'Chờ duyệt' : rawText,
                tone: 'pending'
            };
        }
        if (normalized === 'rejected' || normalized === 'tu_choi' || normalized.includes('từ chối')) {
            return {
                label: (normalized === 'rejected' || normalized === 'tu_choi') ? 'Từ chối' : rawText,
                tone: 'rejected'
            };
        }
        if (normalized === 'registered' || normalized === 'da_dang_ky') {
            return { label: 'Đã đăng ký', tone: 'approved' };
        }
        return { label: rawText, tone: 'approved' };
    }

    if (record?.isApproved === true || record?.daDuyet === true || record?.approved === true || record?.trangThai === 1 || record?.status === 1) {
        return { label: 'Đã Duyệt', tone: 'approved' };
    }
    if (record?.isApproved === false || record?.daDuyet === false || record?.approved === false || record?.trangThai === 0 || record?.status === 0) {
        return { label: 'Chờ duyệt', tone: 'pending' };
    }
    return { label: 'Đã đăng ký', tone: 'approved' };
}

function buildFallbackEventRegistrationInfo(eventId, { dateId = null, objectId = null } = {}) {
    const detail = selectedEventDetail && typeof selectedEventDetail === 'object' ? selectedEventDetail : {};
    const discovered = discoveredEvents.find(ev => ev.eventId === Number(eventId));
    const chosenDate = selectedEventDates.find(item => String(item.id) === String(dateId)) || selectedEventDates[0] || null;
    const chosenObject = selectedEventObjects.find(item => String(item.id) === String(objectId)) || null;
    return {
        eventId: Number(eventId),
        dateId: chosenDate?.id ?? dateId ?? null,
        objectId: chosenObject?.id ?? objectId ?? null,
        eventName: pickFirstEventText(detail, ['tenSuKien', 'title', 'name', 'tieuDe', 'eventName']) || discovered?.title || `Sự kiện #${eventId}`,
        date: chosenDate?.label || pickFirstEventText(detail, ['ngayToChuc', 'ngaySuKien', 'eventDate', 'date', 'tuNgay', 'ngayBatDau', 'startDate']),
        objectName: chosenObject?.label || '',
        status: 'Đã đăng ký',
        _optimistic: true
    };
}

function extractEventTicketModel() {
    const discovered = discoveredEvents.find(ev => ev.eventId === Number(selectedEventId));
    const detail = selectedEventDetail && typeof selectedEventDetail === 'object' ? selectedEventDetail : {};
    const record = getPrimaryEventInfoRecord(selectedEventInfo);
    const nestedEvent = record.event && typeof record.event === 'object' ? record.event : {};
    const nestedDate = (record.eventDate && typeof record.eventDate === 'object' ? record.eventDate : null)
        || (record.dateInfo && typeof record.dateInfo === 'object' ? record.dateInfo : null)
        || {};

    const currentDateId = document.getElementById('event-date-id-input')?.value || '';
    const currentObjectId = document.getElementById('event-object-id-input')?.value || '';
    const recordDateId = record.dateId ?? record.eventDateId ?? nestedDate.id ?? currentDateId;
    const recordObjectId = record.objectId ?? record.eventObjectId ?? currentObjectId;

    const matchedDate = selectedEventDates.find(item => String(item.id) === String(recordDateId))
        || (selectedEventDates.length === 1 ? selectedEventDates[0] : null);
    const matchedObject = selectedEventObjects.find(item => String(item.id) === String(recordObjectId)) || null;
    const dateRaw = matchedDate?.raw && typeof matchedDate.raw === 'object' ? matchedDate.raw : {};

    const sources = [record, nestedDate, nestedEvent, dateRaw, detail];
    const pickFromAll = keys => {
        for (const src of sources) {
            const val = pickFirstEventText(src, keys);
            if (val) return val;
        }
        return '';
    };

    const title = pickFromAll(['eventName', 'tenSuKien', 'title', 'name', 'tieuDe'])
        || discovered?.title
        || `Sự kiện #${selectedEventId}`;

    const status = resolveEventTicketStatus(record);

    const rawDate = pickFirstEventText(record, ['date', 'eventDate', 'ngayThamGia', 'ngayToChuc', 'ngaySuKien', 'ngay', 'startDate', 'tuNgay'])
        || pickFirstEventText(nestedDate, ['date', 'ngay', 'ngayThamGia'])
        || matchedDate?.label
        || pickFirstEventText(detail, ['ngayToChuc', 'ngaySuKien', 'eventDate', 'date', 'tuNgay', 'ngayBatDau', 'startDate']);
    const dateInfo = parseEventTicketDate(rawDate);
    const dateText = dateInfo ? dateInfo.formatted : rawDate;

    let timeText = pickFromAll(['timeRange', 'thoiGian', 'khungGio', 'time']);
    if (!timeText) {
        const startTime = pickFromAll(['startTime', 'timeStart', 'gioBatDau', 'tuGio', 'fromTime', 'thoiGianBatDau']);
        const endTime = pickFromAll(['endTime', 'timeEnd', 'gioKetThuc', 'denGio', 'toTime', 'thoiGianKetThuc']);
        if (startTime && endTime) {
            timeText = `${startTime} — ${endTime}`;
        } else if (startTime || endTime) {
            timeText = startTime || endTime;
        }
    }
    if (!timeText) {
        const fromDate = pickFirstEventText(detail, ['tuNgay', 'ngayBatDau', 'startDate']);
        const toDate = pickFirstEventText(detail, ['denNgay', 'ngayKetThuc', 'endDate']);
        const range = [fromDate, toDate].filter(Boolean).join(' — ');
        if (range && range !== dateText) timeText = range;
    }

    let locationName = pickFromAll(['locationName', 'tenDiaDiem', 'venue', 'place', 'diaDiem', 'location', 'room', 'phong']);
    let locationAddress = pickFromAll(['address', 'diaChi', 'locationDetail', 'chiTietDiaDiem', 'subAddress']);
    if (!locationName && locationAddress) {
        locationName = locationAddress;
        locationAddress = '';
    } else if (locationAddress && locationName && locationAddress.toLowerCase() === locationName.toLowerCase()) {
        locationAddress = '';
    }

    const objectLabel = pickFirstEventText(record, ['objectName', 'tenDoiTuong'])
        || matchedObject?.label
        || '';

    return {
        title,
        status,
        dateInfo,
        dateText,
        timeText,
        locationName,
        locationAddress,
        objectLabel
    };
}

function renderRegisteredEventTicket() {
    const model = extractEventTicketModel();
    const stubHtml = model.dateInfo
        ? `
            <span class="event-ticket-day">${escapeHtml(model.dateInfo.day)}</span>
            <span class="event-ticket-month">${escapeHtml(model.dateInfo.monthShort)}</span>
            <span class="event-ticket-year">${escapeHtml(model.dateInfo.year)}</span>
        `
        : `
            <span class="event-ticket-day" aria-hidden="true">✓</span>
            <span class="event-ticket-month">ĐÃ ĐK</span>
        `;

    const badgeClass = model.status.tone === 'pending'
        ? 'event-ticket-status-pill pending'
        : model.status.tone === 'rejected'
            ? 'event-ticket-status-pill rejected'
            : 'event-ticket-status-pill';

    const rows = [];
    if (model.dateText) {
        rows.push(`
            <div class="event-ticket-row">
                <svg class="event-ticket-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                    <circle cx="12" cy="12" r="10"></circle>
                    <polyline points="12 6 12 12 16 14"></polyline>
                </svg>
                <div class="event-ticket-row-content">
                    <strong class="event-ticket-value">${escapeHtml(model.dateText)}</strong>
                </div>
            </div>
        `);
    }
    if (model.timeText) {
        rows.push(`
            <div class="event-ticket-row">
                <svg class="event-ticket-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                    <rect x="3" y="4" width="18" height="18" rx="2" ry="2"></rect>
                    <line x1="16" y1="2" x2="16" y2="6"></line>
                    <line x1="8" y1="2" x2="8" y2="6"></line>
                    <line x1="3" y1="10" x2="21" y2="10"></line>
                </svg>
                <div class="event-ticket-row-content">
                    <span class="event-ticket-label">THỜI GIAN:</span>
                    <strong class="event-ticket-value">${escapeHtml(model.timeText)}</strong>
                </div>
            </div>
        `);
    }
    if (model.locationName) {
        const subAddress = model.locationAddress
            ? `<span class="event-ticket-subtext">${escapeHtml(model.locationAddress)}</span>`
            : '';
        rows.push(`
            <div class="event-ticket-row">
                <svg class="event-ticket-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                    <path d="M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0 1 18 0z"></path>
                    <circle cx="12" cy="10" r="3"></circle>
                </svg>
                <div class="event-ticket-row-content">
                    <strong class="event-ticket-value">${escapeHtml(model.locationName)}</strong>
                    ${subAddress}
                </div>
            </div>
        `);
    }
    if (model.objectLabel) {
        rows.push(`
            <div class="event-ticket-row">
                <svg class="event-ticket-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                    <path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"></path>
                    <circle cx="12" cy="7" r="4"></circle>
                </svg>
                <div class="event-ticket-row-content">
                    <span class="event-ticket-label">ĐỐI TƯỢNG:</span>
                    <strong class="event-ticket-value">${escapeHtml(model.objectLabel)}</strong>
                </div>
            </div>
        `);
    }

    return `
        <div class="event-ticket-card" role="region" aria-label="Vé đăng ký sự kiện">
            <div class="event-ticket-stub">
                ${stubHtml}
            </div>
            <div class="event-ticket-body">
                <h4 class="event-ticket-title">${escapeHtml(model.title)}</h4>
                <div class="event-ticket-badge-row">
                    <span class="${badgeClass}">${escapeHtml(model.status.label)}</span>
                </div>
                ${rows.length ? `<div class="event-ticket-details">${rows.join('')}</div>` : ''}
            </div>
        </div>
    `;
}

function renderSelectedEventDetail() {
    setNodeHidden('event-detail-empty', true);
    setNodeHidden('event-detail-loading', true);
    setNodeHidden('event-detail-body', false);

    const discovered = discoveredEvents.find(ev => ev.eventId === Number(selectedEventId));
    const detail = selectedEventDetail && typeof selectedEventDetail === 'object' ? selectedEventDetail : {};
    const alreadyRegistered = isRegisteredEventInfo(selectedEventInfo);

    const title = stripHtmlTags(detail.tenSuKien || detail.title || detail.name || detail.tieuDe || discovered?.title || `Sự kiện #${selectedEventId}`);
    const desc = stripHtmlTags(detail.moTa || detail.noiDung || detail.description || detail.content || '');
    const location = stripHtmlTags(detail.diaDiem || detail.location || detail.address || '');
    const fromTime = detail.tuNgay || detail.ngayBatDau || detail.startDate || detail.thoiGianBatDau || '';
    const toTime = detail.denNgay || detail.ngayKetThuc || detail.endDate || detail.thoiGianKetThuc || '';
    const timeText = [fromTime, toTime].filter(Boolean).join(' → ');
    const banner = detail.hinhAnh || detail.banner || detail.image || detail.anhBia || '';

    setNodeText('event-detail-title', title);
    setNodeText('event-detail-id-badge', `eventId = ${selectedEventId}`);

    const statusBar = document.getElementById('event-status-bar-wrap');
    if (statusBar) {
        statusBar.className = alreadyRegistered ? 'event-status-bar-wrap registered' : 'event-status-bar-wrap';
    }

    const statusBadge = document.getElementById('event-detail-status');
    if (statusBadge) {
        statusBadge.textContent = alreadyRegistered ? '✓ Bạn đã đăng ký sự kiện này' : '🟢 Đang mở đăng ký';
        statusBadge.className = alreadyRegistered ? 'event-status-badge registered' : 'event-status-badge';
    }

    const bannerEl = document.getElementById('event-detail-banner');
    if (bannerEl && typeof banner === 'string' && /^https?:\/\//i.test(banner.trim())) {
        bannerEl.src = banner.trim();
        setNodeHidden('event-detail-banner-wrap', false);
    } else {
        setNodeHidden('event-detail-banner-wrap', true);
    }

    const ticketEl = document.getElementById('event-registered-ticket');
    if (ticketEl) {
        if (alreadyRegistered) {
            ticketEl.innerHTML = renderRegisteredEventTicket();
            ticketEl.hidden = false;
        } else {
            ticketEl.innerHTML = '';
            ticketEl.hidden = true;
        }
    }

    setNodeHidden('event-register-btn', alreadyRegistered);
    const cancelBtn = document.getElementById('event-cancel-btn');
    if (cancelBtn) {
        cancelBtn.className = alreadyRegistered
            ? 'btn btn-danger event-cancel-cta event-cancel-cta-primary'
            : 'btn btn-outline event-cancel-cta';
        cancelBtn.textContent = alreadyRegistered ? 'HỦY ĐĂNG KÝ' : 'Hủy đăng ký';
    }

    if (alreadyRegistered) {
        setNodeHidden('event-detail-header', true);
        setNodeHidden('event-detail-desc', true);
        setNodeHidden('event-detail-meta', true);
        setNodeHidden('event-dates-section', true);
        setNodeHidden('event-objects-section', true);
        setNodeHidden('event-object-empty-note', true);
        return;
    }

    setNodeHidden('event-detail-header', false);

    const descEl = document.getElementById('event-detail-desc');
    if (descEl && desc) {
        descEl.innerHTML = formatEventDescriptionHtml(desc);
        setNodeHidden('event-detail-desc', false);
    } else {
        setNodeHidden('event-detail-desc', true);
    }

    setNodeHidden('event-detail-location-wrap', !location);
    if (location) setNodeText('event-detail-location', location);

    setNodeHidden('event-detail-time-wrap', !timeText);
    if (timeText) setNodeText('event-detail-time', timeText);

    setNodeHidden('event-detail-meta', !location && !timeText);

    const currentDateId = document.getElementById('event-date-id-input')?.value || '';
    const currentObjectId = document.getElementById('event-object-id-input')?.value || '';
    renderEventOptions('event-date-options', 'event-dates-section', 'event-date-option', selectedEventDates, currentDateId);
    renderEventOptions('event-object-options', 'event-objects-section', 'event-object-option', selectedEventObjects, currentObjectId);
    setNodeHidden('event-object-empty-note', selectedEventObjects.length > 0);
}

function updateEventTopBanner() {
    const banner = document.getElementById('event-top-banner');
    const kicker = document.getElementById('event-top-banner-kicker');
    const title = document.getElementById('event-top-banner-title');
    const badge = document.getElementById('events-tab-badge');
    const count = discoveredEvents.length;

    if (badge) {
        badge.textContent = count > 0 ? String(count) : '';
        badge.hidden = count === 0;
    }
    if (!banner) return;
    if (count === 0 || eventBannerDismissed) {
        banner.hidden = true;
        return;
    }
    const first = discoveredEvents[0];
    if (kicker) {
        kicker.textContent = count > 1
            ? `Đang có ${count} sự kiện mới chờ đăng ký`
            : (first.noteTitle || 'Đang có sự kiện mới chờ đăng ký');
    }
    if (title) {
        title.textContent = first.title;
    }
    banner.hidden = false;
}

function dismissTopEventBanner() {
    eventBannerDismissed = true;
    const banner = document.getElementById('event-top-banner');
    if (banner) banner.hidden = true;
}

function openTopEventBanner() {
    if (typeof switchTab === 'function') switchTab('events');
    if (discoveredEvents.length > 0) {
        selectEvent(discoveredEvents[0].eventId);
    }
}

function closeSelectedEvent() {
    selectedEventId = null;
    setNodeHidden('event-workspace', true);
    renderEventNotesList();
}

async function selectEvent(eventId) {
    let id;
    try {
        id = api.parsePositiveInteger(eventId, 'eventId');
    } catch (error) {
        showToast(escapeHtml(error.message), 'error');
        return null;
    }

    const seq = ++eventLoadSequence;
    selectedEventId = id;
    renderEventNotesList();
    setNodeHidden('event-workspace', false);
    setNodeHidden('event-detail-empty', true);
    setNodeHidden('event-detail-body', true);
    setNodeHidden('event-detail-loading', false);

    const eventIdInput = document.getElementById('event-id-input');
    const dateIdInput = document.getElementById('event-date-id-input');
    const objectIdInput = document.getElementById('event-object-id-input');
    if (eventIdInput) eventIdInput.value = String(id);
    if (dateIdInput) dateIdInput.value = '';
    if (objectIdInput) objectIdInput.value = '';

    const [detailRes, datesRes, objectsRes, infoRes] = await Promise.all([
        api.getEventDetail(id).catch(() => ({ success: false, data: null })),
        api.getEventDates(id).catch(() => ({ success: false, data: [] })),
        api.getEventObjects(id).catch(() => ({ success: false, data: [] })),
        api.getEventInfo(id).catch(() => ({ success: false, data: null }))
    ]);

    if (seq !== eventLoadSequence) return null;

    selectedEventDetail = detailRes.data;
    selectedEventDates = normalizeEventDates(datesRes.data);
    selectedEventObjects = normalizeEventObjects(objectsRes.data);
    selectedEventInfo = infoRes.data;

    if (isRegisteredEventInfo(selectedEventInfo)) {
        registeredEventIds.add(id);
    } else {
        registeredEventIds.delete(id);
    }

    if (dateIdInput) {
        dateIdInput.value = selectedEventDates.length > 0 ? String(selectedEventDates[0].id) : '';
    }
    if (objectIdInput) {
        objectIdInput.value = selectedEventObjects.length > 0 ? String(selectedEventObjects[0].id) : '';
    }

    renderSelectedEventDetail();
    renderEventNotesList();
    updateEventForm();
    saveEventFormState();

    const title = discoveredEvents.find(ev => ev.eventId === id)?.title || `Sự kiện`;
    addEventLog(`📌 Đã tải sự kiện: ${title}.`, 'info');
    return { eventId: id, detail: selectedEventDetail, dates: selectedEventDates, objects: selectedEventObjects, info: selectedEventInfo };
}

async function loadEventNotes(force = false) {
    if (eventNotesLoaded && !force) return discoveredEvents;
    const statusEl = document.getElementById('event-notes-status');
    const refreshBtn = document.getElementById('event-refresh-btn');
    if (statusEl) statusEl.textContent = 'Đang tải...';
    if (refreshBtn) refreshBtn.disabled = true;

    try {
        const res = await api.getEventNotes();
        if (!res.success) {
            if (statusEl) statusEl.textContent = 'Lỗi tải dữ liệu';
            addEventLog(`❌ Không thể tải thông báo sự kiện: ${res.message}`, 'error');
            return [];
        }
        discoveredEvents = parseEventNotes(res.data);
        eventNotesLoaded = true;
        if (force) eventBannerDismissed = false;
        if (statusEl) statusEl.textContent = `${discoveredEvents.length} sự kiện`;
        renderEventNotesList();
        updateEventTopBanner();

        if (discoveredEvents.length === 0) {
            selectedEventId = null;
            selectedEventDetail = null;
            selectedEventDates = [];
            selectedEventObjects = [];
            selectedEventInfo = null;
            setNodeHidden('event-workspace', true);
            updateEventForm();
        } else if (selectedEventId && !discoveredEvents.some(ev => ev.eventId === Number(selectedEventId))) {
            selectedEventId = null;
            setNodeHidden('event-workspace', true);
        }
        return discoveredEvents;
    } finally {
        if (refreshBtn) refreshBtn.disabled = false;
    }
}

// ==================== Validation & Payload Builder ====================

// Both manual and automatic registration use this validation/payload builder.
function getEventData(silent = false) {
    try {
        const state = readEventForm();
        return api.buildEventRegistration(state.eventId, state.dateId, state.objectId);
    } catch (error) {
        if (!silent) showToast(escapeHtml(error.message), 'error');
        return null;
    }
}

function updateEventForm() {
    const data = getEventData(true);
    const endpointEl = document.getElementById('event-endpoint-preview');
    const payloadEl = document.getElementById('event-payload-preview');
    const validationEl = document.getElementById('event-validation');
    if (endpointEl) {
        endpointEl.textContent =
            `POST https://portal.ut.edu.vn/api/v1${data ? data.endpoint : '/eventWeb/register?eventId=<chọn sự kiện>'}`;
    }
    if (payloadEl) {
        payloadEl.textContent = data ? JSON.stringify(data.payload, null, 2) : 'Chưa có payload hợp lệ.';
    }
    if (validationEl) {
        validationEl.textContent = data
            ? 'Sẵn sàng gửi đăng ký (dateId/objectId chỉ gửi kèm khi sự kiện có).'
            : 'Chọn một sự kiện ở trên hoặc nhập eventId hợp lệ trong Tùy chỉnh nâng cao.';
    }
}

// ==================== Safe Logging & Status ====================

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
    const el = document.getElementById('event-run-status');
    if (el) el.textContent = text;
    updateStatus(text);
}

function updateEventButtons() {
    const autoBtn = document.getElementById('event-auto-btn');
    const stopBtn = document.getElementById('event-stop-btn');
    const regBtn = document.getElementById('event-register-btn');
    const cancelBtn = document.getElementById('event-cancel-btn');
    if (autoBtn) autoBtn.disabled = !!eventAutoRun || eventManualBusy;
    if (stopBtn) stopBtn.disabled = !eventAutoRun;
    if (regBtn) regBtn.disabled = !!eventAutoRun || !!eventRequestInFlight || eventManualBusy;
    if (cancelBtn) cancelBtn.disabled = !!eventAutoRun || !!eventRequestInFlight || eventManualBusy;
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

function getSelectedEventDisplayName(eventId) {
    const discovered = discoveredEvents.find(ev => ev.eventId === Number(eventId));
    return stripHtmlTags(selectedEventDetail?.tenSuKien || selectedEventDetail?.title || discovered?.title || 'sự kiện đã chọn');
}

async function markEventRegistered(eventId, { dateId = null, objectId = null } = {}) {
    const id = Number(eventId);
    if (!Number.isSafeInteger(id) || id <= 0) return;
    registeredEventIds.add(id);

    if (Number(selectedEventId) === id) {
        selectedEventInfo = buildFallbackEventRegistrationInfo(id, { dateId, objectId });
        renderSelectedEventDetail();
        renderEventNotesList();

        const seq = eventLoadSequence;
        try {
            const infoRes = await api.getEventInfo(id);
            if (seq === eventLoadSequence && Number(selectedEventId) === id && isRegisteredEventInfo(infoRes?.data)) {
                selectedEventInfo = infoRes.data;
                renderSelectedEventDetail();
            }
        } catch (_) { /* Keep fallback ticket visible when Portal getInfo is unavailable. */ }
    } else {
        renderEventNotesList();
    }
}

function markEventCancelled(eventId) {
    const id = Number(eventId);
    if (!Number.isSafeInteger(id) || id <= 0) return;
    registeredEventIds.delete(id);
    if (Number(selectedEventId) === id) {
        selectedEventInfo = null;
        renderSelectedEventDetail();
    }
    renderEventNotesList();
}

async function handleRegisterEvent() {
    if (eventAutoRun || eventRequestInFlight || eventManualBusy) return;
    const data = getEventData();
    if (!data) return;
    saveEventFormState();
    eventManualBusy = true;
    const eventName = getSelectedEventDisplayName(data.eventId);
    setEventStatus(`Đang đăng ký: ${eventName}...`);
    addEventLog(`Đang gửi đăng ký tham gia: ${eventName}`);
    try {
        const result = await sendEventRequest(() => api.registerEvent(data.eventId, data.payload.dateId, data.payload.objectId));
        const success = result.success === true;
        addEventLog(`${success ? '✅' : '❌'} ${result.message}`, success ? 'success' : 'error');
        showToast(escapeHtml(safeEventMessage(result.message)), success ? 'success' : 'error');
        setEventStatus(success ? 'Đăng ký sự kiện thành công' : 'Đăng ký sự kiện chưa thành công');
        if (success) {
            if (typeof playSuccessSound === 'function') playSuccessSound();
            await markEventRegistered(data.eventId, data.payload);
        }
    } finally {
        eventManualBusy = false;
        updateEventButtons();
    }
}

async function handleCancelEvent() {
    if (eventAutoRun || eventRequestInFlight || eventManualBusy) return;
    let eventId;
    try {
        // Cancellation only needs eventId, regardless of the selected date/object.
        eventId = api.parsePositiveInteger(document.getElementById('event-id-input').value, 'eventId');
    } catch (error) {
        showToast(escapeHtml(error.message), 'error');
        return;
    }
    const eventName = getSelectedEventDisplayName(eventId);
    if (!confirm(`Bạn có chắc muốn hủy đăng ký "${eventName}"?`)) return;
    eventManualBusy = true;
    setEventStatus(`Đang hủy đăng ký: ${eventName}...`);
    addEventLog(`Đang gửi yêu cầu hủy đăng ký: ${eventName}`);
    try {
        const result = await sendEventRequest(() => api.cancelEvent(eventId));
        const success = result.success === true;
        addEventLog(`${success ? '🛑' : '❌'} ${result.message}`, 'error');
        showToast(escapeHtml(safeEventMessage(result.message)), 'error');
        setEventStatus(success ? 'Đã hủy đăng ký' : 'Hủy đăng ký chưa thành công');
        if (success) {
            markEventCancelled(eventId);
        }
    } finally {
        eventManualBusy = false;
        updateEventButtons();
    }
}

function clearEventLog() {
    const el = document.getElementById('event-log');
    if (el) el.innerHTML = '';
}

function getEventAutoSettings() {
    const state = readEventForm();
    const retries = parseEventRetries(state.retries);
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
    return { retries, ...range, targetTime };
}

function formatEventAttemptLabel(attempts, retries) {
    return retries === 0 ? `${attempts} lượt (không giới hạn)` : `${attempts}/${retries} lượt`;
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
        ...settings, attempts: 0, requests: 0, timeout: null, keepAliveTimeout: null, cancelWait: null
    };
    eventAutoRun = run;
    const configEl = document.getElementById('event-run-config');
    if (configEl) {
        const eventName = getSelectedEventDisplayName(data.eventId);
        const modeText = settings.retries === 0 ? 'Săn liên tục đến khi thành công' : `Tối đa ${settings.retries} lượt`;
        configEl.textContent =
            `Đang chạy cho: ${eventName} • Tốc độ ${settings.delayMin}–${settings.delayMax} ms • ${modeText}.`;
    }
    updateEventButtons();
    return runLocalEventLoop(run);
}

// Every wait belongs to one run. Stop resolves it and invalidates old callbacks.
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
            // Avoid the browser's signed 32-bit timer overflow for large user values.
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

const EVENT_KEEPALIVE_INTERVAL_MS = 210000; // 3.5 phút neo giữ phiên
const EVENT_WARMUP_BEFORE_MS = 45000; // 45 giây kiểm tra chốt trước giờ mở cổng

function clearEventScheduleKeepAlive(run) {
    if (run && run.keepAliveTimeout !== null) {
        clearTimeout(run.keepAliveTimeout);
        run.keepAliveTimeout = null;
    }
}

function startEventScheduleKeepAlive(run) {
    clearEventScheduleKeepAlive(run);
    if (!run || run.targetTime === null) return;
    const scheduleNext = () => {
        if (!isCurrentEventRun(run)) return;
        const remaining = run.targetTime - Date.now();
        if (remaining <= EVENT_WARMUP_BEFORE_MS) return;
        const untilWarmup = remaining - EVENT_WARMUP_BEFORE_MS;
        const isWarmup = untilWarmup <= EVENT_KEEPALIVE_INTERVAL_MS;
        const waitMs = isWarmup ? untilWarmup : EVENT_KEEPALIVE_INTERVAL_MS;
        run.keepAliveTimeout = setTimeout(async () => {
            run.keepAliveTimeout = null;
            if (!isCurrentEventRun(run) || Date.now() >= run.targetTime) return;
            const label = isWarmup ? 'Warm-up trước 45s' : 'Neo phiên 3.5p';
            addEventLog(`🛡️ [${label}] Đang kiểm tra & giữ phiên đăng nhập...`, 'info');
            try {
                const res = await api.keepAliveSession(() => isCurrentEventRun(run) && Date.now() < run.targetTime);
                if (!isCurrentEventRun(run) || res?.isCancelled) return;
                if (res?.success) {
                    addEventLog(
                        res.refreshed
                            ? `🔄 [${label}] Phiên cũ hết hạn — đã tự động đăng nhập lại & làm mới token thành công!`
                            : `✅ [${label}] Phiên đăng nhập & token đang sẵn sàng.`,
                        'success'
                    );
                } else if (res?.isAuthenticationFailed || (res?.isUnauthorized && !api.getCredentials())) {
                    addEventLog(`⚠️ [${label}] Phiên hết hạn nhưng chưa tự đăng nhập lại được (hãy bật Ghi nhớ hoặc đăng nhập lại).`, 'warning');
                } else {
                    addEventLog(`⚠️ [${label}] Portal phản hồi chậm (${res?.message || 'tạm thời lỗi'}), sẽ tự thử lại ở chu kỳ tiếp theo.`, 'warning');
                }
            } catch (_) {
                if (isCurrentEventRun(run)) {
                    addEventLog(`⚠️ [${label}] Không thể kiểm tra phiên lúc này, sẽ thử lại sau.`, 'warning');
                }
            }
            if (!isWarmup) scheduleNext();
        }, waitMs);
    };
    scheduleNext();
}

function finishEventRun(run, status) {
    if (!isCurrentEventRun(run)) return;
    eventAutoRun = null;
    clearEventScheduleKeepAlive(run);
    if (run.cancelWait) run.cancelWait();
    updateEventButtons();
    setEventStatus(status);
}

function stopAutoEvent() {
    const run = eventAutoRun;
    if (!run) return;
    finishEventRun(run, `Đã dừng (${formatEventAttemptLabel(run.attempts, run.retries)}; ${run.requests} request)${eventRequestInFlight ? ' — chờ phản hồi request hiện tại' : ''}`);
    addEventLog('🛑 Đã dừng tự động; đã hủy lịch chờ và không gửi thêm lượt của lần chạy này.', 'warning');
}

async function runLocalEventLoop(run) {
    const unlimited = run.retries === 0;
    const eventName = getSelectedEventDisplayName(run.data.eventId);
    if (run.targetTime !== null && run.targetTime > Date.now()) {
        const time = new Date(run.targetTime).toLocaleString('vi-VN');
        const waitMs = run.targetTime - Date.now();
        const keepAliveNote = waitMs > EVENT_WARMUP_BEFORE_MS ? ' Tự neo giữ phiên mỗi 3.5 phút & kiểm tra trước giờ G 45s.' : '';
        addEventLog(`⏳ Hẹn giờ trong tab đến ${time}. Giữ tab và trình duyệt hoạt động.${keepAliveNote}`);
        setEventStatus(`Đang chờ ${time} — ${formatEventAttemptLabel(0, run.retries)}`);
        startEventScheduleKeepAlive(run);
        const ready = await waitForEventRun(run, waitMs);
        clearEventScheduleKeepAlive(run);
        if (!ready) return;
    }
    if (!isCurrentEventRun(run)) return;
    addEventLog(`🚀 Bắt đầu săn vé: ${eventName} (${unlimited ? 'săn đến khi thành công' : `tối đa ${run.retries} lượt`})`);
    let consecutiveErrors = 0;
    while (isCurrentEventRun(run) && (unlimited || run.attempts < run.retries)) {
        const result = await sendEventRequest(() => {
            run.requests++;
            const stepLabel = unlimited ? `lượt ${run.attempts + 1}` : `lượt ${run.attempts + 1}/${run.retries}`;
            setEventStatus(`Đang gửi ${stepLabel} — request ${run.requests} (tối đa 20 giây/yêu cầu)...`);
            addEventLog(`🔄 Đang gửi ${stepLabel} — request ${run.requests}`);
            return api.registerEvent(run.data.eventId, run.data.payload.dateId, run.data.payload.objectId,
                () => isCurrentEventRun(run), message => {
                    if (!isCurrentEventRun(run)) return;
                    setEventStatus(message);
                    addEventLog(message, 'warning');
                });
        }, run);
        if (!isCurrentEventRun(run)) return;
        if (result.isAuthenticationFailed || (result.isUnauthorized && !api.getCredentials())) {
            addEventLog(`❌ ${result.message} Cần đăng nhập lại để tiếp tục.`, 'error');
            finishEventRun(run, 'Cần đăng nhập lại — kiểm tra tài khoản/mật khẩu và bật Ghi nhớ');
            return;
        }
        const transient = result.isUnauthorized || result.isServerError || result.isNetworkError || result.isRateLimit || result.statusCode >= 500;
        if (!transient) run.attempts++;
        if (result.success === true) {
            addEventLog(`✅ THÀNH CÔNG: ${result.message}`, 'success');
            finishEventRun(run, `Đăng ký thành công sau ${formatEventAttemptLabel(run.attempts, run.retries)}`);
            showToast('Đăng ký sự kiện thành công!', 'success');
            if (typeof playSuccessSound === 'function') playSuccessSound();
            await markEventRegistered(run.data.eventId, run.data.payload);
            return;
        }
        addEventLog(`❌ Lượt ${run.attempts}: ${result.message}`, 'error');
        if (!unlimited && run.attempts >= run.retries) break;
        if (transient) {
            consecutiveErrors++;
            const baseBackoff = result.isUnauthorized ? 5000 : Math.min(2000 + consecutiveErrors * 500, 5000);
            const backoff = Math.max(baseBackoff + Math.floor(Math.random() * 501), result.retryAfterMs || 0);
            addEventLog(`⚠️ Backoff lỗi Portal/phiên/kết nối: ${backoff} ms. Tự tiếp tục khi Portal hồi phục.`, 'warning');
            setEventStatus(`Portal/phiên chưa sẵn sàng — thử lại sau ${backoff} ms (${formatEventAttemptLabel(run.attempts, run.retries)})`);
            if (!await waitForEventRun(run, backoff)) return;
        } else {
            consecutiveErrors = 0;
        }
        const { delayMin, delayMax } = run;
        const delay = Math.floor(Math.random() * (delayMax - delayMin + 1)) + delayMin;
        addEventLog(`⏳ Nghỉ ${delay} ms sau request trước.`, 'warning');
        setEventStatus(`Đang chờ ${delay} ms — ${formatEventAttemptLabel(run.attempts, run.retries)}`);
        if (!await waitForEventRun(run, delay)) return;
    }
    if (isCurrentEventRun(run)) {
        addEventLog(`🛑 Đã hết ${run.retries} lượt thử.`, 'warning');
        finishEventRun(run, `Đã hết lượt thử (${run.attempts}/${run.retries})`);
    }
}
