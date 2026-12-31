// mcp-settings.js — 設定タブ「MCP サーバー」（py/mcp_routes.py の組み込み MCP サーバー）
//
// ・有効/無効と「書き込み系のツールを許可」はサーバー側の mcp_config.json に保存する（localStorage ではない）。
//   AI エージェントはブラウザを介さず POST /ccc/mcp へ直接つなぐため、設定もサーバーが持つ。
// ・トークンはサーバー側の mcp_token.txt にあり、「表示」「コピー」を押したときだけ取得する。
// ・管理 API（/api/ccc/mcp/*）はサーバー側で Origin / Host を検査している（他サイトからトークンを読まれないため）。

import { t } from './i18n.js';

let _status = null;
let _token = '';   // 「表示」「コピー」「再発行」のあとだけ持つ
let _inited = false;

const $ = (id) => document.getElementById(id);

async function api(path, body) {
    const res = await fetch(path, body === undefined ? {} : {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
    return data;
}

export async function copyText(text) {
    try {
        await navigator.clipboard.writeText(text);
    } catch {
        // LAN の http:// は secure context ではないため、隠し textarea でコピーする
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        const ok = document.execCommand('copy');
        ta.remove();
        if (!ok) throw new Error('copy');
    }
}

function endpointUrl() {
    return `${location.origin}${_status?.endpoint || '/ccc/mcp'}`;
}

function snippets(token) {
    const url = endpointUrl();
    const tok = token || '<token>';
    const script = (_status?.bridge_script || 'tools/ccc_mcp_stdio.py').replace(/\\/g, '/');
    return {
        claudeCode: `claude mcp add --transport http comic-creator ${url} --header "Authorization: Bearer ${tok}"`,
        stdio: JSON.stringify({
            mcpServers: {
                'comic-creator': { command: 'python', args: [script, '--url', url], env: { CCC_MCP_TOKEN: tok } },
            },
        }, null, 2),
    };
}

function setStatus(text, color) {
    const el = $('settings-mcp-status');
    if (el) { el.textContent = text || ''; el.style.color = color || '#888'; }
}

function render() {
    if (!_status) return;
    $('settings-mcp-enabled').checked = !!_status.enabled;
    $('settings-mcp-allow-write').checked = !!_status.allow_write;
    $('settings-mcp-body').style.opacity = _status.enabled ? '' : '0.55';
    $('settings-mcp-endpoint').textContent = endpointUrl();
    $('settings-mcp-token').textContent = _token || _status.token_hint || t('mcp.tokenNone');
    const sn = snippets(_token);
    $('settings-mcp-snippet-cc').textContent = sn.claudeCode;
    $('settings-mcp-snippet-stdio').textContent = sn.stdio;
    $('settings-mcp-token-show').textContent = t(_token ? 'mcp.tokenHide' : 'mcp.tokenShow');
}

async function fetchToken(action) {
    const data = await api('/api/ccc/mcp/token', { action });
    _token = data.token;
    _status = { ..._status, has_token: true, token_hint: data.token_hint };
    return _token;
}

export async function initMcpSettings() {
    if (!$('settings-mcp')) return;
    try {
        _status = await api('/api/ccc/mcp/status');
    } catch (e) {
        setStatus(t('mcp.loadError', e.message), '#e66');
        return;
    }
    render();
    if (_inited) return;
    _inited = true;

    const saveFlag = async (key, el) => {
        const value = el.checked;
        try {
            _status = await api('/api/ccc/mcp/config', { [key]: value });
            render();
            setStatus(t(key === 'enabled' ? (value ? 'mcp.enabledOn' : 'mcp.enabledOff') : 'mcp.saved'), '#6c6');
        } catch (e) {
            el.checked = !value;
            setStatus(t('mcp.saveError', e.message), '#e66');
        }
    };
    $('settings-mcp-enabled').addEventListener('change', (e) => saveFlag('enabled', e.target));
    $('settings-mcp-allow-write').addEventListener('change', (e) => saveFlag('allow_write', e.target));

    $('settings-mcp-token-show').addEventListener('click', async () => {
        try {
            if (_token) _token = '';   // もう一度押すと伏せ字に戻す
            else await fetchToken('show');
            render();
        } catch (e) {
            setStatus(t('mcp.loadError', e.message), '#e66');
        }
    });
    $('settings-mcp-token-copy').addEventListener('click', async () => {
        try {
            await copyText(_token || await fetchToken('show'));
            render();
            setStatus(t('mcp.copied'), '#6c6');
        } catch {
            setStatus(t('mcp.copyFailed'), '#e66');
        }
    });
    $('settings-mcp-token-regen').addEventListener('click', async () => {
        if (!confirm(t('mcp.regenerateConfirm'))) return;
        try {
            await fetchToken('regenerate');
            render();
            setStatus(t('mcp.regenerated'), '#6c6');
        } catch (e) {
            setStatus(t('mcp.saveError', e.message), '#e66');
        }
    });
    document.querySelectorAll('#settings-mcp [data-mcp-copy]').forEach((btn) => {
        btn.addEventListener('click', async () => {
            try {
                const tok = _token || await fetchToken('show');
                await copyText(snippets(tok)[btn.dataset.mcpCopy]);
                render();
                setStatus(t('mcp.copiedWithToken'), '#6c6');
            } catch {
                setStatus(t('mcp.copyFailed'), '#e66');
            }
        });
    });
}

