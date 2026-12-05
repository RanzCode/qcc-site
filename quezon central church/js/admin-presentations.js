// Admin Dashboard — Live Presentation tab.
// Upload PDFs, launch sessions, share the join link / QR code, control slides,
// approve or disconnect remote devices, and end sessions.
(function (window) {
    const state = {
        presentations: [],
        sessions: [],
        selectedId: null,
        session: null,
        stream: null,
        pendingSlideCount: 0
    };

    const $ = (id) => document.getElementById(id);

    function escapeHtml(str) {
        const div = document.createElement('div');
        div.textContent = str == null ? '' : String(str);
        return div.innerHTML;
    }

    function alertBox(id, message, type) {
        $(id).innerHTML = message
            ? `<div class="admin-alert admin-alert-${type}">${escapeHtml(message)}</div>`
            : '';
    }

    async function api(url, options) {
        const res = await AdminAuth.authFetch(url, options);
        let data = {};
        try { data = await res.json(); } catch (e) { /* empty body */ }
        if (!res.ok) {
            throw new Error(data.error || (data.errors && data.errors[0] && data.errors[0].msg) || 'Request failed');
        }
        return data;
    }

    function jsonOptions(method, body) {
        return {
            method,
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body || {})
        };
    }

    function formatSize(bytes) {
        if (!bytes) return '';
        return bytes > 1024 * 1024
            ? (bytes / (1024 * 1024)).toFixed(1) + ' MB'
            : Math.round(bytes / 1024) + ' KB';
    }

    function formatTime(value) {
        return value ? new Date(value).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }) : '';
    }

    // ------------------------------------------------------------------
    // Upload + library
    // ------------------------------------------------------------------

    async function onFileChosen() {
        const file = $('lpFile').files[0];
        state.pendingSlideCount = 0;
        $('lpFileInfo').textContent = '';
        if (!file) return;

        if (!$('lpTitle').value.trim()) {
            $('lpTitle').value = file.name.replace(/\.pdf$/i, '');
        }
        $('lpFileInfo').textContent = 'Reading PDF…';
        try {
            const pdf = await PdfLoader.openPdf(await file.arrayBuffer());
            state.pendingSlideCount = pdf.numPages;
            $('lpFileInfo').textContent = `${pdf.numPages} slide${pdf.numPages === 1 ? '' : 's'} · ${formatSize(file.size)}`;
            pdf.destroy();
        } catch (e) {
            $('lpFileInfo').textContent = 'Could not read this file as a PDF.';
        }
    }

    async function onUpload(e) {
        e.preventDefault();
        alertBox('lpUploadAlert', '');
        const file = $('lpFile').files[0];
        if (!file) return alertBox('lpUploadAlert', 'Choose a PDF file first.', 'error');

        const form = new FormData();
        form.append('title', $('lpTitle').value.trim());
        form.append('slideCount', String(state.pendingSlideCount || 0));
        form.append('file', file);

        const btn = $('lpUploadBtn');
        btn.disabled = true;
        btn.textContent = 'Uploading…';
        try {
            await api('/api/presentations', { method: 'POST', body: form });
            alertBox('lpUploadAlert', 'Presentation uploaded.', 'success');
            $('lpUploadForm').reset();
            $('lpFileInfo').textContent = '';
            state.pendingSlideCount = 0;
            await loadLibrary();
        } catch (error) {
            alertBox('lpUploadAlert', error.message, 'error');
        } finally {
            btn.disabled = false;
            btn.textContent = 'Upload';
        }
    }

    function renderLibrary() {
        const container = $('lpLibrary');
        if (!state.presentations.length) {
            container.innerHTML = '<div class="admin-empty-state">No presentations yet. Upload a PDF to get started.</div>';
            return;
        }
        const liveIds = new Set(state.sessions.map((s) => s.presentationId));
        container.innerHTML = state.presentations.map((p) => `
            <div class="admin-item-row">
                <div>
                    <p class="admin-item-title">
                        ${liveIds.has(p._id) ? '<span class="admin-badge lp-badge-live">live</span>' : ''}
                        ${escapeHtml(p.title)}
                    </p>
                    <p class="admin-item-meta">${p.slideCount ? p.slideCount + ' slides · ' : ''}${formatSize(p.fileSize)} · uploaded ${formatTime(p.createdAt)}</p>
                </div>
                <div class="admin-item-actions">
                    <button class="admin-btn-small lp-btn-launch" data-launch="${p._id}">Launch</button>
                    <button class="admin-btn-small" data-rename="${p._id}">Rename</button>
                    <button class="admin-btn-small admin-btn-danger" data-delete="${p._id}">Delete</button>
                </div>
            </div>
        `).join('');

        container.querySelectorAll('[data-launch]').forEach((b) => b.addEventListener('click', () => launch(b.dataset.launch)));
        container.querySelectorAll('[data-rename]').forEach((b) => b.addEventListener('click', () => rename(b.dataset.rename)));
        container.querySelectorAll('[data-delete]').forEach((b) => b.addEventListener('click', () => remove(b.dataset.delete)));
    }

    async function loadLibrary() {
        try {
            const data = await api('/api/presentations');
            state.presentations = data.presentations || [];
            renderLibrary();
        } catch (error) {
            $('lpLibrary').innerHTML = `<div class="admin-empty-state">${escapeHtml(error.message)}</div>`;
        }
    }

    async function launch(id) {
        alertBox('lpLibraryAlert', '');
        try {
            const data = await api(`/api/presentations/${id}/sessions`, jsonOptions('POST', {}));
            await loadSessions(data.session.sessionId);
            $('lpSessionCard').scrollIntoView({ behavior: 'smooth', block: 'start' });
        } catch (error) {
            alertBox('lpLibraryAlert', error.message, 'error');
        }
    }

    async function rename(id) {
        const p = state.presentations.find((x) => x._id === id);
        const title = window.prompt('Presentation title', p ? p.title : '');
        if (title == null || !title.trim()) return;
        try {
            await api(`/api/presentations/${id}`, jsonOptions('PUT', { title: title.trim() }));
            await loadLibrary();
        } catch (error) {
            alertBox('lpLibraryAlert', error.message, 'error');
        }
    }

    async function remove(id) {
        if (!window.confirm('Delete this presentation? Any live session using it will end.')) return;
        try {
            await api(`/api/presentations/${id}`, { method: 'DELETE' });
            await Promise.all([loadLibrary(), loadSessions()]);
        } catch (error) {
            alertBox('lpLibraryAlert', error.message, 'error');
        }
    }

    // ------------------------------------------------------------------
    // Sessions
    // ------------------------------------------------------------------

    async function loadSessions(selectId) {
        try {
            const data = await api('/api/presentations/sessions/active');
            state.sessions = data.sessions || [];
        } catch (error) {
            state.sessions = [];
        }
        renderLibrary();

        const ids = state.sessions.map((s) => s.sessionId);
        const next = (selectId && ids.includes(selectId)) ? selectId
            : (ids.includes(state.selectedId) ? state.selectedId : ids[0]);
        selectSession(next || null);
    }

    function renderSessionSelect() {
        const select = $('lpSessionSelect');
        select.innerHTML = state.sessions.map((s) =>
            `<option value="${escapeHtml(s.sessionId)}">${escapeHtml(s.title)} — started ${formatTime(s.createdAt)}</option>`
        ).join('');
        select.value = state.selectedId || '';
        select.style.display = state.sessions.length > 1 ? '' : 'none';
    }

    function selectSession(sessionId) {
        if (state.stream) {
            state.stream.halt();
            state.stream = null;
        }
        state.selectedId = sessionId;
        state.session = null;

        if (!sessionId) {
            $('lpSessionCard').style.display = 'none';
            return;
        }

        $('lpSessionCard').style.display = '';
        alertBox('lpSessionAlert', '');
        renderSessionSelect();
        loadJoinLink();

        state.stream = LiveStream.open(apiUrl(`/api/presentations/sessions/${encodeURIComponent(sessionId)}/stream`), {
            token: AdminAuth.getToken(),
            onEvent(event, data) {
                if (event === 'ended') {
                    if (state.stream) state.stream.halt();
                    loadSessions();
                    return;
                }
                state.session = data;
                renderSession();
            },
            onStatus(status, httpStatus) {
                if (status === 'closed' && httpStatus === 401) AdminAuth.logout();
                else if (status === 'closed' && httpStatus) loadSessions();
            }
        });
    }

    function renderSession() {
        const s = state.session;
        if (!s) return;

        $('lpSessionTitle').textContent = s.title;
        $('lpSessionMeta').textContent = `Live · expires ${formatTime(s.expiresAt)}`;
        $('lpCurrent').textContent = s.currentSlide;
        $('lpTotal').textContent = s.slideCount || '?';
        $('lpPrevBtn').disabled = s.currentSlide <= 1;
        $('lpNextBtn').disabled = s.slideCount > 0 && s.currentSlide >= s.slideCount;
        $('lpRemoteEnabled').checked = s.remoteControlEnabled;
        $('lpRequireApproval').checked = s.requireApproval;

        const devices = s.devices || [];
        const container = $('lpDevices');
        if (!devices.length) {
            container.innerHTML = '<div class="admin-empty-state">No devices yet. Share the QR code or link.</div>';
            return;
        }
        container.innerHTML = devices.map((d) => `
            <div class="admin-item-row">
                <div>
                    <p class="admin-item-title">
                        <span class="lp-dot ${d.connected ? 'lp-dot-on' : ''}" title="${d.connected ? 'Connected' : 'Not connected'}"></span>
                        ${escapeHtml(d.name)}
                    </p>
                    <p class="admin-item-meta">
                        <span class="admin-badge ${d.status === 'pending' ? 'admin-badge-warning' : ''}">${d.status === 'pending' ? 'waiting for approval' : 'can control'}</span>
                        joined ${formatTime(d.joinedAt)}
                    </p>
                </div>
                <div class="admin-item-actions">
                    ${d.status === 'pending' ? `<button class="admin-btn-small lp-btn-launch" data-authorize="${escapeHtml(d.deviceId)}">Approve</button>` : ''}
                    <button class="admin-btn-small admin-btn-danger" data-revoke="${escapeHtml(d.deviceId)}">Disconnect</button>
                </div>
            </div>
        `).join('');

        container.querySelectorAll('[data-authorize]').forEach((b) =>
            b.addEventListener('click', () => deviceAction(b.dataset.authorize, 'authorize')));
        container.querySelectorAll('[data-revoke]').forEach((b) =>
            b.addEventListener('click', () => deviceAction(b.dataset.revoke, 'revoke')));
    }

    function sessionUrl(path) {
        return `/api/presentations/sessions/${encodeURIComponent(state.selectedId)}${path || ''}`;
    }

    async function loadJoinLink() {
        $('lpQr').innerHTML = '<div class="admin-empty-state">Loading…</div>';
        $('lpJoinUrl').value = '';
        try {
            const data = await api(sessionUrl('/join-link') + '?origin=' + encodeURIComponent(window.location.origin));
            // SVG markup generated by our own API from the join URL.
            $('lpQr').innerHTML = data.qrSvg;
            $('lpJoinUrl').value = data.joinUrl;
        } catch (error) {
            $('lpQr').innerHTML = `<div class="admin-empty-state">${escapeHtml(error.message)}</div>`;
        }
    }

    async function navigate(action) {
        try {
            await api(sessionUrl('/navigate'), jsonOptions('POST', { action }));
        } catch (error) {
            alertBox('lpSessionAlert', error.message, 'error');
        }
    }

    async function updateSettings(patch) {
        try {
            await api(sessionUrl(), jsonOptions('PATCH', patch));
        } catch (error) {
            alertBox('lpSessionAlert', error.message, 'error');
            renderSession();
        }
    }

    async function deviceAction(deviceId, action) {
        if (action === 'revoke' && !window.confirm('Disconnect this device? It will no longer be able to control the presentation.')) return;
        try {
            await api(sessionUrl(`/devices/${encodeURIComponent(deviceId)}/${action}`), jsonOptions('POST'));
        } catch (error) {
            alertBox('lpSessionAlert', error.message, 'error');
        }
    }

    async function rotateLink() {
        if (!window.confirm('Replace the link and QR code? The old ones will stop working for new devices.')) return;
        try {
            await api(sessionUrl('/rotate-key'), jsonOptions('POST'));
            await loadJoinLink();
            alertBox('lpSessionAlert', 'New link and QR code ready.', 'success');
        } catch (error) {
            alertBox('lpSessionAlert', error.message, 'error');
        }
    }

    async function endSession() {
        if (!window.confirm('End this presentation session? The display and every connected device will be disconnected.')) return;
        try {
            await api(sessionUrl('/end'), jsonOptions('POST'));
            await loadSessions();
        } catch (error) {
            alertBox('lpSessionAlert', error.message, 'error');
        }
    }

    async function copyLink() {
        const input = $('lpJoinUrl');
        try {
            await navigator.clipboard.writeText(input.value);
        } catch (e) {
            input.select();
            document.execCommand('copy');
        }
        $('lpCopyBtn').textContent = 'Copied';
        setTimeout(() => { $('lpCopyBtn').textContent = 'Copy'; }, 1500);
    }

    function init() {
        $('lpFile').addEventListener('change', onFileChosen);
        $('lpUploadForm').addEventListener('submit', onUpload);
        $('lpPrevBtn').addEventListener('click', () => navigate('prev'));
        $('lpNextBtn').addEventListener('click', () => navigate('next'));
        $('lpRemoteEnabled').addEventListener('change', (e) => updateSettings({ remoteControlEnabled: e.target.checked }));
        $('lpRequireApproval').addEventListener('change', (e) => updateSettings({ requireApproval: e.target.checked }));
        $('lpRotateBtn').addEventListener('click', rotateLink);
        $('lpEndBtn').addEventListener('click', endSession);
        $('lpCopyBtn').addEventListener('click', copyLink);
        $('lpSessionSelect').addEventListener('change', (e) => selectSession(e.target.value));
        $('lpOpenDisplayBtn').addEventListener('click', () => {
            if (!state.selectedId) return;
            window.open(`present.html?s=${encodeURIComponent(state.selectedId)}`, 'qcc-presentation-display');
        });

        loadLibrary().then(() => loadSessions());
    }

    window.AdminPresentations = { init };
})(window);
