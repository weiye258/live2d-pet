/* Live2D 桌宠 · SillyTavern 服务端插件
 *
 * 作用：酒馆启动时读取本目录 state.json，若 enabled=true 就用酒馆自己的 node
 * 拉起桌宠服务（<桌宠目录>/server.js，端口 port），酒馆退出时把它一起关掉。
 * 这样「在酒馆扩展设置里打开桌宠开关 → 重启酒馆 → 桌宠服务自动跟着起来」。
 *
 * 暴露给前端的路由（挂在 /api/plugins/live2d-pet 下）：
 *   GET  /status  当前开关、服务状态、PID、日志路径
 *   POST /config  { enabled?, petDir?, port? } 保存并立即生效
 *   POST /restart 重新拉起（只杀自己启动的进程，外部已有的服务不动）
 *
 * 前提：酒馆 config.yaml 里 enableServerPlugins: true
 */
const fs = require('fs');
const path = require('path');
const os = require('os');
const http = require('http');
const { spawn } = require('child_process');

const STATE_PATH = path.join(__dirname, 'state.json');
const LOG_PATH = path.join(__dirname, 'pet-server.log');
const DEFAULT_PORT = 8740;

let child = null;        // 本插件拉起的子进程
let external = false;    // 端口上已有别人起的服务（例如桌面版）
let lastError = '';
let starting = false;

function readState() {
    let s = {};
    try { s = JSON.parse(fs.readFileSync(STATE_PATH, 'utf8')) || {}; } catch (e) { s = {}; }
    let port = Number(s.port);
    if (!Number.isFinite(port) || port < 1024 || port > 65535) port = DEFAULT_PORT;
    return {
        enabled: !!s.enabled,
        port,
        petDir: typeof s.petDir === 'string' ? s.petDir.trim() : '',
    };
}

function writeState(patch) {
    const next = Object.assign(readState(), patch || {});
    let port = Number(next.port);
    if (!Number.isFinite(port) || port < 1024 || port > 65535) port = DEFAULT_PORT;
    next.port = Math.round(port);
    next.enabled = !!next.enabled;
    next.petDir = String(next.petDir || '').trim();
    try { fs.writeFileSync(STATE_PATH, JSON.stringify(next, null, 2), 'utf8'); } catch (e) { lastError = '写状态文件失败: ' + e.message; }
    return next;
}

function isPetDir(dir) {
    try { return !!dir && fs.existsSync(path.join(dir, 'server.js')); } catch (e) { return false; }
}

function findPetDir(saved) {
    const cands = [];
    if (saved) cands.push(saved);
    if (process.env.TERMUN_PET_DIR) cands.push(process.env.TERMUN_PET_DIR);
    const home = os.homedir();
    cands.push(path.join(home, 'termun-pet'));
    cands.push(path.join(home, 'ai', 'termun-pet'));
    if (process.platform === 'win32') {
        cands.push('D:\\ai\\termun-pet');
        cands.push('D:\\termun-pet');
    }
    // 与酒馆目录平级（PC: D:\SillyTavern → D:\ai\termun-pet；Termux: ~/SillyTavern → ~/termun-pet）
    try {
        const base = process.cwd();
        cands.push(path.join(base, '..', 'termun-pet'));
        cands.push(path.join(base, '..', 'ai', 'termun-pet'));
    } catch (e) {}
    for (const c of cands) {
        if (isPetDir(c)) return path.resolve(c);
    }
    return '';
}

function httpStatus(port, path) {
    return new Promise((resolve) => {
        const req = http.get({ host: '127.0.0.1', port, path, timeout: 1200 }, (res) => {
            res.resume();
            resolve(res.statusCode || 0);
        });
        req.on('timeout', () => { req.destroy(); resolve(0); });
        req.on('error', () => resolve(0));
    });
}

/* 端口上跑的是不是本项目（termun-pet）的桌宠服务：
 * /api/models 200 只说明有个 Live2D 服务在跑（可能是 D:\ai\live2d-pet 桌面版，它没有 /st-pet.js 也没有 CORS），
 * 所以还要看 /st-pet.js 是否存在，否则酒馆页面加载运行时会 404。 */
async function probe(port) {
    const models = await httpStatus(port, '/api/models');
    if (models !== 200) return { open: false, compatible: false };
    const runtime = await httpStatus(port, '/st-pet.js');
    return { open: true, compatible: runtime === 200 };
}

function occupiedMsg(port) {
    return '端口 ' + port + ' 被其它服务占用（/api/models 有响应但没有 /st-pet.js，通常是旧桌面版 live2d-pet 的进程）。请把上面的端口改成 8741（或其它空闲端口）再点「保存并应用」';
}

function stopOwned() {
    if (!child) return;
    const c = child;
    child = null;
    try { c.kill(); } catch (e) {}
}

async function ensureStarted() {
    const st = readState();
    if (!st.enabled) { stopOwned(); external = false; return; }
    if (child) return;
    const pr = await probe(st.port);
    if (pr.open && pr.compatible) { external = true; lastError = ''; return; }
    if (pr.open && !pr.compatible) { external = false; lastError = occupiedMsg(st.port); return; }
    external = false;
    if (starting) return;
    const dir = findPetDir(st.petDir);
    if (!dir) {
        lastError = '找不到桌宠目录：请在扩展设置里填写 termun-pet 的路径（该目录里应有 server.js）';
        return;
    }
    starting = true;
    try {
        let out = 'ignore';
        try { out = fs.openSync(LOG_PATH, 'a'); } catch (e) {}
        lastError = '';
        child = spawn(process.execPath, ['server.js'], {
            cwd: dir,
            env: Object.assign({}, process.env, { LIVE2D_PORT: String(st.port) }),
            stdio: ['ignore', out, out],
            windowsHide: true,
        });
        child.on('error', (err) => {
            lastError = '启动桌宠服务失败: ' + err.message;
            child = null;
        });
        child.on('exit', (code, signal) => {
            if (child) {
                if (code && code !== 0) {
                    lastError = '桌宠服务已退出（code=' + code + (signal ? ', signal=' + signal : '') + '），详见日志 ' + LOG_PATH;
                }
            }
            child = null;
        });
    } catch (e) {
        lastError = '启动桌宠服务异常: ' + e.message;
        child = null;
    } finally {
        starting = false;
    }
}

async function status() {
    const st = readState();
    const owned = !!child;
    const pr = await probe(st.port);
    const ext = !owned && pr.open && pr.compatible;
    external = ext;
    if (!owned && pr.open && !pr.compatible) {
        lastError = occupiedMsg(st.port);
    } else if (ext) {
        lastError = '';
    }
    return {
        ok: true,
        enabled: st.enabled,
        running: owned || ext,
        owned,
        external: ext,
        pid: owned ? child.pid : null,
        port: st.port,
        petDir: st.petDir,
        resolvedPetDir: findPetDir(st.petDir),
        base: 'http://127.0.0.1:' + st.port,
        logPath: LOG_PATH,
        statePath: STATE_PATH,
        error: lastError || '',
    };
}

module.exports = {
    info: {
        id: 'live2d-pet',
        name: 'Live2D Pet',
        description: 'Launches the local termun-pet / Live2D desktop-pet server together with SillyTavern when enabled.',
    },
    async init(router) {
        router.get('/status', async (req, res) => {
            try { res.json(await status()); } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
        });
        router.post('/config', async (req, res) => {
            try {
                const b = req.body || {};
                const prev = readState();
                const patch = {};
                if (b.enabled !== undefined) patch.enabled = !!b.enabled;
                if (b.petDir !== undefined) patch.petDir = String(b.petDir || '').trim();
                if (b.port !== undefined) {
                    const p = Number(b.port);
                    if (Number.isFinite(p) && p >= 1024 && p <= 65535) patch.port = Math.round(p);
                }
                if (b.petDir) {
                    // 用户显式填了目录但不存在 server.js，直接报错，避免静默回退
                    if (!isPetDir(patch.petDir)) {
                        res.status(400).json({ ok: false, error: '目录里找不到 server.js：' + patch.petDir });
                        return;
                    }
                }
                const next = writeState(patch);
                if (!next.enabled) {
                    stopOwned();
                    external = false;
                    lastError = '';
                } else {
                    if (child && prev.port !== next.port) stopOwned();
                    if (!child) await ensureStarted();
                }
                lastError = lastError || '';
                res.json(await status());
            } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
        });
        router.post('/restart', async (req, res) => {
            try {
                stopOwned();
                external = false;
                await ensureStarted();
                res.json(await status());
            } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
        });
        // 酒馆启动时：按上次保存的开关自动拉起
        await ensureStarted();
        const st = readState();
        if (st.enabled) {
            console.log('[live2d-pet] enabled in state.json, pet server launch requested (port ' + st.port + ')');
        }
    },
    async exit() {
        stopOwned();
    },
};
