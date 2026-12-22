/* Live2D 桌宠 · SillyTavern 扩展（接入层）
 * 把酒馆页面事件（收到回复 / 切换角色）转给桌宠运行时 st-pet.js（由桌宠服务提供）
 * 角色 ↔ 模型绑定存在角色卡扩展字段 data.extensions['live2d-pet'].model
 *
 * 设置面板里的「启用桌宠」开关走酒馆服务端插件 /api/plugins/live2d-pet/config：
 * 插件保存开关到自己的 state.json，酒馆启动时按开关自动拉起桌宠服务（node server.js）。
 * 若酒馆没开服务端插件，则退化为手动模式（自己起服务，开关只控制页面浮层）。
 */
const MODULE = 'live2d-pet';
const DEFAULT_BASE = 'http://127.0.0.1:8740';
const PLUGIN_API = '/api/plugins/live2d-pet';
const LIB_FILES = ['lib/live2d.min.js', 'lib/live2dcubismcore.min.js', 'lib/pixi.min.js', 'lib/index.min.js', 'lib/vrm/pair-actions.js', 'st-pet.js'];
const CLICK_THROUGH_KEY = 'stpet_clickthrough'; // 与 st-pet.js 的 LS.clickThrough 共用（同源 localStorage）

/* 角色穿透开关：开启后桌宠浮层不接鼠标/触摸，点击会落到后面的酒馆界面。
   只能从这个设置面板（或清 localStorage）取消，所以两种模式的面板都必须有它。 */
function bindClickThrough(container) {
    const chk = container.querySelector('#live2d-pet-through');
    if (!chk) return;
    let cur = false;
    try {
        if (window.STPet && typeof window.STPet.getClickThrough === 'function') cur = !!window.STPet.getClickThrough();
        else cur = localStorage.getItem(CLICK_THROUGH_KEY) === '1';
    } catch (e) {}
    chk.checked = cur;
    chk.addEventListener('change', () => {
        const v = !!chk.checked;
        try { localStorage.setItem(CLICK_THROUGH_KEY, v ? '1' : '0'); } catch (e) {}
        try {
            if (window.STPet && typeof window.STPet.setClickThrough === 'function') window.STPet.setClickThrough(v, true);
        } catch (e) {}
    });
}

let pluginStatus = null; // null = 服务端插件不可用

function ctxNow() {
    try {
        return window.SillyTavern && typeof window.SillyTavern.getContext === 'function'
            ? window.SillyTavern.getContext()
            : null;
    } catch (e) {
        return null;
    }
}

function normBase(b) {
    b = String(b || '').trim().replace(/\/+$/, '');
    if (!b) return '';
    if (!/^https?:\/\//i.test(b)) b = 'http://' + b;
    return b;
}

function getExtSettings(ctx) {
    if (!ctx) return { base: '' };
    const es = ctx.extensionSettings || {};
    if (!es[MODULE] || typeof es[MODULE] !== 'object') es[MODULE] = { base: '' };
    return es[MODULE];
}

function charInfo() {
    const c = ctxNow();
    if (!c) return { id: '', name: '', avatar: '', model: '' };
    const list = c.characters || [];
    const ch = (c.characterId !== null && c.characterId !== undefined) ? list[c.characterId] : null;
    if (!ch) return { id: '', name: '', avatar: '', model: '' };
    const ext = ch.data && ch.data.extensions && ch.data.extensions[MODULE];
    return {
        id: ch.avatar || ch.name || '',
        name: ch.name || '',
        avatar: ch.avatar || '',
        model: (ext && ext.model) || '',
    };
}

function loadScript(url) {
    return new Promise((resolve, reject) => {
        const s = document.createElement('script');
        s.src = url;
        s.async = false;
        s.onload = () => resolve();
        s.onerror = () => reject(new Error('failed to load ' + url));
        document.head.appendChild(s);
    });
}

async function getCsrfToken() {
    try {
        if (typeof window.getRequestHeaders === 'function') {
            const h = window.getRequestHeaders({ omitContentType: true }) || {};
            if (h['X-CSRF-Token']) return h['X-CSRF-Token'];
        }
    } catch (e) {}
    try {
        const r = await fetch('/csrf-token', { credentials: 'same-origin' });
        const j = await r.json();
        return (j && j.token) || '';
    } catch (e) {
        return '';
    }
}

async function pluginReq(p, method, body) {
    try {
        const headers = { 'Content-Type': 'application/json' };
        const t = await getCsrfToken();
        if (t) headers['X-CSRF-Token'] = t;
        const r = await fetch(PLUGIN_API + p, {
            method: method || 'GET',
            headers,
            credentials: 'same-origin',
            body: body ? JSON.stringify(body) : undefined,
        });
        let j = null;
        try { j = await r.json(); } catch (e) {}
        if (!r.ok) return Object.assign({ ok: false, error: (j && (j.error || j.message)) || ('HTTP ' + r.status) }, j || {});
        return j || { ok: false, error: 'bad response' };
    } catch (e) {
        return { ok: false, error: e.message };
    }
}

async function probeService(base) {
    try {
        const r = await fetch(base + '/api/models', { cache: 'no-store' });
        return r.ok;
    } catch (e) {
        return false;
    }
}

async function waitService(base, timeoutMs) {
    const t0 = Date.now();
    while (Date.now() - t0 < timeoutMs) {
        if (await probeService(base)) return true;
        await new Promise((r) => setTimeout(r, 500));
    }
    return false;
}

function statusText(st) {
    if (!st) return '';
    if (!st.enabled) return st.running ? '未启用（但端口 ' + st.port + ' 上有一个手动启动的桌宠服务在跑）' : '未启用';
    if (st.running) {
        const how = st.owned ? '酒馆已拉起 · PID ' + st.pid : '检测到外部已在运行的服务';
        return '运行中 · ' + how + ' · 端口 ' + st.port + ' · 目录 ' + (st.resolvedPetDir || '?');
    }
    return '已启用，但服务未运行' + (st.error ? '：' + st.error : '（正在启动或启动失败，见日志 ' + (st.logPath || '') + '）');
}

function buildSettingsUi() {
    const mount = () => {
        const host = document.getElementById('extensions_settings2') || document.getElementById('extensions_settings');
        if (!host) return false;
        if (document.getElementById('live2d-pet-settings')) return true;
        const c = ctxNow();
        if (!c) return false;
        const settings = getExtSettings(c);
        const st = pluginStatus;
        const hasPlugin = !!st;
        const enabledNow = hasPlugin ? !!st.enabled : settings.enabled !== false;

        const div = document.createElement('div');
        div.id = 'live2d-pet-settings';
        div.className = 'live2d-pet-settings';

        if (!hasPlugin) {
            /* ---------- 独立模式（手机 Termux / 没装服务端插件）：只配地址 + 开关 ---------- */
            const curBase = normBase(settings.base) || DEFAULT_BASE;
            div.innerHTML =
                '<div class="live2d-pet-title">Live2D / VRM 桌宠</div>' +
                '<label class="live2d-pet-row"><span>桌宠服务地址</span>' +
                '<input id="live2d-pet-base" class="text_pole" type="text" placeholder="' + DEFAULT_BASE + '" autocomplete="off"></label>' +
                '<div class="live2d-pet-row"><button id="live2d-pet-base-save" class="menu_button">保存并连接</button>' +
                '<span id="live2d-pet-base-hint" class="live2d-pet-hint"></span></div>' +
                '<label class="live2d-pet-row live2d-pet-switch"><input type="checkbox" id="live2d-pet-enabled">' +
                '<span>启用桌宠（在酒馆页面上显示）</span></label>' +
                '<div class="live2d-pet-row"><button id="live2d-pet-openpanel" class="menu_button">打开桌宠设置面板</button>' +
                '<span class="live2d-pet-hint">齿轮在角色右上角</span></div>' +
                '<label class="live2d-pet-row live2d-pet-switch"><input type="checkbox" id="live2d-pet-through">' +
                '<span>角色穿透（点角色直接点到后面的酒馆界面；要恢复拖动就取消勾选）</span></label>' +
                '<div id="live2d-pet-status" class="live2d-pet-hint"></div>' +
                '<div class="live2d-pet-desc">桌宠服务地址 = 手动启动的桌宠服务。先在 Termux 运行 <code>cd ~/termun-pet &amp;&amp; node server.js</code>，这里填 <code>' + DEFAULT_BASE + '</code>（同一台手机用 127.0.0.1；桌宠在另一台机器上就填它的局域网 IP:8740），点「保存并连接」。请顺手把酒馆旧的 <code>Live2d</code> 扩展关掉，避免两个模型叠在一起。</div>';
            host.appendChild(div);
            bindClickThrough(div);

            const $ = (id) => div.querySelector('#' + id);
            const baseInput = $('live2d-pet-base');
            const baseSave = $('live2d-pet-base-save');
            const baseHint = $('live2d-pet-base-hint');
            const chk = $('live2d-pet-enabled');
            const statusEl = $('live2d-pet-status');
            const openPanelBtn = $('live2d-pet-openpanel');
            if (openPanelBtn) openPanelBtn.addEventListener('click', () => {
                if (window.STPet && typeof window.STPet.openPanel === 'function') window.STPet.openPanel();
                else statusEl.textContent = '桌宠还没加载：确认已启用且服务在线，然后刷新页面';
            });

            baseInput.value = curBase;
            chk.checked = enabledNow;

            const check = async (base) => {
                statusEl.textContent = '正在检测 ' + base + ' …';
                const ok = await probeService(base);
                statusEl.textContent = ok
                    ? '✓ 桌宠服务在线：' + base
                    : '✗ 连不上桌宠服务：' + base + ' —— 确认 Termux 里已运行 node server.js，且地址/端口正确';
                return ok;
            };
            check(curBase);

            baseSave.addEventListener('click', async () => {
                const b = normBase(baseInput.value) || DEFAULT_BASE;
                baseInput.value = b;
                const cc = ctxNow() || c;
                const s2 = getExtSettings(cc);
                s2.base = b;
                try { cc.saveSettingsDebounced(); } catch (e) {}
                const ok = await check(b);
                baseHint.textContent = ok ? '已保存' : '已保存（但服务未在线）';
                // 酒馆设置是 1 秒防抖落盘，刷新前多等一会儿，确保地址确实存下来
                if (ok && chk.checked) setTimeout(() => { try { location.reload(); } catch (e) {} }, 1800);
            });

            chk.addEventListener('change', () => {
                settings.enabled = chk.checked;
                try { ctxNow().saveSettingsDebounced(); } catch (e) {}
                statusEl.textContent = chk.checked ? '已启用，正在刷新页面…' : '已关闭，正在刷新页面…';
                setTimeout(() => { try { location.reload(); } catch (e) {} }, 1500);
            });
            return true;
        }

        /* ---------- 插件模式（PC）：酒馆服务端插件自动拉起桌宠服务 ---------- */
        div.innerHTML =
            '<div class="live2d-pet-title">Live2D / VRM 桌宠</div>' +
            '<label class="live2d-pet-row live2d-pet-switch"><input type="checkbox" id="live2d-pet-enabled">' +
            '<span>启用桌宠（重启酒馆时自动拉起桌宠服务）</span></label>' +
            '<div class="live2d-pet-row"><button id="live2d-pet-openpanel" class="menu_button">打开桌宠设置面板</button>' +
            '<span class="live2d-pet-hint">齿轮在角色右上角</span></div>' +
            '<label class="live2d-pet-row live2d-pet-switch"><input type="checkbox" id="live2d-pet-through">' +
            '<span>角色穿透（点角色直接点到后面的酒馆界面；要恢复拖动就取消勾选）</span></label>' +
            '<div id="live2d-pet-status" class="live2d-pet-hint"></div>' +
            '<label class="live2d-pet-row"><span>桌宠目录</span>' +
            '<input id="live2d-pet-dir" class="text_pole" type="text" placeholder="留空自动查找" autocomplete="off"></label>' +
            '<label class="live2d-pet-row"><span>端口</span>' +
            '<input id="live2d-pet-port" class="text_pole" type="number" min="1024" max="65535" placeholder="8740" style="max-width:110px"></label>' +
            '<div class="live2d-pet-row"><button id="live2d-pet-apply" class="menu_button">保存并应用</button>' +
            '<span id="live2d-pet-msg" class="live2d-pet-hint"></span></div>' +
            '<div class="live2d-pet-desc">桌宠目录是本项目（termun-pet）所在路径，里面要有 <code>server.js</code>。启用后重启酒馆，桌宠服务自动跟着启动；建议同时在酒馆扩展里关掉旧的 Live2d 扩展避免两个模型重叠。</div>' +
            '<label class="live2d-pet-row"><span>服务地址</span>' +
            '<input id="live2d-pet-base" class="text_pole" type="text" placeholder="' + DEFAULT_BASE + '" autocomplete="off"></label>';
        host.appendChild(div);
        bindClickThrough(div);

        const $ = (id) => div.querySelector('#' + id);
        const chk = $('live2d-pet-enabled');
        const statusEl = $('live2d-pet-status');
        const dirInput = $('live2d-pet-dir');
        const portInput = $('live2d-pet-port');
        const msgEl = $('live2d-pet-msg');
        const applyBtn = $('live2d-pet-apply');
        const baseInput = $('live2d-pet-base');
        const openPanelBtn = $('live2d-pet-openpanel');
        if (openPanelBtn) openPanelBtn.addEventListener('click', () => {
            if (window.STPet && typeof window.STPet.openPanel === 'function') window.STPet.openPanel();
            else msgEl.textContent = '桌宠还没加载：确认已启用且服务在线，然后刷新页面';
        });

        chk.checked = enabledNow;
        statusEl.textContent = statusText(st);
        dirInput.value = st.petDir || '';
        dirInput.placeholder = st.resolvedPetDir ? ('自动：' + st.resolvedPetDir) : '留空自动查找';
        portInput.value = String(st.port || 8740);
        baseInput.value = normBase(settings.base) || (st.base || '');

        const reloadSoon = (text) => {
            if (text) msgEl.textContent = text;
            setTimeout(() => { try { location.reload(); } catch (e) {} }, 700);
        };

        chk.addEventListener('change', async () => {
            const want = chk.checked;
            chk.disabled = true;
            msgEl.textContent = want ? '正在启用并启动桌宠服务…' : '正在关闭…';
            const r = await pluginReq('/config', 'POST', { enabled: want });
            chk.disabled = false;
            if (!r || r.ok === false) {
                chk.checked = !want;
                msgEl.textContent = '失败：' + ((r && r.error) || '未知错误');
                return;
            }
            pluginStatus = r;
            settings.enabled = !!r.enabled;
            try { ctxNow().saveSettingsDebounced(); } catch (e) {}
            statusEl.textContent = statusText(r);
            if (want && !r.running && !r.external) {
                msgEl.textContent = '已启用，正在等桌宠服务启动…';
                const ok = await waitService(r.base || DEFAULT_BASE, 6000);
                if (ok) {
                    pluginStatus = Object.assign({}, r, { running: true });
                    statusEl.textContent = statusText(pluginStatus);
                    reloadSoon('已启用，正在刷新页面…');
                } else {
                    msgEl.textContent = '已启用，但服务还没就绪：' + (r.error || ('请查看日志 ' + (r.logPath || '')));
                }
                return;
            }
            reloadSoon(want ? '已启用，正在刷新页面…' : '已关闭，正在刷新页面…');
        });

        applyBtn.addEventListener('click', async () => {
            applyBtn.disabled = true;
            msgEl.textContent = '正在保存…';
            const port = Number(portInput.value);
            const payload = { enabled: chk.checked, petDir: dirInput.value.trim() };
            if (Number.isFinite(port) && port >= 1024 && port <= 65535) payload.port = Math.round(port);
            const r = await pluginReq('/config', 'POST', payload);
            applyBtn.disabled = false;
            if (!r || r.ok === false) {
                msgEl.textContent = '失败：' + ((r && r.error) || '未知错误');
                return;
            }
            pluginStatus = r;
            if (r.enabled) {
                settings.base = normBase(r.base) || settings.base;
                settings.enabled = true;
                try { ctxNow().saveSettingsDebounced(); } catch (e) {}
                if (!r.running && !r.external) await waitService(r.base || DEFAULT_BASE, 6000);
                reloadSoon('已保存，正在刷新页面…');
            } else {
                settings.enabled = false;
                try { ctxNow().saveSettingsDebounced(); } catch (e) {}
                statusEl.textContent = statusText(r);
                msgEl.textContent = '已保存（未启用）';
            }
        });

        baseInput.addEventListener('change', () => {
            const cc = ctxNow() || c;
            const s2 = getExtSettings(cc);
            s2.base = normBase(baseInput.value);
            try { cc.saveSettingsDebounced(); } catch (e) {}
            msgEl.textContent = '地址已保存，刷新页面生效';
        });
        return true;
    };
    if (mount()) return;
    let tries = 0;
    const timer = setInterval(() => {
        tries++;
        if (mount() || tries > 40) clearInterval(timer);
    }, 500);
}

async function mountRuntime(ctx, base) {
    if (window.__live2dPetBooted) return;
    window.__live2dPetBooted = true;

    for (const f of LIB_FILES) {
        if (f === 'st-pet.js' && window.STPet) continue;
        try {
            await loadScript(base + '/' + f);
        } catch (e) {
            window.__live2dPetBooted = false;
            console.warn('[live2d-pet] 加载失败：' + base + '/' + f + ' —— 请确认桌宠服务已启动，然后在扩展设置里保存地址并刷新页面');
            return;
        }
    }
    if (!document.getElementById('st-pet-css')) {
        // 用 fetch 取回样式再内联注入：避免 <link> 跨端口样式表触发酒馆 dynamic-styles 的 cssRules 读取报错
        try {
            const cssText = await (await fetch(base + '/st-pet.css')).text();
            const style = document.createElement('style');
            style.id = 'st-pet-css';
            style.textContent = cssText;
            document.head.appendChild(style);
        } catch (e) {
            console.warn('[live2d-pet] 样式加载失败', e);
        }
    }
    if (!window.STPet) return;

    window.STPet.init({
        base,
        char: charInfo(),
        saveCharModel: async (modelPath) => {
            const c = ctxNow();
            const cid = c ? c.characterId : null;
            if (!c || cid === null || cid === undefined || !c.characters || !c.characters[cid]) {
                return { ok: false, error: '当前没有选中角色卡（群聊暂不支持按角色绑定）' };
            }
            const ch = c.characters[cid];
            const cur = (ch.data && ch.data.extensions && ch.data.extensions[MODULE]) || {};
            await c.writeExtensionField(cid, MODULE, Object.assign({}, cur, { model: modelPath }));
            return { ok: true };
        },
        onBaseChange: (b) => {
            const c = ctxNow();
            if (!c) return;
            getExtSettings(c).base = normBase(b);
            try { c.saveSettingsDebounced(); } catch (e) {}
        },
        onClickThrough: (v) => {
            const el = document.querySelector('#live2d-pet-through');
            if (el) el.checked = !!v;
        },
    });

    const es = ctx.eventSource;
    const ET = ctx.eventTypes || {};
    if (es && ET.MESSAGE_RECEIVED) {
        es.on(ET.MESSAGE_RECEIVED, (messageId) => {
            try {
                const c = ctxNow();
                if (!c || !window.STPet) return;
                const m = c.chat && c.chat[Number(messageId)];
                if (!m || m.is_user || m.is_system) return;
                window.STPet.onReply(String(m.mes || ''));
            } catch (e) {}
        });
    }
    if (es && ET.MESSAGE_SENT) {
        es.on(ET.MESSAGE_SENT, (messageId) => {
            try {
                if (!window.STPet) return;
                const c = ctxNow();
                let text = '';
                if (c && c.chat) {
                    let m = (messageId !== undefined && messageId !== null) ? c.chat[Number(messageId)] : null;
                    if (!m || !m.is_user) {
                        // 事件偶发拿不到 messageId 时，退回最后一条用户消息
                        for (let i = c.chat.length - 1; i >= 0; i--) {
                            if (c.chat[i] && c.chat[i].is_user) { m = c.chat[i]; break; }
                        }
                    }
                    if (m && m.is_user) text = String(m.mes || '');
                }
                window.STPet.onUserMessage(text);
            } catch (e) {}
        });
    }
    if (es && ET.CHAT_CHANGED) {
        es.on(ET.CHAT_CHANGED, () => {
            setTimeout(() => {
                try { if (window.STPet) window.STPet.setCharacter(charInfo()); } catch (e) {}
            }, 250);
        });
    }
}

async function boot() {
    const ctx = ctxNow();
    if (!ctx) return;
    const st = await pluginReq('/status', 'GET');
    pluginStatus = (st && st.ok) ? st : null;
    buildSettingsUi();

    const settings = getExtSettings(ctx);
    const qp = new URLSearchParams(location.search).get('stpet_base');

    if (pluginStatus) {
        // 插件可用：开关以插件保存的 state 为准
        settings.enabled = !!pluginStatus.enabled;
        if (!pluginStatus.enabled) return;
    } else if (settings.enabled === false) {
        return;
    }

    let base = normBase(settings.base) || DEFAULT_BASE;
    if (pluginStatus) {
        base = normBase(pluginStatus.base) || base;
        if (settings.base !== base) {
            settings.base = base;
            try { ctx.saveSettingsDebounced(); } catch (e) {}
        }
        if (!pluginStatus.running) {
            await waitService(base, 6000);
        }
    }
    if (qp) {
        base = normBase(qp);
        settings.base = base;
        try { ctx.saveSettingsDebounced(); } catch (e) {}
    }
    await mountRuntime(ctx, base);
}

if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
} else {
    boot();
}
