// ==UserScript==
// @name         MufyCard 4.4.2
// @namespace    local.mufy.custom.scanner
// @version      4.4.2
// @description  MufyCard 4.4.2：批量打招呼可选网站上的模型、备忘录填入聊天框；修复面具导入、相识纪念日；找卡扫描、存档、面具、衣柜、音乐、收藏夹；新增面板主题（磨砂 / 终端）、相识纪念日（一起听歌 + 倒数日）、心动语录、今天聊谁、聊天皮肤、睡前模式、按链接找作者
// @updateURL    https://raw.githubusercontent.com/tengbei161-dev/Mufycard-update/refs/heads/main/MufyCard_4_1.meta.js
// @downloadURL  https://raw.githubusercontent.com/tengbei161-dev/Mufycard-update/refs/heads/main/MufyCard_4_1.user.js
// @match        https://chat.mufy.ai/*
// @require      https://cdnjs.cloudflare.com/ajax/libs/jszip/3.10.1/jszip.min.js
// @grant        unsafeWindow
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_deleteValue
// @grant        GM_listValues
// @grant        GM.getValue
// @grant        GM.setValue
// @grant        GM.listValues
// @grant        GM.deleteValue
// @grant        GM_xmlhttpRequest
// @grant        GM.xmlHttpRequest
// @connect      *
// @run-at       document-start
// @noframes
// ==/UserScript==
// 源：Anlyra%，禁二改、二传、任何商业化用途，感谢喜欢

(function () {
  'use strict';

  const W = typeof unsafeWindow !== 'undefined' ? unsafeWindow : window;
  const sleep = ms => new Promise(r => setTimeout(r, ms));

  // ================= 1. 凭证捕获 =================
  let authToken = '';
  const originalFetch = W.fetch.bind(W);

  function captureAuthorization(headers, requestUrl) {
    try {
      const url = new URL(String(requestUrl || ''), location.href);
      if (url.origin !== location.origin || !/(?:^|\/)api(?:\/|$)/i.test(url.pathname)) return;
      const candidate = new W.Headers(headers || {}).get('authorization') || '';
      // 网站自己用的凭证一定是最新的：直接换上（除非它明显比手上的更早过期）。
      if (/^Bearer\s+\S+/i.test(candidate) && candidate !== authToken) { const ce = jwtExpMs(candidate), oe = jwtExpMs(authToken); if (!oe || !ce || ce >= oe || tokenLooksExpired(authToken)) authToken = candidate; }
    } catch (_) {}
  }

  // 4.3.9：登录凭证会过期，网站自己会换新的。以前脚本拿到一个就一直用到失败，聊久了就要手动重新提取。
  // 现在：读出凭证的到期时间；快过期或被拒绝时，自动从网站存储里找最新的那个；网站自己发请求时也会顺手更新。
  let authRefreshCount = 0;
  function jwtExpMs(token) {
    try { const part = String(token || '').replace(/^Bearer\s+/i, '').split('.')[1]; if (!part) return 0; const json = JSON.parse(decodeURIComponent(escape(atob(part.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(part.length / 4) * 4, '='))))); return Number(json.exp) > 0 ? Number(json.exp) * 1000 : 0; } catch (_) { return 0; }
  }
  function tokenLooksExpired(token, marginMs = 30000) { const exp = jwtExpMs(token); return exp > 0 && exp - marginMs < Date.now(); }
  function readStorageTokens() {
    const found = []; const storages = [];
    try { if (W.localStorage) storages.push(W.localStorage); } catch (_) {}
    try { if (W.sessionStorage) storages.push(W.sessionStorage); } catch (_) {}
    for (const storage of storages) {
      try {
        for (let i = 0; i < storage.length; i++) {
          const key = String(storage.key(i) || '');
          if (!/(token|authorization|access.?token|jwt|auth)/i.test(key) || /refresh/i.test(key) || /^mufycard/i.test(key)) continue;
          const rawValue = String(storage.getItem(key) || '').replace(/^"|"$/g, '');
          const values = [rawValue];
          try { const parsed = JSON.parse(rawValue); for (const k of ['accessToken', 'access_token', 'token', 'authorization', 'jwt']) if (parsed && typeof parsed[k] === 'string') values.unshift(parsed[k]); if (parsed?.state) for (const k of ['accessToken', 'access_token', 'token']) if (typeof parsed.state[k] === 'string') values.unshift(parsed.state[k]); } catch (_) {}
          for (const value of values) {
            const candidate = /^Bearer\s+\S+/i.test(value) ? value : (/^[\w-]+\.[\w-]+\.[\w-]+$/.test(value) ? `Bearer ${value}` : '');
            if (candidate) found.push(candidate);
          }
        }
      } catch (_) {}
    }
    return found;
  }
  // 选「还没过期、到期最晚」的凭证；都看不出到期时间时用第一个。
  function bestStoredToken(exclude = '') {
    const list = readStorageTokens().filter(t => t !== exclude);
    if (!list.length) return '';
    const scored = list.map(t => ({ t, exp: jwtExpMs(t) }));
    const alive = scored.filter(x => !x.exp || x.exp - 30000 > Date.now());
    const pool = alive.length ? alive : scored;
    pool.sort((x, y) => (y.exp || 0) - (x.exp || 0));
    return pool[0].t;
  }
  function scanStoredAuth() {
    if (authToken && !tokenLooksExpired(authToken)) return authToken;
    const fresh = bestStoredToken();
    if (fresh) { authToken = fresh; return authToken; }
    return authToken || '';
  }
  // 凭证被拒绝后，等网站自己换新凭证（最多几秒），拿到和刚才不一样的就用。
  async function waitForNewToken(oldToken, ms = 6000) {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      const t = bestStoredToken(oldToken);
      if (t && t !== oldToken && !tokenLooksExpired(t, 0)) return t;
      if (authToken && authToken !== oldToken && !tokenLooksExpired(authToken, 0)) return authToken;
      await new Promise(r => setTimeout(r, 500));
    }
    return '';
  }

  // ================= 4.4.1：模型记录 + 生成中标记 =================
  const SEEN_MODELS_KEY = 'mufycard_seen_models_v1';
  let mcSeenModels = [];
  try { const raw = W.localStorage.getItem(SEEN_MODELS_KEY); if (raw) { const v = JSON.parse(raw); if (Array.isArray(v)) mcSeenModels = v; } } catch (_) {}
  function mcSaveSeenModels() { try { W.localStorage.setItem(SEEN_MODELS_KEY, JSON.stringify(mcSeenModels.slice(0, 120))); } catch (_) {} }
  function mcIsChatGenUrl(u) {
    try { const url = new URL(String(u || ''), location.href); return url.origin === location.origin && /\/api\/v\d+\/chat\/(completions|regenerate|retry|continue)/i.test(url.pathname); } catch (_) { return false; }
  }
  function mcUpsertModel(modelId, templateId, name) {
    modelId = Number(modelId); templateId = templateId == null || templateId === '' ? null : Number(templateId);
    if (!Number.isFinite(modelId) || modelId <= 0) return null;
    let m = mcSeenModels.find(x => Number(x.modelId) === modelId && (templateId == null || Number(x.modelTemplateId) === templateId));
    if (!m && templateId != null) m = mcSeenModels.find(x => Number(x.modelId) === modelId && x.modelTemplateId == null);
    if (!m) { m = { modelId, modelTemplateId: templateId, name: '' }; mcSeenModels.push(m); }
    if (templateId != null) m.modelTemplateId = templateId;
    if (name && !m.customName) m.name = String(name).slice(0, 40);
    return m;
  }
  function mcCaptureModel(body) {
    if (typeof body !== 'string' || !body) return;
    let j; try { j = JSON.parse(body); } catch (_) { return; }
    if (!j || j.modelId == null) return;
    const m = mcUpsertModel(j.modelId, j.modelTemplateId, j.modelName || j.model || '');
    if (m) {
      m.lastUsedAt = Date.now();
      // 网站面板里刚选的模型名字 → 配上这次聊天用的编号
      if (mcPendingModelName && Date.now() - mcPendingModelName.at < 30 * 60000 && !m.customName && (!m.name || !m.fromSite)) { m.name = mcPendingModelName.name; mcPendingModelName = null; }
      mcSaveSeenModels();
    }
  }
  // 网站读取模型列表时（打开网页、打开模型选择时网站自己会读），把模型名字、标签、编号都记下来
  let mcModelSource = '';
  // 4.4.1：网站的模型列表（就是「模型选择」里那些）：[{ modelId, displayName, tags, isOfficial, stabilityStatus, templates:[{ modelTemplateId, displayName }] }]
  const SITE_MODELS_KEY = 'mufycard_site_models_v1';
  let mcSiteModels = [];
  try { const raw = W.localStorage.getItem(SITE_MODELS_KEY); if (raw) { const v = JSON.parse(raw); if (Array.isArray(v)) mcSiteModels = v; } } catch (_) {}
  function mcParseModelTree(data) {
    const arr = Array.isArray(data) ? data : (Array.isArray(data?.data) ? data.data : (Array.isArray(data?.list) ? data.list : null));
    if (!arr || !arr.length) return null;
    const ok = arr.filter(m => m && typeof m === 'object' && m.modelId != null && Array.isArray(m.templates));
    if (ok.length < Math.max(1, arr.length * 0.6)) return null;
    return ok.filter(m => m.status == null || Number(m.status) === 0).map(m => {
      const tpls = m.templates.filter(t => t && t.modelTemplateId != null).map(t => ({ id: Number(t.modelTemplateId), name: String(t.displayName || '').trim(), status: t.stabilityStatus || '', thinking: !!t.isThinking }));
      const def = Number(m.defaultModelTemplateID) > 0 && tpls.some(t => t.id === Number(m.defaultModelTemplateID)) ? Number(m.defaultModelTemplateID) : (tpls[0]?.id ?? null);
      return { modelId: Number(m.modelId), name: String(m.displayName || '').trim() || `模型 ${m.modelId}`, tags: Array.isArray(m.tags) ? m.tags.filter(x => typeof x === 'string') : [], official: !!m.isOfficial, status: m.stabilityStatus || '', avatar: m.avatarUrl || '', templates: tpls, defTpl: def };
    }).filter(m => m.templates.length);
  }
  function mcSetSiteModels(list) {
    if (!list || !list.length) return false;
    mcSiteModels = list; try { W.localStorage.setItem(SITE_MODELS_KEY, JSON.stringify(list)); } catch (_) {}
    return true;
  }
  function mcCollectModels(j, urlHint) {
    const pathLooksModel = /model/i.test(String(urlHint || ''));
    const q = [j]; const seen = new Set(); const found = []; let steps = 0;
    while (q.length && steps++ < 6000) {
      const o = q.shift(); if (!o || typeof o !== 'object' || seen.has(o)) continue; seen.add(o);
      if (!Array.isArray(o)) {
        const explicit = o.modelTemplateId != null || o.modelId != null || Array.isArray(o.templates) || Array.isArray(o.modelTemplates) || Object.keys(o).some(k => /^(template|modelTemplate)/i.test(k));
        if (explicit || pathLooksModel) {
          if (Array.isArray(o.modelTemplates) && !o.templates) o.templates = o.modelTemplates;
          const m = mcModelFromObj(o); if (m && !(o.characterId != null || o.roleId != null || o.dialogId != null || o.sessionId != null)) found.push(m);
        }
      }
      (Array.isArray(o) ? o : Object.values(o)).forEach(x => { if (x && typeof x === 'object') q.push(x); });
    }
    // 同一个模型被记了两次（一条有模板编号、一条没有）时，只留有模板编号的那条
    return found.filter(m => m.modelTemplateId != null || !found.some(x => x !== m && x.modelId === m.modelId && x.modelTemplateId != null));
  }
  function mcStoreSiteModels(list, source) {
    if (!list.length) return 0;
    let n = 0;
    for (const m of list) {
      const rec = mcUpsertModel(m.modelId, m.modelTemplateId, ''); if (!rec) continue;
      if (!rec.customName) rec.name = m.name;
      rec.fromSite = true; if (m.tags?.length) rec.tags = m.tags; rec.official = m.official != null ? !!m.official : !(rec.tags || []).includes('非官方'); rec.siteSeenAt = Date.now(); n++;
    }
    mcModelSource = source; mcSaveSeenModels(); return n;
  }
  async function mcSniffModelNames(res, url) {
    try {
      if (!res || !res.ok || !/json/i.test(res.headers.get('content-type') || '')) return;
      const len = Number(res.headers.get('content-length') || 0); if (len > 3e6) return;
      const j = await res.clone().json();
      if (mcSetSiteModels(mcParseModelTree(j?.data ?? j))) return;
      const list = mcCollectModels(j, url);
      if (list.length) mcStoreSiteModels(list, String(url || '').replace(location.origin, '').slice(0, 80));
    } catch (_) {}
  }
  // 脚本自己去问网站要模型列表（试几个常见的地址，哪个有就用哪个）
  let mcProbeDone = false;
  async function mcProbeModelList() {
    if (mcProbeDone) return false; mcProbeDone = true;
    const tries = [['/api/models/tree', 'GET'], ['/api/model/tree', 'GET'], ['/api/v1/models/tree', 'GET'], ['/api/model_templates/tree', 'GET'], ['/api/models/tree', 'POST', {}], ['/api/models/query', 'POST', { pageNo: 1, pageSize: 100 }], ['/api/models/list', 'GET'], ['/api/models', 'GET'], ['/api/models/query', 'GET'], ['/api/model/list', 'GET'], ['/api/models/all', 'GET'], ['/api/model_templates/query', 'POST', { pageNo: 1, pageSize: 100 }], ['/api/models/templates', 'GET'], ['/api/chat/models', 'GET'], ['/api/v1/models', 'GET'], ['/api/v1/chat/models', 'GET']];
    for (const [path, method, body] of tries) {
      try {
        const data = await apiRequest(path, method, body || null, { timeoutMs: 8000 });
        if (mcSetSiteModels(mcParseModelTree(data))) return true;
        const list = mcCollectModels(data, path);
        if (list.length >= 2) { mcStoreSiteModels(list, `${method} ${path}`); return true; }
      } catch (_) {}
    }
    return false;
  }

  // 4.4.1：读网站自己的「模型选择」面板，把里面的模型（名字、标签、编号）搬到脚本里
  let mcPendingModelName = null;
  function mcFiberOf(el) { for (const k in el) if (k.startsWith('__reactFiber$') || k.startsWith('__reactInternalInstance$')) return el[k]; return null; }
  function mcModelFromObj(o) {
    if (!o || typeof o !== 'object' || Array.isArray(o) || o.$$typeof) return null;
    const name = [o.modelName, o.name, o.displayName, o.title, o.label].find(x => typeof x === 'string' && x.trim());
    if (!name) return null;
    const tpls = Array.isArray(o.templates) ? o.templates : null;
    let modelId = o.modelId, tid = o.modelTemplateId ?? o.templateId ?? o.defaultTemplateId ?? o.defaultModelTemplateId ?? o.template?.id ?? (tpls ? (tpls.find(t => t?.isDefault || t?.default) || tpls[0])?.id : undefined);
    if (modelId == null && tid == null) { if (o.id == null || !Object.keys(o).some(k => /model|template|price|billing|official/i.test(k))) return null; modelId = o.id; }
    else if (modelId == null) { if (o.id == null || String(o.id) === String(tid)) return null; modelId = o.id; }
    if (modelId != null && tid == null && o.id != null && String(o.id) !== String(modelId)) tid = o.id;
    if (!Number.isFinite(Number(modelId))) return null;
    const tagSrc = o.tags || o.labels || o.tagList; const tags = Array.isArray(tagSrc) ? tagSrc.map(t => typeof t === 'string' ? t : (t?.name || t?.label || t?.text || '')).filter(Boolean) : [];
    const official = o.isOfficial ?? o.official ?? (typeof o.source === 'string' ? /official|官方/i.test(o.source) && !/un|non|非/i.test(o.source) : undefined) ?? (typeof o.type === 'string' ? /official/i.test(o.type) && !/un|non/i.test(o.type) : undefined);
    return { name: name.trim(), modelId: Number(modelId), modelTemplateId: tid == null ? null : Number(tid), tags, official };
  }
  function mcScrapeSiteModelPanel() {
    let hdr; try { hdr = document.evaluate("//*[normalize-space(text())='模型选择']", document.body, null, XPathResult.FIRST_ORDERED_NODE_TYPE, null).singleNodeValue; } catch (_) { return; }
    if (!hdr || host.contains(hdr) || !hdr.getClientRects().length) return;
    let root = hdr; for (let i = 0; i < 8 && root.parentElement; i++) { root = root.parentElement; if (root.querySelectorAll('*').length > 40 && /确定|当前选择/.test(root.textContent || '')) break; }
    // 当前选择的名字（点「确定」后下一次聊天就会带上它的编号）
    try { const cur = document.evaluate(".//*[normalize-space(text())='当前选择']", root, null, XPathResult.FIRST_ORDERED_NODE_TYPE, null).singleNodeValue; const nm = cur?.nextElementSibling?.textContent?.trim() || cur?.parentElement?.textContent?.replace('当前选择', '').trim(); if (nm && nm.length < 40) mcPendingModelName = { name: nm, at: Date.now() }; } catch (_) {}
    const found = new Map(); const text = root.textContent || '';
    const els = root.querySelectorAll('*'); let n = 0;
    for (const el of els) {
      if (n++ > 4000) break;
      let f = mcFiberOf(el); for (let up = 0; f && up < 4; up++, f = f.return) {
        const props = f.memoizedProps; if (!props || typeof props !== 'object') continue;
        for (const v of [props, ...Object.values(props)]) {
          const m = mcModelFromObj(v); if (!m || !text.includes(m.name)) continue;
          const key = `${m.modelId}/${m.modelTemplateId ?? ''}`; if (found.has(key)) continue;
          // 标签：从卡片上读（按次、非官方、限时特价…）
          try { let card = el; for (let i = 0; i < 4 && card && !(card.textContent || '').includes(m.name); i++) card = card.parentElement; if (card && !m.tags.length && (card.textContent || '').length < 120) { const leaves = [...card.querySelectorAll('*')].filter(x => !x.children.length).map(x => (x.textContent || '').trim()); m.tags = [...new Set(leaves.filter(x => x && x !== m.name && x.length <= 6 && !/流畅|拥挤|繁忙|维护/.test(x)))].slice(0, 4); } } catch (_) {}
          found.set(key, m);
        }
      }
    }
    if (!found.size) return;
    mcStoreSiteModels([...found.values()], '网站的模型选择面板');
  }
  setInterval(() => { try { mcScrapeSiteModelPanel(); } catch (_) {} }, 1500);
  setTimeout(() => { try { if (!mcSiteModels.length) void mcProbeModelList(); } catch (_) {} }, 8000);

  let mcGenCount = 0, mcGenSince = 0;
  function mcGenStart() { mcGenCount++; mcGenSince = Date.now(); }
  function mcGenEnd() { mcGenCount = Math.max(0, mcGenCount - 1); }
  function mcIsGenerating() { if (mcGenCount > 0 && Date.now() - mcGenSince > 5 * 60000) mcGenCount = 0; return mcGenCount > 0; }
  function mcWatchGenEnd(res) {
    try {
      if (!res || !res.body || typeof res.clone !== 'function') { mcGenEnd(); return; }
      const reader = res.clone().body.getReader();
      const pump = () => reader.read().then(r => { if (r.done) mcGenEnd(); else pump(); }, () => mcGenEnd());
      pump();
    } catch (_) { mcGenEnd(); }
  }

  // 捕获网站自身 fetch 请求携带的 Bearer 令牌。
  try {
    if (W.fetch && !W.fetch.__mufyCardAuthHooked) {
      const pageFetch = W.fetch;
      const wrappedFetch = function (input, init) {
        let requestUrl = '';
        try { requestUrl = typeof input === 'string' ? input : input?.url || String(input || ''); } catch (_) {}
        try { captureAuthorization(init?.headers, requestUrl); } catch (_) {}
        try { captureAuthorization(input?.headers, requestUrl); } catch (_) {}
        // 4.4.1：记下网站自己聊天时用的模型；聊天正在生成时做标记（防误触返回用）
        let isGen = false;
        try { isGen = mcIsChatGenUrl(requestUrl); if (isGen) mcCaptureModel(init?.body); } catch (_) {}
        const result = pageFetch.apply(this, arguments);
        if (isGen) { try { mcGenStart(); Promise.resolve(result).then(res => mcWatchGenEnd(res), () => mcGenEnd()); } catch (_) { mcGenEnd(); } }
        else { try { if (/\/api\//.test(String(requestUrl || ''))) Promise.resolve(result).then(res => mcSniffModelNames(res, requestUrl)).catch(() => {}); } catch (_) {} }
        return result;
      };
      wrappedFetch.__mufyCardAuthHooked = true;
      W.fetch = wrappedFetch;
    }
  } catch (_) {}

  // 网站部分请求可能由 XMLHttpRequest 发出；只拦截同源 API 的 Authorization 请求头。
  try {
    const XHR = W.XMLHttpRequest;
    if (XHR && !XHR.prototype.__mufyCardAuthHooked) {
      const originalOpen = XHR.prototype.open;
      const originalSetRequestHeader = XHR.prototype.setRequestHeader;
      XHR.prototype.open = function (method, url) {
        this.__mufyCardRequestUrl = String(url || ''); this.__mufyCardMethod = String(method || 'GET');
        return originalOpen.apply(this, arguments);
      };
      XHR.prototype.setRequestHeader = function (name, value) {
        if (/^authorization$/i.test(String(name))) {
          captureAuthorization({ authorization: value }, this.__mufyCardRequestUrl);
        }
        return originalSetRequestHeader.apply(this, arguments);
      };
      const originalSend = XHR.prototype.send;
      XHR.prototype.send = function (body) {
        try {
          if (mcIsChatGenUrl(this.__mufyCardRequestUrl)) {
            mcCaptureModel(body); mcGenStart(); let ended = false;
            this.addEventListener('loadend', () => { if (!ended) { ended = true; mcGenEnd(); } });
          }
        } catch (_) {}
        return originalSend.apply(this, arguments);
      };
      XHR.prototype.__mufyCardAuthHooked = true;
    }
  } catch (_) {}

  async function apiRequest(path, method = 'GET', body = null, opts = {}) {
    // 每次操作前重新检查网站存储；避免脚本启动时还没有登录令牌。
    scanStoredAuth();
    const url = new URL(path, location.origin);
    const requestBody = body ? JSON.stringify(body) : undefined;
    // 4.3.8：请求超时。手机网络或切后台时，偶尔有请求一直没有回应，以前会让扫描永远卡在最后几张卡。
    const API_TIMEOUT_MS = Number(opts?.timeoutMs) > 0 ? Number(opts.timeoutMs) : 20000;
    const send = (token) => {
      const headers = { Accept: 'application/json' };
      if (token) headers.Authorization = token;
      if (body) headers['Content-Type'] = 'application/json';
      const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
      let timer = 0;
      const req = originalFetch(url.href, { method, headers, credentials: 'include', body: requestBody, ...(ctrl ? { signal: ctrl.signal } : {}) });
      const timeout = new Promise((_, reject) => { timer = setTimeout(() => { try { ctrl && ctrl.abort(); } catch (_) {} reject(new Error(`请求超时（${API_TIMEOUT_MS / 1000} 秒没有回应）`)); }, API_TIMEOUT_MS); });
      return Promise.race([req, timeout]).then(r => { clearTimeout(timer); return r; }, e => { clearTimeout(timer); if (e && e.name === 'AbortError') throw new Error(`请求超时（${API_TIMEOUT_MS / 1000} 秒没有回应）`); throw e; });
    };
    let resp = await send(authToken);
    // 凭证被拒：先换网站存储里更新的凭证；没有的话等几秒让网站自己换新；最后再试一次只用 Cookie。
    if (resp.status === 401) {
      const rejected = authToken; authToken = '';
      let next = bestStoredToken(rejected);
      if (!next || tokenLooksExpired(next, 0)) next = await waitForNewToken(rejected);
      if (next) { authToken = next; resp = await send(next); }
      if (resp.status === 401) { authToken = ''; resp = await send(''); }
      if (resp.ok) { try { authRefreshCount++; } catch (_) {} }
    }
    const responseText = await Promise.race([resp.text(), new Promise((_, reject) => setTimeout(() => reject(new Error('请求超时（读取回应超过 20 秒）')), 20000))]);
    let json = null;
    try { json = responseText ? JSON.parse(responseText) : null; } catch (_) {}
    if (!resp.ok) {
      if (resp.status === 401) {
        throw new Error('HTTP 401：网站没有接受当前登录凭证。请在同一 ChatMufy.ai 页面确认已登录，并打开一个角色聊天后再重试。');
      }
      const detail = json?.message || json?.reason || responseText || `HTTP ${resp.status}`;
      throw new Error(`HTTP ${resp.status}${detail && detail !== `HTTP ${resp.status}` ? `：${detail}` : ''}`);
    }
    if (json && Object.prototype.hasOwnProperty.call(json, 'code') && Number(json.code) !== 200) {
      throw new Error(json.message || json.reason || `接口返回 code=${json.code}`);
    }
    if (json && Object.prototype.hasOwnProperty.call(json, 'data')) return json.data;
    return json;
  }

  // ================= 2. 界面样式 (CSS) =================
  const CSS = `
    :host {
      --bg: rgba(28, 28, 35, 0.98);
      --fg: #f0f0f5;
      --dim: #8e8e9e;
      --accent: #6d5ae6;
      --border: #3f3f4a;
      font: 13px/1.5 system-ui, -apple-system, sans-serif;
      color: var(--fg);
      color-scheme: dark;
    }
    * { box-sizing: border-box; }
    /* 4.0 Preview 3：避免原生控件或未指定样式出现黑色文字 */
    button, input, textarea, select, option { color: #d8d8e2; }
    input::placeholder, textarea::placeholder { color: #9292a3; opacity: 1; }
    #drag-handle {
      position: fixed; z-index: 2147483646;
      background: #1e1e24cc; border: 1px solid var(--border);
      backdrop-filter: blur(10px); box-shadow: 0 4px 16px #0008;
      cursor: pointer; transition: transform .2s, border-radius .2s, width .2s, height .2s;
      display: flex; align-items: center; justify-content: center;
      color: #fff; font-size: 20px; opacity: .7;
      user-select: none; touch-action: none;
    }
    #drag-handle:hover { opacity: 1; background: #2a2a35cc; }
    #drag-handle.is-ball { width: 48px; height: 48px; border-radius: 50%; }
    #drag-handle.is-bar { width: 36px; height: 104px; border-radius: 18px; }
    #drag-handle .handle-dots { display:inline-block; line-height:1; font-size:20px; }
    #drag-handle.is-left-bar .handle-dots { transform: translateX(7px); }
    #drag-handle.is-right-bar .handle-dots { transform: translateX(-7px); }
    /* 2.8：恢复窄长条侧边栏，而不是居中的浮窗 */
    #panel {
      position: fixed; z-index: 2147483647;
      top: 20vh; right: 8px; bottom: auto; left: auto;
      width: min(400px, 90vw); height: min(600px, 72vh); max-height: 82vh;
      min-width: 260px; min-height: 300px;
      background: var(--bg); border: 1px solid var(--border);
      border-radius: 14px; box-shadow: 0 12px 40px #0008;
      display: flex; flex-direction: column; overflow: hidden;
    }
    #panel[hidden] { display: none !important; }
    @media (max-width: 520px) {
      #panel { top: 12vh; bottom: auto; width: 90vw; height: min(600px, 72vh); min-width: 260px; min-height: 300px; border-radius: 14px; }
    }
    .header {
      padding: 5px 10px; background: #ffffff08; border-bottom: 1px solid var(--border);
      display: flex; justify-content: space-between; align-items: center; cursor: move;
      touch-action: none;
    }
    .header .title { font-weight: 700; color: #ffffff !important; }
    .header .close { cursor: pointer; color: var(--dim); font-size: 20px; line-height:1; padding: 0 4px; border:0; background:transparent; }
    .header-actions { display:flex; align-items:center; gap:10px; flex:0 0 auto; }
    .export-btn { border:1px solid #514b7d; border-radius:6px; padding:4px 9px; background:#302a48; color:#f2efff; font-size:11px; cursor:pointer; }
    .export-btn:active { background:#51458f; }
    .tab-btn.tab-more { flex:0 0 48px; padding-left:4px; padding-right:4px; }
    #more-page { display:none; flex:1; min-height:0; overflow-y:auto; padding:10px; }
    #more-page.active { display:block; }
    .more-title { font-weight:700; margin:2px 0 10px; }
    .more-entry { width:100%; text-align:left; padding:12px; margin-bottom:8px; border:1px solid var(--border); border-radius:10px; color:var(--fg); background:#ffffff06; cursor:pointer; }
    .more-entry small { display:block; color:var(--dim); margin-top:3px; }
.trend-toolbar{display:flex;align-items:center;gap:7px;flex-wrap:wrap;padding:8px;border-bottom:1px solid var(--border)}.trend-toolbar button{border:1px solid #55555f;border-radius:7px;padding:6px 9px;background:#34343b;color:#f2f2f4;cursor:pointer}.trend-toolbar button:disabled{opacity:.45}.trend-summary{font-size:11px;color:var(--dim);margin-left:auto}.trend-list{flex:1;min-height:0;overflow:auto;padding:8px;-webkit-overflow-scrolling:touch}
    .command-list { flex:1 1 0; height:0; min-height:0; overflow-y:auto; overflow-x:hidden; padding:9px; display:flex; flex-direction:column; gap:8px; -webkit-overflow-scrolling:touch; overscroll-behavior:contain; }
    .command-card { display:flex; align-items:center; gap:8px; width:100%; min-width:0; padding:10px; border:1px solid var(--border); border-radius:9px; background:#ffffff06; color:var(--fg); }
    .command-swipe{position:relative;flex:0 0 auto;width:100%;min-width:0;overflow:hidden;border-radius:9px;touch-action:pan-y}.command-swipe-actions{position:absolute;inset:0 0 0 auto;display:flex;align-items:stretch}.command-swipe-actions button{width:62px;min-width:62px;border:0;border-radius:0;background:#55555f;color:#fff;font-size:11px;box-shadow:none}.command-card{position:relative;z-index:1;background:var(--bg);transition:transform .18s ease;will-change:transform}.command-card.swiped{transform:translateX(-62px)}.command-select{flex:0 0 18px;width:18px;height:18px;margin:0 2px 0 0}

    .command-card-main { flex:1; min-width:0; text-align:left; }
    .command-card-name { font-size:13px; font-weight:650; overflow-wrap:anywhere; }
    .command-card-preview { color:var(--dim); font-size:11px; line-height:1.35; margin-top:4px; white-space:pre-wrap; overflow-wrap:anywhere; max-height:2.7em; overflow:hidden; }
    .command-card-tag { color:#b9addf; font-size:10px; margin-top:4px; }
    .command-card button { flex:0 0 auto; border:1px solid var(--border); border-radius:7px; padding:6px 8px; background:#302a48; color:#f2efff; }
    #wardrobe-page { display:none; flex:1; min-height:0; overflow:hidden; flex-direction:column; }
    #wardrobe-page.active { display:flex; }
    .wardrobe-detail button:disabled{opacity:.3;cursor:default}
    /* 4.3.8 第三版：聊天辅助统一排版——标题 15px、说明 12px、正文/按钮 13px；输入框保持 16px（iOS 小于 16px 会自动放大页面） */
    #chat-assist-root section{font-size:13px!important;line-height:1.5}
    #chat-assist-root section > strong:first-child{font-size:15px!important;font-weight:800;display:flex;align-items:center;gap:6px;cursor:pointer;user-select:none;-webkit-user-select:none}
    #chat-assist-root section > strong:first-child::after{content:'▾';margin-left:auto;font-size:13px;color:var(--dim);transition:transform .2s}
    #chat-assist-root section.ca-collapsed > strong:first-child::after{transform:rotate(-90deg)}
    #chat-assist-root section.ca-collapsed > :not(strong:first-child){display:none!important}
    #chat-assist-root section > strong:first-child small{font-size:11px!important;font-weight:400}
    #chat-assist-root section small{font-size:12px!important;line-height:1.55;color:var(--dim)}
    #chat-assist-root section label, #chat-assist-root section label span{font-size:13px!important}
    #chat-assist-root section button{font-size:13px!important}
    #chat-assist-root select, #chat-assist-root input[type=time], #chat-assist-root input[type=url], #chat-assist-root input[type=text], #chat-assist-root input[type=search], #chat-assist-root input:not([type]){font-size:16px!important;height:38px;padding:0 10px!important;box-sizing:border-box;background:#1b1a22!important;color:#f2efff!important;-webkit-text-fill-color:#f2efff!important;border:1px solid var(--border)!important;border-radius:8px!important;color-scheme:dark;min-width:0}
    #chat-assist-root input[type=time]{flex:1 1 0;width:0;min-width:0;padding:0 6px!important}
    #chat-assist-root input[type=time]::-webkit-calendar-picker-indicator{filter:invert(1);opacity:.8}
    #chat-assist-root input::placeholder{color:#8c87a3!important;-webkit-text-fill-color:#8c87a3!important}
    #skin-overlay input[type=checkbox], #quotes-overlay input[type=checkbox]{width:18px!important;height:18px!important;flex:0 0 18px!important;margin:0!important}
    #draw-overlay [data-dr-face], #draw-overlay [data-dr-face] *{color:#2b2350!important;-webkit-text-fill-color:#2b2350!important}
    #draw-overlay [data-dr-face] .dr-sub{color:#6a5fae!important;-webkit-text-fill-color:#6a5fae!important}
    #chat-assist-root select,#music-scope{background:#1b1a22;color:var(--fg);border:1px solid var(--border);border-radius:8px;padding:6px 8px;color-scheme:dark}
    #chat-assist-root input[type=range]{width:100%;accent-color:#8b7cf6}
    .drag-handle{flex:none;width:34px;height:34px;display:flex;align-items:center;justify-content:center;font-size:20px;color:#bdb6d6;cursor:grab;touch-action:none;user-select:none;-webkit-user-select:none;-webkit-touch-callout:none;border-radius:8px}
    .drag-handle:active{background:#ffffff14;cursor:grabbing}
    [data-sort-row].sort-dragging{position:relative;z-index:5;background:#3a3550;box-shadow:0 6px 18px #0009;opacity:.95}
    .sticker-card{position:relative}.sticker-del{position:absolute;top:4px;right:4px;width:26px;height:26px;padding:0;border-radius:50%;border:1px solid #ffffff30;background:#000000a6;color:#fff;font-size:12px;line-height:1;cursor:pointer;z-index:2}
    .sticker-layout{display:flex;flex:1;min-height:0;overflow:hidden}.sticker-cats{width:72px;flex:0 0 72px;overflow:auto;border-right:1px solid var(--border);padding:7px 5px;display:flex;flex-direction:column;gap:6px}.sticker-cat{border:0;border-left:3px solid transparent;background:#ffffff08;color:var(--fg);padding:9px 4px;border-radius:0 8px 8px 0;font-size:11px;overflow-wrap:anywhere}.sticker-cat.active{border-left-color:#b7a1f2;background:#8b73cb25}.sticker-content{flex:1;min-width:0;display:flex;flex-direction:column;min-height:0}.sticker-grid{overflow-y:auto;overflow-x:hidden;min-height:0;height:0;flex:1 1 0;display:grid;grid-template-columns:repeat(2,minmax(0,1fr));grid-auto-rows:max-content;align-content:start;align-items:start;gap:8px;padding:8px;-webkit-overflow-scrolling:touch;overscroll-behavior:contain}.sticker-card{box-sizing:border-box;aspect-ratio:1/1;width:100%;min-width:0;min-height:0;align-self:start;border:1px solid var(--border);border-radius:9px;overflow:hidden;background:#17151e;position:relative;display:flex;flex-direction:column}.sticker-preview{flex:1 1 0;min-width:0;min-height:0;display:flex;align-items:center;justify-content:center;background:#17151e;overflow:hidden}.sticker-preview img{display:block;width:100%;height:100%;min-width:0;min-height:0;object-fit:contain}.sticker-actions{box-sizing:border-box;flex:0 0 30px;min-height:30px;display:flex;flex-direction:row;align-items:center;gap:4px;padding:3px 4px;background:#17151e}.sticker-actions button{box-sizing:border-box;height:24px;min-height:24px;max-height:24px;min-width:0;margin:0;padding:2px 4px;line-height:18px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;border-radius:6px!important;color:#fff!important;box-shadow:none!important}.sticker-copy{flex:1 1 0;font-size:10px;font-weight:650;background:transparent!important;border:1px solid #75659b!important;color:#fff!important}.sticker-edit{flex:0 0 42px;width:42px;font-size:10px;background:#51416f!important;border:1px solid #75659b!important;color:#fff!important}.sticker-select{position:absolute;top:6px;left:6px;width:20px;height:20px;z-index:2}    .avatar-tools{display:flex;gap:5px;flex-wrap:wrap;align-items:center;padding:7px;border-bottom:1px solid var(--border);flex:0 0 auto}.avatar-tools button{border:1px solid var(--border);border-radius:7px;padding:6px 8px;background:#302a48;color:#f2efff;font-size:10px}.avatar-tools span{margin-left:auto;font-size:10px;color:var(--dim)}
    .avatar-file-picker{position:relative;display:inline-flex;align-items:center;justify-content:center;border:1px solid var(--border);border-radius:7px;padding:6px 8px;background:#302a48;color:#f2efff;font-size:10px;line-height:1.5;cursor:pointer;overflow:hidden;touch-action:manipulation}.avatar-file-picker input[type=file]{position:absolute;inset:0;width:100%;height:100%;opacity:0;display:block;margin:0;padding:0;border:0;cursor:pointer;font-size:100px}
    .avatar-layout{display:flex;flex:1 1 0;min-height:0;overflow:hidden}
    .avatar-cats{width:76px;flex:0 0 76px;display:flex;flex-direction:column;gap:5px;padding:7px 5px;overflow-y:auto;border-right:1px solid var(--border);box-sizing:border-box}
    .avatar-cat{border:0;border-left:3px solid transparent;border-radius:0 7px 7px 0;padding:8px 4px;background:#ffffff08;color:var(--fg);font-size:10px;overflow-wrap:anywhere;flex:0 0 auto}
    .avatar-cat.active{border-left-color:#b7a1f2;background:#8b73cb25}
    .avatar-grid{flex:1 1 0;width:0;min-width:0;min-height:0;height:auto;overflow-y:auto;overflow-x:hidden;padding:8px;box-sizing:border-box;display:grid;grid-template-columns:repeat(2,minmax(0,1fr));grid-auto-rows:max-content;align-content:start;align-items:start;gap:9px;-webkit-overflow-scrolling:touch;overscroll-behavior:contain}
    .avatar-card{position:relative!important;display:block!important;align-self:start!important;box-sizing:border-box!important;width:100%!important;min-width:0!important;min-height:0!important;aspect-ratio:1/1!important;height:auto!important;overflow:hidden!important;border:1px solid var(--border)!important;border-radius:9px!important;background:#17151e!important;pointer-events:auto!important}
    .avatar-image-wrap{position:absolute!important;inset:0 0 30px 0!important;display:block!important;box-sizing:border-box!important;width:100%!important;height:auto!important;min-width:0!important;min-height:0!important;padding:0!important;margin:0!important;overflow:hidden!important;background:#17171d!important;pointer-events:none!important}
    .avatar-image-wrap img{position:absolute!important;inset:0!important;display:block!important;box-sizing:border-box!important;width:100%!important;height:100%!important;max-width:100%!important;max-height:100%!important;object-fit:contain!important;object-position:center!important;background:#17171d!important}
    .avatar-name{position:absolute!important;left:0!important;right:0!important;bottom:32px!important;display:block!important;box-sizing:border-box!important;width:100%!important;padding:4px 6px!important;font-size:10px!important;line-height:1.25!important;white-space:nowrap!important;overflow:hidden!important;text-overflow:ellipsis!important;color:#fff!important;background:#09090dcc!important;pointer-events:none!important}
    .avatar-card-actions{position:absolute!important;left:0!important;right:0!important;bottom:0!important;z-index:3!important;display:flex!important;flex-direction:row!important;gap:4px!important;box-sizing:border-box!important;width:100%!important;height:30px!important;padding:3px 4px!important;background:#17151e!important;pointer-events:auto!important}
    .avatar-card-actions button{position:relative!important;z-index:4!important;display:block!important;min-width:0!important;height:24px!important;min-height:24px!important;max-height:24px!important;margin:0!important;padding:2px 4px!important;line-height:18px!important;white-space:nowrap!important;overflow:hidden!important;text-overflow:ellipsis!important;border:1px solid #75659b!important;border-radius:6px!important;background:transparent!important;color:#f2efff!important;font-size:10px!important;pointer-events:auto!important;touch-action:manipulation!important;cursor:pointer!important}
    .avatar-copy{flex:1 1 0!important;font-weight:650!important}
    .avatar-edit{flex:0 0 42px!important;width:42px!important;background:#51416f!important}
    .avatar-image-wrap.avatar-image-failed:after{content:"图片加载失败\A可点‘编辑’设置URL";white-space:pre;position:absolute;inset:0;display:flex;align-items:center;justify-content:center;text-align:center;padding:8px;color:#c8c3d6;font-size:10px;line-height:1.6;background:#24212d}
    .avatar-drag{position:absolute!important;right:5px!important;top:5px!important;z-index:5!important;width:26px!important;height:26px!important;border:1px solid #ffffff70!important;border-radius:7px!important;background:#111d!important;color:#fff!important;font-size:17px!important;touch-action:none!important;cursor:grab!important;pointer-events:auto!important}
    .avatar-select{position:absolute!important;left:6px!important;top:6px!important;z-index:6!important;width:20px!important;height:20px!important;margin:0!important;accent-color:#a78bfa!important}
    .avatar-card.is-selected{outline:2px solid #a78bfa!important;outline-offset:-2px!important}
    .avatar-tools .avatar-multi-active{background:#6553a6!important}
    .avatar-empty{grid-column:1/-1;padding:28px 10px;text-align:center;color:var(--dim);font-size:11px;line-height:1.7}
.note-list{flex:1;min-height:0;overflow:auto;padding:5px 12px}.note-swipe{position:relative;overflow:hidden;border-bottom:1px solid var(--border);touch-action:pan-y}.note-swipe-actions{position:absolute;inset:0 0 0 auto;display:flex;align-items:stretch;gap:0}.note-swipe-actions button{min-width:62px;width:62px;border:0;color:#f4efff;background:#51416f;font-size:11px}.note-swipe-actions button[data-note-category]{background:#52636b}.note-swipe-actions button[data-note-delete]{background:#75465c}.note-row{position:relative;z-index:1;padding:12px 2px;background:var(--bg);text-align:left;cursor:pointer;transition:transform .18s ease;will-change:transform}.note-row.swiped{transform:translateX(-248px)}.note-swipe-actions button[data-note-fill]{background:#3f5f52}.note-title{font-weight:650;font-size:14px}.note-preview{font-size:11px;color:var(--dim);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;margin-top:4px}.note-meta{font-size:10px;color:var(--dim);margin-top:5px}.note-editor{position:absolute;inset:0;background:var(--bg);z-index:4;display:flex;flex-direction:column;padding:10px;gap:8px}.note-editor input,.note-editor textarea{background:transparent;color:var(--fg);border:0;outline:none;width:100%;font:inherit}.note-editor input{font-size:20px;font-weight:700;padding:8px 2px}.note-editor textarea{flex:1;resize:none;font-size:15px;line-height:1.65;padding:4px 2px}.note-toolbar{display:flex;align-items:center;justify-content:space-between;gap:8px}.note-toolbar button{border:1px solid var(--border);border-radius:7px;background:#302a48;color:#f2efff;padding:7px 10px}.note-editor .note-toolbar [data-pin],.note-editor .note-toolbar [data-delete]{display:none}

    .wardrobe-head { display:grid; grid-template-columns:minmax(0,1fr) auto minmax(0,1fr); align-items:center; gap:8px; padding:8px 10px; border-bottom:1px solid var(--border); }
    .wardrobe-head > :first-child { justify-self:start; }
    .wardrobe-head > strong { grid-column:2; justify-self:center; text-align:center; min-width:0; max-width:100%; }
    .wardrobe-head > :last-child { justify-self:end; }
    .wardrobe-head button,.wardrobe-tools button,.wardrobe-card button,.wardrobe-detail button { border:1px solid var(--border); border-radius:7px; padding:6px 9px; background:#302a48; color:#f2efff; cursor:pointer; }
    .wardrobe-tools { padding:8px; display:flex; gap:6px; flex-wrap:wrap; border-bottom:1px solid var(--border); }
    .wardrobe-tools select { min-width:0; flex:1; background:#202027; color:var(--fg); border:1px solid var(--border); border-radius:7px; padding:6px; }
    .wardrobe-grid { overflow-y:auto; overflow-x:hidden; min-height:0; height:0; flex:1 1 0; display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); grid-auto-rows:max-content; align-content:start; align-items:start; gap:8px; padding:8px; -webkit-overflow-scrolling:touch; overscroll-behavior:contain; }
    .wardrobe-card { min-width:0; border:1px solid var(--border); border-radius:10px; overflow:hidden; background:#ffffff05; position:relative; }
    .wardrobe-card .wardrobe-thumb { width:100%; aspect-ratio:4/3; object-fit:cover; display:block; background:#25252e; }
    .wardrobe-card .wardrobe-noimg { width:100%; aspect-ratio:4/3; display:flex; align-items:center; justify-content:center; background:linear-gradient(145deg,#292735,#1d1d24); color:#8e8e9e; font-size:12px; }
    .wardrobe-card .wardrobe-cardtext { padding:5px 6px; }
    .wardrobe-card .wardrobe-name { font-weight:650; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
    .wardrobe-card .wardrobe-desc { color:var(--dim); font-size:11px; line-height:1.35; height:2.7em; overflow:hidden; margin-top:4px; overflow-wrap:anywhere; }
    .wardrobe-card .wardrobe-copy { display:block; width:100%; margin-top:4px; padding:3px 7px; border:0 !important; background:transparent !important; box-shadow:none !important; color:#aaa4c8 !important; font-size:10px; }
    /* 4.2.7：收藏夹页、聊天辅助页的按钮与输入框（与其他页面一致的深色样式） */
    #diag-result-card button, #diag-root button, #chat-assist-root button, #folder-list button, #folder-multibar button, #folder-status button, #link-only-bar button, #chat-tools-dialog button { border:1px solid #514b7d; border-radius:7px; padding:7px 10px; background:#302a48; color:#f2efff; font-size:12px; cursor:pointer; -webkit-appearance:none; appearance:none; }
    #chat-assist-root button:disabled, #folder-list button:disabled, #folder-multibar button:disabled, #folder-status button:disabled, #link-only-bar button:disabled { opacity:.45; cursor:default; }
    #diag-result-card input[type=url], #diag-result-card input[type=email], #diag-root input[type=search], #diag-root input[type=url], #diag-root input[type=email], #chat-assist-root input[type=search], #chat-assist-root input[type=url], #folder-search { box-sizing:border-box; border:1px solid var(--border); border-radius:7px; padding:7px 9px; background:#15151b; color:var(--fg); -webkit-appearance:none; appearance:none; }
    #chat-assist-root input::placeholder, #folder-search::placeholder { color:var(--dim); }
    #folder-list mark { background:#b7a1f2; color:#1a1530; border-radius:3px; padding:0 1px; }
    #folder-list a:active, #chat-assist-root button:active { background:#51458f; }
    .wardrobe-detail-backdrop { position:absolute; inset:0; z-index:5; display:flex; align-items:center; justify-content:center; padding:14px; background:#0009; }
    .wardrobe-detail { width:100%; max-height:90%; overflow:auto; border:1px solid var(--border); border-radius:14px; background:#202027; box-shadow:0 12px 36px #0009; padding:10px; }
    /* 4.4.0：面板里弹出的所有窗口都卡在面板里面——最高就是面板的高度，放不下的部分在窗口里面滑动，不会跟着内容撑出去 */
    /* 4.4.0：所有弹窗标题栏——左右两栏一样宽，标题（连同前面的 emoji）永远在正中间 */
    .mc-dhead { display:grid; grid-template-columns:1fr minmax(0,auto) 1fr; align-items:center; gap:6px; }
    .mc-dhead > :first-child { justify-self:start; } .mc-dhead > :last-child { justify-self:end; }
    .mc-dhead > .mc-dt { text-align:center; font-size:15px; font-weight:600; line-height:1.35; overflow-wrap:anywhere; min-width:0; }
    .mc-dhead > button { min-width:34px; height:32px; padding:0 8px; display:flex; align-items:center; justify-content:center; }
    .wardrobe-detail-backdrop { overflow:hidden; }
    .wardrobe-detail-backdrop > .wardrobe-detail, .wardrobe-detail-backdrop > section, .mask-modal > .mask-form { max-height:100% !important; min-height:0; overflow-y:auto !important; -webkit-overflow-scrolling:touch; overscroll-behavior:contain; box-sizing:border-box; }
    .author-organizer-box { max-height:90%; display:flex; flex-direction:column; overflow:auto; gap:7px; }
    .author-organizer-head,.author-organizer-controls,.author-organizer-footer { flex:0 0 auto; }
    .author-organizer-list { flex:1 1 auto; min-height:60px; overflow:auto; overscroll-behavior:contain; border-top:1px solid var(--border); border-bottom:1px solid var(--border); }
    .author-organizer-row { box-sizing:border-box; width:100%; min-height:36px; display:grid; grid-template-columns:18px minmax(0,1fr) auto; align-items:center; gap:8px; padding:5px 7px; border-bottom:1px solid #3b3b46; white-space:nowrap; overflow:hidden; }
    .author-organizer-row:last-child { border-bottom:0; }
    .author-organizer-row input { width:16px !important; min-width:16px !important; flex:0 0 16px; margin:0 !important; }
    .author-organizer-row .author-name { display:block; min-width:0; width:100%; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
    .author-organizer-row small,.author-organizer-row .author-count { display:block; min-width:max-content; flex:0 0 auto; margin-left:0; white-space:nowrap; color:var(--dim); }
    /* 收藏夹/作者分类列表：名称始终在可用区域水平居中，避免被挤到最右侧 */
    .author-organizer-row .author-name { text-align:center !important; justify-self:stretch; }
    .author-organizer-row .author-count { text-align:center !important; }
    .greet-folder-row { box-sizing:border-box; width:100%; min-height:38px; display:grid !important; grid-template-columns:20px minmax(0,1fr) auto; align-items:center; gap:8px; padding:6px 8px; text-align:left !important; justify-content:initial !important; border-bottom:1px solid #3b3b46; }
    .greet-folder-row input { width:16px !important; min-width:16px !important; margin:0 !important; }
    .greet-folder-row .greet-folder-name { min-width:0; display:block; text-align:center !important; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
    .greet-folder-row small { min-width:max-content; text-align:center !important; white-space:nowrap; color:var(--dim); }
    .wardrobe-detail img { width:100%; max-height:220px; object-fit:contain; border-radius:8px; background:#15151b; }
    .wardrobe-detail .detail-desc { white-space:pre-wrap; overflow-wrap:anywhere; font-size:12px; margin:10px 0; }
    .wardrobe-detail input,.wardrobe-detail textarea,.wardrobe-detail select { width:100%; margin:5px 0 8px; padding:8px; border-radius:7px; border:1px solid var(--border); background:#15151b; color:var(--fg); }
    .wardrobe-detail textarea { min-height:120px; resize:vertical; }
    .wardrobe-detail .detail-actions { display:flex; gap:6px; flex-wrap:wrap; }
    /* 文字统一使用白色/灰色，包括用户输入的描述与衣柜标题 */
    #panel, #panel * { color: #e8e8ee !important; }
    #panel input, #panel textarea, #panel select, #panel option { color:#eeeeF4 !important; -webkit-text-fill-color:#eeeeF4; }
    #panel input::placeholder, #panel textarea::placeholder { color:#a6a6b4 !important; -webkit-text-fill-color:#a6a6b4; }
    #panel .wardrobe-head strong, #panel .wardrobe-desc, #panel .detail-desc, #panel .wardrobe-detail strong { color:#f2f2f5 !important; }
    #panel .wardrobe-card .wardrobe-thumb { object-position: center 42%; }
    .wardrobe-card.is-selected { outline:2px solid #9a8cff; background:#8b7bff22; }
    .wardrobe-cattag { position:absolute; top:6px; right:6px; z-index:2; max-width:62%; padding:2px 7px; border-radius:999px; background:#000000a8; border:1px solid #ffffff2e; color:#f1edff; font-size:10px; line-height:1.5; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; pointer-events:none; }
    .wardrobe-select-box { position:absolute; top:7px; left:7px; z-index:2; width:22px !important; height:22px; accent-color:#8b7bff; }
    .wardrobe-bulk-status { align-self:center; color:#c9c9d4 !important; font-size:11px; }
    .wardrobe-music { flex:0 0 auto; padding:8px; border-top:1px solid var(--border); background:#ffffff05; display:grid; gap:6px; }
    .wardrobe-music .music-title { font-size:12px; font-weight:700; }
    .wardrobe-music .music-row { display:flex; gap:6px; align-items:center; min-width:0; }
    .wardrobe-music input[type=url] { flex:1; min-width:0; width:0; padding:7px; border-radius:7px; border:1px solid var(--border); background:#15151b; color:#eeeef4; }
    .wardrobe-music button { border:1px solid var(--border); border-radius:7px; padding:6px 8px; background:#302a48; color:#f2efff; cursor:pointer; white-space:nowrap; }
    .wardrobe-music .music-status { color:#aaaab8 !important; font-size:11px; overflow-wrap:anywhere; }
    .wardrobe-music input[type=range] { width:74px; }
    .archive-toolbar { padding:6px 8px 4px; border-bottom:1px solid var(--border); display:flex; flex-direction:column; gap:6px; }
    .chat-search-row { display:flex; gap:6px; align-items:center; }
    .chat-search-row .search-box { flex:1 1 auto; min-width:0; font-size:16px; }
    .chat-search-row button, .chat-search-row select { flex:0 0 auto; border:1px solid #6558a5; border-radius:7px; background:#3b326c; color:#fff; padding:6px 10px; font-size:12px; cursor:pointer; -webkit-appearance:none; appearance:none; }
    .chat-search-row select { flex:1 1 auto; background:#22222c; border-color:#4b4b5b; }
    .chat-search-row button:disabled { opacity:.55; }
    .chat-results { border:1px solid #6558a5; border-radius:10px; background:#1b1928; padding:8px; display:grid; gap:8px; }
    .chat-results-head { display:flex; justify-content:space-between; align-items:center; gap:8px; font-size:12px; color:#d2c9ff; }
    .chat-results-head button { border:1px solid #514965; border-radius:7px; background:#282631; color:#e8e3f4; padding:5px 9px; font-size:11px; }
    .chat-hit { border:1px solid #ffffff14; border-radius:8px; background:#171622; padding:8px; display:grid; gap:4px; font-size:12px; line-height:1.5; }
    .chat-hit-where { color:#b7a1f2; font-weight:700; overflow-wrap:anywhere; }
    .chat-hit-ctx { color:#8e8e9e; overflow-wrap:anywhere; }
    .chat-hit-main { color:#f2efff; overflow-wrap:anywhere; }
    .chat-hit-main mark { background:#b7a1f2; color:#1a1530; border-radius:3px; padding:0 1px; }
    .chat-hit a { color:#d2c9ff; font-size:11px; justify-self:start; }
    .rounds-line { margin-top:4px; font-size:11px; color:#b7a1f2; }
    .toolbar { padding: 2px 7px; border-bottom: 1px solid var(--border); display: flex; flex-direction: column; gap: 2px; }
    .scan-controls { display:flex; width:100%; gap:0; overflow:hidden; border-radius:8px; }
    .scan-controls.single .btn-scan { flex:1; border-radius:8px; }
    .scan-controls.running .btn-scan { flex:2; border-radius:8px 0 0 8px; }
    .scan-controls .btn-pause { display:none; }
    .scan-controls.running .btn-pause { display:block; }
    .btn-scan {
      flex:2; min-width:0; padding:4px 6px; border-radius:8px 0 0 8px; border: none;
      background: #8b7bff; color: #fff; font-weight: 650; cursor: pointer;
    }
    .btn-scan:disabled { opacity: .85; cursor:default; }
    .btn-pause { flex:1; min-width:0; padding:4px 4px; border:0; border-left:1px solid #ffffff20; border-radius:0 8px 8px 0; background:#777783; color:#fff; font-size:11px; font-weight:600; cursor:pointer; }
    .btn-pause:disabled { opacity:.55; cursor:default; }
    .btn-auth, .bulk-fav button {
      width: 100%; padding: 3px 6px; border-radius: 6px; border: 1px dashed var(--dim);
      background: transparent; color: var(--dim); font-size: 12px; cursor: pointer; margin-top: 4px;
    }
    .status { font-size: 10px; color: var(--dim); text-align: center; min-height: 13px; }
    .status.ok { color: #4ade80; }
    .status.err { color: #ff5c5c; }
    .phase-label { color: #e7e3ff; font-size: 10px; font-weight: 650; margin-bottom: 2px; }
    .progress-wrap { padding: 0 2px; }
    .progress-track { width: 100%; height: 7px; overflow: hidden; border-radius: 999px; background: #555563; border: 1px solid #ffffff16; }
    .progress-fill { width: 0%; height: 100%; border-radius: inherit; background: linear-gradient(90deg, #8b7bff, #4ade80); transition: width .18s ease; }
    .progress-caption { display: flex; justify-content: space-between; gap: 8px; margin-top: 2px; color: var(--dim); font-size: 10px; }
    .report-slider { height:58px; overflow-y:auto; overscroll-behavior:contain; scroll-snap-type:none; scrollbar-width:none; margin-top:1px; }
    .report-slider::-webkit-scrollbar { display:none; }
    .report-page { height:58px; min-height:58px; scroll-snap-align:none; scroll-snap-stop:normal; }
    .report { display:grid; grid-template-columns:repeat(3,minmax(0,1fr)); grid-template-rows:repeat(2,minmax(0,1fr)); gap:3px; height:100%; }
    .report-page.secondary .report { grid-template-rows:repeat(2,minmax(0,1fr)); }
    .report-item { appearance:none; display:flex; flex-direction:column; align-items:center; justify-content:center; gap:0; width:100%; height:100%; box-sizing:border-box; background:#ffffff08; border:1px solid #ffffff12; border-radius:6px; padding:2px 2px; text-align:center; min-width:0; color:inherit; cursor:pointer; overflow:hidden; }
    .report-item:active, .report-item.filter-active { background:#8b7bff24; border-color:#8b7bff99; }
    .report-num { display:block; font-size:clamp(12px, 3.6vw, 16px); line-height:1.15; font-weight:750; color:#fff; max-width:100%; }
    .report-label { display:block; font-size:clamp(8px, 2.5vw, 10px); line-height:1.15; color:var(--dim); overflow-wrap:anywhere; white-space:normal; max-width:100%; }
    .search-box { width:100%; background:#22222c; color:var(--fg); border:1px solid #4b4b5b; border-radius:7px; padding:5px 8px; font-size:12px; outline:none; }
    .role-search-row { display:flex; align-items:center; gap:5px; min-width:0; }
    .role-search-row .search-box { flex:1 1 auto; min-width:0; }
    .role-tags { display:flex; flex-wrap:wrap; gap:4px; margin-top:5px; }
    .role-tag { display:inline-block; border:1px solid #555866; background:#ffffff0a; color:#c9cbd4; border-radius:10px; padding:1px 6px; font-size:9px; line-height:1.5; }
    .search-help { color:var(--dim); font-size:10px; margin-top:-4px; }
    .bulk-fav { display:flex; gap:6px; align-items:center; }
    .bulk-fav button { flex:1; width:100%; margin-top:0; padding:3px 6px; border-style:solid; background:#3b326c; color:#fff; border-color:#6558a5; }
    .role-action-row { display:grid; grid-template-columns:repeat(4,minmax(0,1fr)); align-items:stretch; gap:4px; margin-top:3px; width:100%; }
    .role-action-row > button { box-sizing:border-box; width:100%; min-width:0; min-height:27px; border:1px solid #55555f; border-radius:7px; padding:4px 3px; background:#34343b; color:#f2f2f4; font-size:9.5px; line-height:1.25; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; cursor:pointer; }
    .role-action-row > #btn-favorite-selected:disabled { opacity:.45; cursor:default; }
    .role-action-row > #btn-add-to-folder:disabled { opacity:.45; cursor:default; }
    .role-action-row > #btn-favorite-selected:disabled { opacity:.45; cursor:default; }
    .chat-bulk { display:grid; grid-template-columns:repeat(3,minmax(0,1fr)); align-items:stretch; width:100%; min-width:0; gap:4px; margin-top:3px; }
    .chat-bulk[hidden] { display:none !important; }
    .chat-bulk button { box-sizing:border-box; width:100%; min-width:0; min-height:27px; border:1px solid #55555f; border-radius:7px; padding:4px 3px; background:#34343b; color:#f2f2f4; font-size:10px; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; cursor:pointer; }
    .chat-bulk button:disabled { opacity:.55; cursor:wait; }
    .role-select { width:16px; height:16px; flex:0 0 auto; accent-color:#8b7bff; cursor:pointer; }
    .role-title-wrap { display:flex; align-items:center; gap:7px; min-width:0; }
    .role-title-wrap .role-name { min-width:0; }
    .toast { display:none; margin:0 12px 7px; padding:8px 10px; border-radius:8px; background:#292b3a; border:1px solid #514b7d; color:#f5f2ff; font-size:12px; overflow-wrap:anywhere; }
    .toast.show { display:block; }
    .tabs { display:flex; gap:6px; padding:4px 8px; border-bottom:1px solid var(--border); }
    .tab-btn { flex:1; border:1px solid #4a465f; border-radius:7px; padding:5px; background:#262530; color:#c9c6d8; font-weight:650; cursor:pointer; }
    .tab-btn.active { background:#51458f; border-color:#8273dc; color:#fff; }
    .mask-card { display:grid; grid-template-columns:minmax(74px, .75fr) minmax(0, 2fr); gap:10px; padding:10px; border:1px solid #51486f; border-radius:10px; background:#211f30; box-shadow:0 2px 8px #0002; cursor:pointer; }
    .mask-remark { display:flex; flex-direction:column; justify-content:center; padding:8px; border-radius:7px; background:#302a48; color:#f2efff; font-weight:750; overflow-wrap:anywhere; }
    .mask-remark small { color:#aaa2ca; font-size:10px; font-weight:500; margin-top:5px; }
    .mask-preview { min-width:0; color:#d8d4e8; font-size:11px; line-height:1.5; overflow-wrap:anywhere; }
    .mask-preview strong { display:block; color:#fff; font-size:13px; margin-bottom:3px; }
    .mask-preview .mask-snippet { color:#aaa6bb; margin-top:3px; display:-webkit-box; -webkit-line-clamp:2; -webkit-box-orient:vertical; overflow:hidden; }
    .mask-detail { grid-column:1/-1; border-top:1px solid #ffffff16; padding-top:8px; margin-top:2px; white-space:pre-wrap; overflow-wrap:anywhere; color:#d8d4e8; font-size:11px; }
    .mask-detail label { display:block; color:#b3a8ff; font-weight:700; margin-top:7px; }
    .mask-actions { display:flex; gap:6px; margin-top:8px; }
    .mask-actions button, .mask-add-btn { border:1px solid #6558a5; border-radius:7px; background:#3b326c; color:#fff; padding:6px 8px; font-size:11px; cursor:pointer; }
    .mask-form { padding:10px; border:1px solid #51486f; border-radius:10px; background:#211f30; display:flex; flex-direction:column; gap:6px; max-height:88%; overflow-y:auto; }
    .mask-modal { position:absolute; inset:0; z-index:20; display:flex; align-items:center; justify-content:center; padding:12px; box-sizing:border-box; background:#080810d9; }
    .mask-modal .mask-form { width:100%; max-width:440px; box-sizing:border-box; box-shadow:0 8px 32px #0009; }
    .mask-source-tabs { display:flex; gap:6px; }
    .mask-source-tabs button { flex:1; border:1px solid #51486f; border-radius:7px; padding:7px 8px; background:#262530; color:#c9c6d8; cursor:pointer; font-size:11px; }
    .mask-source-tabs button.active { background:#51458f; border-color:#8273dc; color:#fff; }
    .mask-form label { color:#fff !important; }
    .mask-modal .mask-form input, .mask-modal .mask-form textarea { color:#fff !important; -webkit-text-fill-color:#fff !important; caret-color:#fff; }
    .mask-modal .mask-form input::placeholder, .mask-modal .mask-form textarea::placeholder { color:#aaa6bb !important; opacity:1; }
    .mask-form input, .mask-form textarea, .mask-modal input, .mask-modal textarea { width:100%; box-sizing:border-box; background:#171622 !important; color:#fff !important; -webkit-text-fill-color:#fff; border:1px solid #4b4b5b; border-radius:6px; padding:7px; font:inherit; font-size:11px; }
    .mask-form textarea { min-height:65px; resize:vertical; }
    .mask-form .form-buttons { display:flex; gap:6px; }
    .mask-form .form-buttons button{background:#302747!important;color:#eee9fb!important;-webkit-text-fill-color:#eee9fb!important;border:1px solid #65558f!important;box-shadow:none!important;appearance:none;-webkit-appearance:none}
    .archive-list { gap:8px; background:linear-gradient(180deg,#171622,#111119); }
    .archive-card { border:1px solid #51486f; border-left:3px solid #8b7bff; border-radius:10px; padding:10px; background:#211f30; box-shadow:0 2px 8px #0002; }
    .archive-role-title { font-size:13px; line-height:1.45; font-weight:700; color:#f2efff; overflow-wrap:anywhere; }
    .archive-action { display:block; width:100%; margin-top:8px; border:1px solid #6558a5; border-radius:7px; background:#3b326c; color:#fff; padding:7px 8px; cursor:pointer; font-size:12px; }
    .archive-action:disabled { opacity:.65; cursor:wait; }
    .archive-refresh { display:block; width:100%; margin-top:6px; border:1px solid #514965; border-radius:7px; background:#282631; color:#e8e3f4; padding:6px 8px; cursor:pointer; font-size:11px; }
    .archive-refresh:disabled { opacity:.55; cursor:wait; }
    .archive-entry { display:block; margin-top:7px; padding:9px 10px; border:1px solid #ffffff12; border-radius:7px; background:#171622; color:#d2c9ff; text-decoration:none; overflow-wrap:anywhere; font-size:12px; }
    .archive-error { margin-top:8px; color:#ffb4b4; font-size:11px; }
    .list-container { flex:1; overflow-y:auto; padding:8px; display:flex; flex-direction:column; gap:6px; -webkit-overflow-scrolling:touch; }
    .row { padding:10px 12px; border-radius:8px; background:#ffffff04; border:1px solid #ffffff0a; }
    .row-top { display:flex; justify-content:space-between; align-items:center; gap:8px; }
    .role-name { font-weight:600; font-size:14px; color:#fff; overflow-wrap:anywhere; }
    .role-link { display:inline-block; margin-top:3px; color:#a99cff; text-decoration:underline; font-size:11px; overflow-wrap:anywhere; }
    /* 4.0 原版状态配色 */
    .role-link,.role-link:visited{color:#a99cff!important}.fav-btn.is-fav{color:#ffd34d!important}.role-state.active,.status.ok{color:#4ade80!important}.role-state.deleted{color:#ff8585!important}.status.err{color:#ff5c5c!important}.role-state.unknown{color:#ffd580!important}
    .header .title { color:#fff; font-weight:750; }
    .fav-btn { min-width:30px; min-height:30px; border:0; background:transparent; padding:0; color:#a6a6b3; font-size:25px; line-height:1; cursor:pointer; }
    .fav-btn.is-fav { color:#ffd34d; }
    .fav-btn:disabled { opacity:.55; cursor:wait; }
    .row-meta { color:var(--dim); font-size:12px; margin-top:4px; overflow-wrap:anywhere; }
    .mask-tag { color:#b3a8ff; }
    .role-state { display:inline-block; margin-top:5px; padding:1px 6px; border-radius:5px; font-size:10px; border:1px solid #555; color:#bbb; }
    .role-state.active { color:#4ade80; border-color:#286b49; }
    .role-state.deleted { color:#ff8585; border-color:#854141; }
    .role-state.unknown { color:#ffd580; border-color:#79623b; }
    .resize-grip { position:absolute; right:0; bottom:0; width:30px; height:30px; cursor:se-resize; z-index:10; touch-action:none; background:linear-gradient(135deg,transparent 50%,#666 50%,#666 60%,transparent 60%,transparent 70%,#666 70%,#666 80%,transparent 80%); opacity:.6; }
    @media (max-width:520px) { #panel { width:90vw; height:min(600px,72vh); max-height:82vh; } }
  
    /* 4.1.14：修复唱片显示与连续翻页与标签原有配色，不覆盖全局按钮风格 */
    #wardrobe-page .music-player-page .music-track-row { position:relative; overflow:hidden; touch-action:pan-y; }
    #wardrobe-page .music-player-page .music-track-main { display:flex; align-items:center; gap:6px; width:100%; min-width:0; position:relative; z-index:2; background:transparent; }
    #music-lyrics-stage { background:transparent !important; border-radius:0 !important; color:inherit !important; padding:12px 8px !important; }
    #music-lyrics-stage #music-lyrics-lines { width:100%; height:100%; overflow-y:auto; display:flex; flex-direction:column; align-items:center; justify-content:flex-start; gap:15px; text-align:center; scrollbar-width:none; }
    #music-lyrics-stage [data-lyric-line] { flex:0 0 auto; width:100%; color:var(--dim); opacity:.58; font-size:13px; line-height:1.65; transition:color .2s,opacity .2s,font-size .2s; overflow-wrap:anywhere; }
    #music-lyrics-stage [data-lyric-line].active { color:var(--fg) !important; opacity:1 !important; font-size:16px; font-weight:750; text-shadow:none !important; }
    #music-lyrics-stage [data-lyric-line] .lyric-text { color:inherit; transition:color .2s,opacity .2s; }
    #music-lyrics-stage [data-lyric-line].active .lyric-text { color:var(--fg) !important; font-weight:750; }
    #music-lyrics-panel { display:none !important; }
    .author-scan-row { display:grid; grid-template-columns:minmax(0,1fr) auto auto; gap:7px; align-items:center; padding:9px 5px; border-bottom:1px solid var(--border); min-width:0; }
    .author-scan-name { min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; font-weight:650; }
    .author-scan-row a,.author-scan-row button { min-width:0; padding:6px 8px; border:1px solid #665a91; border-radius:7px; background:#302a48; color:#f2efff !important; text-decoration:none; white-space:nowrap; font-size:11px; }
    .author-public-card { display:grid; grid-template-columns:48px minmax(0,1fr) auto; gap:8px; align-items:center; padding:7px 4px; border-bottom:1px solid var(--border); }
    .author-public-card img { width:48px; height:48px; object-fit:cover; border-radius:7px; background:#17151e; }
    .author-public-card .card-copy { min-width:0; }
    .author-public-card .card-name { font-size:12px; font-weight:650; overflow-wrap:anywhere; }
    .author-public-card .card-tags { margin-top:3px; color:var(--dim); font-size:10px; overflow-wrap:anywhere; }

    .tag-role-result-row { box-sizing:border-box; width:100%; display:grid; grid-template-columns:18px minmax(0,1fr) minmax(70px,34%); align-items:center; gap:8px; min-height:38px; padding:6px 8px; border-bottom:1px solid var(--border); overflow:hidden; }
    .tag-role-result-row input { width:16px!important; min-width:16px!important; margin:0!important; }
    .tag-role-result-row .tag-role-name { display:block; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
    .tag-role-result-row .tag-role-tags { display:block; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; text-align:right; font-size:10px; color:var(--dim); }
    #tag-role-results { display:block; min-height:0; flex:1 1 auto; overflow:auto; border-top:1px solid var(--border); border-bottom:1px solid var(--border); }
    #tag-folder-checks { flex:1 1 auto; max-height:none!important; min-height:0; }
    .author-public-role-row { position:relative; box-sizing:border-box; width:100%; min-width:0; overflow:hidden; }
    .author-public-role-row .author-public-avatar { width:42px; height:42px; flex:0 0 42px; object-fit:cover; border-radius:7px; background:#17151e; }
    .author-public-role-row .role-title-wrap { flex:1 1 auto; min-width:0; }
    .author-public-role-row .role-name { display:block; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
    .author-public-role-row .row-meta { min-width:0; overflow:hidden; }
    .author-public-role-row .role-tags { display:flex; flex-wrap:wrap; gap:3px; margin-top:3px; }
    .author-public-role-row .role-tag { max-width:100%; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
    .author-public-role-row .author-card-check { flex:0 0 16px; width:16px!important; margin:0!important; }
`;

  // ================= 3. DOM 构建 =================
  let host, shadow, dragHandle, panel, listContainer, resizeGrip, statusText, progressFill, progressPercent, phaseLabel;
  let scannedRoles = [];
  let activeTab = 'roles';
  const selectedRoleIds = new Set();
  let activeRoleFilter = 'all';
  let chatHiRunning = false;
  let chatHiStopRequested = false;
  // 每个版本使用独立缓存，避免升级后误读旧版扫描结果/恢复进度。
  function currentAccountCacheId(){
    try {
      scanStoredAuth();
      const token=String(authToken||'').replace(/^Bearer\s+/i,'');
      if(!token)return 'anonymous';
      const part=token.split('.')[1];
      if(part){
        const decoded=JSON.parse(atob(part.replace(/-/g,'+').replace(/_/g,'/')));
        const identity=decoded.userId||decoded.user_id||decoded.uid||decoded.sub||decoded.id;
        if(identity!==undefined&&identity!==null)return 'u'+String(identity).replace(/[^a-zA-Z0-9_-]/g,'').slice(0,48);
      }
      let hash=2166136261;for(let i=0;i<token.length;i++){hash^=token.charCodeAt(i);hash=Math.imul(hash,16777619);}return 't'+(hash>>>0).toString(36);
    }catch(_){return 'anonymous';}
  }
  const ACCOUNT_CACHE_ID = currentAccountCacheId();
  // 保留旧缓存命名空间用于跨预览版继承；此值是存储兼容标识，不是脚本显示版本。
  const CACHE_VERSION = 'v3_3_7_preview6';
  const SCAN_CACHE_STABLE_KEY = `mufycard_scan_cache_stable_${ACCOUNT_CACHE_ID}`;
  const ARCHIVE_CACHE_STABLE_KEY = `mufycard_archive_cache_stable_${ACCOUNT_CACHE_ID}`;
  const SCAN_RESUME_STABLE_KEY = `mufycard_scan_resume_stable_${ACCOUNT_CACHE_ID}`;
  let scanCacheEpoch = 0;
  let scanCacheWriteQueue = Promise.resolve();
  const MASK_CACHE_KEY = `mufycard_masks_local_${CACHE_VERSION}`;
  // 稳定键不随预览版本变化，避免版本升级/刷新后读不到用户创建的面具。
  const MASK_STABLE_CACHE_KEY = `mufycard_masks_local_${ACCOUNT_CACHE_ID}`;
  const MASK_REMOTE_CACHE_KEY = `mufycard_masks_remote_${CACHE_VERSION}`;
  let remoteMasks = [];
  let localMasks = [];
  let expandedMaskId = '';
  let maskSearchQuery = '';
  let maskView = 'local';
  let scanMode = 'full';

  const SCAN_CACHE_KEY = `mufycard_scan_cache_${CACHE_VERSION}_${ACCOUNT_CACHE_ID}`;
  // 跨版本共享扫描快照：IndexedDB 属于同源页面，不受 userscript 名称/GM 命名空间隔离影响。
  // 4.1、4.1.1 各预览版都使用同一个数据库和账号键，保证切换版本后读取最新扫描结果。
  const SHARED_SCAN_DB_NAME = 'mufycard_shared_sync_v1';
  const SHARED_SCAN_DB_STORE = 'snapshots';
  const SHARED_SCAN_DB_KEY = `scan_${ACCOUNT_CACHE_ID}`;
  function openSharedScanDB() {
    return new Promise((resolve, reject) => {
      if (!W.indexedDB) { reject(new Error('IndexedDB 不可用')); return; }
      const req = W.indexedDB.open(SHARED_SCAN_DB_NAME, 1);
      req.onupgradeneeded = () => { if (!req.result.objectStoreNames.contains(SHARED_SCAN_DB_STORE)) req.result.createObjectStore(SHARED_SCAN_DB_STORE); };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error || new Error('共享扫描数据库打开失败'));
    });
  }
  async function readSharedScanSnapshot() {
    const db = await openSharedScanDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(SHARED_SCAN_DB_STORE, 'readonly');
      const req = tx.objectStore(SHARED_SCAN_DB_STORE).get(SHARED_SCAN_DB_KEY);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => reject(req.error || new Error('共享扫描快照读取失败'));
      tx.oncomplete = () => db.close();
      tx.onerror = () => { const err = tx.error; db.close(); reject(err || new Error('共享扫描快照读取事务失败')); };
    });
  }
  async function writeSharedScanSnapshot(raw, verify = true) {
    const db = await openSharedScanDB();
    await new Promise((resolve, reject) => {
      const tx = db.transaction(SHARED_SCAN_DB_STORE, 'readwrite');
      tx.objectStore(SHARED_SCAN_DB_STORE).put(raw, SHARED_SCAN_DB_KEY);
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error || new Error('共享扫描快照写入失败'));
      tx.onabort = () => reject(tx.error || new Error('共享扫描快照写入中断'));
    }).finally(() => db.close());
    if (!verify) return true;
    const verified = await readSharedScanSnapshot();
    if (verified !== raw) throw new Error('共享扫描快照回读校验不一致');
    return true;
  }
  async function writeSharedScanTombstone() {
    const raw = JSON.stringify({ schema: 1, cleared: true, clearedAt: Date.now() });
    return writeSharedScanSnapshot(raw);
  }
  const ARCHIVE_CACHE_KEY = `mufycard_archive_cache_${CACHE_VERSION}_${ACCOUNT_CACHE_ID}`;
  const SCAN_RESUME_KEY = `mufycard_scan_resume_${CACHE_VERSION}_${ACCOUNT_CACHE_ID}`;
  // 扫描数据优先保存到脚本管理器的 GM 存储，避免依赖网站页面的 localStorage/临时状态。
  // localStorage 仅作为兼容性备份；读取时先检查 GM，再检查页面存储。
  // 持久化存储兼容：不同脚本管理器的 GM API 可能返回 Promise，必须 await 后再解析。
  async function persistentReadAsync(key, fallback = null) {
    try {
      if (typeof GM !== 'undefined' && typeof GM.getValue === 'function') {
        const v = await GM.getValue(key, undefined);
        if (v !== undefined && v !== null && v !== '') return v;
      }
    } catch (e) { console.debug('[MufyCard] GM.getValue 读取失败', key, e); }
    try {
      if (typeof GM_getValue === 'function') {
        const v = await GM_getValue(key, undefined);
        if (v !== undefined && v !== null && v !== '') return v;
      }
    } catch (e) { console.debug('[MufyCard] GM_getValue 读取失败', key, e); }
    try { const v = W.localStorage.getItem(key); if (v !== null && v !== '') return v; } catch (_) {}
    try { const v = localStorage.getItem(key); if (v !== null && v !== '') return v; } catch (_) {}
    return fallback;
  }
  async function persistentWrite(key, value) {
    let successes = [];
    // 优先使用用户脚本管理器的独立持久化空间，避免扫描缓存挤占安卓网页 localStorage 配额。
    try {
      if (typeof GM !== 'undefined' && typeof GM.setValue === 'function') {
        await GM.setValue(key, value);
        if (typeof GM.getValue === 'function' && (await GM.getValue(key, null)) === value) successes.push('GM');
      }
    } catch (e) { console.error('[MufyCard] GM.setValue 写入失败', key, e); }
    try {
      if (typeof GM_setValue === 'function') {
        await GM_setValue(key, value);
        if (typeof GM_getValue === 'function' && (await GM_getValue(key, null)) === value) successes.push('GM_legacy');
      }
    } catch (e) { console.error('[MufyCard] GM_setValue 写入失败', key, e); }
    // 只有脚本管理器存储不可用时才退回页面存储，不再同时复制数 MB 的缓存。
    if (!successes.length) {
      for (const storage of [(() => { try { return W.localStorage; } catch (_) { return null; } })(), (() => { try { return localStorage; } catch (_) { return null; } })()]) {
        if (!storage) continue;
        try { storage.setItem(key, value); if (storage.getItem(key) === value) successes.push('localStorage'); } catch (e) { console.debug('[MufyCard] localStorage 写入失败', key, e); }
      }
    }
    if (!successes.length) console.error('[MufyCard] 持久化写入未能回读验证：', key);
    return successes.length > 0;
  }
  function persistentRemove(key) {
    const jobs = [];
    try { if (typeof GM !== 'undefined' && typeof GM.deleteValue === 'function') jobs.push(Promise.resolve(GM.deleteValue(key)).catch(() => {})); } catch (_) {}
    try { if (typeof GM_deleteValue === 'function') jobs.push(Promise.resolve(GM_deleteValue(key)).catch(() => {})); } catch (_) {}
    try { W.localStorage.removeItem(key); } catch (_) {}
    try { localStorage.removeItem(key); } catch (_) {}
    return Promise.all(jobs);
  }
  function mirrorToScriptStorage(key, value) {
    try { if (typeof GM !== 'undefined' && typeof GM.setValue === 'function') return Promise.resolve(GM.setValue(key, value)).catch(e => console.warn('[MufyCard] 独立存储写入失败', key, e)); } catch (e) { console.warn('[MufyCard] 独立存储写入失败', key, e); }
    try { if (typeof GM_setValue === 'function') return Promise.resolve(GM_setValue(key, value)).catch(e => console.warn('[MufyCard] 独立存储写入失败', key, e)); } catch (e) { console.warn('[MufyCard] 独立存储写入失败', key, e); }
    return Promise.resolve(false);
  }
  async function restorePageKeyFromScriptStorage(key) {
    try { const current=W.localStorage.getItem(key); if(current!==null&&current!=='') return; } catch (_) {}
    try {
      let value=null;
      if(typeof GM!=='undefined'&&typeof GM.getValue==='function') value=await GM.getValue(key,null);
      if((value===null||value===undefined)&&typeof GM_getValue==='function') value=await GM_getValue(key,null);
      if(value!==null&&value!==undefined&&value!=='') { const serialized=typeof value==='string'?value:JSON.stringify(value); try{W.localStorage.setItem(key,serialized);}catch(_){} }
    } catch(e) { console.debug('[MufyCard] 本地数据恢复失败',key,e); }
  }
  async function migratePageKeyToScriptStorage(key) {
    try { const raw=W.localStorage.getItem(key); if(raw===null||raw==='') return; let existing=null; if(typeof GM!=='undefined'&&typeof GM.getValue==='function') existing=await GM.getValue(key,null); if((existing===null||existing===undefined)&&typeof GM_getValue==='function') existing=await GM_getValue(key,null); if(existing===null||existing===undefined||existing==='') await mirrorToScriptStorage(key,raw); } catch(e) { console.debug('[MufyCard] 本地数据迁移到独立存储失败',key,e); }
  }
  // 4.2.6：断点只记录阶段（角色与完成标记已在扫描缓存里），并且所有断点读写排队执行，
  // 避免「扫描已完成并清除断点」之后，之前还没写完的旧断点又被写回来。
  let resumeWriteQueue = Promise.resolve();
  let resumeEpoch = 0;
  function saveResumeState(state) {
    const epoch = resumeEpoch;
    let raw = '';
    try { raw = JSON.stringify({ phase: state?.phase, total: state?.total, updatedAt: Date.now() }); } catch (e) { console.error('[MufyCard] 保存扫描恢复进度失败', e); return resumeWriteQueue; }
    resumeWriteQueue = resumeWriteQueue.catch(() => {}).then(async () => {
      if (epoch !== resumeEpoch) return;
      await persistentWrite(SCAN_RESUME_KEY, raw);
      await persistentWrite(SCAN_RESUME_STABLE_KEY, raw);
    });
    return resumeWriteQueue;
  }
  async function loadResumeState() {
    for (const key of [SCAN_RESUME_KEY, SCAN_RESUME_STABLE_KEY]) { try { const state = JSON.parse(await persistentReadAsync(key, 'null') || 'null'); if (state && ['list', 'details'].includes(state.phase)) return state; } catch (_) {} }
    return null;
  }
  function clearResumeState() {
    resumeEpoch += 1;
    resumeWriteQueue = resumeWriteQueue.catch(() => {}).then(() => Promise.all([persistentRemove(SCAN_RESUME_KEY), persistentRemove(SCAN_RESUME_STABLE_KEY)]));
    return resumeWriteQueue;
  }
  // 4.2.6：扫描过程中的快速保存——只写一份脚本存储 + 共享 IndexedDB，不做整份回读校验。
  async function quickScriptWrite(key, value) {
    try { if (typeof GM !== 'undefined' && typeof GM.setValue === 'function') { await GM.setValue(key, value); return true; } } catch (e) { console.debug('[MufyCard] GM.setValue 快速写入失败', key, e); }
    try { if (typeof GM_setValue === 'function') { await GM_setValue(key, value); return true; } } catch (e) { console.debug('[MufyCard] GM_setValue 快速写入失败', key, e); }
    try { W.localStorage.setItem(key, value); return true; } catch (_) { return false; }
  }
  let scanSaveTimer = 0, scanSaveDirty = false, lastScanSaveAt = 0;
  // 扫描中最多每 4 秒落盘一次；切到后台/离开页面时立即落盘，安卓被系统回收也不会丢掉大段进度。
  function saveScanCacheSoon() {
    scanSaveDirty = true;
    if (scanSaveTimer) return;
    const wait = Math.max(0, 4000 - (Date.now() - lastScanSaveAt));
    scanSaveTimer = setTimeout(() => { scanSaveTimer = 0; if (scanSaveDirty) void saveScanCache({ fast: true }); }, wait);
  }
  function flushScanCacheNow() {
    if (!scanSaveDirty) return;
    clearTimeout(scanSaveTimer); scanSaveTimer = 0;
    void saveScanCache({ fast: true });
  }
  try {
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') flushScanCacheNow(); });
    W.addEventListener('pagehide', flushScanCacheNow);
  } catch (_) {}
  async function saveScanCache(options = {}) {
    const fast = Boolean(options && options.fast);
    const epoch = scanCacheEpoch;
    clearTimeout(scanSaveTimer); scanSaveTimer = 0; scanSaveDirty = false; lastScanSaveAt = Date.now();
    let payload;
    try { payload = JSON.stringify({ schema: 2, savedAt: Date.now(), roles: scannedRoles }); }
    catch (e) { console.error('[MufyCard] 序列化扫描缓存失败', e); return; }
    if (fast) {
      scanCacheWriteQueue = scanCacheWriteQueue.catch(() => {}).then(async () => {
        if (epoch !== scanCacheEpoch) return;
        const [scriptSaved, sharedSaved] = await Promise.all([
          quickScriptWrite(SCAN_CACHE_STABLE_KEY, payload),
          writeSharedScanSnapshot(payload, false).catch(e => { console.debug('[MufyCard] 共享扫描快照快速写入失败', e); return false; })
        ]);
        if (!scriptSaved && !sharedSaved) console.error('[MufyCard] 扫描进度没有任何可用的存储通道');
      });
      return scanCacheWriteQueue;
    }
    // 统一进入持久化队列：优先 GM 独立空间，安卓端不再向 localStorage 重复写入大体积扫描快照。
    scanCacheWriteQueue = scanCacheWriteQueue.catch(() => {}).then(async () => {
      // 若用户在等待期间点了清空，丢弃旧快照，防止清空后旧数据又写回来。
      if (epoch !== scanCacheEpoch) return;
      const results = await Promise.all([persistentWrite(SCAN_CACHE_KEY, payload), persistentWrite(SCAN_CACHE_STABLE_KEY, payload)]);
      let sharedSaved = false;
      try { sharedSaved = await writeSharedScanSnapshot(payload); } catch (e) { console.error('[MufyCard] 跨版本共享扫描快照写入/校验失败', e); }
      if (!results.some(Boolean) && !sharedSaved) console.error('[MufyCard] 扫描缓存没有任何可用的存储通道');
    });
    await scanCacheWriteQueue;
  }
  // 预览六：跨预览版扫描数据恢复。
  // 不仅检查当前版本键，还会枚举脚本管理器 GM 存储和页面 localStorage 中的旧扫描键。
  // 若当前账号键不存在，只有在旧缓存明确不歧义（仅发现一个账号缓存组）时才回退，避免串号。
  async function loadScanCache() {
    const prefixes = ['mufycard_scan_cache_', 'mufycard_scan_cache_stable_'];
    const allKeys = new Set([SCAN_CACHE_KEY, SCAN_CACHE_STABLE_KEY]);
    try {
      if (typeof GM_listValues === 'function') {
        const names = await GM_listValues();
        for (const key of (Array.isArray(names) ? names : [])) {
          const name = String(key);
          if (prefixes.some(prefix => name.startsWith(prefix))) allKeys.add(name);
        }
      }
    } catch (e) { console.debug('[MufyCard] GM_listValues 枚举扫描缓存失败', e); }
    try {
      if (typeof GM !== 'undefined' && typeof GM.listValues === 'function') {
        const names = await GM.listValues();
        for (const key of (Array.isArray(names) ? names : [])) {
          const name = String(key);
          if (prefixes.some(prefix => name.startsWith(prefix))) allKeys.add(name);
        }
      }
    } catch (e) { console.debug('[MufyCard] GM.listValues 枚举扫描缓存失败', e); }
    try {
      for (let i = 0; i < W.localStorage.length; i++) {
        const key = W.localStorage.key(i);
        if (key && prefixes.some(prefix => key.startsWith(prefix))) allKeys.add(String(key));
      }
    } catch (_) {}

    const readCandidates = async keys => {
      const found = [];
      for (const key of keys) {
        try {
          const raw = await persistentReadAsync(key, null);
          const saved = typeof raw === 'string' ? JSON.parse(raw || 'null') : raw;
          if (saved && Array.isArray(saved.roles) && saved.roles.length >= 0) {
            found.push({ key, saved, raw });
          }
        } catch (e) { console.debug('[MufyCard] 扫描缓存读取失败', key, e); }
      }
      return found;
    };

    const allNames = [...allKeys];
    const exactKeys = allNames.filter(key => key.endsWith(`_${ACCOUNT_CACHE_ID}`));
    let candidates = await readCandidates(exactKeys);
    // IndexedDB 是所有版本共享的权威快照；与 GM/旧缓存一起按 savedAt 选最新版本。
    let sharedTombstoneAt = 0;
    try {
      const sharedRaw = await readSharedScanSnapshot();
      const sharedSaved = typeof sharedRaw === 'string' ? JSON.parse(sharedRaw || 'null') : sharedRaw;
      if (sharedSaved?.cleared) sharedTombstoneAt = Number(sharedSaved.clearedAt) || Date.now();
      else if (sharedSaved && Array.isArray(sharedSaved.roles)) candidates.push({ key: SHARED_SCAN_DB_KEY, saved: sharedSaved, raw: sharedRaw });
    } catch (e) { console.debug('[MufyCard] 跨版本共享扫描快照读取失败', e); }
    if (sharedTombstoneAt) candidates = candidates.filter(item => (Number(item.saved.savedAt) || 0) > sharedTombstoneAt);

    // 兼容脚本启动瞬间拿到 anonymous、JWT token 轮换导致 token-hash 变化等情况。
    // 只有没有当前账号精确匹配时才尝试唯一旧缓存组；若发现多个账号则拒绝猜测。
    if (!candidates.length && !sharedTombstoneAt) {
      const accountGroups = new Set();
      for (const key of allNames) {
        let match = key.match(/^mufycard_scan_cache_stable_(.+)$/);
        if (!match) match = key.match(/^mufycard_scan_cache_.+_((?:u|t)[A-Za-z0-9_-]+|anonymous)$/);
        if (match && match[1]) accountGroups.add(match[1]);
      }
      if (ACCOUNT_CACHE_ID === 'anonymous' || accountGroups.size === 1) {
        const fallbackKeys = allNames.filter(key => {
          if (ACCOUNT_CACHE_ID === 'anonymous') return true;
          const group = key.match(/^mufycard_scan_cache_stable_(.+)$/)?.[1]
            || key.match(/^mufycard_scan_cache_.+_((?:u|t)[A-Za-z0-9_-]+|anonymous)$/)?.[1];
          return group && accountGroups.has(group);
        });
        candidates = await readCandidates(fallbackKeys);
      } else if (accountGroups.size > 1) {
        console.warn('[MufyCard] 检测到多个账号的旧扫描缓存，暂不自动混用；请确认 ChatMufy 登录账号。', [...accountGroups]);
      }
    }

    if (!candidates.length) {
      console.warn('[MufyCard] 没有找到可恢复的扫描缓存');
      return false;
    }
    candidates.sort((a, b) => (Number(b.saved.savedAt) || 0) - (Number(a.saved.savedAt) || 0));
    const chosen = candidates[0];
    scannedRoles = chosen.saved.roles;
    // 4.2.6：已经是当前稳定键/共享快照时不再每次开页都整份重写（几 MB 的写入会拖慢安卓开页）。
    if (chosen.key === SCAN_CACHE_STABLE_KEY || chosen.key === SHARED_SCAN_DB_KEY) {
      console.info(`[MufyCard] 已恢复 ${scannedRoles.length} 个角色（来源：${chosen.key}）`);
      return true;
    }

    // 将旧版选中的完整快照先写入当前预览六稳定键，并回读验证后才算迁移成功。
    const raw = JSON.stringify({
      schema: 2,
      savedAt: Number(chosen.saved.savedAt) || Date.now(),
      roles: scannedRoles
    });
    const writeResults = await Promise.all([
      persistentWrite(SCAN_CACHE_KEY, raw),
      persistentWrite(SCAN_CACHE_STABLE_KEY, raw)
    ]);
    let sharedVerified = false;
    try { sharedVerified = await writeSharedScanSnapshot(raw); } catch (e) { console.error('[MufyCard] 跨版本扫描数据迁移失败；旧缓存保留', e); }
    const verifiedRaw = await persistentReadAsync(SCAN_CACHE_STABLE_KEY, null);
    let verified = null;
    try { verified = typeof verifiedRaw === 'string' ? JSON.parse(verifiedRaw) : verifiedRaw; } catch (_) {}
    if (!verified || !Array.isArray(verified.roles) || verified.roles.length !== scannedRoles.length) {
      console.error('[MufyCard] 旧扫描数据已读入本次页面，但稳定缓存回读验证未通过；不会清理任何旧缓存。');
    } else {
      console.info(`[MufyCard] 已将 ${scannedRoles.length} 个角色迁移到当前稳定缓存；跨版本共享快照：${sharedVerified ? '已校验' : '未校验'}。`);
    }
    // 每次成功恢复都刷新跨版本 IndexedDB 共享快照，确保旧缓存也完成迁移。
    if (chosen.key !== SCAN_CACHE_KEY || !chosen.saved.schema || !writeResults.some(Boolean)) {
      console.info(`[MufyCard] 扫描数据来源：${chosen.key}`);
    }
    return true;
  }
  async function loadMaskCaches() {
    const storageCandidates = [];
    try { if (typeof localStorage !== 'undefined') storageCandidates.push(localStorage); } catch (_) {}
    try { if (W.localStorage && !storageCandidates.includes(W.localStorage)) storageCandidates.push(W.localStorage); } catch (_) {}
    let raw = '';
    // 支持 Tampermonkey/兼容管理器的新旧两套 API；本地面具不依赖扫描是否已开始。
    try { if (typeof GM_getValue === 'function') raw = GM_getValue(MASK_STABLE_CACHE_KEY, '') || GM_getValue(MASK_CACHE_KEY, '') || ''; } catch (e) { console.debug('[MufyCard] legacy GM 读取失败', e); }
    try { if (!raw && typeof GM !== 'undefined' && typeof GM.getValue === 'function') raw = (await GM.getValue(MASK_STABLE_CACHE_KEY, '')) || (await GM.getValue(MASK_CACHE_KEY, '')) || ''; } catch (e) { console.debug('[MufyCard] modern GM 读取失败', e); }
    for (const storage of storageCandidates) {
      try { raw = raw || storage.getItem(MASK_STABLE_CACHE_KEY) || storage.getItem(MASK_CACHE_KEY) || ''; } catch (_) {}
      if (raw) break;
    }
    if (!raw) {
      for (const legacyKey of ['mufycard_masks_local_v3_3_7_preview6','mufycard_masks_local_v3_3_7_preview5','mufycard_masks_local_v3_3_7_preview4','mufycard_masks_local_v3_3_7_preview3','mufycard_masks_local_v3_3_7_preview2']) {
        for (const storage of storageCandidates) { try { raw = storage.getItem(legacyKey) || ''; } catch (_) {} if (raw) break; }
        if (raw) break;
      }
    }
    try {
      const parsed = JSON.parse(raw || '[]');
      if (Array.isArray(parsed)) {
        localMasks = parsed.filter(item => item && typeof item === 'object').map((item, i) => ({ ...item, localId: item.localId || `local-migrated-${item.createdAt || 'old'}-${i}`, source: 'local' }));
        const normalized = JSON.stringify(localMasks);
        try { if (typeof GM_setValue === 'function') { GM_setValue(MASK_STABLE_CACHE_KEY, normalized); GM_setValue(MASK_CACHE_KEY, normalized); } } catch (_) {}
        try { if (typeof GM !== 'undefined' && typeof GM.setValue === 'function') { await GM.setValue(MASK_STABLE_CACHE_KEY, normalized); await GM.setValue(MASK_CACHE_KEY, normalized); } } catch (_) {}
        for (const storage of storageCandidates) { try { storage.setItem(MASK_STABLE_CACHE_KEY, normalized); storage.setItem(MASK_CACHE_KEY, normalized); } catch (_) {} }
      }
    } catch (e) { console.warn('[MufyCard] 本地面具缓存 JSON 损坏，暂不覆盖原始缓存', e); }
    try {
      let remoteRaw = '';
      for (const storage of storageCandidates) { try { remoteRaw = remoteRaw || storage.getItem(MASK_REMOTE_CACHE_KEY) || storage.getItem('mufycard_masks_remote_v3_3_7_preview6') || storage.getItem('mufycard_masks_remote_v3_3_7_preview5') || storage.getItem('mufycard_masks_remote_v3_3_7_preview4') || ''; } catch (_) {} }
      const parsed = JSON.parse(remoteRaw || '[]'); if (Array.isArray(parsed)) remoteMasks = parsed;
    } catch (e) { console.warn('[MufyCard] 读取已缓存面具失败', e); }
  }
  async function saveLocalMasks() {
    const serialized = JSON.stringify(localMasks);
    const successes = [];
    try { if (typeof GM_setValue === 'function' && typeof GM_getValue === 'function') { GM_setValue(MASK_STABLE_CACHE_KEY, serialized); GM_setValue(MASK_CACHE_KEY, serialized); if (GM_getValue(MASK_STABLE_CACHE_KEY, '') === serialized) successes.push('GM'); } } catch (e) { console.debug('[MufyCard] legacy GM 保存失败', e); }
    try { if (typeof GM !== 'undefined' && typeof GM.setValue === 'function' && typeof GM.getValue === 'function') { await GM.setValue(MASK_STABLE_CACHE_KEY, serialized); await GM.setValue(MASK_CACHE_KEY, serialized); if ((await GM.getValue(MASK_STABLE_CACHE_KEY, '')) === serialized) successes.push('GM4'); } } catch (e) { console.debug('[MufyCard] modern GM 保存失败', e); }
    try { if (typeof localStorage !== 'undefined') { localStorage.setItem(MASK_STABLE_CACHE_KEY, serialized); localStorage.setItem(MASK_CACHE_KEY, serialized); if (localStorage.getItem(MASK_STABLE_CACHE_KEY) === serialized) successes.push('sandbox-localStorage'); } } catch (e) { console.debug('[MufyCard] 沙盒 localStorage 保存失败', e); }
    try { W.localStorage.setItem(MASK_STABLE_CACHE_KEY, serialized); W.localStorage.setItem(MASK_CACHE_KEY, serialized); if (W.localStorage.getItem(MASK_STABLE_CACHE_KEY) === serialized) successes.push('page-localStorage'); } catch (e) { console.debug('[MufyCard] 页面 localStorage 保存失败', e); }
    if (!successes.length) {
      console.error('[MufyCard] 本地面具所有存储通道均失败。请检查脚本管理器权限与控制台详细错误。');
      showToast('本地面具保存失败：脚本管理器存储与网页存储都不可用。请确认脚本管理器允许该脚本使用存储。', 'err');
      return false;
    }
    console.info('[MufyCard] 本地面具保存成功：', successes.join(', '));
    return true;
  }
    function saveRemoteMasks() { try { W.localStorage.setItem(MASK_REMOTE_CACHE_KEY, JSON.stringify(remoteMasks)); } catch (_) {} }
  function saveArchiveCache() {
    try { const raw = JSON.stringify([...archiveCache.entries()]); for (const key of [ARCHIVE_CACHE_KEY, ARCHIVE_CACHE_STABLE_KEY]) { try { W.localStorage.setItem(key, raw); } catch (_) {} try { localStorage.setItem(key, raw); } catch (_) {} } void persistentWrite(ARCHIVE_CACHE_KEY, raw); void persistentWrite(ARCHIVE_CACHE_STABLE_KEY, raw); } catch (e) { console.debug('[MufyCard] 存档缓存保存失败', e); }
  }
  async function loadArchiveCache() {
    try {
      let raw = await persistentReadAsync(ARCHIVE_CACHE_KEY, null);
      if (!raw) raw = await persistentReadAsync(ARCHIVE_CACHE_STABLE_KEY, '[]');
      const saved = JSON.parse(raw || '[]');
      if (Array.isArray(saved)) saved.forEach(pair => { if (Array.isArray(pair) && pair.length === 2) archiveCache.set(String(pair[0]), pair[1]); });
    } catch (e) { console.debug('[MufyCard] 存档缓存读取失败', e); }
  }
  const archiveCache = new Map();
  const archiveLoadingIds = new Set();
  const expandedArchiveIds = new Set();
  let toastTimer = null;
  const authorProfileCache = new Map();
  let scanRunning = false;
  let scanPaused = false;
  let scanCancelRequested = false;
  let pauseWaiters = [];

  async function waitIfPaused() {
    while (scanPaused) await new Promise(resolve => pauseWaiters.push(resolve));
  }
  function setScanPaused(paused) {
    scanPaused = paused;
    const main = panel?.querySelector('#btn-scan');
    const pause = panel?.querySelector('#btn-pause');
    const controls = panel?.querySelector('#scan-controls');
    if (controls) controls.classList.toggle('running', !!scanRunning);
    if (controls) controls.classList.toggle('single', !scanRunning);
    if (main) { main.textContent = paused ? '继续扫描' : (scanRunning ? '正在扫描…' : '开始扫描'); main.disabled = scanRunning && !paused; }
    if (pause) { pause.textContent = '暂停扫描'; pause.disabled = !scanRunning || paused; }
    if (paused) updateStatus('⏸ 扫描已暂停；点击「继续扫描」恢复');
    else if (scanRunning) { updateStatus('▶ 正在继续扫描…'); const waiters = pauseWaiters.splice(0); waiters.forEach(resolve => resolve()); }
  }

  // ================= 4.2.7：聊天页工具条（回顶 / 回底 / 每张卡的聊天背景） =================
  const CHAT_BG_KEY = 'mufycard_chat_backgrounds_v1';
  let chatBackgrounds = {}, chatToolsBar = null, chatBgStyleEl = null, chatScroller = null, chatBgAppliedTo = null, chatBgAppliedRole = '', chatBgAppliedValue = '';
  function currentChatRoleId() {
    if (!/^\/chat(?:\/|$)/.test(location.pathname)) return '';
    try { return new URL(location.href).searchParams.get('roleId') || ''; } catch (_) { return ''; }
  }
  // 自动找出聊天消息所在的滚动区域：页面上「足够高、能纵向滚动」的元素里面积最大的那个。
  function findChatScroller() {
    if (chatScroller && chatScroller.isConnected && chatScroller.scrollHeight > chatScroller.clientHeight + 10) return chatScroller;
    let best = null, bestArea = 0;
    const minH = (W.innerHeight || 600) * 0.3;
    for (const el of document.body ? document.body.querySelectorAll('*') : []) {
      if (el === host || el.contains(host)) continue;
      const h = el.clientHeight; if (h < minH || el.scrollHeight <= h + 10) continue;
      const oy = getComputedStyle(el).overflowY; if (!/(auto|scroll|overlay)/.test(oy)) continue;
      const area = h * el.clientWidth; if (area > bestArea) { best = el; bestArea = area; }
    }
    if (!best) { const se = document.scrollingElement || document.documentElement; if (se.scrollHeight > se.clientHeight + 10) best = se; }
    chatScroller = best; return best;
  }
  // 背景用：找「设成可滚动」的最大区域，不要求已经滚得动（新开的聊天或消息少时也要能贴上背景）。
  let chatArea = null;
  function findChatArea() {
    const live = findChatScroller();
    if (live && live !== document.scrollingElement && live !== document.documentElement) return live;
    if (chatArea && chatArea.isConnected) return chatArea;
    let best = null, bestArea = 0;
    const minH = (W.innerHeight || 600) * 0.3;
    for (const el of document.body ? document.body.querySelectorAll('*') : []) {
      if (el === host || el.contains(host)) continue;
      const h = el.clientHeight; if (h < minH) continue;
      if (!/(auto|scroll|overlay)/.test(getComputedStyle(el).overflowY)) continue;
      const area = h * el.clientWidth; if (area > bestArea) { best = el; bestArea = area; }
    }
    chatArea = best || document.body; return chatArea;
  }
  function scrollChatTo(where) {
    const el = findChatScroller();
    if (!el) { showToast('没找到可以滚动的聊天区域。', 'err'); return; }
    const top = where === 'top' ? 0 : el.scrollHeight;
    try { el.scrollTo({ top, behavior: 'smooth' }); } catch (_) { el.scrollTop = top; }
    // 部分浏览器（旧 iOS）不支持平滑滚动参数：稍后补一次直接定位。
    setTimeout(() => { if (where === 'top' ? el.scrollTop > 5 : el.scrollTop + el.clientHeight < el.scrollHeight - 5) el.scrollTop = where === 'top' ? 0 : el.scrollHeight; }, 700);
    if (where === 'top') showToast('已到顶部；网站会继续加载更早的消息，再点一次可以接着往上。');
  }
  async function loadChatBackgrounds() {
    try { const rec = await readListRecord(CHAT_BG_KEY); if (rec && rec.items && typeof rec.items === 'object' && !Array.isArray(rec.items)) chatBackgrounds = rec.items; }
    catch (e) { console.warn('[MufyCard] 聊天背景读取失败', e); }
  }
  async function saveChatBackgrounds() {
    try { await writeListRecord(CHAT_BG_KEY, chatBackgrounds); return true; }
    catch (e) { console.error('[MufyCard] 聊天背景保存失败', e); showToast('背景保存失败：' + (e?.message || e), 'err'); return false; }
  }
  function cssUrl(value) { return 'url(' + JSON.stringify(String(value)) + ')'; }
  function applyChatBackground(force = false) {
    const roleId = currentChatRoleId();
    const bg = roleId ? chatBackgrounds[roleId] : null;
    const value = bg?.value || '';
    // 没设背景时不去扫描页面元素，避免在手机上每秒做无用功。
    const el = roleId && value ? findChatArea() : null;
    if (!force && el === chatBgAppliedTo && roleId === chatBgAppliedRole && value === chatBgAppliedValue && (!el || el.classList.contains('mufycard-chat-bg') === Boolean(value))) return;
    if (chatBgAppliedTo && chatBgAppliedTo !== el) chatBgAppliedTo.classList.remove('mufycard-chat-bg');
    chatBgAppliedTo = el; chatBgAppliedRole = roleId; chatBgAppliedValue = value;
    if (!el || !value) { if (el) el.classList.remove('mufycard-chat-bg'); if (chatBgStyleEl) chatBgStyleEl.textContent = ''; return; }
    if (!chatBgStyleEl) { chatBgStyleEl = document.createElement('style'); chatBgStyleEl.id = 'mufycard-chat-bg-style'; (document.head || document.documentElement).appendChild(chatBgStyleEl); }
    // 背景挂在消息滚动区上，默认随区域固定、不随消息滚动（iOS 不支持 background-attachment:fixed，这种写法各浏览器一致）。
    chatBgStyleEl.textContent = `.mufycard-chat-bg{background-image:${cssUrl(value)}!important;background-size:cover!important;background-position:center center!important;background-repeat:no-repeat!important;}`;
    el.classList.add('mufycard-chat-bg');
  }

  // ================= 4.3.8：聊天字体（字体样式、导入字体、字号、行距、字色） =================
  // 只作用在聊天消息区域（不改输入框和按钮）。导入的字体用 FontFace 直接从文件数据加载，不受网站字体链接限制。
  const CHAT_FONT_KEY = 'mufycard_chat_font_v1', CHAT_FONT_FILE_KEY = 'mufycard_chat_font_file_v1', CHAT_FONT_FAMILY = 'MufyCardChatFont';
  const CHAT_FONT_PRESETS = [
    ['', '默认（网站原字体）'],
    ['sans', '黑体 / 无衬线'],
    ['serif', '宋体 / 衬线'],
    ['kai', '楷体'],
    ['round', '圆体'],
    ['fangsong', '仿宋'],
    ['mono', '等宽'],
    ['custom', '导入的字体'],
  ];
  const CHAT_FONT_STACKS = {
    sans: '"PingFang SC","Noto Sans CJK SC","Source Han Sans SC","Microsoft YaHei","Heiti SC",sans-serif',
    serif: '"Songti SC","Noto Serif CJK SC","Source Han Serif SC","SimSun","STSong",serif',
    kai: '"Kaiti SC","STKaiti","KaiTi","楷体","BiauKai",serif',
    round: '"Yuanti SC","PingFang SC Rounded","Varela Round","HYQiHei","Noto Sans CJK SC",sans-serif',
    fangsong: '"STFangsong","FangSong","仿宋",serif',
    mono: '"SF Mono","Menlo","Roboto Mono","Noto Sans Mono CJK SC",monospace',
  };
  let chatFont = { preset: '', size: 0, lineHeight: 0, color: '', fileName: '', fontId: '' };
  // 4.3.9：字体预设——把当前整套设置（字体、字号、行距、字色）起个名字存起来，点一下就切换。
  const CHAT_FONT_PRESETS_KEY = 'mufycard_chat_font_presets_v1';
  let chatFontPresets = [];
  try { chatFontPresets = JSON.parse(W.localStorage.getItem(CHAT_FONT_PRESETS_KEY) || '[]') || []; } catch (_) { chatFontPresets = []; }
  function saveChatFontPresets() { const raw = JSON.stringify(chatFontPresets); try { W.localStorage.setItem(CHAT_FONT_PRESETS_KEY, raw); } catch (_) {} void persistentWrite(CHAT_FONT_PRESETS_KEY, raw); }
  const fontFileKey = id => id ? `${CHAT_FONT_FILE_KEY}:${id}` : CHAT_FONT_FILE_KEY;
  try { const raw = W.localStorage.getItem(CHAT_FONT_KEY); if (raw) chatFont = { ...chatFont, ...JSON.parse(raw) }; } catch (_) {}
  let chatFontFace = null, chatFontStyleEl = null, chatFontAppliedTo = null, chatFontSig = '';
  async function loadChatFontSetting() { try { const raw = await persistentReadAsync(CHAT_FONT_KEY, null); if (raw) chatFont = { ...chatFont, ...JSON.parse(raw) }; } catch (_) {} try { const rawP = await persistentReadAsync(CHAT_FONT_PRESETS_KEY, null); if (rawP) chatFontPresets = JSON.parse(rawP) || []; } catch (_) {} if (chatFont.preset === 'custom') await loadCustomChatFont(); }
  function saveChatFontSetting() { const raw = JSON.stringify(chatFont); try { W.localStorage.setItem(CHAT_FONT_KEY, raw); } catch (_) {} void persistentWrite(CHAT_FONT_KEY, raw); chatFontSig = ''; applyChatFont(); }
  async function loadCustomChatFont() {
    try {
      let rec = await readListRecord(fontFileKey(chatFont.fontId)); if (!rec?.items?.data && chatFont.fontId) rec = await readListRecord(CHAT_FONT_FILE_KEY); const it = rec?.items; if (!it?.data) return false;
      const buf = it.data instanceof ArrayBuffer ? it.data : (it.data.buffer || null); if (!buf) return false;
      if (chatFontFace) { try { document.fonts.delete(chatFontFace); } catch (_) {} }
      const face = new FontFace(CHAT_FONT_FAMILY, buf); await face.load(); document.fonts.add(face); chatFontFace = face; chatFontSig = ''; return true;
    } catch (e) { console.warn('[MufyCard] 字体加载失败', e); showToast('导入的字体加载失败，可能不是有效的字体文件。', 'err'); return false; }
  }
  async function storeCustomChatFont(name, buf) {
    if (!(buf && buf.byteLength > 1000)) throw new Error('文件太小，不像字体');
    const face = new FontFace(CHAT_FONT_FAMILY, buf); await face.load(); // 先确认能用再保存
    const fontId = 'f' + Date.now().toString(36);
    await writeBinaryRecord(fontFileKey(fontId), { name, data: buf, size: buf.byteLength, savedAt: Date.now() });
    if (chatFontFace) { try { document.fonts.delete(chatFontFace); } catch (_) {} }
    document.fonts.add(face); chatFontFace = face;
    chatFont.preset = 'custom'; chatFont.fileName = name; chatFont.fontId = fontId; saveChatFontSetting();
  }
  function downloadFontByUrl(url) {
    return new Promise((resolve, reject) => {
      const request = typeof GM_xmlhttpRequest === 'function' ? GM_xmlhttpRequest : (typeof GM !== 'undefined' && typeof GM.xmlHttpRequest === 'function' ? GM.xmlHttpRequest : null);
      if (!request) { fetch(url).then(r => r.ok ? r.arrayBuffer() : Promise.reject(new Error('HTTP ' + r.status))).then(resolve, reject); return; }
      try { request({ method: 'GET', url, responseType: 'arraybuffer', timeout: 120000, onload: res => { const code = Number(res.status) || 0; if (code >= 200 && code < 300 && res.response) resolve(res.response); else reject(new Error('HTTP ' + (code || '异常'))); }, onerror: () => reject(new Error('网络错误')), ontimeout: () => reject(new Error('超时')) }); } catch (e) { reject(e); }
    });
  }
  function chatFontCss() {
    const fam = chatFont.preset === 'custom' ? (chatFontFace ? `"${CHAT_FONT_FAMILY}",sans-serif` : '') : (CHAT_FONT_STACKS[chatFont.preset] || '');
    const decl = [];
    if (fam) decl.push(`font-family:${fam}!important`);
    if (chatFont.size >= 10 && chatFont.size <= 40) decl.push(`font-size:${chatFont.size}px!important`);
    if (chatFont.lineHeight >= 1 && chatFont.lineHeight <= 3) decl.push(`line-height:${chatFont.lineHeight}!important`);
    if (/^#[0-9a-f]{6}$/i.test(chatFont.color || '')) decl.push(`color:${chatFont.color}!important`);
    if (!decl.length) return '';
    // 不用 :has()/:is()，旧版安卓内核也认；跳过输入框、按钮、图标（图标字体被换掉会变方块）。
    const sel = '.mufycard-chat-font, .mufycard-chat-font *:not(input):not(textarea):not(select):not(button):not(svg):not(path):not(img):not([class*="icon"]):not([class*="Icon"])';
    return `${sel}{${decl.join(';')}}`;
  }
  function applyChatFont() {
    const css = currentChatRoleId() ? chatFontCss() : '';
    const el = css ? findChatArea() : null;
    const sig = css + '|' + (el ? '1' : '0');
    if (sig === chatFontSig && el === chatFontAppliedTo) return;
    chatFontSig = sig;
    if (chatFontAppliedTo && chatFontAppliedTo !== el) chatFontAppliedTo.classList.remove('mufycard-chat-font');
    chatFontAppliedTo = el;
    if (!chatFontStyleEl) { chatFontStyleEl = document.createElement('style'); chatFontStyleEl.id = 'mufycard-chat-font-style'; (document.head || document.documentElement).appendChild(chatFontStyleEl); }
    chatFontStyleEl.textContent = css;
    if (el && css) el.classList.add('mufycard-chat-font');
  }

  // ================= 4.4.0：🎨 聊天皮肤（玩家自己用，套在所有聊天上） =================
  // 用 Mufy 官方文档公布的固定类名/ID（docs.mufy.ai 全局美化），网站更新时最不容易失效。
  // 默认覆盖卡自带的美化；某张卡想保留作者美化，可以在这张卡上单独关掉皮肤。
  const SKIN_KEY = 'mufycard_chat_skin_v1';
  const SKIN_FIELDS = [
    ['页面', [['overlay', '背景遮罩颜色', 'color'], ['overlayA', '背景遮罩浓度', 'alpha'], ['hideStar', '隐藏气泡左上角的星星', 'bool']]],
    ['顶栏', [['headerBg', '顶栏底色', 'color'], ['headerA', '顶栏不透明度', 'alpha'], ['headerText', '顶栏文字/图标', 'color']]],
    ['角色气泡', [['aiBg', '底色', 'color'], ['aiA', '不透明度', 'alpha'], ['aiText', '文字', 'color'], ['aiBorder', '描边', 'color']]],
    ['我的气泡', [['userBg', '底色', 'color'], ['userA', '不透明度', 'alpha'], ['userText', '文字', 'color'], ['userBorder', '描边', 'color']]],
    ['气泡样式', [['radius', '圆角', 'radius'], ['blur', '毛玻璃效果', 'bool'], ['shadow', '阴影', 'bool']]],
    ['文字', [['narration', '心理叙述（斜体那段）', 'color'], ['emphasis', '加重句', 'color'], ['systemBg', '系统设定框底色', 'color'], ['systemText', '系统设定框文字', 'color']]],
    ['状态栏 / 输入框', [['statusBg', '状态栏标题底色', 'color'], ['statusText', '状态栏文字', 'color'], ['inputBg', '输入框底色', 'color'], ['inputA', '输入框不透明度', 'alpha'], ['inputText', '输入框文字', 'color']]],
  ];
  const SKIN_PRESETS = {
    dream: { name: '梦幻紫', overlay: '#140f2b', overlayA: 0.35, hideStar: true, headerBg: '#2a2150', headerA: 0.85, headerText: '#f1ecff', aiBg: '#2a2150', aiA: 0.82, aiText: '#f1ecff', aiBorder: '#a99cf5', userBg: '#8b7cf6', userA: 0.9, userText: '#ffffff', userBorder: '', radius: 18, blur: true, shadow: true, narration: '#c9bdf5', emphasis: '#ffd36e', systemBg: '#1d1838', systemText: '#d9cfff', statusBg: '#3b2f6e', statusText: '#f1ecff', inputBg: '#1d1838', inputA: 0.9, inputText: '#ffffff' },
    glass: { name: '磨砂玻璃', overlay: '#000000', overlayA: 0.2, hideStar: true, headerBg: '#ffffff', headerA: 0.12, headerText: '#ffffff', aiBg: '#ffffff', aiA: 0.16, aiText: '#ffffff', aiBorder: '#ffffff', userBg: '#ffffff', userA: 0.3, userText: '#ffffff', userBorder: '', radius: 20, blur: true, shadow: false, narration: '#e6e6ff', emphasis: '#fff3a0', systemBg: '#ffffff', systemText: '#ffffff', statusBg: '#ffffff', statusText: '#ffffff', inputBg: '#ffffff', inputA: 0.15, inputText: '#ffffff' },
    mist: { name: '雾灰', overlay: '#2b2833', overlayA: 0.18, hideStar: true, headerBg: '#ece9f0', headerA: 0.38, headerText: '#3f3a4c', aiBg: '#f1eff4', aiA: 0.86, aiText: '#3f3a4c', aiBorder: '#cdc8d6', userBg: '#d9d5e0', userA: 0.4, userText: '#2e2a38', userBorder: '', radius: 16, blur: true, shadow: false, narration: '#7d768c', emphasis: '#6d5a8e', systemBg: '#f6f4f9', systemText: '#4b4659', statusBg: '#ece9f0', statusText: '#4b4659', inputBg: '#ece9f0', inputA: 0.38, inputText: '#2e2a38' },
    cream: { name: '奶油纸', overlay: '#f6eedd', overlayA: 0.45, hideStar: true, headerBg: '#f3e6cc', headerA: 0.95, headerText: '#4a3b2a', aiBg: '#fffaf0', aiA: 0.96, aiText: '#3d2f20', aiBorder: '#e2cfa8', userBg: '#e8d7b8', userA: 0.96, userText: '#3d2f20', userBorder: '', radius: 14, blur: false, shadow: true, narration: '#8a6d4a', emphasis: '#b5522d', systemBg: '#f8efdc', systemText: '#5a4632', statusBg: '#ecdcbc', statusText: '#4a3b2a', inputBg: '#fffaf0', inputA: 0.95, inputText: '#3d2f20' },
    night: { name: '夜色', overlay: '#05080f', overlayA: 0.5, hideStar: true, headerBg: '#0e1420', headerA: 0.9, headerText: '#e6eefc', aiBg: '#1c2a40', aiA: 0.9, aiText: '#e6eefc', aiBorder: '', userBg: '#3a6ea5', userA: 0.92, userText: '#ffffff', userBorder: '', radius: 14, blur: false, shadow: true, narration: '#8ea2c4', emphasis: '#ffcc66', systemBg: '#101a2c', systemText: '#a9c2ea', statusBg: '#1c2a40', statusText: '#e6eefc', inputBg: '#0e1420', inputA: 0.92, inputText: '#e6eefc' },
    sakura: { name: '樱花粉', overlay: '#fff0f4', overlayA: 0.3, hideStar: true, headerBg: '#ffe3ec', headerA: 0.92, headerText: '#7a2f4a', aiBg: '#ffffff', aiA: 0.92, aiText: '#5a2a3c', aiBorder: '#ffc2d4', userBg: '#ff9fbc', userA: 0.92, userText: '#ffffff', userBorder: '', radius: 20, blur: false, shadow: true, narration: '#b06a85', emphasis: '#e0456f', systemBg: '#fff5f8', systemText: '#7a2f4a', statusBg: '#ffd9e4', statusText: '#7a2f4a', inputBg: '#ffffff', inputA: 0.92, inputText: '#5a2a3c' },
    ink: { name: '水墨', overlay: '#f4f1ea', overlayA: 0.4, hideStar: true, headerBg: '#2b2b2b', headerA: 0.9, headerText: '#f4f1ea', aiBg: '#faf8f2', aiA: 0.94, aiText: '#2b2b2b', aiBorder: '#2b2b2b', userBg: '#3d3d3d', userA: 0.94, userText: '#f4f1ea', userBorder: '', radius: 6, blur: false, shadow: false, narration: '#7a7a7a', emphasis: '#a02c2c', systemBg: '#efebe1', systemText: '#3d3d3d', statusBg: '#2b2b2b', statusText: '#f4f1ea', inputBg: '#faf8f2', inputA: 0.95, inputText: '#2b2b2b' },
  };
  let skinCfg = { on: false, current: 'dream', custom: {}, skins: {}, cardOff: {}, extraCss: '', mode: 'blend' };
  try { const raw = W.localStorage.getItem(SKIN_KEY); if (raw) skinCfg = { ...skinCfg, ...JSON.parse(raw) }; } catch (_) {}
  function saveSkin() { const raw = JSON.stringify(skinCfg); try { W.localStorage.setItem(SKIN_KEY, raw); } catch (_) {} void persistentWrite(SKIN_KEY, raw); skinSig = null; applySkin(); }
  const skinById = id => skinCfg.skins[id] || SKIN_PRESETS[id] || SKIN_PRESETS.dream;
  function skinCss(v, extra) {
    const rgba = (hex, a) => hexToRgba(hex, a == null ? 1 : a), has = x => /^#[0-9a-f]{6}$/i.test(x || '');
    const P = 'html body '; const out = [];
    const rule = (sel, decl) => { const d = decl.filter(Boolean).join(';'); if (d) out.push(`${sel.split(',').map(x => P + x.trim()).join(',')}{${d}}`); };
    // 4.3.8 v5：「融合」模式——不动作者的背景、角色气泡、状态栏和系统框，只把顶栏、我的气泡、输入框换成半透明磨砂，颜色跟着皮肤走。
    if (skinCfg.mode === 'blend' && !v._full) {
      const glass = '-webkit-backdrop-filter:blur(14px) saturate(1.2);backdrop-filter:blur(14px) saturate(1.2)';
      if (has(v.headerBg)) rule('#mufy_chat_header', [`background:${rgba(v.headerBg, Math.min(0.42, v.headerA ?? 0.4))}!important`, glass, 'box-shadow:none!important']);
      if (has(v.userBg)) rule('.mufy_user_message_bubble', [`background:${rgba(v.userBg, Math.min(0.42, v.userA ?? 0.4))}!important`, 'background-image:none!important', `border:1px solid ${rgba('#ffffff', 0.28)}!important`, glass, `border-radius:${Number(v.radius) || 0}px!important`, 'box-shadow:0 2px 10px rgba(0,0,0,.12)!important']);
      if (has(v.inputBg)) rule('#mufy_chat_input_box', [`background:${rgba(v.inputBg, Math.min(0.4, v.inputA ?? 0.4))}!important`, glass, `border:1px solid ${rgba('#ffffff', 0.22)}!important`, `border-radius:${Math.min(24, Number(v.radius) || 0)}px!important`]);
      if (v.hideStar) out.push(`img[src='/chat-star.png']{display:none!important}`);
      return out.join('\n') + (extra ? '\n' + String(extra).replace(/<\/?style[^>]*>/gi, '') : '');
    }
    if (has(v.overlay)) rule('#mufy_background_overlay', [`background:${rgba(v.overlay, v.overlayA ?? 0.3)}!important`]);
    if (v.hideStar) out.push(`img[src='/chat-star.png']{display:none!important}`);
    rule('#mufy_chat_header', [has(v.headerBg) && `background:${rgba(v.headerBg, v.headerA ?? 0.9)}!important`, has(v.headerText) && `color:${v.headerText}!important`, v.blur && '-webkit-backdrop-filter:blur(10px);backdrop-filter:blur(10px)']);
    if (has(v.headerText)) rule('#mufy_chat_header svg, #mufy_back_button, #mufy_back_button svg', [`color:${v.headerText}!important`, `fill:currentColor`]);
    const bubble = (sel, bg, a, text, border) => {
      rule(sel, [has(bg) && `background:${rgba(bg, a ?? 0.9)}!important`, has(bg) && 'background-image:none!important', has(text) && `color:${text}!important`, `border-radius:${Number(v.radius) || 0}px!important`, has(border) ? `border:1px solid ${rgba(border, 0.7)}!important` : '', v.blur ? '-webkit-backdrop-filter:blur(12px) saturate(1.2);backdrop-filter:blur(12px) saturate(1.2)' : '', v.shadow ? 'box-shadow:0 3px 12px rgba(0,0,0,.18)!important' : 'box-shadow:none!important']);
      if (has(text)) rule(`${sel} p, ${sel} span:not(.mufy_emphasis_text):not(.mufy_message_narration), ${sel} li`, [`color:${text}!important`]);
    };
    bubble('.mufy_ai_message_bubble', v.aiBg, v.aiA, v.aiText, v.aiBorder);
    bubble('.mufy_user_message_bubble', v.userBg, v.userA, v.userText, v.userBorder);
    if (has(v.narration)) rule('.mufy_message_narration', [`color:${v.narration}!important`, 'background-image:none!important', `-webkit-text-fill-color:${v.narration}!important`]);
    if (has(v.emphasis)) rule('.mufy_emphasis_text', [`color:${v.emphasis}!important`, 'background-image:none!important', `-webkit-text-fill-color:${v.emphasis}!important`]);
    rule('.mufy_message_system', [has(v.systemBg) && `background:${rgba(v.systemBg, 0.9)}!important`, has(v.systemText) && `color:${v.systemText}!important`, `border-radius:${Math.min(16, Number(v.radius) || 0)}px!important`]);
    rule('details summary', [has(v.statusBg) && `background:${rgba(v.statusBg, 0.9)}!important`, has(v.statusText) && `color:${v.statusText}!important`]);
    if (has(v.statusText)) rule('details li', [`color:${v.statusText}!important`]);
    rule('#mufy_chat_input_box', [has(v.inputBg) && `background:${rgba(v.inputBg, v.inputA ?? 0.9)}!important`, `border-radius:${Math.min(24, Number(v.radius) || 0)}px!important`]);
    if (has(v.inputText)) rule('#mufy_chat_input_box textarea', [`color:${v.inputText}!important`, `-webkit-text-fill-color:${v.inputText}!important`]);
    return out.join('\n') + (extra ? '\n' + String(extra).replace(/<\/?style[^>]*>/gi, '') : '');
  }
  function hexToRgba(hex, a) { const m = String(hex || '').match(/^#?([0-9a-f]{6})$/i); if (!m) return 'transparent'; const n = parseInt(m[1], 16); return `rgba(${n >> 16},${(n >> 8) & 255},${n & 255},${Math.max(0, Math.min(1, Number(a)))})`; }
  let skinStyleEl = null, skinSig = null;
  function applySkin() {
    const id = currentChatRoleId();
    const active = skinCfg.on && id && !skinCfg.cardOff[id];
    const css = active ? skinCss(skinById(skinCfg.current), skinCfg.extraCss) : '';
    if (css === skinSig) return; skinSig = css;
    if (!skinStyleEl) { skinStyleEl = document.createElement('style'); skinStyleEl.id = 'mufycard-chat-skin'; }
    skinStyleEl.textContent = css;
    // 放在 <body> 最后，排在卡自带美化（小剧场）后面，相同优先级时我们的生效。
    const parent = document.body || document.documentElement; if (skinStyleEl.parentNode !== parent || parent.lastElementChild !== skinStyleEl) parent.appendChild(skinStyleEl);
  }
  function openSkinPage() {
    const old = panel.querySelector('#skin-overlay'); if (old) old.remove();
    const overlay = document.createElement('div'); overlay.className = 'wardrobe-detail-backdrop'; overlay.id = 'skin-overlay';
    overlay.innerHTML = `<section class="wardrobe-detail" style="max-width:390px;width:100%;height:100%;max-height:100%;display:flex;flex-direction:column;gap:8px;overflow:hidden;padding:12px">
      ${dlgHead('聊天皮肤', 'data-sk-back')}
      <div data-sk-body style="flex:1;min-height:0;overflow-y:auto;-webkit-overflow-scrolling:touch;display:grid;gap:10px;align-content:start;font-size:12px"></div>
    </section>`;
    panel.appendChild(overlay);
    const body = overlay.querySelector('[data-sk-body]');
    overlay.querySelectorAll('[data-sk-back]').forEach(b => b.onclick = () => overlay.remove());
    const editing = () => skinCfg.skins[skinCfg.current] ? skinCfg.current : null;
    const render = () => {
      const id = currentChatRoleId(), role = id ? scannedRoles.find(r => String(r.id) === String(id)) : null;
      const cur = skinById(skinCfg.current), own = editing();
      const all = [...Object.entries(SKIN_PRESETS).map(([k, v]) => [k, v, false]), ...Object.entries(skinCfg.skins).map(([k, v]) => [k, v, true])];
      body.innerHTML = `
        <div style="display:flex;align-items:center;gap:8px;font-size:13px"><label style="flex:1;display:flex;align-items:center;gap:8px"><input type="checkbox" data-sk-on ${skinCfg.on ? 'checked' : ''} style="width:18px;height:18px">开启聊天皮肤</label><div style="display:flex;border:1px solid var(--border);border-radius:999px;overflow:hidden;flex:none">${[['blend', '融合'], ['full', '覆盖']].map(([k, t]) => `<button type="button" data-sk-mode="${k}" title="${k === 'blend' ? '只换顶栏、我的气泡、输入框，保留作者美化' : '背景、气泡、状态栏全部换掉'}" style="border:0;border-radius:0;padding:3px 10px;font-size:12px;${(skinCfg.mode || 'blend') === k ? 'background:#51458f!important;color:#fff!important;-webkit-text-fill-color:#fff!important;' : 'background:transparent!important;'}">${t}</button>`).join('')}</div></div>
        ${id ? `<label style="display:flex;align-items:center;gap:8px;font-size:12px"><input type="checkbox" data-sk-cardoff ${skinCfg.cardOff[id] ? 'checked' : ''} style="width:16px;height:16px">这张卡不用皮肤</label>` : ''}
        <div style="display:flex;flex-wrap:wrap;gap:6px">${all.map(([k, v, mine]) => `<button type="button" data-sk-pick="${escapeHtml(k)}" style="padding:4px 10px;border-radius:999px;font-size:12px;${k === skinCfg.current ? 'outline:2px solid #a99cf5;outline-offset:-2px;' : ''}"><span style="display:inline-block;width:9px;height:9px;border-radius:50%;background:${v.userBg || '#888'}!important;margin-right:3px;border:1px solid #fff8"></span><span style="display:inline-block;width:9px;height:9px;border-radius:50%;background:${v.aiBg || '#888'}!important;margin-right:4px;border:1px solid #fff8"></span>${escapeHtml(v.name || k)}${mine ? ' ✎' : ''}</button>`).join('')}</div>
        <div data-sk-preview style="border-radius:12px;padding:10px;display:grid;gap:6px;font-size:12px;background:${hexToRgba(cur.overlay || '#000000', Math.max(.6, cur.overlayA || 0))};border:1px solid var(--border)">
          <div style="justify-self:start;max-width:78%;padding:8px 11px;border-radius:${cur.radius}px;background:${hexToRgba(cur.aiBg, cur.aiA)};color:${cur.aiText}!important;-webkit-text-fill-color:${cur.aiText}!important;${cur.aiBorder ? `border:1px solid ${cur.aiBorder};` : ''}">他抬眼看你：<span style="color:${cur.emphasis}!important;-webkit-text-fill-color:${cur.emphasis}!important;font-weight:700">「回来了？」</span><br><i style="color:${cur.narration}!important;-webkit-text-fill-color:${cur.narration}!important">（其实一直在等你。）</i></div>
          <div style="justify-self:end;max-width:78%;padding:8px 11px;border-radius:${cur.radius}px;background:${hexToRgba(cur.userBg, cur.userA)};color:${cur.userText}!important;-webkit-text-fill-color:${cur.userText}!important;${cur.userBorder ? `border:1px solid ${cur.userBorder};` : ''}">嗯，我回来啦～</div>
        </div>
        <div style="display:flex;gap:6px;flex-wrap:wrap"><button type="button" data-sk-copy>复制一份来改</button>${own ? '<button type="button" data-sk-rename>改名</button><button type="button" data-sk-del>删除</button>' : ''}<button type="button" data-sk-share>分享皮肤码</button><button type="button" data-sk-import>导入皮肤码</button></div>
        ${own ? `<div style="display:grid;gap:8px;border:1px solid var(--border);border-radius:10px;padding:8px"><b>✎ 编辑「${escapeHtml(cur.name)}」<small style="color:var(--dim);font-weight:400">（改了马上生效，自动保存）</small></b>${SKIN_FIELDS.map(([group, fields]) => `<div><div style="color:#c9c0ff;margin:2px 0 4px">${group}</div><div style="display:grid;gap:5px">${fields.map(([k, label, type]) => type === 'color' ? `<label style="display:flex;align-items:center;gap:8px"><input type="color" data-sk-f="${k}" value="${/^#[0-9a-f]{6}$/i.test(cur[k] || '') ? cur[k] : '#888888'}" style="width:40px;height:28px;padding:0;border:0;background:none"><span style="flex:1">${label}</span><label style="font-size:11px;color:var(--dim)"><input type="checkbox" data-sk-use="${k}" ${cur[k] ? 'checked' : ''}>使用</label></label>` : type === 'alpha' ? `<label style="display:grid;gap:3px">${label} <b data-sk-v="${k}">${Math.round((cur[k] ?? 1) * 100)}%</b><input type="range" min="0" max="1" step="0.05" data-sk-f="${k}" value="${cur[k] ?? 1}"></label>` : type === 'radius' ? `<label style="display:grid;gap:3px">${label} <b data-sk-v="${k}">${cur[k] || 0}px</b><input type="range" min="0" max="30" step="1" data-sk-f="${k}" value="${cur[k] || 0}"></label>` : `<label style="display:flex;align-items:center;gap:8px"><input type="checkbox" data-sk-f="${k}" ${cur[k] ? 'checked' : ''} style="width:18px;height:18px">${label}</label>`).join('')}</div></div>`).join('')}</div>` : '<small style="color:var(--dim)">想自己调颜色？点「复制一份来改」，就能改每一处的颜色、透明度和圆角。</small>'}
        <details><summary style="cursor:pointer;color:var(--dim)">高级：追加自己的 CSS</summary><div style="display:grid;gap:5px;margin-top:5px"><small style="color:var(--dim);line-height:1.5">可以直接贴别人分享的美化代码（带不带 &lt;style&gt; 都行）。常用类名：AI 气泡 .mufy_ai_message_bubble，我的气泡 .mufy_user_message_bubble，顶栏 #mufy_chat_header，输入框 #mufy_chat_input_box，背景 #mufy_background_image，心理叙述 .mufy_message_narration，加重句 .mufy_emphasis_text，状态栏 details summary。</small><textarea data-sk-extra rows="5" style="width:100%;box-sizing:border-box;font-size:13px;font-family:monospace">${escapeHtml(skinCfg.extraCss || '')}</textarea><button type="button" data-sk-extra-save>保存 CSS</button></div></details>`;
      bind();
    };
    const bind = () => {
      const q = x => body.querySelector(x);
      overlay.querySelectorAll('[data-sk-mode]').forEach(b => b.onclick = () => { skinCfg.mode = b.dataset.skMode; saveSkin(); render(); });
      q('[data-sk-on]').onchange = e => { skinCfg.on = e.target.checked; saveSkin(); if (skinCfg.on && !currentChatRoleId()) showToast('打开一张卡的聊天页就能看到效果。', 'ok'); };
      const co = q('[data-sk-cardoff]'); if (co) co.onchange = () => { const id = currentChatRoleId(); if (co.checked) skinCfg.cardOff[id] = 1; else delete skinCfg.cardOff[id]; saveSkin(); };
      body.querySelectorAll('[data-sk-pick]').forEach(b => b.onclick = () => { skinCfg.current = b.dataset.skPick; if (!skinCfg.on) skinCfg.on = true; saveSkin(); render(); });
      q('[data-sk-copy]').onclick = () => { const base = skinById(skinCfg.current); const name = (prompt('给新皮肤起个名字：', `${base.name || '皮肤'}（改）`) || '').trim(); if (!name) return; const nid = 's' + Date.now().toString(36); skinCfg.skins[nid] = { ...base, name: name.slice(0, 16) }; skinCfg.current = nid; skinCfg.on = true; saveSkin(); render(); };
      const ren = q('[data-sk-rename]'); if (ren) ren.onclick = () => { const s = skinCfg.skins[skinCfg.current]; const n = (prompt('新名字：', s.name) || '').trim(); if (!n) return; s.name = n.slice(0, 16); saveSkin(); render(); };
      const del = q('[data-sk-del]'); if (del) del.onclick = () => { const s = skinCfg.skins[skinCfg.current]; if (!confirm(`删除皮肤「${s.name}」？`)) return; delete skinCfg.skins[skinCfg.current]; skinCfg.current = 'dream'; saveSkin(); render(); };
      q('[data-sk-share]').onclick = async () => { const s = { ...skinById(skinCfg.current) }; const code = 'MufySkin:' + btoa(unescape(encodeURIComponent(JSON.stringify(s)))); try { await navigator.clipboard.writeText(code); showToast('皮肤码已复制，发给朋友，在这里点「导入皮肤码」就能用。', 'ok'); } catch (_) { prompt('复制下面的皮肤码：', code); } };
      q('[data-sk-import]').onclick = () => { const raw = (prompt('粘贴皮肤码（MufySkin: 开头）：') || '').trim(); if (!raw) return; try { const obj = JSON.parse(decodeURIComponent(escape(atob(raw.replace(/^MufySkin:/, ''))))); if (!obj || typeof obj !== 'object') throw 0; const clean = {}; for (const [, fields] of SKIN_FIELDS) for (const [k, , type] of fields) { const v = obj[k]; if (type === 'color') clean[k] = /^#[0-9a-f]{6}$/i.test(v || '') ? v : ''; else if (type === 'bool') clean[k] = !!v; else clean[k] = Math.max(0, Math.min(type === 'radius' ? 30 : 1, Number(v) || 0)); } clean.name = String(obj.name || '导入的皮肤').slice(0, 16); const nid = 's' + Date.now().toString(36); skinCfg.skins[nid] = clean; skinCfg.current = nid; skinCfg.on = true; saveSkin(); render(); showToast(`已导入皮肤「${clean.name}」`, 'ok'); } catch (_) { showToast('皮肤码不对，请检查有没有复制完整。', 'err'); } };
      body.querySelectorAll('[data-sk-f]').forEach(inp => {
        const k = inp.dataset.skF, s = () => skinCfg.skins[skinCfg.current]; if (!s()) return;
        const upd = live => { const t = inp.type; if (t === 'checkbox') s()[k] = inp.checked; else if (t === 'color') { s()[k] = inp.value; const use = body.querySelector(`[data-sk-use="${k}"]`); if (use) use.checked = true; } else s()[k] = Number(inp.value); const vEl = body.querySelector(`[data-sk-v="${k}"]`); if (vEl) vEl.textContent = inp.max === '30' ? `${inp.value}px` : `${Math.round(Number(inp.value) * 100)}%`; skinSig = null; applySkin(); if (!live) { saveSkin(); render(); } };
        inp.addEventListener('input', () => upd(true)); inp.addEventListener('change', () => upd(false));
      });
      body.querySelectorAll('[data-sk-use]').forEach(c => c.onchange = () => { const s = skinCfg.skins[skinCfg.current]; const k = c.dataset.skUse; s[k] = c.checked ? (body.querySelector(`[data-sk-f="${k}"]`).value) : ''; saveSkin(); render(); });
      q('[data-sk-extra-save]').onclick = () => { skinCfg.extraCss = q('[data-sk-extra]').value.slice(0, 50000); saveSkin(); showToast('自定义 CSS 已保存。', 'ok'); };
    };
    render();
  }
  // ================= 4.4.0：💗 心动语录（聊天里选中喜欢的句子就能收藏） =================
  const QUOTES_KEY = 'mufycard_quotes_v1';
  let quotes = null;
  // 4.4.0：先读网页本地（很快），再在后台和备份合并；以前每次都等备份读完才有反应，所以会延迟。
  let quotesLoading = null;
  function loadQuotesSync() { if (quotes) return quotes; try { const raw = W.localStorage.getItem(QUOTES_KEY); if (raw) { const v = JSON.parse(raw); if (Array.isArray(v)) quotes = v; } } catch (_) {} return quotes; }
  async function loadQuotes() {
    if (quotes) return quotes; if (loadQuotesSync()) return quotes;
    if (!quotesLoading) quotesLoading = (async () => { let v = []; try { v = JSON.parse(await persistentReadAsync(QUOTES_KEY, '[]') || '[]'); } catch (_) { v = []; } if (!quotes) quotes = Array.isArray(v) ? v : []; return quotes; })();
    return quotesLoading;
  }
  setTimeout(() => { void loadQuotes(); }, 1500);
  async function saveQuotes() { await persistentWrite(QUOTES_KEY, JSON.stringify(quotes || [])); }
  let quoteBtn = null, quoteHideTimer = 0;
  function quoteSelectionText() {
    const sel = document.getSelection(); if (!sel || sel.isCollapsed || !sel.rangeCount) return '';
    const area = findChatArea(); const node = sel.anchorNode; if (!area || !node || !area.contains(node.nodeType === 1 ? node : node.parentNode)) return '';
    return String(sel.toString() || '').replace(/\s+\n/g, '\n').trim().slice(0, 600);
  }
  function updateQuoteButton() {
    const id = currentChatRoleId(); const text = id && quoteCfgOn() ? quoteSelectionText() : '';
    if (quoteBtn && quoteBtn.dataset.done) return;
    if (!text || text.length < 2) { if (quoteBtn) { clearTimeout(quoteHideTimer); quoteHideTimer = setTimeout(() => { if (quoteBtn && !quoteSelectionText()) quoteBtn.style.display = 'none'; }, 250); } return; }
    if (!quoteBtn) { quoteBtn = document.createElement('button'); quoteBtn.type = 'button'; quoteBtn.textContent = '收藏这句'; quoteBtn.style.cssText = 'position:fixed;z-index:2147483000;padding:7px 14px;border-radius:999px;border:1px solid #cdc8d6;background:rgba(244,242,247,.5);-webkit-backdrop-filter:blur(12px) saturate(1.4);backdrop-filter:blur(10px);color:#4b4659;-webkit-text-fill-color:#4b4659;font-size:12px;letter-spacing:.12em;box-shadow:0 4px 14px #0003;display:none'; shadow.appendChild(quoteBtn);
      quoteBtn.addEventListener('pointerdown', e => e.preventDefault()); // 不要让点击把选中的文字取消掉
      quoteBtn.onclick = () => {
        const t = quoteSelectionText() || quoteBtn.dataset.text || ''; if (!t) return; const cid = currentChatRoleId(); const role = scannedRoles.find(r => String(r.id) === String(cid));
        const item = { id: 'q' + Date.now().toString(36), text: t, roleId: cid, roleName: role?.name || (document.title || '').replace(/\s*[-|–].*$/, ''), at: Date.now() };
        // 先立刻给反馈：按钮变成「✓ 已收藏」，再在后台保存。
        loadQuotesSync();
        const dup = quotes && quotes.some(x => x.text === t && x.roleId === cid);
        quoteBtn.textContent = dup ? '已经收藏过啦' : '✓ 已收藏'; quoteBtn.dataset.done = '1';
        showToast(dup ? '这句已经收藏过啦。' : '已收进心动语录（更多 → 心动语录）', 'ok');
        setTimeout(() => { quoteBtn.style.display = 'none'; quoteBtn.textContent = '收藏这句'; delete quoteBtn.dataset.done; try { document.getSelection().removeAllRanges(); } catch (_) {} }, 700);
        if (dup) return;
        void (async () => { await loadQuotes(); if (!quotes.some(x => x.text === t && x.roleId === cid)) { quotes.unshift(item); try { W.localStorage.setItem(QUOTES_KEY, JSON.stringify(quotes)); } catch (_) {} await saveQuotes(); } })().catch(err => { console.error('[MufyCard] 收藏句子失败', err); showToast('收藏没保存成功，请再试一次。', 'err'); });
      }; }
    quoteBtn.dataset.text = text;
    try { const r = document.getSelection().getRangeAt(0).getBoundingClientRect(); const top = r.top > 70 ? r.top - 46 : r.bottom + 10; quoteBtn.style.top = `${Math.max(8, Math.min(window.innerHeight - 50, top))}px`; quoteBtn.style.left = `${Math.max(8, Math.min(window.innerWidth - 130, r.left + r.width / 2 - 60))}px`; } catch (_) { quoteBtn.style.top = '40%'; quoteBtn.style.left = '30%'; }
    quoteBtn.style.display = 'block';
  }
  const QUOTE_ON_KEY = 'mufycard_quote_on_v1';
  function quoteCfgOn() { try { return W.localStorage.getItem(QUOTE_ON_KEY) !== '0'; } catch (_) { return true; } }
  document.addEventListener('selectionchange', () => { try { updateQuoteButton(); } catch (_) {} });
  // 4.3.8 v5：弹窗标题栏——左右两边一样宽，标题永远居中。
  const dlgHead = (title, attr) => `<div style="display:grid;grid-template-columns:38px 1fr 38px;align-items:center;gap:6px"><button type="button" ${attr} aria-label="返回" style="width:38px;height:34px;padding:0;display:flex;align-items:center;justify-content:center"><svg width="16" height="16" viewBox="0 0 16 16"><path d="M10 3L5 8l5 5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg></button><b style="text-align:center;font-size:15px;font-weight:600;letter-spacing:.12em;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${title}</b><span></span></div>`;
  async function openQuotesPage() {
    if (!loadQuotesSync()) { showToast('正在读取心动语录…', 'ok'); await loadQuotes(); }
    const old = panel.querySelector('#quotes-overlay'); if (old) old.remove();
    const overlay = document.createElement('div'); overlay.className = 'wardrobe-detail-backdrop'; overlay.id = 'quotes-overlay';
    overlay.innerHTML = `<section class="wardrobe-detail qt-sec" style="max-width:380px;width:100%;height:100%;max-height:100%;display:flex;flex-direction:column;gap:9px;overflow:hidden;padding:12px">
      ${dlgHead('心动语录', 'data-qt-back')}
      <div style="font-size:11px;color:var(--dim);line-height:1.5;text-align:center">在聊天页长按选中句子，点「收藏这句」存到这里</div>
      <label style="display:flex;align-items:center;justify-content:space-between;gap:8px;font-size:12px;padding:6px 10px;border:1px solid var(--border);border-radius:10px"><span>选中文字时显示「收藏这句」</span><input type="checkbox" data-qt-on ${quoteCfgOn() ? 'checked' : ''}></label>
      <div style="display:flex;gap:6px"><input data-qt-q type="search" placeholder="搜索" style="flex:1;min-width:0;font-size:16px;height:32px;padding:0 10px;box-sizing:border-box;border-radius:8px"><select data-qt-role style="width:38%;font-size:16px;height:32px;padding:0 6px;border-radius:8px"></select></div>
      <div data-qt-list style="flex:1;min-height:0;overflow-y:auto;-webkit-overflow-scrolling:touch;display:grid;gap:8px;align-content:start;padding-bottom:6px"></div>
    </section>`;
    panel.appendChild(overlay);
    const q = x => overlay.querySelector(x);
    overlay.querySelectorAll('[data-qt-back]').forEach(b => b.onclick = () => overlay.remove());
    q('[data-qt-on]').onchange = e => { try { W.localStorage.setItem(QUOTE_ON_KEY, e.target.checked ? '1' : '0'); } catch (_) {} };
    const roles = [...new Map(quotes.map(x => [x.roleId, x.roleName])).entries()];
    q('[data-qt-role]').innerHTML = `<option value="">全部（${quotes.length}）</option>` + roles.map(([id, n]) => `<option value="${escapeHtml(id)}">${escapeHtml(n || id)}（${quotes.filter(x => x.roleId === id).length}）</option>`).join('');
    const render = () => {
      const kw = q('[data-qt-q]').value.trim().toLowerCase(), rid = q('[data-qt-role]').value;
      const list = quotes.filter(x => (!rid || x.roleId === rid) && (!kw || x.text.toLowerCase().includes(kw) || String(x.roleName || '').toLowerCase().includes(kw)));
      const act = 'border:0;background:transparent!important;padding:0;font-size:11px;color:var(--dim);-webkit-text-fill-color:var(--dim);letter-spacing:.06em';
      q('[data-qt-list]').innerHTML = list.length ? list.map(x => `<div style="position:relative;border:1px solid var(--border);border-radius:12px;padding:12px 12px 8px 22px"><span style="position:absolute;left:8px;top:6px;font-size:20px;line-height:1;color:#f7a8c477;font-family:Georgia,serif">“</span><div style="font-size:13px;line-height:1.7;white-space:pre-wrap;overflow-wrap:anywhere">${escapeHtml(x.text)}</div><div style="display:flex;align-items:center;gap:8px;margin-top:6px;font-size:10px;color:var(--dim)"><a href="/chat?roleId=${encodeURIComponent(x.roleId)}" target="_blank" rel="noopener" style="color:#e9a3bd;text-decoration:none;flex:1;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;letter-spacing:.06em">— ${escapeHtml(x.roleName || '角色')}</a><span style="letter-spacing:.06em">${new Date(x.at).toLocaleDateString('zh-CN')}</span></div><div style="display:flex;justify-content:flex-end;gap:14px;margin-top:6px;padding-top:6px;border-top:1px solid var(--border)"><button type="button" data-qt-copy="${x.id}" style="${act}">复制</button><button type="button" data-qt-img="${x.id}" style="${act}">生成图片</button><button type="button" data-qt-del="${x.id}" style="${act}">删除</button></div></div>`).join('') : `<div style="color:var(--dim);text-align:center;padding:40px 16px;font-size:13px;line-height:1.8">${quotes.length ? '没有匹配的句子' : '还没有收藏的句子<br>去聊天页长按选中一句试试'}</div>`;
    };
    q('[data-qt-q]').oninput = render; q('[data-qt-role]').onchange = render; render();
    q('[data-qt-list]').addEventListener('click', async e => {
      const b = e.target.closest('button'); if (!b) return; const x = quotes.find(z => z.id === (b.dataset.qtCopy || b.dataset.qtDel || b.dataset.qtImg)); if (!x) return;
      if (b.dataset.qtCopy) { try { await navigator.clipboard.writeText(`“${x.text}”——${x.roleName || ''}`); showToast('已复制。', 'ok'); } catch (_) { prompt('复制：', x.text); } }
      else if (b.dataset.qtDel) { if (!confirm('删除这句？')) return; quotes = quotes.filter(z => z.id !== x.id); await saveQuotes(); render(); }
      else if (b.dataset.qtImg) { const url = await renderShareImage({ name: x.roleName || '角色' }, [{ role: 'assistant', text: x.text }], SHARE_THEMES.sakura, '我'); const v = document.createElement('div'); v.className = 'wardrobe-detail-backdrop'; v.innerHTML = `<section class="wardrobe-detail" style="max-width:380px;width:100%;max-height:90vh;display:flex;flex-direction:column;gap:8px;overflow:hidden"><div class="mc-dhead"><span></span><b class="mc-dt">长按图片可以保存</b><button type="button" data-close>×</button></div><div style="flex:1;min-height:0;overflow:auto"><img src="${url}" style="width:100%;border-radius:8px"></div><button type="button" data-dl>💾 保存图片</button></section>`; panel.appendChild(v); v.querySelector('[data-close]').onclick = () => v.remove(); v.querySelector('[data-dl]').onclick = async () => downloadBlobFile('MufyCard_语录.png', await (await fetch(url)).blob()); }
    });
  }

  // ================= 4.4.0：🌙 睡前模式 =================
  const SLEEP_KEY = 'mufycard_sleep_mode_v1';
  let sleepCfg = { on: false, start: '23:30', end: '07:00', dim: 0.35, warm: true, remind: 30 };
  try { const raw = W.localStorage.getItem(SLEEP_KEY); if (raw) sleepCfg = { ...sleepCfg, ...JSON.parse(raw) }; } catch (_) {}
  function saveSleep() { const raw = JSON.stringify(sleepCfg); try { W.localStorage.setItem(SLEEP_KEY, raw); } catch (_) {} void persistentWrite(SLEEP_KEY, raw); updateSleepMode(true); }
  let sleepLayer = null, sleepLastRemind = 0, sleepSnoozeUntil = 0;
  function inSleepWindow(now = new Date()) {
    const toMin = t => { const m = String(t || '').match(/^(\d{1,2}):(\d{2})$/); return m ? Number(m[1]) * 60 + Number(m[2]) : null; };
    const a = toMin(sleepCfg.start), b = toMin(sleepCfg.end); if (a == null || b == null || a === b) return false;
    const n = now.getHours() * 60 + now.getMinutes(); return a < b ? (n >= a && n < b) : (n >= a || n < b);
  }
  function updateSleepMode(force) {
    const active = sleepCfg.on && currentChatRoleId() && (inSleepWindow() || sleepCfg._preview);
    if (!active) { if (sleepLayer) { sleepLayer.remove(); sleepLayer = null; } return; }
    if (!sleepLayer || force) {
      if (!sleepLayer) { sleepLayer = document.createElement('div'); shadow.appendChild(sleepLayer); }
      const dim = Math.max(0, Math.min(0.7, Number(sleepCfg.dim) || 0));
      sleepLayer.style.cssText = `position:fixed;inset:0;pointer-events:none;z-index:2147482000;background:${sleepCfg.warm ? `rgba(40,20,0,${dim})` : `rgba(0,0,0,${dim})`};${sleepCfg.warm ? 'mix-blend-mode:multiply;' : ''}transition:background .6s`;
    }
    const mins = Number(sleepCfg.remind) || 0;
    if (mins > 0 && Date.now() > sleepSnoozeUntil && Date.now() - sleepLastRemind > mins * 60000 && !sleepCfg._preview) {
      sleepLastRemind = Date.now();
      const now = new Date(), hh = String(now.getHours()).padStart(2, '0'), mm = String(now.getMinutes()).padStart(2, '0');
      const lines = ['再聊下去，故事里的 TA 都要心疼你啦。', '明天还可以接着聊，TA 会一直在的。', '早点睡，梦里也能见到 TA。', '眼睛累了吧？今天就到这里好不好。'];
      showSleepReminder(`🌙 已经 ${hh}:${mm} 啦，${lines[Math.floor(Math.random() * lines.length)]}`);
    }
  }
  function showSleepReminder(text) {
    const box = document.createElement('div'); box.style.cssText = 'position:fixed;left:50%;top:30%;transform:translateX(-50%);z-index:2147483001;width:min(300px,84vw);padding:16px;border-radius:16px;background:#1b1838f2;border:1px solid #a99cf5;color:#f1ecff;text-align:center;box-shadow:0 10px 30px #000a;font-size:14px;line-height:1.6';
    box.innerHTML = `<div>${escapeHtml(text)}</div><div style="display:flex;gap:8px;margin-top:12px"><button type="button" data-a style="flex:1;padding:8px;border-radius:10px;border:1px solid #a99cf5;background:#3b2f6e;color:#fff">好，去睡了</button><button type="button" data-b style="flex:1;padding:8px;border-radius:10px;border:1px solid #ffffff44;background:transparent;color:#ddd">再聊 10 分钟</button></div>`;
    shadow.appendChild(box);
    box.querySelector('[data-a]').onclick = () => box.remove();
    box.querySelector('[data-b]').onclick = () => { sleepSnoozeUntil = Date.now() + 10 * 60000; sleepLastRemind = Date.now() - (Number(sleepCfg.remind) || 0) * 60000; box.remove(); };
  }
  // ================= 4.3.8 第四版：相识纪念日 → 小标签 + 展开面板（一起听歌 + 倒数日） =================
  const MEET_KEY = 'mufycard_meet_days_v1';
  let meetCfg = { on: false, dates: {}, events: {}, pin: {}, avatars: { me: '', roles: {} } };
  try { const raw = W.localStorage.getItem(MEET_KEY); if (raw) meetCfg = { ...meetCfg, ...JSON.parse(raw) }; } catch (_) {}
  meetCfg.events = meetCfg.events || {}; meetCfg.pin = meetCfg.pin || {}; meetCfg.avatars = meetCfg.avatars || { me: '', roles: {} }; meetCfg.avatars.roles = meetCfg.avatars.roles || {};
  meetCfg.hide = meetCfg.hide || {}; meetCfg.celebrated = meetCfg.celebrated || {};
  function saveMeet() { meetCfg.savedAt = Date.now(); const raw = JSON.stringify(meetCfg); try { W.localStorage.setItem(MEET_KEY, raw); } catch (_) {} void persistentWrite(MEET_KEY, raw); }
  // 4.4.1：以前只从网页存储读，网页存储被清掉（或 iOS 换对话时没读到）就会变回默认、庆祝动画又冒出来。
  // 现在启动时也读脚本自己的存储，哪份更新用哪份；读完之前不显示小标签，免得先显示错的。
  let meetReady = false; const meetSessionChecked = new Set();
  (async () => {
    try {
      const raw = await Promise.race([persistentReadAsync(MEET_KEY), sleep(3000).then(() => null)]);
      const g = raw ? (typeof raw === 'string' ? JSON.parse(raw) : raw) : null;
      if (g && typeof g === 'object' && ((g.savedAt || 0) > (meetCfg.savedAt || 0) || !Object.keys(meetCfg.dates || {}).length)) {
        meetCfg = { ...meetCfg, ...g };
        meetCfg.events = meetCfg.events || {}; meetCfg.pin = meetCfg.pin || {}; meetCfg.dates = meetCfg.dates || {}; meetCfg.hide = meetCfg.hide || {}; meetCfg.celebrated = meetCfg.celebrated || {};
        meetCfg.avatars = meetCfg.avatars || { me: '', roles: {} }; meetCfg.avatars.roles = meetCfg.avatars.roles || {};
        try { W.localStorage.setItem(MEET_KEY, JSON.stringify(meetCfg)); } catch (_) {}
      }
    } catch (_) {}
    meetReady = true; meetFor = ''; try { updateMeetPill(); } catch (_) {}
  })();
  let meetPill = null, meetFor = '', meetLoading = '', meetPanel = null, meetPanelTimer = 0;
  const MEET_MILESTONES = [7, 30, 50, 99, 100, 200, 300, 365, 500, 520, 666, 730, 999, 1000, 1095, 1314, 1500, 2000];
  const dayMs = 86400000;
  function startOfDay(t) { const d = new Date(t); d.setHours(0, 0, 0, 0); return d.getTime(); }
  const meetDays = at => Math.max(1, Math.round((startOfDay(Date.now()) - startOfDay(at)) / dayMs) + 1);
  const ymd = t => { const d = new Date(t); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
  function meetMilestone(days) { return MEET_MILESTONES.includes(days) || (days > 0 && days % 100 === 0); }
  // 只读最早的聊天时间（相识日期）。
  async function findFirstMeetDate(role) {
    let first = Infinity, sessions = [];
    try { sessions = await roleSessions(role); } catch (_) { return 0; }
    for (const sx of sessions) { const ca = Date.parse(sx.archive?.createdAt || ''); if (ca) first = Math.min(first, ca); }
    for (const sx of sessions.slice(0, 8)) {
      try {
        const d1 = await dialogApi(dialogUrl(String(role.id), sx.sessionId, 1, 1)); const total = Number(d1?.total) || 0;
        const t1 = Date.parse((d1?.data || d1?.list || [])[0]?.createdTime || ''); if (t1) first = Math.min(first, t1);
        if (total > 1) { const d2 = await dialogApi(dialogUrl(String(role.id), sx.sessionId, total, 1)); const t2 = Date.parse((d2?.data || d2?.list || [])[0]?.createdTime || ''); if (t2) first = Math.min(first, t2); }
      } catch (_) {}
    }
    return Number.isFinite(first) ? first : 0;
  }
  // 倒数日：每年重复的看下一次还有几天；不重复的，过去的算「已经 N 天」，未来的算「还有 N 天」。
  function eventInfo(ev) {
    const today = startOfDay(Date.now()); const base = startOfDay(Date.parse(ev.date + 'T00:00:00') || Date.now());
    if (ev.kind === 'meet') { const n = meetDays(base); return { big: n, unit: '天', label: '第', text: `认识第 ${n} 天`, today: meetMilestone(n) }; }
    if (ev.repeat === 'yearly') {
      const d = new Date(base); let next = new Date(new Date(today).getFullYear(), d.getMonth(), d.getDate()).getTime(); if (next < today) next = new Date(new Date(today).getFullYear() + 1, d.getMonth(), d.getDate()).getTime();
      const n = Math.round((next - today) / dayMs); return n === 0 ? { big: '今天', unit: '', label: '', text: `${ev.name} 就是今天`, today: true } : { big: n, unit: '天', label: '还有', text: `${ev.name} 还有 ${n} 天` };
    }
    const n = Math.round((base - today) / dayMs);
    if (n > 0) return { big: n, unit: '天', label: '还有', text: `${ev.name} 还有 ${n} 天` };
    if (n === 0) return { big: '今天', unit: '', label: '', text: `${ev.name} 就是今天`, today: true };
    return { big: -n, unit: '天', label: '已经', text: `${ev.name} 已经 ${-n} 天` };
  }
  function meetEvents(id) {
    const rec = meetCfg.dates[id]; const list = [];
    if (rec) list.push({ id: 'meet', kind: 'meet', name: '我们认识', date: ymd(rec.at), emoji: '💞' });
    for (const e of (meetCfg.events[id] || [])) list.push(e);
    return list;
  }
  // 4.3.8 v5：参考「LISTEN TOGETHER」样式——浅灰磨砂、细线、字距拉开、线条图标，不用 emoji。
  const MP = { bg: 'rgba(246,244,249,.42)', bar: 'rgba(255,255,255,.18)', line: 'rgba(100,92,120,.26)', ink: '#26222f', mute: '#57516a', soft: '#8a8498', font: "-apple-system,BlinkMacSystemFont,'Helvetica Neue','PingFang SC','Noto Sans CJK SC',sans-serif" };
  const MPI = {
    bars: `<svg width="16" height="14" viewBox="0 0 16 14"><rect x="1" y="7" width="3" height="7" fill="${MP.mute}"/><rect x="6.5" y="1" width="3" height="13" fill="${MP.mute}"/><rect x="12" y="9" width="3" height="5" fill="${MP.mute}"/></svg>`,
    close: `<svg width="14" height="14" viewBox="0 0 14 14"><path d="M2 2L12 12M12 2L2 12" stroke="${MP.mute}" stroke-width="1.4" stroke-linecap="round"/></svg>`,
    prev: `<svg width="18" height="18" viewBox="0 0 18 18"><rect x="3" y="3" width="1.8" height="12" fill="${MP.ink}"/><path d="M15 3.5L6.5 9 15 14.5Z" fill="${MP.ink}" opacity=".75"/></svg>`,
    next: `<svg width="18" height="18" viewBox="0 0 18 18"><rect x="13.2" y="3" width="1.8" height="12" fill="${MP.ink}"/><path d="M3 3.5L11.5 9 3 14.5Z" fill="${MP.ink}"/></svg>`,
    play: `<svg width="18" height="18" viewBox="0 0 18 18"><path d="M5 2.8L15 9 5 15.2Z" fill="${MP.ink}"/></svg>`,
    pause: `<svg width="18" height="18" viewBox="0 0 18 18"><rect x="4" y="3" width="3.2" height="12" rx="1" fill="${MP.ink}"/><rect x="10.8" y="3" width="3.2" height="12" rx="1" fill="${MP.ink}"/></svg>`,
    plus: `<svg width="12" height="12" viewBox="0 0 12 12"><path d="M6 1V11M1 6H11" stroke="${MP.ink}" stroke-width="1.3" stroke-linecap="round"/></svg>`,
  };
  // 白色耳机（耳塞 + 线头），挂在头像内侧。
  const earbud = flip => `<svg width="22" height="34" viewBox="0 0 22 34" style="position:absolute;top:44%;${flip ? 'left:-9px;transform:scaleX(-1)' : 'right:-9px'};pointer-events:none;filter:drop-shadow(0 1px 1.5px #0003)"><ellipse cx="9" cy="8" rx="7.5" ry="7" fill="#fbfafd" stroke="${MP.soft}" stroke-width=".8"/><ellipse cx="7" cy="7.5" rx="3" ry="3.2" fill="#e9e6ef"/><rect x="11" y="10" width="4.2" height="20" rx="2.1" fill="#fbfafd" stroke="${MP.soft}" stroke-width=".8" transform="rotate(-10 13 20)"/></svg>`;
  // 4.4.0：小标签放在网站顶栏下面（按顶栏实际位置算），不再挡住顶栏。
  function meetTopPx() {
    try { const h = document.querySelector('#mufy_chat_header'); if (h) { const r = h.getBoundingClientRect(); if (r.height > 0 && r.bottom > 0 && r.bottom < window.innerHeight / 2) return Math.round(r.bottom + 8); } } catch (_) {}
    return null;
  }
  function placeMeetPill() {
    if (!meetPill) return; const t = meetTopPx();
    meetPill.style.top = t != null ? t + 'px' : 'calc(env(safe-area-inset-top,0px) + 66px)';
    if (meetPanel) { const pr = meetPill.getBoundingClientRect(); meetPanel.style.top = Math.round(pr.bottom + 8) + 'px'; meetPanel.style.maxHeight = `calc(100vh - ${Math.round(pr.bottom + 24)}px)`; }
  }
  window.addEventListener('resize', () => { try { placeMeetPill(); } catch (_) {} });
  window.addEventListener('scroll', () => { try { placeMeetPill(); } catch (_) {} }, { passive: true });
  let meetPanelFor = '';
  function updateMeetPill() {
    const id = currentChatRoleId();
    if (meetPanel && meetPanelFor && meetPanelFor !== String(id)) closeMeetPanel();
    if (!meetReady || !shadow) return;
    if (meetPill && !meetPill.isConnected) { meetPill = null; meetFor = ''; }
    if (!meetCfg.on || !id || meetCfg.hide[id]) { if (meetPill) { meetPill.remove(); meetPill = null; meetFor = ''; } closeMeetPanel(); return; }
    const role = scannedRoles.find(r => String(r.id) === String(id)) || { id: String(id), name: '' };
    if (!meetCfg.dates[id] && meetLoading !== id) {
      meetLoading = id;
      meetSessionChecked.add(String(id));
      void findFirstMeetDate(role).then(ts => {
        meetLoading = '';
        // 没读到聊天记录（比如刚打开页面还没登录好）时不存「今天」，下次再试，免得认识天数被重置成第 1 天
        if (!ts) { meetSessionChecked.delete(String(id)); return; }
        if (!meetCfg.dates[id]) { meetCfg.dates[id] = { at: ts, auto: true }; saveMeet(); }
        meetFor = ''; updateMeetPill();
      });
      return;
    }
    // 自动算出来的日期：每次打开脚本复查一次，找到更早的聊天就改早（手动改过的不动）
    if (meetCfg.dates[id]?.auto && !meetSessionChecked.has(String(id))) {
      meetSessionChecked.add(String(id));
      void findFirstMeetDate(role).then(ts => { const rec = meetCfg.dates[id]; if (ts && rec?.auto && ts < rec.at - dayMs / 2) { rec.at = ts; saveMeet(); meetFor = ''; updateMeetPill(); } });
    }
    if (!meetCfg.dates[id]) return;
    const evs = meetEvents(id); const pinned = evs.find(e => e.id === (meetCfg.pin[id] || 'meet')) || evs[0]; const info = eventInfo(pinned);
    const sig = `${id}|${pinned.id}|${info.text}|${!!meetPanel}`; if (meetFor === sig && meetPill?.isConnected) { placeMeetPill(); return; } meetFor = sig;
    if (!meetPill) {
      meetPill = document.createElement('button'); meetPill.type = 'button';
      meetPill.style.cssText = `position:fixed;top:calc(env(safe-area-inset-top,0px) + 58px);left:50%;transform:translateX(-50%);z-index:2147483000;padding:4px 13px;border-radius:999px;border:1px solid ${MP.line};background:rgba(246,244,249,.42);-webkit-backdrop-filter:blur(16px) saturate(1.6) brightness(1.45);backdrop-filter:blur(16px) saturate(1.6) brightness(1.45);color:${MP.ink};font:500 11px/1.4 ${MP.font};letter-spacing:.06em;box-shadow:0 2px 10px #0002;max-width:78vw;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;display:flex;align-items:center;gap:7px`;
      shadow.appendChild(meetPill);
      meetPill.onclick = () => { if (meetPanel) { closeMeetPanel(); updateMeetPill(); } else openMeetPanel(currentChatRoleId()); };
    }
    const dot = `<span style="width:5px;height:5px;border-radius:50%;background:${info.today ? '#e58aa6' : MP.mute};flex:none"></span>`;
    const txt = pinned.kind === 'meet' ? `和 ${escapeHtml(String(role.name || 'TA').slice(0, 10))} 认识的第 <b style="font-weight:700">${info.big}</b> 天` : (info.today && pinned.kind !== 'meet' ? `${escapeHtml(pinned.name)} · 今天` : `${escapeHtml(pinned.name)} · ${info.label} <b style="font-weight:700">${info.big}</b> 天`);
    meetPill.innerHTML = `${dot}<span style="overflow:hidden;text-overflow:ellipsis">${txt}</span>`;
    placeMeetPill();
    if (info.today) {
      const key = `${id}_${pinned.id}_${ymd(Date.now())}`; let seen = !!meetCfg.celebrated[key];
      try { if (W.localStorage.getItem(`mufycard_meet_celebrated_${key}`)) seen = true; } catch (_) {}
      if (!seen) {
        meetCfg.celebrated[key] = Date.now();
        const keys = Object.keys(meetCfg.celebrated); if (keys.length > 60) keys.sort((a, b) => meetCfg.celebrated[a] - meetCfg.celebrated[b]).slice(0, keys.length - 60).forEach(k => delete meetCfg.celebrated[k]);
        saveMeet(); try { W.localStorage.setItem(`mufycard_meet_celebrated_${key}`, '1'); } catch (_) {}
        celebrateMeet(info.big, role.name);
      }
    }
  }
  // 默认头像：浅灰渐变圆 + 细字（TA 用卡名第一个字）。
  function defaultAvatarSvg(text, c1, c2) {
    const t = escapeHtml(String(text || '?').slice(0, 1));
    return `data:image/svg+xml;utf8,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="96" height="96"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${c1}"/><stop offset="1" stop-color="${c2}"/></linearGradient></defs><circle cx="48" cy="48" r="48" fill="url(#g)"/><text x="48" y="58" text-anchor="middle" font-size="28" font-family="PingFang SC,Noto Sans CJK SC,sans-serif" fill="#f4f2f7" font-weight="300" letter-spacing="2">${t}</text></svg>`)}`;
  }
  const meetAvatar = (who, id, role) => who === 'me' ? (meetCfg.avatars.me || defaultAvatarSvg('我', '#5a5566', '#2c2933')) : (meetCfg.avatars.roles[id] || role?.avatarUrl || defaultAvatarSvg(role?.name || 'TA', '#5a5566', '#2c2933'));
  const fmtT = s => { s = Math.max(0, Math.floor(Number(s) || 0)); return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`; };
  function closeMeetPanel() { if (meetPanel) { meetPanel.remove(); meetPanel = null; } clearInterval(meetPanelTimer); meetPanelTimer = 0; meetFor = ''; }
  // 浅色小弹窗（换头像 / 编辑纪念日共用）。
  function mpSheet(inner) {
    const box = document.createElement('div'); box.style.cssText = `position:fixed;inset:0;z-index:2147483003;background:rgba(40,36,50,.28);-webkit-backdrop-filter:blur(2px);backdrop-filter:blur(2px);display:flex;align-items:center;justify-content:center;padding:18px;font-family:${MP.font}`;
    box.innerHTML = `<div style="width:min(320px,100%);background:rgba(244,242,247,.78);-webkit-backdrop-filter:blur(16px);backdrop-filter:blur(16px);border:1px solid ${MP.line};border-radius:16px;overflow:hidden;color:${MP.ink};box-shadow:0 14px 40px #0003">${inner}</div>`;
    shadow.appendChild(box); box.onclick = e => { if (e.target === box) box.remove(); }; return box;
  }
  const mpBtn = (attr, text, primary) => `<button type="button" ${attr} style="flex:1;padding:10px 0;border:0;border-top:1px solid ${MP.line};background:${primary ? 'rgba(255,255,255,.55)' : 'transparent'};color:${MP.ink};-webkit-text-fill-color:${MP.ink};font:${primary ? 600 : 400} 13px ${MP.font};letter-spacing:.08em">${text}</button>`;
  const mpHead = t => `<div style="padding:11px 14px;background:${MP.bar};border-bottom:1px solid ${MP.line};font-size:10px;letter-spacing:.28em;color:${MP.mute};text-align:center">${t}</div>`;
  const mpInput = `font-size:16px;padding:9px 11px;border-radius:10px;border:1px solid ${MP.line};background:#fff9;color:${MP.ink};-webkit-text-fill-color:${MP.ink};width:100%;box-sizing:border-box;font-family:${MP.font};color-scheme:light`;
  function openMeetPanel(id) {
    if (!id) return; closeMeetPanel(); meetPanelFor = String(id);
    const role = scannedRoles.find(r => String(r.id) === String(id)) || { id: String(id), name: '' };
    meetPanel = document.createElement('div');
    meetPanel.style.cssText = `position:fixed;top:calc(env(safe-area-inset-top,0px) + 90px);left:50%;transform:translateX(-50%);z-index:2147483001;width:min(350px,93vw);max-height:72vh;overflow-y:auto;-webkit-overflow-scrolling:touch;border-radius:18px;box-sizing:border-box;background:${MP.bg};-webkit-backdrop-filter:blur(28px) saturate(1.6) brightness(1.45);backdrop-filter:blur(28px) saturate(1.6) brightness(1.45);border:1px solid rgba(255,255,255,.55);color:${MP.ink};box-shadow:0 16px 44px rgba(30,24,45,.22),inset 0 1px 0 rgba(255,255,255,.6);font-family:${MP.font}`;
    shadow.appendChild(meetPanel);
    let lastPlaying = null;
    const render = () => {
      const evs = meetEvents(id); const pin = meetCfg.pin[id] || 'meet';
      const t = musicTracks[musicIndex]; const playing = !!(wardrobeAudio && !wardrobeAudio.paused); lastPlaying = playing;
      const meetN = meetCfg.dates[id] ? meetDays(meetCfg.dates[id].at) : 0;
      const ring = `width:66px;height:66px;border-radius:50%;padding:3px;border:1px solid ${MP.line};background:#ffffff80;box-shadow:0 2px 8px rgba(40,30,60,.12);position:relative;flex:none;cursor:pointer`;
      const img = who => `<img src="${meetAvatar(who, id, role)}" style="width:100%;height:100%;border-radius:50%;object-fit:cover;display:block;background:#2c2933">`;
      meetPanel.innerHTML = `
        <div style="display:flex;align-items:center;gap:10px;padding:10px 14px;background:${MP.bar};border-bottom:1px solid ${MP.line}">
          ${MPI.bars}<span style="width:1px;height:12px;background:${MP.line}"></span>
          <span style="flex:1;font-size:10px;letter-spacing:.3em;color:${MP.mute}">LISTEN TOGETHER</span>
          <button type="button" data-mp-close style="border:0;background:transparent;padding:4px;display:flex">${MPI.close}</button>
        </div>
        <div style="position:relative;padding:18px 18px 6px">
          <svg viewBox="0 0 300 70" preserveAspectRatio="none" style="position:absolute;left:18px;right:18px;top:52px;width:calc(100% - 36px);height:70px;pointer-events:none"><path d="M58 22 C 64 64, 110 60, 150 60 C 190 60, 236 64, 242 22" fill="none" stroke="${MP.soft}" stroke-width="1.1"/></svg>
          <div style="display:flex;align-items:center;justify-content:space-between;position:relative">
            <div data-mp-av="role" style="${ring}">${img('role')}${earbud(false)}</div>
            <div style="flex:1;min-width:0;text-align:center;padding:0 8px">
              <div style="font-size:13px;letter-spacing:.2em;color:${MP.ink};white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${t ? escapeHtml(t.title || '未命名') : 'NO SONG'}</div>
              <div style="font-size:9px;letter-spacing:.32em;color:${MP.mute};margin-top:6px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${t && t.artist ? escapeHtml(t.artist) : (meetN ? `DAY ${meetN}` : 'TOGETHER')}</div>
            </div>
            <div data-mp-av="me" style="${ring}">${img('me')}${earbud(true)}</div>
          </div>
          <div style="text-align:center;font-size:10px;letter-spacing:.14em;color:${MP.mute};margin-top:40px">${meetN ? `认识的第 ${meetN} 天，一起听着歌` : '一起听着歌'}</div>
        </div>
        <div style="display:flex;align-items:center;gap:9px;padding:8px 16px 2px">
          <span data-mp-cur style="font-size:10px;letter-spacing:.08em;color:${MP.mute};width:34px">00:00</span>
          <div data-mp-bar style="flex:1;height:14px;position:relative;cursor:pointer"><div style="position:absolute;left:0;right:0;top:6.5px;height:1px;background:${MP.line}"></div><div data-mp-fill style="position:absolute;left:0;top:6px;height:2px;background:${MP.mute};width:0"></div><div data-mp-knob style="position:absolute;top:2.5px;left:0;width:9px;height:9px;margin-left:-4.5px;border-radius:50%;background:${MP.mute}"></div></div>
          <span data-mp-dur style="font-size:10px;letter-spacing:.08em;color:${MP.mute};width:34px;text-align:right">00:00</span>
        </div>
        <div style="display:flex;align-items:center;justify-content:center;gap:28px;padding:6px 0 14px">
          <button type="button" data-mp-prev style="border:0;background:transparent;padding:6px;display:flex;opacity:.85">${MPI.prev}</button>
          <button type="button" data-mp-play style="width:46px;height:46px;border-radius:50%;border:1px solid ${MP.soft};background:#ffffff70;display:flex;align-items:center;justify-content:center;padding:0">${playing ? MPI.pause : MPI.play}</button>
          <button type="button" data-mp-next style="border:0;background:transparent;padding:6px;display:flex;opacity:.85">${MPI.next}</button>
        </div>
        ${musicTracks.length ? '' : `<div style="text-align:center;font-size:10px;letter-spacing:.08em;color:${MP.mute};margin:-6px 0 12px">在「更多 → 音乐播放器」添加歌曲后就能一起听</div>`}
        <div style="border-top:1px solid ${MP.line};padding:12px 16px 4px;display:flex;align-items:center">
          <span style="flex:1;font-size:10px;letter-spacing:.3em;color:${MP.mute}">ANNIVERSARY</span>
          <button type="button" data-mp-add style="border:1px solid ${MP.line};background:#ffffff70;border-radius:999px;padding:4px 10px;display:flex;align-items:center;gap:5px;font:400 11px ${MP.font};color:${MP.ink}!important;-webkit-text-fill-color:${MP.ink}!important;opacity:1!important;letter-spacing:.1em">${MPI.plus}新增</button>
        </div>
        <div style="padding:0 16px 10px">${evs.map((e, i) => { const n = eventInfo(e); const on = pin === e.id; return `<div data-mp-ev="${escapeHtml(e.id)}" style="display:flex;align-items:center;gap:10px;padding:11px 0;${i ? `border-top:1px solid ${MP.line}80;` : ''}cursor:pointer">
            <button type="button" data-mp-pin="${escapeHtml(e.id)}" title="显示在小标签上" style="width:16px;height:16px;border-radius:50%;border:1px solid ${on ? MP.ink : MP.soft};background:${on ? MP.ink : 'transparent'};box-shadow:${on ? 'inset 0 0 0 3px #f1eff4' : 'none'};padding:0;flex:none"></button>
            <div style="flex:1;min-width:0"><div style="font-size:13px;letter-spacing:.04em;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${escapeHtml(e.name)}</div><div style="font-size:10px;letter-spacing:.1em;color:${MP.mute};margin-top:2px">${escapeHtml(e.date.replace(/-/g, '.'))}${e.repeat === 'yearly' ? ' · 每年' : ''}</div></div>
            <div style="text-align:right;white-space:nowrap">${n.today && e.kind !== 'meet' ? `<span style="font-size:13px;letter-spacing:.2em;color:#c76f8d">今天</span>` : `<span style="font-size:10px;color:${MP.mute};letter-spacing:.1em;margin-right:4px">${n.label}</span><span style="font-size:22px;font-weight:300;letter-spacing:.02em">${n.big}</span><span style="font-size:10px;color:${MP.mute};margin-left:3px">天</span>`}</div>
          </div>`; }).join('')}</div>
        <div style="font-size:9px;letter-spacing:.12em;color:${MP.soft};text-align:center;padding:0 0 6px">点圆点选择显示在小标签上的纪念日 · 点头像可以换</div>
        <div style="text-align:center;padding:0 0 12px"><button type="button" data-mp-hide style="border:0;background:transparent;font:400 10px ${MP.font};letter-spacing:.1em;color:${MP.mute}!important;-webkit-text-fill-color:${MP.mute}!important;text-decoration:underline;padding:4px">在这个对话里不显示小标签</button></div>`;
      bind(); tick();
    };
    const tick = () => {
      if (!meetPanel) return; const a = wardrobeAudio; const fill = meetPanel.querySelector('[data-mp-fill]'); if (!fill || !a) return;
      const dur = Number.isFinite(a.duration) ? a.duration : 0; const pct = dur ? Math.min(100, a.currentTime / dur * 100) : 0;
      fill.style.width = pct + '%'; meetPanel.querySelector('[data-mp-knob]').style.left = pct + '%';
      meetPanel.querySelector('[data-mp-cur]').textContent = fmtT(a.currentTime); meetPanel.querySelector('[data-mp-dur]').textContent = fmtT(dur);
      if (lastPlaying !== !a.paused) render();
    };
    const pickAvatar = who => {
      const box = mpSheet(`${mpHead(who === 'me' ? 'MY AVATAR' : 'TA · AVATAR')}<div style="display:flex;flex-direction:column">${mpBtn('data-a', '从相册选图')}${mpBtn('data-u', '粘贴图片网址')}${mpBtn('data-r', '恢复默认')}${mpBtn('data-x', '取消')}</div><input type="file" accept="image/*" style="display:none">`);
      const done = v => { if (who === 'me') meetCfg.avatars.me = v; else if (v) meetCfg.avatars.roles[id] = v; else delete meetCfg.avatars.roles[id]; saveMeet(); box.remove(); render(); };
      const fi = box.querySelector('input'); box.querySelector('[data-a]').onclick = () => fi.click();
      fi.onchange = async () => { const f = fi.files && fi.files[0]; if (!f) return; try { done(await compressAvatarFile(f)); } catch (e) { showToast('图片读取失败：' + String(e?.message || e).slice(0, 40), 'err'); } };
      box.querySelector('[data-u]').onclick = () => { const u = (prompt('图片网址（https:// 开头）：') || '').trim(); if (/^https?:\/\//i.test(u)) done(u); };
      box.querySelector('[data-r]').onclick = () => done('');
      box.querySelector('[data-x]').onclick = () => box.remove();
    };
    const editEvent = evId => {
      const isMeet = evId === 'meet'; const list = meetCfg.events[id] || (meetCfg.events[id] = []);
      const cur = isMeet ? { name: '我们认识', date: ymd(meetCfg.dates[id]?.at || Date.now()) } : (list.find(e => e.id === evId) || { name: '', date: ymd(Date.now()), repeat: 'none' });
      const box = mpSheet(`${mpHead(evId ? (isMeet ? 'FIRST MET' : 'EDIT') : 'NEW ANNIVERSARY')}
        <div style="padding:14px;display:grid;gap:10px;font-size:12px">
          ${isMeet ? '' : `<input data-n placeholder="名字，比如：TA 的生日" value="${escapeHtml(cur.name)}" style="${mpInput}">`}
          <input data-d type="date" value="${escapeHtml(cur.date)}" style="${mpInput}">
          ${isMeet ? `<div style="color:${MP.mute};line-height:1.6;font-size:11px;letter-spacing:.04em">默认是你们最早一条聊天的日期。清空日期再保存，会恢复自动计算。</div>` : `<label style="display:flex;align-items:center;gap:8px;color:${MP.ink};letter-spacing:.04em"><input data-y type="checkbox" ${cur.repeat === 'yearly' ? 'checked' : ''} style="width:16px;height:16px;margin:0;accent-color:${MP.ink}">每年重复（生日、周年）</label>`}
        </div>
        <div style="display:flex">${evId && !isMeet ? mpBtn('data-del', '删除') : ''}${mpBtn('data-cancel', '取消')}${mpBtn('data-ok', '保存', true)}</div>`);
      box.querySelectorAll('[data-del],[data-cancel],[data-ok]').forEach((b, i) => { if (i) b.style.borderLeft = `1px solid ${MP.line}`; });
      const del = box.querySelector('[data-del]'); if (del) { del.style.color = '#b0607a'; del.onclick = () => { if (!confirm(`删除「${cur.name}」？`)) return; meetCfg.events[id] = list.filter(e => e.id !== evId); if (meetCfg.pin[id] === evId) delete meetCfg.pin[id]; saveMeet(); box.remove(); render(); meetFor = ''; updateMeetPill(); }; }
      box.querySelector('[data-cancel]').onclick = () => box.remove();
      box.querySelector('[data-ok]').onclick = () => {
        const d = box.querySelector('[data-d]').value;
        if (isMeet) { if (d) meetCfg.dates[id] = { at: Date.parse(d + 'T00:00:00'), auto: false }; else delete meetCfg.dates[id]; }
        else { const name = box.querySelector('[data-n]').value.trim(); if (!name || !d) { showToast('请填名字和日期。', 'err'); return; } const item = { id: cur.id || ('e' + Date.now().toString(36)), name: name.slice(0, 20), date: d, repeat: box.querySelector('[data-y]').checked ? 'yearly' : 'none' }; const i = list.findIndex(e => e.id === item.id); if (i >= 0) list[i] = item; else list.push(item); }
        saveMeet(); box.remove(); if (meetCfg.dates[id]) render(); else closeMeetPanel(); meetFor = ''; updateMeetPill();
      };
    };
    const bind = () => {
      const q = x => meetPanel.querySelector(x);
      meetPanel.querySelectorAll('[data-mp-av]').forEach(el => el.onclick = () => pickAvatar(el.dataset.mpAv));
      q('[data-mp-play]').onclick = async () => { if (!musicTracks.length) { showToast('先在「更多 → 音乐播放器」里加几首歌吧。', 'err'); return; } if (wardrobeAudio.paused) { if (!wardrobeAudio.src) await playMusicAt(musicIndex, true); else { try { await wardrobeAudio.play(); } catch (_) {} } } else wardrobeAudio.pause(); render(); };
      q('[data-mp-prev]').onclick = () => { if (musicTracks.length) void playMusicAt(musicMode === 'shuffle' ? randomMusicIndex() : stepMusicIndex(-1), true).then(render); };
      q('[data-mp-next]').onclick = () => { if (musicTracks.length) void playMusicAt(musicMode === 'shuffle' ? randomMusicIndex() : stepMusicIndex(1), true).then(render); };
      q('[data-mp-bar]').onclick = e => { const a = wardrobeAudio; if (!a || !Number.isFinite(a.duration)) return; const r = e.currentTarget.getBoundingClientRect(); a.currentTime = Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)) * a.duration; tick(); };
      q('[data-mp-add]').onclick = () => editEvent('');
      meetPanel.querySelectorAll('[data-mp-ev]').forEach(row => row.onclick = e => { if (e.target.closest('[data-mp-pin]')) return; editEvent(row.dataset.mpEv); });
      meetPanel.querySelectorAll('[data-mp-pin]').forEach(b => b.onclick = () => { meetCfg.pin[id] = b.dataset.mpPin; saveMeet(); meetFor = ''; updateMeetPill(); render(); });
      q('[data-mp-close]').onclick = () => { closeMeetPanel(); updateMeetPill(); };
      q('[data-mp-hide]').onclick = () => { meetCfg.hide[id] = 1; saveMeet(); closeMeetPanel(); updateMeetPill(); showToast('这个对话不再显示小标签。想恢复：更多 → 聊天辅助。', 'ok'); };
    };
    render();
    placeMeetPill();
    if (!musicTracks.length) void loadMusicState().then(() => { if (meetPanel) render(); }).catch(() => {});
    meetPanelTimer = setInterval(tick, 500);
    meetFor = ''; updateMeetPill();
  }
  async function compressAvatarFile(file) {
    const src = await new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result || '')); r.onerror = () => rej(r.error || new Error('读取失败')); r.readAsDataURL(file); });
    const img = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = () => rej(new Error('浏览器无法解码这张图片')); i.src = src; });
    const s = Math.min(img.naturalWidth || img.width, img.naturalHeight || img.height); if (!s) throw new Error('图片尺寸无效');
    const c = document.createElement('canvas'); c.width = c.height = 192; const x = c.getContext('2d');
    x.drawImage(img, ((img.naturalWidth || img.width) - s) / 2, ((img.naturalHeight || img.height) - s) / 2, s, s, 0, 0, 192, 192);
    return c.toDataURL('image/jpeg', 0.85);
  }
  function celebrateMeet(days, name) {
    const box = document.createElement('div'); box.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:2147483001;overflow:hidden';
    const emojis = ['💖', '✨', '🎉', '🌸', '💞', '⭐'];
    for (let i = 0; i < 40; i++) { const e = document.createElement('span'); e.textContent = emojis[i % emojis.length]; e.style.cssText = `position:absolute;left:${Math.random() * 100}%;top:-10%;font-size:${18 + Math.random() * 18}px;transition:transform ${2.2 + Math.random() * 1.6}s cubic-bezier(.2,.6,.4,1),opacity 3.5s;`; box.appendChild(e); requestAnimationFrame(() => requestAnimationFrame(() => { e.style.transform = `translate(${(Math.random() - .5) * 120}px, ${window.innerHeight * 1.2}px) rotate(${Math.random() * 360}deg)`; e.style.opacity = '0.2'; })); }
    shadow.appendChild(box); setTimeout(() => box.remove(), 4200);
    showToast(`🎉 今天是你和 ${name || 'TA'} 认识的第 ${days} 天！`, 'ok');
  }
  function updateChatTools() {
    const roleId = currentChatRoleId();
    if (chatToolsBar) chatToolsBar.style.display = roleId && chatScrollButtonsOn ? 'flex' : 'none';
    if (roleId || chatBgAppliedTo) applyChatBackground();
    if (roleId || chatFontAppliedTo) applyChatFont();
    try { updateMeetPill(); } catch (_) {}
    try { applySkin(); } catch (_) {}
    try { updateSleepMode(false); } catch (_) {}
  }
  const CHAT_SCROLL_BUTTONS_KEY = 'mufycard_chat_scroll_buttons_v1';
  let chatScrollButtonsOn = false;
  try { chatScrollButtonsOn = W.localStorage.getItem(CHAT_SCROLL_BUTTONS_KEY) === '1'; } catch (_) {}
  async function loadChatScrollSetting() {
    try { const v = await persistentReadAsync(CHAT_SCROLL_BUTTONS_KEY, null); if (v === '1' || v === '0') chatScrollButtonsOn = v === '1'; } catch (_) {}
  }
  function setChatScrollButtons(on) {
    chatScrollButtonsOn = Boolean(on);
    const v = chatScrollButtonsOn ? '1' : '0';
    try { W.localStorage.setItem(CHAT_SCROLL_BUTTONS_KEY, v); } catch (_) {}
    void persistentWrite(CHAT_SCROLL_BUTTONS_KEY, v);
    updateChatTools();
  }
  async function setChatBackground(roleId, kind, value) {
    chatBackgrounds[roleId] = { kind, value, updatedAt: Date.now() };
    if (await saveChatBackgrounds()) { applyChatBackground(true); showToast('聊天背景已设置。', 'ok'); return true; }
    return false;
  }
  async function removeChatBackground(roleId) {
    delete chatBackgrounds[roleId];
    if (await saveChatBackgrounds()) { applyChatBackground(true); showToast('已移除聊天背景。', 'ok'); return true; }
    return false;
  }
  function chatRoleName(roleId) { const r = scannedRoles.find(x => String(x.id) === String(roleId)); return r?.name || `角色 ${roleId}`; }
  let chatAssistTarget = '', chatAssistQuery = '';
  function bindChatFontControls(page) {
    const q = sel => page.querySelector(sel);
    const preset = q('#ca-font-preset'), size = q('#ca-font-size'), lh = q('#ca-font-lh'), color = q('#ca-font-color'), colorOn = q('#ca-font-color-on'), prev = q('#ca-font-preview');
    let sync = () => {
      preset.value = chatFont.preset || ''; size.value = chatFont.size || 0; lh.value = chatFont.lineHeight || 0;
      q('#ca-font-size-v').textContent = chatFont.size ? `${chatFont.size}px` : '默认'; q('#ca-font-lh-v').textContent = chatFont.lineHeight ? String(chatFont.lineHeight) : '默认';
      if (chatFont.color) color.value = chatFont.color; colorOn.checked = Boolean(chatFont.color);
      q('#ca-font-name').textContent = chatFont.fileName ? `已导入：${chatFont.fileName}` : '';
      const fam = chatFont.preset === 'custom' ? (chatFontFace ? `"${CHAT_FONT_FAMILY}",sans-serif` : '') : (CHAT_FONT_STACKS[chatFont.preset] || '');
      prev.style.fontFamily = fam; prev.style.fontSize = chatFont.size ? `${chatFont.size}px` : '14px'; prev.style.lineHeight = chatFont.lineHeight ? String(chatFont.lineHeight) : ''; prev.style.color = chatFont.color || '';
    };
    sync();
    preset.onchange = async () => {
      if (preset.value === 'custom' && !chatFontFace) { const ok = await loadCustomChatFont(); if (!ok) { showToast('还没有导入字体，请先点「导入字体文件」或粘贴链接。', 'err'); preset.value = chatFont.preset || ''; return; } }
      chatFont.preset = preset.value; saveChatFontSetting(); sync();
    };
    size.oninput = () => { const v = Number(size.value); chatFont.size = v >= 10 ? v : 0; sync(); };
    size.onchange = () => { saveChatFontSetting(); };
    lh.oninput = () => { const v = Math.round(Number(lh.value) * 10) / 10; chatFont.lineHeight = v >= 1 ? v : 0; sync(); };
    lh.onchange = () => { saveChatFontSetting(); };
    color.oninput = () => { if (colorOn.checked) { chatFont.color = color.value; sync(); } };
    color.onchange = () => { if (colorOn.checked) { chatFont.color = color.value; saveChatFontSetting(); sync(); } };
    colorOn.onchange = () => { chatFont.color = colorOn.checked ? color.value : ''; saveChatFontSetting(); sync(); };
    const input = q('#ca-font-input');
    q('#ca-font-file').onclick = () => input.click();
    input.onchange = async () => {
      const f = input.files && input.files[0]; input.value = ''; if (!f) return;
      if (f.size > 40 * 1024 * 1024) { showToast('字体文件太大（超过 40MB）。', 'err'); return; }
      q('#ca-font-name').textContent = '正在导入…';
      try { await storeCustomChatFont(f.name, await f.arrayBuffer()); showToast(`已导入字体：${f.name}`, 'ok'); } catch (e) { showToast('导入失败：' + (e?.message || '不是有效的字体文件'), 'err'); }
      sync();
    };
    q('#ca-font-url-go').onclick = async () => {
      const url = q('#ca-font-url').value.trim(); if (!/^https?:\/\//i.test(url)) { showToast('请粘贴以 http 开头的字体文件链接。', 'err'); return; }
      const btn = q('#ca-font-url-go'); btn.disabled = true; btn.textContent = '下载中…';
      try { const buf = await downloadFontByUrl(url); const name = decodeURIComponent(url.split('?')[0].split('/').pop() || '网络字体'); await storeCustomChatFont(name, buf); q('#ca-font-url').value = ''; showToast(`已导入字体：${name}`, 'ok'); }
      catch (e) { showToast('导入失败：' + (e?.message || e) + '（需要是字体文件本身的直链，不是网页）', 'err'); }
      btn.disabled = false; btn.textContent = '导入'; sync();
    };
    // 预设列表
    const renderPresets = () => {
      const box = q('#ca-fp-list'); if (!box) return;
      const same = p => p.preset === chatFont.preset && (p.size || 0) === (chatFont.size || 0) && (p.lineHeight || 0) === (chatFont.lineHeight || 0) && (p.color || '') === (chatFont.color || '') && (p.preset !== 'custom' || (p.fontId || '') === (chatFont.fontId || ''));
      box.innerHTML = chatFontPresets.length ? chatFontPresets.map((p, i) => `<span style="display:inline-flex;align-items:center;border:1px solid ${same(p) ? '#a99cf5' : 'var(--border)'};border-radius:999px;overflow:hidden;background:${same(p) ? '#3d3566' : 'transparent'}"><button type="button" data-fp-use="${i}" style="border:0;border-radius:0;background:transparent;padding:5px 10px">${same(p) ? '✓ ' : ''}${escapeHtml(p.name)}</button><button type="button" data-fp-ren="${i}" title="改名" style="border:0;border-radius:0;background:transparent;padding:5px 6px">✎</button><button type="button" data-fp-del="${i}" title="删除" style="border:0;border-radius:0;background:transparent;padding:5px 8px 5px 4px">×</button></span>`).join('') : '<small style="color:var(--dim);font-size:11px">还没有预设。调好字体后点右上角保存，之后点名字就能切换。</small>';
      box.querySelectorAll('[data-fp-use]').forEach(b => b.onclick = async () => {
        const p = chatFontPresets[Number(b.dataset.fpUse)]; if (!p) return;
        chatFont = { ...chatFont, preset: p.preset || '', size: p.size || 0, lineHeight: p.lineHeight || 0, color: p.color || '', fontId: p.fontId || '', fileName: p.fileName || chatFont.fileName };
        if (chatFont.preset === 'custom') { const ok = await loadCustomChatFont(); if (!ok) { showToast('这个预设用的字体文件找不到了，请重新导入。', 'err'); } }
        saveChatFontSetting(); sync(); renderPresets(); showToast(`已切换到「${p.name}」`, 'ok');
      });
      box.querySelectorAll('[data-fp-ren]').forEach(b => b.onclick = () => { const p = chatFontPresets[Number(b.dataset.fpRen)]; if (!p) return; const n = (prompt('新名字：', p.name) || '').trim(); if (!n) return; p.name = n.slice(0, 20); saveChatFontPresets(); renderPresets(); });
      box.querySelectorAll('[data-fp-del]').forEach(b => b.onclick = () => { const p = chatFontPresets[Number(b.dataset.fpDel)]; if (!p || !confirm(`删除预设「${p.name}」？`)) return; chatFontPresets.splice(Number(b.dataset.fpDel), 1); saveChatFontPresets(); renderPresets(); });
    };
    q('#ca-fp-save').onclick = () => {
      const def = chatFont.preset === 'custom' ? (chatFont.fileName || '导入字体').replace(/\.(ttf|otf|woff2?)$/i, '') : (CHAT_FONT_PRESETS.find(x => x[0] === chatFont.preset)?.[1] || '默认').split(/[（ /]/)[0];
      const name = (prompt('给这套字体设置起个名字：', def) || '').trim(); if (!name) return;
      const item = { name: name.slice(0, 20), preset: chatFont.preset || '', size: chatFont.size || 0, lineHeight: chatFont.lineHeight || 0, color: chatFont.color || '', fontId: chatFont.preset === 'custom' ? (chatFont.fontId || '') : '', fileName: chatFont.preset === 'custom' ? chatFont.fileName : '' };
      const i = chatFontPresets.findIndex(p => p.name === item.name);
      if (i >= 0) { if (!confirm(`已经有叫「${item.name}」的预设，覆盖它吗？`)) return; chatFontPresets[i] = item; } else chatFontPresets.push(item);
      saveChatFontPresets(); renderPresets(); showToast(`已保存预设「${item.name}」`, 'ok');
    };
    const syncOrig = sync; sync = () => { syncOrig(); renderPresets(); };
    renderPresets();
    q('#ca-font-reset').onclick = () => { chatFont = { preset: '', size: 0, lineHeight: 0, color: '', fileName: chatFont.fileName, fontId: chatFont.fontId }; saveChatFontSetting(); sync(); showToast('聊天字体已恢复默认。', 'ok'); };
  }
  function openChatAssistPage() {
    chatAssistTarget = currentChatRoleId() || chatAssistTarget;
    chatAssistQuery = '';
    const pg = panel.querySelector('#wardrobe-page'); if (pg) pg.innerHTML = '';
    renderChatAssistPage();
  }
  function renderChatAssistPage() {
    const page = panel.querySelector('#wardrobe-page');
    ['roles-toolbar', 'archive-toolbar', 'mask-toolbar', 'list-container'].forEach(id => { const el = panel.querySelector('#' + id); if (el) el.style.display = 'none'; });
    panel.querySelector('#more-page').classList.remove('active'); page.classList.add('active');
    panel.querySelectorAll('.tab-btn').forEach(b => b.classList.toggle('active', b.id === 'tab-more'));
    if (!page.querySelector('#chat-assist-root')) {
      const box = 'border:1px solid var(--border);border-radius:10px;background:#ffffff06;padding:10px;margin:8px;display:grid;gap:8px';
      page.innerHTML = `<div id="chat-assist-root" style="display:contents"><div class="wardrobe-head"><button id="ca-back" type="button">← 返回</button><strong>💬 聊天辅助</strong><span></span></div>
        <div style="flex:1;min-height:0;overflow-y:auto;-webkit-overflow-scrolling:touch;padding-bottom:12px">
        <section style="${box}"><label style="display:flex;align-items:center;justify-content:space-between;gap:10px;font-size:13px"><span>一键回顶 / 回底<small style="display:block;color:var(--dim);font-size:11px;margin-top:2px">打开后，网站聊天页右下角会出现 ⤒ 回顶、⤓ 回底 两个按钮</small></span><input id="ca-scroll" type="checkbox" style="width:22px;height:22px;flex:0 0 auto"></label></section>
        <section style="${box}" id="ca-font"><strong style="font-size:13px">🔤 聊天字体<small style="font-weight:400;color:var(--dim);font-size:11px"> · 所有聊天都用，只改消息文字</small></strong>
          <div style="display:grid;gap:5px"><div style="display:flex;align-items:center;gap:6px"><span style="font-size:12px;flex:1">我的预设</span><button type="button" id="ca-fp-save">＋ 把当前设置存为预设</button></div><div id="ca-fp-list" style="display:flex;flex-wrap:wrap;gap:6px"></div></div>
          <label style="display:grid;gap:4px;font-size:12px">字体样式<select id="ca-font-preset" style="font-size:16px">${CHAT_FONT_PRESETS.map(([v, t]) => `<option value="${v}">${t}</option>`).join('')}</select></label>
          <small style="color:var(--dim);font-size:11px;line-height:1.5">楷体、圆体、仿宋要手机里本来有这个字体才会变（安卓多数没有）；没变的话可以导入字体文件。</small>
          <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center"><button type="button" id="ca-font-file">导入字体文件</button><input type="file" id="ca-font-input" accept=".ttf,.otf,.woff,.woff2,font/ttf,font/otf,font/woff,font/woff2,application/x-font-ttf,application/font-woff" style="display:none"><span id="ca-font-name" style="font-size:11px;color:var(--dim);overflow-wrap:anywhere"></span></div>
          <div style="display:flex;gap:6px"><input id="ca-font-url" type="url" placeholder="或粘贴字体文件链接（.ttf/.otf/.woff）" style="flex:1;min-width:0;font-size:16px"><button type="button" id="ca-font-url-go">导入</button></div>
          <label style="display:grid;gap:4px;font-size:12px"><span>字号 <b id="ca-font-size-v"></b></span><input id="ca-font-size" type="range" min="0" max="28" step="1"></label>
          <label style="display:grid;gap:4px;font-size:12px"><span>行距 <b id="ca-font-lh-v"></b></span><input id="ca-font-lh" type="range" min="0" max="2.6" step="0.1"></label>
          <div style="display:flex;align-items:center;gap:8px;font-size:12px"><span>字色</span><input id="ca-font-color" type="color" value="#ffffff" style="width:44px;height:30px;padding:0;border:0;background:none"><label style="display:flex;align-items:center;gap:4px"><input id="ca-font-color-on" type="checkbox">使用这个颜色</label></div>
          <div id="ca-font-preview" style="border:1px dashed var(--border);border-radius:8px;padding:8px;font-size:14px">预览：他低头看了你一眼，笑着说「今天也辛苦了」。</div>
          <button type="button" id="ca-font-reset">全部恢复默认</button>
        </section>
        <section style="${box}" id="ca-sleep"><strong style="font-size:13px">🌙 睡前模式</strong>
          <label style="display:flex;align-items:center;gap:8px;font-size:12px"><input type="checkbox" id="ca-sl-on" style="width:20px;height:20px">开启：到时间后聊天页自动变暗，并定时提醒睡觉</label>
          <div style="display:flex;gap:8px;align-items:center;font-size:12px">从 <input id="ca-sl-start" type="time" style="font-size:16px"> 到 <input id="ca-sl-end" type="time" style="font-size:16px"></div>
          <label style="display:grid;gap:4px;font-size:12px"><span>变暗程度 <b id="ca-sl-dim-v"></b></span><input id="ca-sl-dim" type="range" min="0" max="0.7" step="0.05"></label>
          <label style="display:flex;align-items:center;gap:8px;font-size:12px"><input type="checkbox" id="ca-sl-warm" style="width:18px;height:18px">暖色护眼（偏黄，像夜灯）</label>
          <label style="display:flex;align-items:center;gap:8px;font-size:12px">每隔 <select id="ca-sl-remind" style="font-size:16px"><option value="0">不提醒</option><option value="15">15 分钟</option><option value="30">30 分钟</option><option value="60">1 小时</option></select> 提醒一次</label>
          <button type="button" id="ca-sl-preview">预览 5 秒</button>
        </section>
        <section style="${box}" id="ca-meet"><strong style="font-size:13px">💞 相识纪念日</strong>
          <label style="display:flex;align-items:center;gap:8px;font-size:12px"><input type="checkbox" id="ca-meet-on" style="width:20px;height:20px">在聊天页上方显示「和 TA 认识的第 N 天」小标签</label><button type="button" id="ca-meet-unhide" hidden style="justify-self:start;padding:4px 9px;font-size:11px;border-radius:7px"></button>
          <small style="color:var(--dim);font-size:11px;line-height:1.5">点聊天页上的小标签会展开：上面是「一起听歌」（两个头像连着耳机，点头像可以换），下面是纪念日（像倒数日一样，可以自己加生日、周年等，📌 选哪个显示在小标签上）。相识日期默认从最早的聊天记录算出来。</small>
        </section>
        <section style="${box}" id="ca-export-sec"><strong style="font-size:13px">📥 导出聊天记录</strong>
          <small style="color:var(--dim);font-size:11px">导出当前打开的这张卡的对话和存档；其他卡在「角色存档」页每张卡下面也能导出。</small>
          <button type="button" id="ca-export-cur">📥 导出当前这张卡的聊天</button>
        </section>
        <section style="${box}"><strong style="font-size:13px">🖼 聊天背景</strong>
          <div id="ca-current"></div>
          <div id="ca-target"></div>
          <details id="ca-other" style="font-size:12px"><summary style="cursor:pointer;color:var(--dim);padding:4px 0">给其他角色卡设置背景…</summary>
            <div style="display:grid;gap:6px;margin-top:6px"><input id="ca-role-search" type="search" autocomplete="off" placeholder="搜索角色卡名字" style="font-size:16px;min-width:0">
            <div id="ca-role-results" style="display:grid;gap:4px;max-height:200px;overflow:auto"></div></div>
          </details>
        </section>
        <section style="${box}"><strong style="font-size:13px">📋 已设置背景的卡</strong><div id="ca-list" style="display:grid;gap:6px"></div></section></div></div>`;
      page.querySelector('#ca-back').onclick = showMorePage;
      bindChatFontControls(page);
      { let openSet = {}; try { openSet = JSON.parse(W.localStorage.getItem('mufycard_ca_open_v1') || '{}') || {}; } catch (_) {}
        page.querySelectorAll('#chat-assist-root section').forEach(sec => { const t = sec.querySelector(':scope > strong'); if (!t) return; const key = (t.childNodes[0]?.textContent || t.textContent).trim().slice(0, 12); if (!openSet[key]) sec.classList.add('ca-collapsed');
          t.addEventListener('click', () => { sec.classList.toggle('ca-collapsed'); openSet[key] = !sec.classList.contains('ca-collapsed'); try { W.localStorage.setItem('mufycard_ca_open_v1', JSON.stringify(openSet)); } catch (_) {} }); }); }
      { const g = id => page.querySelector(id); g('#ca-sl-on').checked = !!sleepCfg.on; g('#ca-sl-start').value = sleepCfg.start; g('#ca-sl-end').value = sleepCfg.end; g('#ca-sl-dim').value = sleepCfg.dim; g('#ca-sl-warm').checked = !!sleepCfg.warm; g('#ca-sl-remind').value = String(sleepCfg.remind);
        const dimV = () => { g('#ca-sl-dim-v').textContent = `${Math.round(sleepCfg.dim * 100)}%`; }; dimV();
        g('#ca-sl-on').onchange = e => { sleepCfg.on = e.target.checked; saveSleep(); };
        g('#ca-sl-start').onchange = e => { sleepCfg.start = e.target.value || '23:30'; saveSleep(); };
        g('#ca-sl-end').onchange = e => { sleepCfg.end = e.target.value || '07:00'; saveSleep(); };
        g('#ca-sl-dim').oninput = e => { sleepCfg.dim = Number(e.target.value); dimV(); }; g('#ca-sl-dim').onchange = () => saveSleep();
        g('#ca-sl-warm').onchange = e => { sleepCfg.warm = e.target.checked; saveSleep(); };
        g('#ca-sl-remind').onchange = e => { sleepCfg.remind = Number(e.target.value); saveSleep(); };
        g('#ca-sl-preview').onclick = () => { if (!currentChatRoleId()) { showToast('在聊天页才能预览。', 'err'); return; } const was = sleepCfg.on; sleepCfg.on = true; sleepCfg._preview = true; updateSleepMode(true); setTimeout(() => { delete sleepCfg._preview; sleepCfg.on = was; updateSleepMode(true); }, 5000); }; }
      { const m = page.querySelector('#ca-meet-on'); m.checked = !!meetCfg.on; m.onchange = () => { meetCfg.on = m.checked; saveMeet(); updateMeetPill(); };
        const hb = page.querySelector('#ca-meet-unhide'); const hn = Object.keys(meetCfg.hide || {}).length;
        if (hb) { hb.hidden = !hn; hb.textContent = `有 ${hn} 个对话不显示小标签 · 全部恢复`; hb.onclick = () => { meetCfg.hide = {}; saveMeet(); hb.hidden = true; meetFor = ''; updateMeetPill(); showToast('已恢复。', 'ok'); }; } }
      page.querySelector('#ca-export-cur').onclick = () => { const id = currentChatRoleId(); if (!id) { showToast('先打开一张卡的聊天页，再点这里。', 'err'); return; } const r = scannedRoles.find(x => String(x.id) === String(id)) || { id: String(id), name: (document.title || '').replace(/\s*[-|–].*$/, '') || '当前角色' }; void openChatExportDialog(r); };
      const sw = page.querySelector('#ca-scroll'); sw.checked = chatScrollButtonsOn;
      sw.onchange = () => { setChatScrollButtons(sw.checked); showToast(sw.checked ? '已打开一键回顶/回底。' : '已关闭一键回顶/回底。', 'ok'); };
      const search = page.querySelector('#ca-role-search');
      let composing = false;
      search.addEventListener('compositionstart', () => { composing = true; });
      search.addEventListener('compositionend', () => { composing = false; chatAssistQuery = search.value; renderChatAssistParts(); });
      search.addEventListener('input', () => { if (composing) return; chatAssistQuery = search.value; renderChatAssistParts(); });
      page.querySelector('#chat-assist-root').addEventListener('click', e => { const b = e.target.closest('[data-ca-pick]'); if (!b) return; chatAssistTarget = b.dataset.caPick; chatAssistQuery = ''; search.value = ''; const other = page.querySelector('#ca-other'); if (other && b.closest('#ca-other')) other.open = false; renderChatAssistParts(); });
      page.querySelector('#ca-list').addEventListener('click', async e => {
        const pick = e.target.closest('[data-ca-edit]'), del = e.target.closest('[data-ca-remove]');
        if (pick) { chatAssistTarget = pick.dataset.caEdit; renderChatAssistParts(); page.querySelector('#ca-target')?.scrollIntoView({ block: 'nearest' }); }
        if (del && confirm(`删除「${chatRoleName(del.dataset.caRemove)}」的聊天背景？`)) { if (await removeChatBackground(del.dataset.caRemove)) renderChatAssistParts(); }
      });
    }
    renderChatAssistParts();
  }
  function renderChatAssistParts() {
    const page = panel.querySelector('#wardrobe-page'); const results = page.querySelector('#ca-role-results'); if (!results) return;
    const q = chatAssistQuery.trim().toLocaleLowerCase();
    const current = currentChatRoleId();
    // 当前角色卡：在聊天页打开时直接选好，不用搜索。
    const curBox = page.querySelector('#ca-current');
    curBox.innerHTML = current
      ? `<button type="button" data-ca-pick="${escapeHtml(current)}" style="width:100%;text-align:left;font-size:13px;padding:9px 10px;${chatAssistTarget === current ? 'border-color:#b7a1f2;background:#51458f;' : ''}overflow-wrap:anywhere">💬 当前角色卡：<b>${escapeHtml(chatRoleName(current))}</b>${chatAssistTarget === current ? '（已选）' : ''}</button>`
      : `<div style="font-size:12px;color:var(--dim);line-height:1.5">先打开要设置背景的那个角色的聊天页，再来这里，就会自动选好「当前角色卡」。</div>`;
    const recent = scannedRoles.filter(r => !roleIsDeleted(r) && (r.lastSessionId || roleHasChatHistory(r))).slice(0, 8);
    const matches = q ? scannedRoles.filter(r => !roleIsDeleted(r) && (String(r.name || '').toLocaleLowerCase().includes(q) || String(r.id) === q)).slice(0, 30) : recent;
    const pickBtn = (id, label) => `<button type="button" data-ca-pick="${escapeHtml(id)}" style="text-align:left;font-size:12px;padding:6px 8px;overflow-wrap:anywhere">${label}</button>`;
    results.innerHTML = (!q && recent.length ? '<div style="font-size:11px;color:var(--dim)">最近聊过的：</div>' : '') +
      matches.map(r => pickBtn(String(r.id), escapeHtml(r.name || `角色 ${r.id}`))).join('') +
      (q && !matches.length ? `<div style="font-size:12px;color:var(--dim)">没有找到。${scannedRoles.length ? '' : '请先在「角色卡」页扫描一次。'}</div>` : '');
    const target = page.querySelector('#ca-target');
    if (!chatAssistTarget) { target.innerHTML = `<div style="font-size:12px;color:var(--dim)">还没有选择角色卡。</div>`; }
    else {
      const bg = chatBackgrounds[chatAssistTarget];
      target.innerHTML = `<div style="font-size:12px;margin:8px 0 6px;overflow-wrap:anywhere">正在设置：<b>${escapeHtml(chatRoleName(chatAssistTarget))}</b></div>
        <div style="position:relative;height:120px;border:1px solid var(--border);border-radius:8px;background:#ffffff08 center/cover no-repeat;${bg?.value ? `background-image:${escapeHtml(cssUrl(bg.value))};` : ''}display:flex;align-items:center;justify-content:center;font-size:12px;color:var(--dim)">${bg?.value ? `<button type="button" data-ca-clear style="position:absolute;top:6px;right:6px;background:#000000b3;border-color:#ff9aa8;color:#ffd5db">🗑 删除背景</button>` : '这张卡还没有背景'}</div>
        <div style="display:grid;gap:8px;margin-top:8px"><button type="button" data-ca-file>${bg ? '换一张（从相册选图）' : '从相册选图'}</button>
        <div style="display:flex;gap:6px"><input data-ca-url type="url" inputmode="url" placeholder="或粘贴图片网址 https://…" value="${bg?.kind === 'url' ? escapeHtml(bg.value) : ''}" style="flex:1;min-width:0;font-size:16px"><button type="button" data-ca-apply>使用</button></div></div>`;
      const roleId = chatAssistTarget;
      attachDirectFilePicker(target.querySelector('[data-ca-file]'), async file => {
        if (!/^image\//i.test(file.type || '') && !/\.(jpe?g|png|gif|webp|heic|heif|bmp)$/i.test(file.name || '')) throw new Error('请选择图片文件');
        showToast('正在处理图片…');
        const buffer = await readFileBufferRobust(file);
        const dataUrl = await compressWardrobeImageBytes(new Uint8Array(buffer), file.type || 'image/jpeg', '', 1600);
        if (await setChatBackground(roleId, 'image', dataUrl)) renderChatAssistParts();
      }, 'image/*');
      target.querySelector('[data-ca-apply]').onclick = async () => {
        const url = target.querySelector('[data-ca-url]').value.trim();
        if (!/^https?:\/\/\S+$/i.test(url)) { showToast('请填写以 http:// 或 https:// 开头的图片网址。', 'err'); return; }
        if (await setChatBackground(roleId, 'url', url)) renderChatAssistParts();
      };
      const clearBtn = target.querySelector('[data-ca-clear]');
      if (clearBtn) clearBtn.onclick = async () => { if (!confirm(`删除「${chatRoleName(roleId)}」的聊天背景？`)) return; if (await removeChatBackground(roleId)) renderChatAssistParts(); };
    }
    const ids = Object.keys(chatBackgrounds).sort((a, b) => (chatBackgrounds[b]?.updatedAt || 0) - (chatBackgrounds[a]?.updatedAt || 0));
    page.querySelector('#ca-list').innerHTML = ids.length ? ids.map(id => `<div style="display:flex;align-items:center;gap:8px"><div style="width:38px;height:38px;flex:0 0 38px;border-radius:6px;background:#ffffff10 center/cover no-repeat;background-image:${escapeHtml(cssUrl(chatBackgrounds[id].value))}"></div><span style="flex:1;min-width:0;font-size:12px;overflow-wrap:anywhere">${escapeHtml(chatRoleName(id))}</span><button type="button" data-ca-edit="${escapeHtml(id)}">修改</button><button type="button" data-ca-remove="${escapeHtml(id)}">🗑 删除</button></div>`).join('') : '<div style="font-size:12px;color:var(--dim)">还没有。</div>';
  }
  // ---- 搜索结果跳转后：自动往上翻，找到那句话并高亮 ----
  async function locateChatJumpTarget() {
    let t = null;
    try { t = JSON.parse(W.sessionStorage.getItem('mufycard_chat_jump_target') || 'null'); } catch (_) {}
    if (!t || !t.keyword) return;
    if (currentChatRoleId() !== t.roleId || Date.now() - (t.at || 0) > 10 * 60 * 1000) return;
    try { W.sessionStorage.removeItem('mufycard_chat_jump_target'); } catch (_) {}
    const bar = document.createElement('div');
    bar.style.cssText = 'position:fixed;left:50%;top:calc(10px + env(safe-area-inset-top, 0px));transform:translateX(-50%);z-index:2147483646;max-width:92vw;display:flex;align-items:center;gap:8px;padding:8px 12px;border-radius:10px;background:#1e1e24e6;color:#f0f0f5;font-size:12px;line-height:1.45;box-shadow:0 4px 16px #0006;border:1px solid #6558a5';
    const text = document.createElement('span'); const btn = document.createElement('button');
    btn.type = 'button'; btn.textContent = '取消'; btn.style.cssText = 'flex:0 0 auto;border:1px solid #6558a5;border-radius:7px;background:#3b326c;color:#fff;padding:4px 9px;font-size:11px';
    bar.append(text, btn); shadow.appendChild(bar);
    let cancelled = false; btn.onclick = () => { cancelled = true; bar.remove(); };
    const done = (msg, ms = 8000) => { text.textContent = msg; btn.textContent = '×'; btn.onclick = () => bar.remove(); setTimeout(() => bar.remove(), ms); };
    const norm = x => String(x || '').replace(/\s+/g, ' ').toLocaleLowerCase();
    const kw = norm(t.keyword), withBefore = norm(t.before + t.keyword), withAfter = norm(t.keyword + t.after);
    const find = strict => {
      const area = findChatArea() || document.body;
      const walker = document.createTreeWalker(area, NodeFilter.SHOW_TEXT);
      let node, loose = null;
      while ((node = walker.nextNode())) {
        if (!node.nodeValue || !norm(node.nodeValue).includes(kw)) continue;
        let el = node.parentElement;
        if (!loose) loose = el;
        for (let k = 0; k < 6 && el && el !== area; k++) { const txt = norm(el.textContent); if ((t.before && txt.includes(withBefore)) || (t.after && txt.includes(withAfter))) return el; el = el.parentElement; }
      }
      return strict ? null : loose;
    };
    const highlight = el => {
      let style = document.getElementById('mufycard-jump-style');
      if (!style) { style = document.createElement('style'); style.id = 'mufycard-jump-style'; style.textContent = '.mufycard-jump-hit{outline:3px solid #b7a1f2!important;outline-offset:3px!important;border-radius:6px!important;background-color:rgba(183,161,242,.18)!important;transition:outline-color .4s}'; (document.head || document.documentElement).appendChild(style); }
      try { el.scrollIntoView({ block: 'center', behavior: 'smooth' }); } catch (_) { el.scrollIntoView(); }
      el.classList.add('mufycard-jump-hit'); setTimeout(() => el.classList.remove('mufycard-jump-hit'), 6000);
    };
    const archiveNote = t.isArchive ? ' 正在查看存档：刷新或重新进入会回到当前对话；在这里继续发消息可能会写进这个存档。' : '';
    text.textContent = '正在定位到搜索的句子…';
    for (let i = 0; i < 25 && !cancelled; i++) { if (findChatScroller()) break; await sleep(400); }
    let unchanged = 0, round = 0;
    while (!cancelled && round < 80) {
      const el = find(true);
      if (el) { highlight(el); done('✓ 已定位到这句话。' + archiveNote, t.isArchive ? 12000 : 5000); return; }
      const sc = findChatScroller();
      if (!sc) break;
      const before = sc.scrollHeight;
      sc.scrollTop = 0; round++;
      text.textContent = `正在定位…已往上加载 ${round} 次（消息多的话会久一点）`;
      await sleep(1300);
      if (sc.scrollHeight <= before + 5) { unchanged++; if (unchanged >= 4) break; } else unchanged = 0;
    }
    if (cancelled) return;
    const loose = find(false);
    if (loose) { highlight(loose); done('已定位到关键词（这句话可能有多处，显示的是找到的第一处）。' + archiveNote, 10000); }
    else done('没找到这句话：可能在更早的消息里，网站没有再加载。' + archiveNote, 10000);
  }
  function initChatTools() {
    const bar = document.createElement('div');
    bar.id = 'chat-tools';
    bar.style.cssText = 'position:fixed;right:8px;bottom:calc(150px + env(safe-area-inset-bottom, 0px));z-index:2147483641;display:none;flex-direction:column;gap:8px;';
    const mk = (label, title, fn) => { const b = document.createElement('button'); b.type = 'button'; b.textContent = label; b.title = title; b.setAttribute('aria-label', title);
      b.style.cssText = 'width:36px;height:36px;border-radius:50%;border:1px solid #ffffff40;background:#1e1e24b3;color:#fff;font-size:16px;line-height:1;padding:0;cursor:pointer;-webkit-tap-highlight-color:transparent;touch-action:manipulation;';
      b.addEventListener('click', e => { e.preventDefault(); e.stopPropagation(); fn(); }); return b; };
    bar.append(mk('⤒', '回到顶部', () => scrollChatTo('top')), mk('⤓', '回到底部', () => scrollChatTo('bottom')));
    shadow.appendChild(bar); chatToolsBar = bar;
    void Promise.all([loadChatBackgrounds(), loadChatScrollSetting(), loadChatFontSetting()]).then(() => updateChatTools());
    setTimeout(() => { void locateChatJumpTarget(); }, 1200);
    // 网站是单页应用：切换聊天时地址变化但页面不刷新，定时检查地址与消息区域。
    let lastHref = location.href;
    setInterval(() => { if (location.href !== lastHref) { lastHref = location.href; chatScroller = null; chatArea = null; chatFontSig = ''; } updateChatTools(); }, 1000);
    W.addEventListener('popstate', () => { chatScroller = null; chatArea = null; updateChatTools(); });
  }
  const MUFYCARD_VERSION = '4.4.2';
  // ================= 4.3.8 v7：面板主题（经典深色 / 磨砂 / 终端） =================
  const PANEL_THEME_KEY = 'mufycard_panel_theme_v1';
  const PANEL_THEMES = [['classic', '经典深色', '原来的深色面板'], ['mist', '磨砂', '半透明浅灰磨砂玻璃、细线、字距拉开'], ['term', '终端', '近黑底 + 柔和荧光绿等宽字']];
  // 面板里所有「卡片 / 按钮 / 输入框」这类有底色的东西，统一换底色。
  const THEME_SURF = ['button', 'input', 'select', 'textarea', '.row', '.report-item', '.wardrobe-detail', '.wardrobe-card', '.archive-card', '.archive-entry', '.archive-list', '.mask-card', '.mask-form', '.mask-remark', '.chat-results', '.chat-hit', '.command-card', '.more-entry', '.tab-btn', '.search-box', '.toast', '.avatar-cat', '.wardrobe-music', '.wardrobe-noimg', 'section', 'details', '.author-public-card img', '.wardrobe-thumb'];
  // 内联写死的深色底（#1xxxxx / #2xxxxx / #3xxxxx / #ffffff0x 半透明白）
  const THEME_INLINE = ['[style*="background:#1"]', '[style*="background:#2"]', '[style*="background:#3"]', '[style*="background: #1"]', '[style*="background: #2"]', '[style*="background: #3"]', '[style*="background:#ffffff0"]', '[style*="background:#ffffff1"]', '[style*="background:#5"]', '[style*="background:#0"]'];
  const T_SEL = (t, list) => list.map(x => `:host([data-theme="${t}"]) #panel ${x}`).join(',');
  const PANEL_THEME_CSS = `
  /* ---------- 磨砂：真正透一点的毛玻璃，靠背景提亮 + 强模糊保证字看得清 ---------- */
  :host([data-theme="mist"]) { color-scheme: light; }
  :host([data-theme="mist"]) #panel { --bg: rgba(246,244,249,.94); --fg: #211d2a; --dim: #4a4458; --border: rgba(42,37,53,.16); --accent: #3a3546; }
  :host([data-theme="mist"]) #panel { background: rgba(246,244,249,.42) !important; -webkit-backdrop-filter: blur(28px) saturate(1.6) brightness(1.45); backdrop-filter: blur(28px) saturate(1.6) brightness(1.45); border: 1px solid rgba(255,255,255,.55) !important; border-radius: 20px !important; box-shadow: 0 16px 44px rgba(20,16,30,.28), inset 0 1px 0 rgba(255,255,255,.7) !important; font-family: -apple-system, BlinkMacSystemFont, "Helvetica Neue", "PingFang SC", sans-serif; }
  :host([data-theme="mist"]) #panel, :host([data-theme="mist"]) #panel * { color: #211d2a !important; -webkit-text-fill-color: #211d2a; text-shadow: none !important; }
  :host([data-theme="mist"]) #panel input::placeholder, :host([data-theme="mist"]) #panel textarea::placeholder { color: #625c70 !important; -webkit-text-fill-color: #625c70 !important; }
  ${T_SEL('mist', THEME_SURF)}, ${T_SEL('mist', THEME_INLINE)} { background: rgba(255,255,255,.34) !important; background-image: none !important; border-color: rgba(255,255,255,.55) !important; box-shadow: none !important; }
  :host([data-theme="mist"]) #panel .wardrobe-detail, :host([data-theme="mist"]) #panel .mask-form { background: rgba(248,246,250,.9) !important; -webkit-backdrop-filter: blur(24px) saturate(1.5) brightness(1.3); backdrop-filter: blur(24px) saturate(1.5) brightness(1.3); border-color: rgba(255,255,255,.7) !important; box-shadow: 0 12px 30px rgba(20,16,30,.22) !important; }
  :host([data-theme="mist"]) #panel .wardrobe-detail-backdrop, :host([data-theme="mist"]) #panel .mask-modal { background: rgba(40,34,52,.12) !important; }
  :host([data-theme="mist"]) #panel .header { background: rgba(255,255,255,.16) !important; border-bottom: 1px solid rgba(255,255,255,.4) !important; padding: 8px 12px !important; }
  :host([data-theme="mist"]) #panel .header .title { font-weight: 500 !important; letter-spacing: .12em; font-size: 12px; }
  :host([data-theme="mist"]) #panel .export-btn { border-radius: 999px !important; font-size: 10px !important; padding: 3px 10px !important; }
  :host([data-theme="mist"]) #panel .tabs { border-bottom: 1px solid rgba(255,255,255,.4) !important; gap: 0 !important; padding: 0 10px !important; }
  :host([data-theme="mist"]) #panel .tab-btn { background: transparent !important; border: 0 !important; border-bottom: 1.5px solid transparent !important; border-radius: 0 !important; font-weight: 500 !important; font-size: 12px !important; letter-spacing: .08em; color: #4f495e !important; -webkit-text-fill-color: #4f495e; padding: 8px 2px !important; }
  :host([data-theme="mist"]) #panel .tab-btn.active { color: #1a1622 !important; -webkit-text-fill-color: #1a1622; border-bottom-color: #2a2535 !important; }
  /* 主页不拥挤：上下留空、按钮矮一点、字小一点 */
  :host([data-theme="mist"]) #panel .toolbar { padding: 8px 12px 8px !important; gap: 6px !important; }
  :host([data-theme="mist"]) #panel .btn-scan { background: rgba(42,37,53,.78) !important; border-radius: 999px !important; letter-spacing: .24em; font-weight: 500 !important; font-size: 12px !important; padding: 7px 6px !important; }
  :host([data-theme="mist"]) #panel .btn-scan, :host([data-theme="mist"]) #panel .btn-scan * { color: #f6f4f9 !important; -webkit-text-fill-color: #f6f4f9; }
  :host([data-theme="mist"]) #panel .btn-pause { background: rgba(42,37,53,.5) !important; border-radius: 0 999px 999px 0 !important; color: #f6f4f9 !important; -webkit-text-fill-color: #f6f4f9; }
  :host([data-theme="mist"]) #panel .scan-controls.running .btn-scan { border-radius: 999px 0 0 999px !important; }
  :host([data-theme="mist"]) #panel .btn-auth { border-radius: 999px !important; font-size: 11px !important; padding: 5px 8px !important; margin-top: 0 !important; border-style: dashed !important; }
  :host([data-theme="mist"]) #panel button { border-radius: 10px; }
  :host([data-theme="mist"]) #panel .status, :host([data-theme="mist"]) #panel .phase-label { font-size: 10px !important; }
  :host([data-theme="mist"]) #panel .progress-track { height: 2px !important; background: rgba(42,37,53,.18) !important; border: 0 !important; }
  :host([data-theme="mist"]) #panel .progress-fill { background: #2a2535 !important; }
  :host([data-theme="mist"]) #panel .report-slider, :host([data-theme="mist"]) #panel .report-page { background: transparent !important; }
  :host([data-theme="mist"]) #panel .report { gap: 0 !important; }
  :host([data-theme="mist"]) #panel .report-item { background: transparent !important; border: 0 !important; border-radius: 10px !important; }
    :host([data-theme="mist"]) #panel .report-num { font-weight: 400 !important; font-size: 15px !important; }
  :host([data-theme="mist"]) #panel .report-label { font-size: 9px !important; letter-spacing: .04em; }
  :host([data-theme="mist"]) #panel .report-item.filter-active { background: rgba(255,255,255,.45) !important; border-radius: 10px !important; }
  :host([data-theme="mist"]) #panel .search-box { border-radius: 999px !important; padding: 6px 12px !important; }
  :host([data-theme="mist"]) #panel .role-action-row > button, :host([data-theme="mist"]) #panel .chat-bulk button { font-size: 10.5px !important; min-height: 26px !important; border-radius: 999px !important; padding: 3px 1px !important; letter-spacing: 0 !important; }
  :host([data-theme="mist"]) #panel .list-container { padding: 10px 12px !important; gap: 8px !important; }
  :host([data-theme="mist"]) #panel .row, :host([data-theme="mist"]) #panel .archive-card { border-radius: 14px !important; padding: 10px 12px !important; }
  :host([data-theme="mist"]) #panel .role-name { font-weight: 500 !important; font-size: 13px !important; letter-spacing: .04em; }
  :host([data-theme="mist"]) #panel .row-meta { font-size: 11px !important; }
  :host([data-theme="mist"]) #panel small, :host([data-theme="mist"]) #panel .row-meta, :host([data-theme="mist"]) #panel .report-label, :host([data-theme="mist"]) #panel .status, :host([data-theme="mist"]) #panel .progress-caption, :host([data-theme="mist"]) #panel .search-help, :host([data-theme="mist"]) #panel .more-entry small, :host([data-theme="mist"]) #panel .wardrobe-desc, :host([data-theme="mist"]) #panel .chat-hit-ctx { color: #4a4458 !important; -webkit-text-fill-color: #4a4458; }
  :host([data-theme="mist"]) #panel .role-tag { background: transparent !important; border-color: rgba(42,37,53,.22) !important; border-radius: 999px !important; }
  :host([data-theme="mist"]) #panel .role-link { color: #4a3f80 !important; -webkit-text-fill-color: #4a3f80; }
  :host([data-theme="mist"]) #panel .fav-btn { color: #8a8498 !important; -webkit-text-fill-color: #8a8498; }
  :host([data-theme="mist"]) #panel .fav-btn.is-fav { color: #b8860b !important; -webkit-text-fill-color: #b8860b; }
  :host([data-theme="mist"]) #panel .role-state.active, :host([data-theme="mist"]) #panel .status.ok { color: #23774a !important; -webkit-text-fill-color: #23774a; border-color: #23774a55 !important; }
  :host([data-theme="mist"]) #panel .role-state.deleted, :host([data-theme="mist"]) #panel .status.err { color: #a23b3b !important; -webkit-text-fill-color: #a23b3b; border-color: #a23b3b55 !important; }
  :host([data-theme="mist"]) #panel .role-state.unknown { color: #8f6a1c !important; -webkit-text-fill-color: #8f6a1c; border-color: #8f6a1c55 !important; }
  :host([data-theme="mist"]) #panel mark { background: #e6d9a8 !important; }
  :host([data-theme="mist"]) #panel input, :host([data-theme="mist"]) #panel textarea, :host([data-theme="mist"]) #panel select { background: rgba(255,255,255,.45) !important; color-scheme: light; caret-color: #211d2a; }
  /* 聊天辅助里原来写死了白字深底，这里盖掉 */
  :host([data-theme="mist"]) #panel #chat-assist-root select, :host([data-theme="mist"]) #panel #chat-assist-root input, :host([data-theme="mist"]) #panel #music-scope { background: rgba(255,255,255,.5) !important; color: #211d2a !important; -webkit-text-fill-color: #211d2a !important; border-color: rgba(42,37,53,.18) !important; color-scheme: light !important; }
  :host([data-theme="mist"]) #panel #chat-assist-root input::placeholder { color: #625c70 !important; -webkit-text-fill-color: #625c70 !important; }
  :host([data-theme="mist"]) #panel #chat-assist-root input[type=time]::-webkit-calendar-picker-indicator { filter: none !important; }
  :host([data-theme="mist"]) #panel input[type=checkbox], :host([data-theme="mist"]) #panel input[type=radio], :host([data-theme="mist"]) #panel input[type=range] { accent-color: #2a2535; background: transparent !important; }
  :host([data-theme="mist"]) #drag-handle { background: rgba(246,244,249,.4) !important; border: 1px solid rgba(255,255,255,.6) !important; color: #211d2a !important; -webkit-backdrop-filter: blur(16px) saturate(1.5) brightness(1.4); backdrop-filter: blur(16px) saturate(1.5) brightness(1.4); }
  :host([data-theme="mist"]) #drag-handle * { color: #211d2a !important; }
  /* ---------- 终端：近黑底 + 低饱和荧光绿字，亮绿只给提示符、当前项、进度 ---------- */
  :host([data-theme="term"]) #panel { --bg: #070a08; --fg: #a9c7ae; --dim: #61796a; --border: #1f2b22; --accent: #3f7a4c; }
  :host([data-theme="term"]) #panel { background: #070a08 !important; background-image: repeating-linear-gradient(0deg, rgba(126,224,143,.025) 0 1px, transparent 1px 3px) !important; border: 1px solid #1d2a20 !important; border-radius: 8px !important; box-shadow: 0 14px 34px rgba(0,0,0,.6), 0 0 0 1px rgba(126,224,143,.04), inset 0 0 40px rgba(126,224,143,.03) !important; }
  :host([data-theme="term"]) #panel, :host([data-theme="term"]) #panel * { color: #a9c7ae !important; -webkit-text-fill-color: #a9c7ae; font-family: ui-monospace, "SF Mono", Menlo, Consolas, "Roboto Mono", "Noto Sans Mono CJK SC", monospace !important; text-shadow: none !important; }
  :host([data-theme="term"]) #panel input::placeholder, :host([data-theme="term"]) #panel textarea::placeholder { color: #4c6352 !important; -webkit-text-fill-color: #4c6352 !important; }
  ${T_SEL('term', THEME_SURF)}, ${T_SEL('term', THEME_INLINE)} { background: #0b100c !important; background-image: none !important; border-color: #1f2b22 !important; box-shadow: none !important; border-radius: 3px !important; }
  :host([data-theme="term"]) #panel .wardrobe-detail-backdrop, :host([data-theme="term"]) #panel .mask-modal { background: rgba(0,0,0,.6) !important; }
  :host([data-theme="term"]) #panel .wardrobe-detail { border: 1px solid #2a3a2d !important; background: #080b09 !important; }
  :host([data-theme="term"]) #panel .header { background: #0b100c !important; border-bottom: 1px solid #1d2a20 !important; }
  :host([data-theme="term"]) #panel .header .title { font-size: 12px; font-weight: 500 !important; color: #d6ecd9 !important; -webkit-text-fill-color: #d6ecd9; }
  :host([data-theme="term"]) #panel .header .title::before { content: "root@mufy:~$ "; color: #7ee08f !important; -webkit-text-fill-color: #7ee08f; font-size: 10px; }
  :host([data-theme="term"]) #panel .export-btn { background: transparent !important; border-color: #2a3a2d !important; font-size: 10px !important; }
  :host([data-theme="term"]) #panel .export-btn::before { content: "["; color: #4c6352 !important; -webkit-text-fill-color: #4c6352; } :host([data-theme="term"]) #panel .export-btn::after { content: "]"; color: #4c6352 !important; -webkit-text-fill-color: #4c6352; }
  :host([data-theme="term"]) #panel .export-btn { border: 0 !important; padding: 2px 2px !important; }
  :host([data-theme="term"]) #panel .tabs { border-bottom: 1px dashed #1f2b22 !important; gap: 0 !important; }
  :host([data-theme="term"]) #panel .tab-btn { background: transparent !important; border: 0 !important; border-radius: 0 !important; color: #5e7663 !important; -webkit-text-fill-color: #5e7663; font-weight: 400 !important; font-size: 12px !important; }
  :host([data-theme="term"]) #panel .tab-btn.active { color: #7ee08f !important; -webkit-text-fill-color: #7ee08f; }
  :host([data-theme="term"]) #panel .tab-btn.active::before { content: "["; } :host([data-theme="term"]) #panel .tab-btn.active::after { content: "]"; }
  :host([data-theme="term"]) #panel .toolbar { padding: 8px 12px !important; gap: 6px !important; }
  :host([data-theme="term"]) #panel .btn-scan { background: rgba(126,224,143,.07) !important; border: 1px solid #3f7a4c !important; border-radius: 3px !important; text-align: center; padding: 7px 10px !important; font-weight: 500 !important; font-size: 12px !important; color: #7ee08f !important; -webkit-text-fill-color: #7ee08f; }
  :host([data-theme="term"]) #panel .btn-scan::before { content: "> "; }
  :host([data-theme="term"]) #panel .btn-scan::after { content: "_"; animation: mcBlink 1.1s steps(1) infinite; }
  :host([data-theme="term"]) #panel .btn-pause { background: #0b100c !important; border: 1px solid #1f2b22 !important; border-left: 0 !important; }
  @keyframes mcBlink { 50% { opacity: 0; } }
  :host([data-theme="term"]) #panel .btn-auth { font-size: 11px !important; margin-top: 0 !important; }
  :host([data-theme="term"]) #panel .status, :host([data-theme="term"]) #panel .phase-label { font-size: 10px !important; }
  :host([data-theme="term"]) #panel .progress-track { background: #0b100c !important; border: 1px solid #1f2b22 !important; border-radius: 0 !important; height: 6px !important; }
  :host([data-theme="term"]) #panel .progress-fill { border-radius: 0 !important; background: repeating-linear-gradient(90deg, #7ee08f 0 4px, transparent 4px 6px) !important; }
  :host([data-theme="term"]) #panel .report { gap: 3px !important; }
  :host([data-theme="term"]) #panel .report-num { color: #e2f3e5 !important; -webkit-text-fill-color: #e2f3e5; font-weight: 500 !important; }
  :host([data-theme="term"]) #panel .role-name, :host([data-theme="term"]) #panel strong, :host([data-theme="term"]) #panel b { color: #e2f3e5 !important; -webkit-text-fill-color: #e2f3e5; }
  :host([data-theme="term"]) #panel .report-item.filter-active { background: rgba(126,224,143,.08) !important; border-color: #3f7a4c !important; }
  :host([data-theme="term"]) #panel small, :host([data-theme="term"]) #panel .row-meta, :host([data-theme="term"]) #panel .report-label, :host([data-theme="term"]) #panel .status, :host([data-theme="term"]) #panel .progress-caption, :host([data-theme="term"]) #panel .search-help, :host([data-theme="term"]) #panel .more-entry small, :host([data-theme="term"]) #panel .wardrobe-desc, :host([data-theme="term"]) #panel .chat-hit-ctx { color: #61796a !important; -webkit-text-fill-color: #61796a; }
  :host([data-theme="term"]) #panel .search-box { border-color: #1f2b22 !important; }
  :host([data-theme="term"]) #panel .role-action-row > button, :host([data-theme="term"]) #panel .chat-bulk button { font-size: 10px !important; padding: 3px 1px !important; letter-spacing: -.02em; }
  :host([data-theme="term"]) #panel .list-container { padding: 10px 12px !important; gap: 8px !important; }
  :host([data-theme="term"]) #panel .row { border-left: 2px solid #2f5a3a !important; }
  :host([data-theme="term"]) #panel .role-tag { border-radius: 2px !important; color: #86a08c !important; -webkit-text-fill-color: #86a08c; }
  :host([data-theme="term"]) #panel .role-tag::before { content: "#"; color: #3f7a4c !important; -webkit-text-fill-color: #3f7a4c; }
  :host([data-theme="term"]) #panel .role-link { color: #7ee08f !important; -webkit-text-fill-color: #7ee08f; }
  :host([data-theme="term"]) #panel .fav-btn { color: #2f3d32 !important; -webkit-text-fill-color: #2f3d32; }
  :host([data-theme="term"]) #panel .fav-btn.is-fav { color: #e3c56a !important; -webkit-text-fill-color: #e3c56a; }
  :host([data-theme="term"]) #panel .role-state.active, :host([data-theme="term"]) #panel .status.ok { color: #7ee08f !important; -webkit-text-fill-color: #7ee08f; border-color: #2f5a3a !important; }
  :host([data-theme="term"]) #panel .role-state.deleted, :host([data-theme="term"]) #panel .status.err { color: #e07a7a !important; -webkit-text-fill-color: #e07a7a; border-color: #e07a7a55 !important; }
  :host([data-theme="term"]) #panel .role-state.unknown { color: #e3c56a !important; -webkit-text-fill-color: #e3c56a; border-color: #e3c56a55 !important; }
  :host([data-theme="term"]) #panel mark { background: #2f5a3a !important; color: #e2f3e5 !important; -webkit-text-fill-color: #e2f3e5; }
  :host([data-theme="term"]) #panel input, :host([data-theme="term"]) #panel textarea, :host([data-theme="term"]) #panel select { background: #080b09 !important; caret-color: #7ee08f; }
  :host([data-theme="term"]) #panel #chat-assist-root select, :host([data-theme="term"]) #panel #chat-assist-root input, :host([data-theme="term"]) #panel #music-scope { background: #080b09 !important; color: #a9c7ae !important; -webkit-text-fill-color: #a9c7ae !important; border-color: #1f2b22 !important; }
  :host([data-theme="term"]) #panel input[type=checkbox], :host([data-theme="term"]) #panel input[type=radio], :host([data-theme="term"]) #panel input[type=range] { accent-color: #5fbf73; background: transparent !important; }
  :host([data-theme="term"]) #drag-handle { background: #070a08cc !important; border: 1px solid #1d2a20 !important; color: #7ee08f !important; }
  :host([data-theme="term"]) #drag-handle * { color: #7ee08f !important; }
  :host([data-theme="mist"]) #panel .note-swipe-actions button { color: #fff !important; -webkit-text-fill-color: #fff; background: #5a5070 !important; border-radius: 0 !important; }
  :host([data-theme="mist"]) #panel .note-swipe-actions button[data-note-category] { background: #5f7480 !important; }
  :host([data-theme="mist"]) #panel .note-swipe-actions button[data-note-delete] { background: #9a5470 !important; }
  :host([data-theme="mist"]) #panel .note-row { background: #f4f2f7 !important; }
  :host([data-theme="mist"]) #panel .note-editor { background: rgba(248,246,250,.96) !important; }
  :host([data-theme="mist"]) #panel .note-editor input, :host([data-theme="mist"]) #panel .note-editor textarea { background: transparent !important; }
  :host([data-theme="term"]) #panel .note-row, :host([data-theme="term"]) #panel .note-editor { background: #070a08 !important; }
  :host([data-theme="term"]) #panel .note-editor input, :host([data-theme="term"]) #panel .note-editor textarea { background: transparent !important; }
  :host([data-theme="term"]) #panel .note-swipe-actions button { color: #e2f3e5 !important; -webkit-text-fill-color: #e2f3e5; background: #16201a !important; }
  :host([data-theme="mist"]) #panel .fav-btn, :host([data-theme="term"]) #panel .fav-btn, :host([data-theme="mist"]) #panel .handle-dots { background: transparent !important; border: 0 !important; }
  :host([data-theme="mist"]) #panel .header .title, :host([data-theme="term"]) #panel .header .title { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; min-width: 0; flex: 1 1 auto; }
  `;
  let panelTheme = 'classic';
  try { const v = W.localStorage.getItem(PANEL_THEME_KEY); if (v) panelTheme = v; } catch (_) {}
  function applyPanelTheme(t) {
    panelTheme = PANEL_THEMES.some(x => x[0] === t) ? t : 'classic';
    if (host) { if (panelTheme === 'classic') host.removeAttribute('data-theme'); else host.setAttribute('data-theme', panelTheme); }
  }
  function setPanelTheme(t) { applyPanelTheme(t); try { W.localStorage.setItem(PANEL_THEME_KEY, panelTheme); } catch (_) {} void persistentWrite(PANEL_THEME_KEY, panelTheme); }
  function openPanelThemeDialog() {
    const old = panel.querySelector('#theme-overlay'); if (old) old.remove();
    const overlay = document.createElement('div'); overlay.className = 'wardrobe-detail-backdrop'; overlay.id = 'theme-overlay';
    // 小色块用 !important 写在行内，换了主题也保持原样。
    const sw = { classic: 'background:#1c1c23!important;border:1px solid #3f3f4a!important', mist: 'background:linear-gradient(135deg,rgba(244,242,247,.9),rgba(214,208,224,.75))!important;border:1px solid #fff!important', term: 'background:#0b0e0b!important;border:1px solid #2b3a2b!important' };
    const mini = { classic: '<i style="background:#8b7bff!important"></i><i style="background:#302a48!important"></i>', mist: '<i style="background:#3a3546!important"></i><i style="background:#ffffffcc!important"></i>', term: '<i style="background:#7ee08f!important;width:55%"></i><i style="background:#a9c7ae55!important"></i>' };
    overlay.innerHTML = `<section class="wardrobe-detail" style="max-width:360px;width:100%;display:grid;gap:12px;padding:14px">
      ${dlgHead('面板主题', 'data-th-back')}
      <div style="display:grid;gap:8px">${PANEL_THEMES.map(([k, n, d]) => `<button type="button" data-th="${k}" style="display:flex;align-items:center;gap:12px;text-align:left;padding:10px;border-radius:12px;${panelTheme === k ? 'outline:2px solid #a99cf5;outline-offset:-2px;' : ''}">
        <span style="flex:none;width:54px;height:40px;border-radius:8px;${sw[k]};display:flex;flex-direction:column;justify-content:center;gap:4px;padding:0 7px;box-sizing:border-box">${mini[k].replace(/<i style="/g, '<i style="display:block;height:6px;border-radius:3px;')}</span>
        <span style="flex:1;min-width:0"><b style="font-size:14px">${n}</b><small style="display:block;font-size:11px;margin-top:2px">${d}</small></span>${panelTheme === k ? '<span style="font-size:12px">✓</span>' : ''}</button>`).join('')}</div>
      <small style="text-align:center;font-size:11px;line-height:1.6">只改这个找卡面板的样子，不影响聊天页。</small>
    </section>`;
    panel.appendChild(overlay);
    overlay.querySelectorAll('[data-th-back]').forEach(b => b.onclick = () => overlay.remove());
    overlay.querySelectorAll('[data-th]').forEach(b => b.onclick = () => { setPanelTheme(b.dataset.th); openPanelThemeDialog(); });
  }
  async function initUI() {
    host = document.createElement('div');
    host.style.cssText = 'all: initial; position: fixed; z-index: 2147483640; top: 0; left: 0; width: 0; height: 0;';
    document.documentElement.appendChild(host);
    shadow = host.attachShadow({ mode: 'open' });

    const style = document.createElement('style');
    style.textContent = CSS;
    shadow.appendChild(style);
    const themeStyle = document.createElement('style'); themeStyle.textContent = PANEL_THEME_CSS; shadow.appendChild(themeStyle);
    applyPanelTheme(panelTheme);
    void persistentReadAsync(PANEL_THEME_KEY).then(v => { if (v && v !== panelTheme) applyPanelTheme(v); }).catch(() => {});

    dragHandle = document.createElement('div');
    dragHandle.id = 'drag-handle';
    dragHandle.innerHTML = '<span class="handle-dots">●</span>';
    shadow.appendChild(dragHandle);

    panel = document.createElement('div');
    panel.id = 'panel';
    panel.hidden = true;
    panel.innerHTML = `
      <div class="header" id="panel-drag-region">
        <span class="title">MufyCard 找卡助手</span>
        <div class="header-actions"><button class="export-btn" id="btn-export" type="button" title="导出角色信息">导出</button><button class="export-btn" id="btn-backup" type="button" title="完整数据备份与恢复">备份</button><button class="close" id="btn-close" type="button" aria-label="关闭">×</button></div>
      </div>
      <div class="tabs"><button class="tab-btn active" id="tab-roles" type="button">角色卡</button><button class="tab-btn" id="tab-archives" type="button">角色存档</button><button class="tab-btn" id="tab-masks" type="button">面具</button><button class="tab-btn tab-more" id="tab-more" type="button">更多</button></div>
      <div class="toolbar" id="roles-toolbar">
        <div class="scan-controls single" id="scan-controls"><button class="btn-scan" id="btn-scan">开始扫描</button><button class="btn-pause" id="btn-pause" disabled>暂停扫描</button></div><button class="btn-auth" id="btn-update-status" style="border-style:solid;background:#302a48;color:#f2efff;border-color:#6558a5">↻ 更新当前状态</button><button class="btn-auth" id="btn-retry-pending" type="button" style="display:none;border-style:solid;margin-top:6px">只重扫待确认的 <span id="retry-pending-n">0</span> 张</button>
        <button class="btn-auth" id="btn-auth">🔄 手动提取登录凭证</button>
        <div class="status" id="status-text">准备就绪</div>
        <div class="progress-wrap" aria-label="扫描进度">
          <div class="phase-label" id="phase-label">阶段 1/2 · 扫描角色页面</div>
          <div class="progress-track" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0" id="progress-track">
            <div class="progress-fill" id="progress-fill"></div>
          </div>
          <div class="progress-caption"><span>已加载</span><span id="progress-percent">0%</span><span>未加载</span></div>
        </div>
        <div class="report-slider" id="report-slider" aria-label="统计滑动面板">
          <section class="report-page" aria-label="基础统计">
            <div class="report" id="scan-report">
              <button class="report-item" type="button" data-role-filter="all"><span class="report-num" id="count-total">0</span><span class="report-label">角色总数</span></button>
              <button class="report-item" type="button" data-role-filter="fav"><span class="report-num" id="count-fav">0</span><span class="report-label">已收藏</span></button>
              <button class="report-item" type="button" data-role-filter="unfav"><span class="report-num" id="count-unfav">0</span><span class="report-label">未收藏</span></button>
              <button class="report-item" type="button" data-role-filter="deleted"><span class="report-num" id="count-deleted">0</span><span class="report-label">失效/删除</span></button>
              <button class="report-item" type="button" data-role-filter="unknown"><span class="report-num" id="count-unknown">0</span><span class="report-label">待确认</span></button>
              <button class="report-item" type="button" data-role-filter="authors"><span class="report-num" id="count-authors">0</span><span class="report-label">作者数量</span></button>
            </div>
          </section>
          <section class="report-page secondary" aria-label="聊天统计">
            <div class="report">
              <button class="report-item" type="button" data-role-filter="fav-unchatted"><span class="report-num" id="count-fav-unchatted">0</span><span class="report-label">收藏未聊</span></button>
              <button class="report-item" type="button" data-role-filter="fav-chatted"><span class="report-num" id="count-fav-chatted">0</span><span class="report-label">收藏已聊</span></button>
              <button class="report-item" type="button" data-role-filter="trending"><span class="report-num" id="count-trending">0</span><span class="report-label">趋势榜</span></button>
              <button class="report-item" type="button" data-role-filter="link-only"><span class="report-num" id="count-link-only">?</span><span class="report-label">仅链接</span></button>
            </div>
          </section>
        </div>
        <div class="role-search-row"><input class="search-box" id="role-search" type="search" placeholder="搜索角色名、作者名或标签…" aria-label="搜索角色、作者或标签" /></div>
        <div class="role-action-row">
          <button id="btn-select-visible" type="button">一键勾选</button>
          <button id="btn-favorite-selected" type="button" disabled>一键收藏（0）</button>
          <button id="btn-add-to-folder" type="button" disabled>加入收藏夹</button>
          <button id="author-folder-btn" type="button">自动收藏</button>
        </div>
        <div class="chat-bulk" id="chat-bulk" hidden><button id="btn-chat-folder-filter" type="button">全部收藏夹</button><button id="btn-chat-hi" type="button">发送 hi</button><button id="btn-chat-hi-stop" type="button" disabled>停止</button><button id="btn-chat-custom" type="button">自定义</button><button id="btn-chat-model" type="button" style="grid-column:span 2">模型：MUMU-1.5</button></div><div id="link-only-bar" hidden style="display:grid;gap:5px;padding:6px 8px;font-size:11px;color:var(--dim)"><div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap"><button id="btn-link-only" type="button">检测仅链接</button><button id="btn-link-only-stop" type="button" style="display:none">停止</button><span id="link-only-status" style="flex:1;min-width:120px"></span></div></div>
      </div>
      <div class="archive-toolbar" id="archive-toolbar" style="display:none"><div class="chat-search-row"><input class="search-box" id="chat-search-q" type="search" enterkeyhint="search" autocomplete="off" placeholder="搜索聊天记录关键词…" aria-label="搜索聊天记录" /><button type="button" id="chat-search-go">搜索</button></div><input class="search-box" id="archive-search" type="search" placeholder="搜索已扫描角色…（同时决定聊天搜索的范围）" aria-label="搜索存档角色" /><div class="chat-search-row"><button type="button" id="archive-scan">扫描存档</button><button type="button" id="archive-update">更新存档</button></div><div class="status" id="archive-status">「扫描存档」读取全部聊过的卡；「更新存档」只处理新增的卡</div></div>
      <div id="mask-toolbar" style="display:none;gap:6px;flex-direction:column;padding:6px 8px 2px"><input class="search-box" id="mask-search" type="search" placeholder="搜索备注、名称或描述…" /><button class="mask-add-btn" id="mask-refresh-btn" type="button">↻ 扫描/刷新网站面具</button><div style="display:flex;gap:6px"><button class="mask-add-btn" id="mask-add-btn" type="button" style="flex:1">＋ 新增本地面具</button><button class="mask-add-btn" id="mask-import-btn" type="button" style="flex:1">⇧ 导入本地面具</button></div><div class="mask-source-tabs"><button id="mask-view-cached" type="button">已缓存面具</button><button id="mask-view-local" class="active" type="button">本地面具</button></div><div class="status" id="mask-status">本地面具与网站缓存分开显示</div></div>
      <div id="more-page"><button class="more-entry" data-wardrobe="user">🎀 User 衣柜<small>管理用户自己的穿搭预设</small></button><button class="more-entry" data-wardrobe="char">👔 Char 衣柜<small>管理角色使用的穿搭预设</small></button><button class="more-entry" id="open-music-page">♫ 音乐播放器<small>唱片封面、播放列表与循环模式</small></button><button class="more-entry" id="open-command-page">💲指令库<small>保存、搜索并快速复制聊天指令</small></button><button class="more-entry" id="open-chat-assist-page">💬 聊天辅助<small>一键回顶/回底开关、每张卡的聊天背景</small></button><button class="more-entry" id="open-folder-page">📁 收藏夹<small>搜索收藏夹名字和里面的角色卡、删除收藏夹</small></button><button class="more-entry" id="open-sticker-page">👀 小u表情包<small>分类管理、批量导入与一键复制</small></button><button class="more-entry" id="open-avatar-page">💤小u新头像<small>导入头像、分类整理与拖动排布</small></button><button class="more-entry" id="open-notes-page">📝 善用备忘录<small>自由记录、搜索与置顶</small></button><button class="more-entry" id="open-theme-page">🎛 面板主题<small>经典深色 / 磨砂 / 终端，换这个面板的样子</small></button><button class="more-entry" id="open-quotes-page">💗 心动语录<small>聊天里长按选中喜欢的句子就能收藏</small></button><button class="more-entry" id="open-persona-page">🎭 随机人物生成器<small>以角色关系、身份与性格为主的人设灵感</small></button><button class="more-entry" id="open-skin-page">🎨 聊天皮肤<small>给聊天页换一整套颜色、气泡和顶栏，可以自己调、分享给朋友</small></button><button class="more-entry" id="open-card-draw">🎴 今天聊谁<small>从收藏里随机抽一张卡，带翻牌动画</small></button><button class="more-entry" id="open-scan-changes">📋 扫描变化记录<small>每次扫描后，哪些卡新增、失效、恢复了</small></button><button class="more-entry" id="open-author-new">🆕 收藏作者的新卡<small>看你收藏过的作者还有哪些卡你没收藏、没聊过</small></button><button class="more-entry" id="open-link-import">🔗 导入链接<small>粘贴分享链接（可带文字），自动识别有效/无效，勾选后一键收藏</small></button><button class="more-entry" id="open-diag-page">🩺 诊断<small>选择出问题的模块，生成诊断报告，可复制或发到邮箱</small></button><div class="mc-version" style="text-align:center;font-size:10px;letter-spacing:.12em;color:var(--dim);padding:6px 0 14px;opacity:.75">MufyCard v${MUFYCARD_VERSION}</div></div>
      <div id="wardrobe-page"></div>
      <div class="toast" id="mufy-toast" role="status" aria-live="polite"></div>
      <div class="list-container" id="list-container">
        <div style="text-align:center;color:#aaa6bb;padding:20px;font-size:12px;">点击上方按钮开始扫描</div>
      </div>
      <div class="resize-grip" id="resize-grip"></div>
    `;
    shadow.appendChild(panel);

    // Persistent audio node: wardrobe rerenders and panel/tab changes won't interrupt playback.
    wardrobeAudio = document.createElement('audio');
    wardrobeAudio.preload = 'metadata';
    wardrobeAudio.loop = false;
    wardrobeAudio.style.display = 'none';
    wardrobeAudio.setAttribute('aria-hidden', 'true');
    panel.appendChild(wardrobeAudio);
    // 4.1.38：audio 节点创建后再绑定事件。原脚本顶层绑定执行时 wardrobeAudio 仍为 null，
    // 导致 ended 等监听器整块被跳过，自动连续播放入口从未接通。
    bindMusicAudioEvents();

    listContainer = panel.querySelector('#list-container');
    resizeGrip = panel.querySelector('#resize-grip');
    statusText = panel.querySelector('#status-text');
    progressFill = panel.querySelector('#progress-fill');
    progressPercent = panel.querySelector('#progress-percent');
    phaseLabel = panel.querySelector('#phase-label');
    
    bindDragEvents();
    bindPanelDrag();
    bindResizeEvent();
    
    panel.querySelector('#btn-close').onclick = () => { panel.hidden = true; saveFloatingState(); };
    document.addEventListener('pointerdown', e => { if(panel.hidden) return; const path=e.composedPath?e.composedPath():[]; if(path.includes(panel)||path.includes(dragHandle)) return; if(path.includes(shadow)) return; /* 4.3.5：点诊断等弹窗不算点外面 */ panel.hidden=true; saveFloatingState(); }, true);
    panel.querySelector('#btn-export').onclick = showExportChooser;
    panel.querySelector('#btn-backup').onclick = showBackupChoices;
    panel.querySelector('#tab-roles').onclick = () => switchTab('roles');
    panel.querySelector('#tab-archives').onclick = () => switchTab('archives');
    panel.querySelector('#tab-masks').onclick = () => switchTab('masks');
    panel.querySelector('#tab-more').onclick = () => showMoreTab();
    panel.querySelectorAll('[data-wardrobe]').forEach(b => b.onclick = () => openWardrobe(b.dataset.wardrobe));
    panel.querySelector('#open-music-page').onclick = e => { e.preventDefault(); e.stopPropagation(); openMusicPage(); };
    panel.querySelector('#open-command-page').onclick = openCommandPage;
    panel.querySelector('#open-sticker-page').onclick = openStickerPage;
    panel.querySelector('#open-folder-page').onclick = openFolderPage;
    panel.querySelector('#open-chat-assist-page').onclick = openChatAssistPage;
    panel.querySelector('#open-avatar-page').onclick = openAvatarPage;
    panel.querySelector('#open-notes-page').onclick = openNotesPage;
    panel.querySelector('#open-persona-page').onclick = openPersonaPage;
    panel.querySelector('#open-diag-page').onclick = openDiagnosisDialog;
    panel.querySelector('#open-link-import').onclick = openLinkImportDialog;
    panel.querySelector('#open-author-new').onclick = () => void openAuthorNewCardsDialog();
    panel.querySelector('#open-theme-page').onclick = () => openPanelThemeDialog();
    panel.querySelector('#open-card-draw').onclick = () => openCardDrawDialog();
    panel.querySelector('#open-skin-page').onclick = () => openSkinPage();
    panel.querySelector('#open-quotes-page').onclick = () => void openQuotesPage();
    panel.querySelector('#btn-scan').onclick = () => { if (scanRunning && scanPaused) setScanPaused(false); else if (!scanRunning) runScan(); };
    panel.querySelector('#btn-pause').onclick = () => { if (scanRunning && !scanPaused) setScanPaused(true); };
    panel.querySelector('#btn-update-status').onclick = () => { if (!scanRunning) runUpdateStatus(); };
    // 4.3.3：只重新读取「待确认」卡的详情，不重读列表，最快。
    panel.querySelector('#btn-retry-pending').onclick = () => { if (!scanRunning) runScan('pending'); };
    panel.querySelector('#btn-link-only').onclick = () => void runLinkOnlyCheck();
    panel.querySelector('#open-scan-changes').onclick = () => openScanChangesDialog();
    panel.querySelector('#btn-link-only-stop').onclick = () => { linkOnlyStop = true; };
    panel.querySelector('#mask-add-btn').onclick = () => renderMaskForm();
    panel.querySelector('#mask-import-btn').onclick = importLocalMasksFromFile;
    panel.querySelector('#mask-view-local').onclick = () => setMaskView('local');
    panel.querySelector('#mask-view-cached').onclick = () => setMaskView('remote');
    panel.querySelector('#mask-refresh-btn').onclick = refreshRemoteMasks;
    panel.querySelector('#mask-search').addEventListener('input', e => { maskSearchQuery = e.target.value || ''; renderMaskPage(); });
    panel.querySelector('#author-folder-btn').onclick = () => openAuthorFolderOrganizer();
    panel.querySelector('#btn-add-to-folder').onclick = () => openAddSelectedToFolderDialog();
    panel.querySelector('#btn-chat-hi').onclick = () => runChatHiBatch('hi');
    { const mb = panel.querySelector('#btn-chat-model'); if (mb) { mb.textContent = `模型：${hiModelLabel()}`; mb.onclick = openHiModelPicker; } }
    panel.querySelector('#btn-chat-folder-filter').onclick = openGreetingFolderFilter;
    panel.querySelector('#btn-chat-custom').onclick = openCustomGreetingDialog;
    panel.querySelector('#btn-chat-hi-stop').onclick = () => { chatHiStopRequested = true; updateStatus('正在停止批量打招呼…'); };
    panel.querySelector('#btn-select-visible').onclick = selectAllVisibleRoles;
    panel.querySelector('#btn-favorite-selected').onclick = bulkFavoriteSelectedRoles;
    panel.querySelector('#role-search').addEventListener('input', () => { if (activeTab === 'roles') renderFilteredRoles(); });
    panel.querySelectorAll('[data-role-filter]').forEach(item => {
      item.addEventListener('click', () => {
        activeRoleFilter = item.dataset.roleFilter || 'all';
        selectedRoleIds.clear();
        if (activeRoleFilter === 'trending') { renderTrendInline(); syncRoleActionVisibility(); updateChatHiButtonLabel(); panel.querySelectorAll('[data-role-filter]').forEach(node => node.classList.toggle('filter-active', node === item)); return; }
        renderFilteredRoles();
        syncRoleActionVisibility();
        updateChatHiButtonLabel();
        panel.querySelectorAll('[data-role-filter]').forEach(node => node.classList.toggle('filter-active', node === item));
        if (activeRoleFilter === 'fav-unchatted') {
          const search = panel.querySelector('#role-search');
          if (search) search.value = '';
          renderFilteredRoles();
          showToast('已切换到「收藏未聊」列表；勾选需要打招呼的角色后再发送。');
        }
      });
    });
    panel.querySelector('#archive-search').addEventListener('input', () => { if (activeTab === 'archives') renderArchivePage(); });
    panel.querySelector('#chat-search-go').addEventListener('click', () => { if (chatSearchState.running) chatSearchState.cancel = true; else void runChatSearch(); });
    panel.querySelector('#chat-search-q').addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); if (!chatSearchState.running) void runChatSearch(); } });
    panel.querySelector('#archive-scan').addEventListener('click', () => { if (roundsJob.running) roundsJob.cancel = true; else void runArchiveScan('full'); });
    panel.querySelector('#archive-update').addEventListener('click', () => { if (roundsJob.running) roundsJob.cancel = true; else void runArchiveScan('update'); });

    panel.querySelector('#btn-auth').onclick = () => {
        if (scanStoredAuth()) {
            updateStatus('✅ 成功提取到凭证，请点击扫描', 'ok');
        } else {
            updateStatus('❌ 缓存中没找到，请随便点开一个角色聊天', 'err');
        }
    };

    dragHandle.classList.add('is-ball');
    dragHandle.classList.remove('is-left-bar', 'is-right-bar');
    dragHandle.innerHTML = '<span class="handle-dots">●</span>';
    await restoreFloatingState();
  }

  // 悬浮控件位置与面板尺寸独立持久化，不与扫描缓存相互影响。
  const FLOATING_STATE_KEY = 'mufycard_floating_state_v1';
  function readFloatingState() {
    try { const raw = W.localStorage.getItem(FLOATING_STATE_KEY); return raw ? JSON.parse(raw) : null; } catch (_) { return null; }
  }
  function saveFloatingState() {
    if (!dragHandle || !panel) return;
    const h = dragHandle.getBoundingClientRect(), p = panel.getBoundingClientRect(), prev = readFloatingState() || {};
    const state = {
      handleTop: h.top,
      handleLeft: h.left,
      handleMode: dragHandle.classList.contains('is-bar') ? 'bar' : 'ball',
      handleSide: h.left + h.width / 2 < window.innerWidth / 2 ? 'left' : 'right',
      panelTop: panel.hidden ? (Number(prev.panelTop) || window.innerHeight * 0.2) : p.top,
      panelWidth: panel.hidden ? (Number(prev.panelWidth) || p.width || 360) : p.width,
      panelHeight: panel.hidden ? (Number(prev.panelHeight) || p.height || Math.min(600, window.innerHeight * 0.72)) : p.height,
      panelOpen: !panel.hidden,
      savedAt: Date.now()
    };
    const serialized = JSON.stringify(state);
    try { W.localStorage.setItem(FLOATING_STATE_KEY, serialized); } catch (_) {}
    try { if (typeof GM !== 'undefined' && typeof GM.setValue === 'function') Promise.resolve(GM.setValue(FLOATING_STATE_KEY, serialized)).catch(() => {}); else if (typeof GM_setValue === 'function') GM_setValue(FLOATING_STATE_KEY, serialized); } catch (_) {}
  }
  async function restoreFloatingState() {
    let st = readFloatingState();
    // 网页 localStorage 可能被浏览器清理；独立脚本存储作为位置恢复备份。
    if (!st) {
      try {
        let raw = null;
        if (typeof GM !== 'undefined' && typeof GM.getValue === 'function') raw = await GM.getValue(FLOATING_STATE_KEY, null);
        if ((raw === null || raw === undefined) && typeof GM_getValue === 'function') raw = await GM_getValue(FLOATING_STATE_KEY, null);
        st = typeof raw === 'string' ? JSON.parse(raw) : raw;
        if (st && typeof st === 'object') { try { W.localStorage.setItem(FLOATING_STATE_KEY, JSON.stringify(st)); } catch (_) {} }
      } catch (_) { st = null; }
    }
    const top = Math.max(8, Math.min(window.innerHeight - 108, Number(st?.handleTop ?? window.innerHeight / 2 - 50)));
    if (!st) { snapToEdge('right', top, false); return; }
    if (st?.handleMode !== 'ball') {
      snapToEdge(st?.handleSide === 'left' ? 'left' : 'right', top, false);
    } else {
      dragHandle.classList.remove('is-bar', 'is-left-bar', 'is-right-bar'); dragHandle.classList.add('is-ball'); dragHandle.style.borderRadius = ''; dragHandle.innerHTML = '<span class="handle-dots">●</span>';
      const left = Math.max(0, Math.min(window.innerWidth - 48, Number(st?.handleLeft ?? window.innerWidth - 56)));
      dragHandle.style.left = `${left}px`; dragHandle.style.right = 'auto'; dragHandle.style.top = `${Math.max(8, Math.min(window.innerHeight - 56, top))}px`;
    }
    if (st && Number.isFinite(Number(st.panelTop))) panel.style.top = `${Math.max(0, Math.min(window.innerHeight - 42, Number(st.panelTop)))}px`;
    if (st && Number.isFinite(Number(st.panelWidth))) panel.style.width = `${Math.max(260, Math.min(window.innerWidth - 12, Number(st.panelWidth)))}px`;
    if (st && Number.isFinite(Number(st.panelHeight))) panel.style.height = `${Math.max(300, Math.min(window.innerHeight - 16, Number(st.panelHeight)))}px`;
  }
  window.addEventListener('resize', () => {
    if (!dragHandle || !panel) return;
    const r = dragHandle.getBoundingClientRect();
    if (dragHandle.classList.contains('is-bar')) snapToEdge(r.left + r.width / 2 < window.innerWidth / 2 ? 'left' : 'right', r.top, false);
    else {
      dragHandle.style.left = `${Math.max(0, Math.min(window.innerWidth - dragHandle.offsetWidth, r.left))}px`;
      dragHandle.style.right = 'auto';
      dragHandle.style.top = `${Math.max(8, Math.min(window.innerHeight - dragHandle.offsetHeight - 8, r.top))}px`;
    }
    if (!panel.hidden) {
      const pr = panel.getBoundingClientRect();
      panel.style.top = `${Math.max(8, Math.min(window.innerHeight - Math.min(pr.height, window.innerHeight - 16) - 8, pr.top))}px`;
      panel.style.width = `${Math.min(pr.width, window.innerWidth - 16)}px`;
      panel.style.height = `${Math.min(pr.height, window.innerHeight - 16)}px`;
      const side = dragHandle.classList.contains('is-bar') && dragHandle.getBoundingClientRect().left < window.innerWidth / 2 ? 'left' : 'right';
      if (side === 'right') { panel.style.left = 'auto'; panel.style.right = '8px'; }
      else { panel.style.left = '32px'; panel.style.right = 'auto'; }
    }
    saveFloatingState();
  });

  function excelEscape(value) {
    return String(value ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }
  function showExportChooser() {
    const old = panel.querySelector('#export-chooser'); if (old) old.remove();
    const overlay = document.createElement('div'); overlay.id='export-chooser'; overlay.className='wardrobe-detail-backdrop';
    overlay.innerHTML = `<section class="wardrobe-detail"><div class="mc-dhead"><span></span><b class="mc-dt">选择导出内容</b><button type="button" data-close>×</button></div><div style="display:grid;gap:8px;margin-top:14px"><button type="button" data-kind="roles">导出角色卡信息（Excel）</button><button type="button" data-kind="masks">导出面具信息（JSON）</button><button type="button" data-kind="wardrobe-user">导出 User 衣柜（Word，可编辑后再导入）</button><button type="button" data-kind="wardrobe-char">导出 Char 衣柜（Word，可编辑后再导入）</button><button type="button" data-kind="wardrobe">导出衣柜完整备份（JSON）</button></div></section>`;
    panel.appendChild(overlay); overlay.querySelector('[data-close]').onclick=()=>overlay.remove(); overlay.addEventListener('click',e=>{if(e.target===overlay)overlay.remove();});
    overlay.querySelector('[data-kind="roles"]').onclick=()=>{overlay.remove();exportRolesToExcel();};
    overlay.querySelector('[data-kind="masks"]').onclick=()=>{overlay.remove();exportMaskInfo();};
    overlay.querySelector('[data-kind="wardrobe"]').onclick=()=>{overlay.remove();exportWardrobeBackup();};
    overlay.querySelector('[data-kind="wardrobe-user"]').onclick=()=>{overlay.remove();exportWardrobeDocx('user');};
    overlay.querySelector('[data-kind="wardrobe-char"]').onclick=()=>{overlay.remove();exportWardrobeDocx('char');};
  }
  function downloadJson(filename, data) { return backupDownload(filename, data); }
  function exportMaskInfo() {
    downloadJson(`MufyCard面具信息_${new Date().toISOString().slice(0,10)}.json`, {exportedAt:new Date().toISOString(),localMasks,remoteMasks});
    showToast('已导出面具信息。','ok');
  }
  function importWardrobeBackup() {
    const input=document.createElement('input');input.type='file';input.accept='application/json,.json';input.onchange=async()=>{const file=input.files?.[0];if(!file)return;try{const obj=JSON.parse(await file.text());const data=obj.data||obj;if(!data.user||!data.char)throw new Error('文件不包含完整的 User/Char 衣柜');if(!confirm('导入会合并分类和预设，不会清空现有内容。继续吗？'))return;for(const type of ['user','char']){const src=data[type];wardrobeData[type].categories=[...new Set([...wardrobeData[type].categories,...(src.categories||[])])];for(const item of (src.items||[])){if(item&&item.description)wardrobeData[type].items.push({...item,id:'w'+Date.now()+Math.random().toString(16).slice(2),categories:Array.isArray(item.categories)?item.categories:(item.category?[item.category]:[])});}}if(await saveWardrobe())showToast('衣柜备份已导入。','ok');}catch(e){showToast('导入失败：备份文件格式不正确。','err');}};input.click();
  }
  function exportWardrobeBackup() {
    downloadJson(`MufyCard衣柜备份_${new Date().toISOString().slice(0,10)}.json`, {schema:2,exportedAt:new Date().toISOString(),data:wardrobeData});
    showToast('已导出衣柜备份，可在「备份→导入」或衣柜页「导入衣柜」恢复。','ok');
  }
  function exportRolesToExcel() {
    if (!scannedRoles.length) { showToast('当前没有可导出的扫描结果。', 'err'); return; }
    const count = scannedRoles.length;
    const ok = window.confirm(`导出角色卡信息\n\n当前扫描结果共 ${count} 条角色记录。\n将包含正常角色、已失效链接，以及已确认下架但无法读取名称的角色。\n\n表格列：角色卡名称、是否已收藏、链接是否正常。\n\n确认后将下载 Excel 可打开的 .xls 文件。`);
    if (!ok) return;
    const rows = [['角色卡名称','是否已收藏','链接是否正常']];
    for (const role of scannedRoles) {
      const deleted = roleIsDeleted(role) && !String(role.name || '').trim();
      const name = deleted ? '已下架角色' : (String(role.name || '').trim() || '未知角色');
      const fav = deleted ? '无' : (typeof role.isFav === 'boolean' ? (role.isFav ? '是' : '否') : '无');
      const link = deleted ? '无' : (role.linkStatus === 'deleted' || role.linkStatus === 'invalid' || role.linkStatus === 'expired' ? '已失效' : role.linkStatus === 'active' ? '正常' : '无法确认');
      rows.push([name, fav, link]);
    }
    const table = `<table border="1"><thead><tr>${rows[0].map(v=>`<th>${excelEscape(v)}</th>`).join('')}</tr></thead><tbody>${rows.slice(1).map(row=>`<tr>${row.map(v=>`<td>${excelEscape(v)}</td>`).join('')}</tr>`).join('')}</tbody></table>`;
    const html = `<!doctype html><html><head><meta charset="utf-8"></head><body>${table}</body></html>`;
    const blob = new Blob(['\ufeff', html], { type: 'application/vnd.ms-excel;charset=utf-8;' });
    downloadBlobFile(`MufyCard角色信息_${new Date().toISOString().slice(0,10)}.xls`,blob);
    showToast(`已导出 ${count} 条角色记录。`, 'ok');
  }

  // ================= 4. 拖拽与缩放逻辑 =================
  let dragState = { isDragging: false, startX: 0, startY: 0, initX: 0, initY: 0 };

  function bindDragEvents() {
    dragHandle.addEventListener('pointerdown', e => {
      e.preventDefault();
      try { dragHandle.setPointerCapture(e.pointerId); } catch (_) {}
      const rect = dragHandle.getBoundingClientRect();
      dragState = { isDragging: true, startX: e.clientX, startY: e.clientY, initX: rect.left, initY: rect.top, moved: false };
    });
    dragHandle.addEventListener('pointermove', e => {
      if (!dragState.isDragging) return;
      const dx = e.clientX - dragState.startX, dy = e.clientY - dragState.startY;
      if (Math.abs(dx) > 5 || Math.abs(dy) > 5) {
        dragState.moved = true;
        dragHandle.classList.remove('is-bar');
        dragHandle.classList.add('is-ball');
        dragHandle.style.borderRadius = '';
        dragHandle.innerHTML = '<span class="handle-dots">●</span>';
      }
      if (dragState.moved) {
        const x = Math.max(0, Math.min(window.innerWidth - 48, dragState.initX + dx));
        const y = Math.max(0, Math.min(window.innerHeight - 48, dragState.initY + dy));
        dragHandle.style.left = `${x}px`; dragHandle.style.right = 'auto'; dragHandle.style.top = `${y}px`; dragHandle.style.bottom = 'auto';
      }
    });
    const finishDrag = e => {
      if (!dragState.isDragging) return;
      dragState.isDragging = false;
      try { dragHandle.releasePointerCapture(e.pointerId); } catch (_) {}
      if (!dragState.moved) {
        panel.hidden = !panel.hidden;
        if (!panel.hidden) {
          const r = dragHandle.getBoundingClientRect();
          const onRight = r.left + r.width / 2 >= window.innerWidth / 2;
          const width = Math.min(panel.getBoundingClientRect().width || 400, window.innerWidth - 16);
          panel.style.width = `${width}px`;
          panel.style.left = onRight ? 'auto' : '8px';
          panel.style.right = onRight ? '8px' : 'auto';
          panel.style.top = `${Math.max(0, Math.min(window.innerHeight - 42, Number(readFloatingState()?.panelTop ?? r.top - 100)))}px`;
          panel.style.bottom = 'auto';
        }
        saveFloatingState();
        return;
      }
      const rect = dragHandle.getBoundingClientRect(), winW = window.innerWidth;
      if (rect.left < 40) snapToEdge('left', rect.top, true);
      else if (winW - rect.right < 40) snapToEdge('right', rect.top, true);
      else {
        dragHandle.classList.remove('is-bar', 'is-left-bar', 'is-right-bar'); dragHandle.classList.add('is-ball'); dragHandle.style.borderRadius = ''; dragHandle.innerHTML = '<span class="handle-dots">●</span>';
        dragHandle.style.left = `${Math.max(0, Math.min(winW - 48, rect.left))}px`;
        dragHandle.style.right = 'auto'; dragHandle.style.top = `${Math.max(8, Math.min(window.innerHeight - 56, rect.top))}px`;
      }
      saveFloatingState();
    };
    dragHandle.addEventListener('pointerup', finishDrag);
    dragHandle.addEventListener('pointercancel', e => { dragState.isDragging = false; try { dragHandle.releasePointerCapture(e.pointerId); } catch (_) {} });
  }

  function snapToEdge(side, top = window.innerHeight / 2 - 50, persist = true) {
    dragHandle.classList.remove('is-ball', 'is-left-bar', 'is-right-bar'); dragHandle.classList.add('is-bar', side === 'left' ? 'is-left-bar' : 'is-right-bar'); dragHandle.innerHTML = '<span class="handle-dots">⋮</span>';
    dragHandle.style.top = `${Math.max(8, Math.min(window.innerHeight - 108, Number(top) || 8))}px`;
    dragHandle.style.bottom = 'auto';
    if (side === 'left') {
      dragHandle.style.left = '-16px'; dragHandle.style.right = 'auto'; dragHandle.style.borderRadius = '0 16px 16px 0';
    } else {
      dragHandle.style.left = 'auto'; dragHandle.style.right = '-16px'; dragHandle.style.borderRadius = '16px 0 0 16px';
    }
    if (persist) saveFloatingState();
  }

  function bindPanelDrag() {
    const header = panel.querySelector('#panel-drag-region');
    let pDrag = { isDragging: false, startX: 0, startY: 0, initX: 0, initY: 0 };
    header.addEventListener('pointerdown', e => {
      if (e.target.closest('button')) return;
      pDrag.isDragging = true;
      pDrag.startX = e.clientX;
      pDrag.startY = e.clientY;
      const rect = panel.getBoundingClientRect();
      pDrag.initX = rect.left;
      pDrag.initY = rect.top;
      header.setPointerCapture(e.pointerId);
    });
    header.addEventListener('pointermove', e => {
      if (!pDrag.isDragging) return;
      const x = Math.max(0, Math.min(window.innerWidth - panel.offsetWidth, pDrag.initX + (e.clientX - pDrag.startX)));
      const y = Math.max(0, Math.min(window.innerHeight - 42, pDrag.initY + (e.clientY - pDrag.startY))); // 允许面板下半部分出屏，但标题栏始终可见
      panel.style.left = `${x}px`;
      panel.style.top = `${y}px`;
      panel.style.right = 'auto'; panel.style.bottom = 'auto';
    });
    header.addEventListener('pointerup', e => {
      pDrag.isDragging = false;
      try { header.releasePointerCapture(e.pointerId); } catch (_) {}
      const r = panel.getBoundingClientRect(); panel.style.left = `${Math.max(8, Math.min(window.innerWidth - r.width - 8, r.left))}px`; panel.style.right = 'auto'; panel.style.top = `${Math.max(0, Math.min(window.innerHeight - 42, r.top))}px`; saveFloatingState();
    });
  }

  function bindResizeEvent() {
    let rs = { isDragging: false, startX: 0, startY: 0, initW: 0, initH: 0, initLeft: 0, initTop: 0 };
    resizeGrip.addEventListener('pointerdown', e => {
      e.preventDefault();
      try { resizeGrip.setPointerCapture(e.pointerId); } catch (_) {}
      const rect = panel.getBoundingClientRect();
      rs = { isDragging: true, startX: e.clientX, startY: e.clientY, initW: rect.width, initH: rect.height, initLeft: rect.left, initTop: rect.top };
    });
    resizeGrip.addEventListener('pointermove', e => {
      if (!rs.isDragging) return;
      const dx = e.clientX - rs.startX;
      const dy = e.clientY - rs.startY;
      // Grip is bottom-right: drag right/down to grow, left/up to shrink.
      const w = Math.max(260, Math.min(window.innerWidth - 8, rs.initW + dx));
      const h = Math.max(300, Math.min(window.innerHeight - 16, rs.initH + dy));
      panel.style.width = `${w}px`;
      panel.style.height = `${h}px`;
      panel.style.maxHeight = 'none';
      panel.style.top = `${Math.max(8, Math.min(window.innerHeight - h - 8, rs.initTop))}px`;
      panel.style.bottom = 'auto';
      panel.style.left = 'auto';
      panel.style.right = `${Math.max(0, window.innerWidth - rs.initLeft - w)}px`;
    });
    const endResize = e => {
      if (!rs.isDragging) return;
      rs.isDragging = false;
      try { resizeGrip.releasePointerCapture(e.pointerId); } catch (_) {}
    };
    resizeGrip.addEventListener('pointerup', e => { endResize(e); saveFloatingState(); });
    resizeGrip.addEventListener('pointercancel', endResize);
  }

  function updateProgress(value) {
    const pct = Math.max(0, Math.min(100, Math.round(Number(value) || 0)));
    if (progressFill) progressFill.style.width = `${pct}%`;
    if (progressPercent) progressPercent.textContent = `${pct}%`;
    const track = panel?.querySelector('#progress-track');
    if (track) track.setAttribute('aria-valuenow', String(pct));
  }

  function setPhase(label, value = 0) {
    if (phaseLabel) phaseLabel.textContent = label;
    updateProgress(value);
  }

  // 仅在用户主动启动的扫描真正完成时提示；不保存待提示状态，不在页面启动/刷新时重播。
  function notifyScanComplete(count, note = '') {
    const safeCount = Math.max(0, Number(count) || 0);
    window.alert(`MufyCard 找卡助手扫描完成！共扫描 ${safeCount} 个角色。${note ? `\n其中 ${note}；再点「开始扫描」只补扫这些角色。` : ''}`);
  }


  // ================= 5. 核心扫描逻辑 =================
  async function clearScanResults() {
    if (!window.confirm('确定清空本次扫描结果和扫描进度吗？此操作不会删除角色存档、本地面具或网站数据。')) return;
    // 即使正在扫描也允许清空；先请求当前扫描循环停止，避免旧请求完成后把数据写回来。
    if (scanRunning) { scanCancelRequested = true; scanPaused = false; pauseWaiters.splice(0).forEach(resolve => resolve()); }
    scanCacheEpoch += 1;
    try { await scanCacheWriteQueue; } catch (_) {}
    scannedRoles = [];
    selectedRoleIds.clear();
    activeRoleFilter = 'all';
    persistentRemove(SCAN_CACHE_KEY);
    persistentRemove(SCAN_CACHE_STABLE_KEY);
    try { await writeSharedScanTombstone(); } catch (e) { console.error('[MufyCard] 跨版本清空标记写入失败', e); }
    clearResumeState();
    const main = panel.querySelector('#btn-scan');
    const pause = panel.querySelector('#btn-pause');
    const controls = panel.querySelector('#scan-controls');
    if (main) { main.textContent = '开始扫描'; main.disabled = false; }
    if (pause) { pause.textContent = '暂停扫描'; pause.disabled = true; }
    if (controls) { controls.classList.remove('running'); controls.classList.add('single'); }
    panel.querySelectorAll('[data-role-filter]').forEach(node => node.classList.toggle('filter-active', node.dataset.roleFilter === 'all'));
    const search = panel.querySelector('#role-search'); if (search) search.value = '';
    renderFilteredRoles();
    updateReport();
    populateAuthorSelect();
    setPhase('阶段 1/2 · 扫描角色页面', 0);
    updateStatus('扫描结果已清空，可以重新开始扫描。', 'ok');
    showToast('已清空扫描结果；角色存档和面具未受影响。');
  }

  function pageIsUnreachable() {
    try { return document.visibilityState === 'hidden' || W.navigator.onLine === false; } catch (_) { return false; }
  }
  async function waitUntilPageReachable() {
    let told = false;
    while (pageIsUnreachable() && !scanCancelRequested) {
      if (!told) { told = true; updateStatus('页面在后台或网络断开，回到页面后自动继续扫描…'); }
      await sleep(1000);
    }
  }
  // 4.2.6：详情错误分类。先判断登录问题，避免把「token expired」这类凭证过期误判成角色已删除。
  const DETAIL_AUTH_RE = /HTTP 401|HTTP 403|code=401|code=403|登录凭证|未登录|请先登录|unauthori[sz]ed|forbidden|(?:token|jwt|session).{0,12}(?:expired|invalid)/i;
  const DETAIL_TERMINAL_RE = /HTTP 404|HTTP 410|code=404|code=410|not found|角色详情不存在|角色不存在|链接已失效|链接失效|已删除|已下架|被下架|下架|已下线|被删除|已失效|已封禁|被封禁|违规|deleted|expired/i;
  // 4.3.9：网站列表里直接叫「已下架角色」之类名字的卡，本身就是下架的卡，归到「失效/删除」，不再放「待确认」。
  const DELISTED_NAME_RE = /^\s*(?:该?角色)?\s*(?:已下架|已删除|已失效|已封禁|已下线|不存在)(?:的?角色)?\s*$/;
  function markDelistedByName(role) { if (role && (!role.linkStatus || role.linkStatus === 'unknown') && DELISTED_NAME_RE.test(String(role.name || ''))) { role.linkStatus = 'deleted'; role._detailScanned = true; role.detailError = ''; return true; } return false; }
  const DETAIL_RATE_RE = /HTTP 429|code=429|too many|rate.?limit|频繁|过快|稍后再试|限流|HTTP 503|code=503/i;
  function classifyDetailError(message) {
    const msg = String(message || '');
    if (DETAIL_AUTH_RE.test(msg)) return 'auth';
    if (DETAIL_TERMINAL_RE.test(msg)) return 'deleted';
    if (DETAIL_RATE_RE.test(msg)) return 'ratelimit';
    return 'transient';
  }
  // 扫描前保留上次已知的链接状态、标签、面具、作者，重新扫描时不会把已确认的卡打回「待确认」。
  function carryOverRoleState(fresh, prior) {
    if (!fresh || !prior) return fresh;
    if (prior.linkStatus === 'active' || prior.linkStatus === 'deleted') fresh.linkStatus = prior.linkStatus;
    if (prior.shareCode && !fresh.shareCode) fresh.shareCode = prior.shareCode;
    if (typeof prior.linkOnly === 'boolean' && typeof fresh.linkOnly !== 'boolean') { fresh.linkOnly = prior.linkOnly; fresh.linkOnlyAt = prior.linkOnlyAt; }
    if (Array.isArray(prior.tags) && prior.tags.length && !(Array.isArray(fresh.tags) && fresh.tags.length)) fresh.tags = prior.tags;
    if (prior.maskId != null && fresh.maskId == null) { fresh.maskId = prior.maskId; fresh.maskName = prior.maskName; }
    if ((!fresh.authorName || fresh.authorName === '未知作者') && prior.authorName && prior.authorName !== '未知作者') fresh.authorName = prior.authorName;
    if (!fresh.authorId && prior.authorId) fresh.authorId = prior.authorId;
    if (!fresh.authorUrl && prior.authorUrl) fresh.authorUrl = prior.authorUrl;
    if (prior.lastCheckedAt) fresh.lastCheckedAt = prior.lastCheckedAt;
    return fresh;
  }
  // 「更新当前状态」：先看是否换了账号。换了 → 刷新页面后为新账号完整扫描；没换 → 只扫新增的卡 + 补扫待确认的卡。
  const AUTO_FULL_SCAN_KEY = 'mufycard_autoscan_after_account_switch';
  function runUpdateStatus() {
    if (scanRunning) return;
    // 重新从网站存储读取「现在登录的是谁」，不能只用内存里旧的凭证。
    const previousToken = authToken;
    authToken = '';
    scanStoredAuth();
    if (!authToken) authToken = previousToken;
    const nowId = currentAccountCacheId();
    if (ACCOUNT_CACHE_ID !== 'anonymous' && nowId !== 'anonymous' && nowId !== ACCOUNT_CACHE_ID) {
      if (!confirm('检测到已经换了账号。需要刷新页面，然后为新账号完整扫描一次。现在刷新吗？')) return;
      try { W.sessionStorage.setItem(AUTO_FULL_SCAN_KEY, '1'); } catch (_) {}
      location.reload();
      return;
    }
    if (!scannedRoles.length) { runScan(false); return; }
    runScan('update');
  }
  // mode：false = 完整扫描（开始扫描）；'update' = 只扫新增 + 待确认；true = 换账号后的全新扫描。
  async function runScan(updateOnly = false) {
    const scanModeKind = updateOnly === 'update' ? 'update' : updateOnly === 'pending' ? 'pending' : (updateOnly ? 'fresh' : 'full');
    const forceFreshScan = scanModeKind === 'fresh';
    updateOnly = false;
    scanMode = 'full';
    scanCancelRequested = false;
    const btn = panel.querySelector('#btn-scan');
    if (scanRunning) return;
    scanStoredAuth();
    if (!authToken) {
      updateStatus('❌ 抓不到登录状态，请点击“手动提取”或先打开一个角色聊天页', 'err');
      return;
    }
    const priorRoleById = new Map(scannedRoles.map(role => [String(role.id), role]));
    // 4.3.9：扫描前的快照（只记数值，后面角色对象会被改），扫完用来算「变化记录」。
    const priorSnap = new Map(scannedRoles.map(r => [String(r.id), { name: r.name || '', dead: roleIsDeleted(r), fav: !!r.isFav }]));
    if (forceFreshScan) {
      // 4.2.6：旧列表先只从界面移除；已保存的缓存要等新列表完整读到后才覆盖。
      // 以前一开始就删除缓存，若重新扫描在读列表阶段被打断，刷新后整个列表都会消失。
      scanCacheEpoch += 1;
      try { await scanCacheWriteQueue; } catch (_) {}
      scannedRoles = [];
      selectedRoleIds.clear();
      activeRoleFilter = 'all';
      await clearResumeState();
      renderFilteredRoles();
      updateReport();
      populateAuthorSelect();
      setPhase('阶段 1/2 · 重新扫描当前账号', 0);
      updateStatus('已移除上次扫描列表，正在从头扫描当前登录账号…');
    }
    const savedResume = forceFreshScan ? null : await loadResumeState();
    scanRunning = true;
    // 每次启动角色卡扫描时，同时读取趋势榜第一页；不翻页、不影响原扫描流程。
    if (scanModeKind !== 'pending') void scanTrendFirstPage(true);
    scanPaused = false;
    pauseWaiters = [];
    btn.disabled = true;
    btn.textContent = '正在扫描…';
    panel.querySelector('#btn-update-status').disabled = true;
    { const rp = panel.querySelector('#btn-retry-pending'); if (rp) rp.disabled = true; }
    const pauseBtn = panel.querySelector('#btn-pause');
    const controls = panel.querySelector('#scan-controls');
    controls.classList.add('running'); controls.classList.remove('single');
    pauseBtn.disabled = false;
    pauseBtn.textContent = '暂停扫描';
    if (!savedResume && !scannedRoles.length) updateProgress(0);
    listContainer.innerHTML = '';
    if (!savedResume || savedResume.phase !== 'details') await saveResumeState({ phase: 'list' });

    // 从角色详情中兼容提取标签字段；不同接口版本可能使用不同命名。
    function extractRoleTags(source) { return extractTagsFromAny(source); }

    // 优先读取分页元数据，并兼容多种列表包装结构。
    function extractRows(data, depth = 0) {
      if (Array.isArray(data)) return data;
      if (!data || typeof data !== 'object' || depth > 5) return [];
      for (const key of ['list', 'rows', 'records', 'items', 'content', 'results']) {
        if (Array.isArray(data[key])) return data[key];
      }
      for (const key of ['data', 'result', 'page', 'records']) {
        const nested = data[key];
        if (nested && typeof nested === 'object') {
          const rows = extractRows(nested, depth + 1);
          if (rows.length) return rows;
        }
      }
      return [];
    }

    function hasMorePages(data, rows, page, pageSize) {
      const sources = [data, data?.data, data?.result, data?.pagination,
        data?.data?.pagination, data?.result?.pagination]
        .filter(x => x && typeof x === 'object' && !Array.isArray(x));
      const readNum = keys => {
        for (const src of sources) for (const key of keys) {
          if (src[key] !== undefined && src[key] !== null && src[key] !== '') {
            const n = Number(src[key]);
            if (Number.isFinite(n)) return n;
          }
        }
        return NaN;
      };
      const totalPages = readNum(['totalPages', 'pageCount', 'pages']);
      if (Number.isFinite(totalPages) && totalPages > 0) return page < totalPages;
      const total = readNum(['total', 'totalCount', 'count']);
      if (Number.isFinite(total) && total >= 0) return page * pageSize < total;
      for (const src of sources) {
        if (typeof src.hasMore === 'boolean') return src.hasMore;
        if (typeof src.hasNext === 'boolean') return src.hasNext;
      }
      return rows.length >= pageSize;
    }

    // 只使用接口实际返回的角色 URL，避免猜测路由造成跳转错误。
    function extractRoleUrl(root) {
      if (!root || typeof root !== 'object') return '';
      const keys = ['url', 'href', 'link', 'characterUrl', 'shareUrl', 'detailUrl', 'webUrl'];
      for (const key of keys) {
        const value = root[key];
        if (typeof value === 'string' && value.trim()) {
          try {
            const u = new URL(value.trim(), location.origin);
            if (u.origin === location.origin && /^https?:$/.test(u.protocol)) return u.href;
          } catch (_) {}
        }
      }
      return '';
    }

    // 作者字段按页面实际返回字段解析；不把角色自身的 name 当成作者名。
    function extractAuthorInfo(root) {
      if (!root || typeof root !== 'object') return { name: '', id: '' };
      const explicitNameKeys = ['authorName', 'creatorName', 'userName', 'ownerName', 'createdByName', 'createdByNickname', 'authorNickname', 'authorNickName', 'creatorNickname', 'creatorNickName', 'creatorUsername'];
      const idKeys = ['authorId', 'creatorId', 'userId', 'ownerId', 'author_id', 'creator_id', 'user_id'];
      const nameFrom = obj => {
        if (typeof obj === 'string') return obj.trim();
        if (!obj || typeof obj !== 'object') return '';
        return String(obj.name || obj.nickname || obj.nickName || obj.username || obj.displayName || obj.userName || obj.userNickname || obj.userNickName || obj.profile?.name || obj.profile?.nickname || obj.userInfo?.name || obj.userInfo?.nickname || obj.userInfo?.nickName || '').trim();
      };
      const roots = [root, root.character, root.characterInfo, root.characterData, root.role].filter(v => v && typeof v === 'object');
      for (const obj of roots) {
        for (const key of explicitNameKeys) if (typeof obj[key] === 'string' && obj[key].trim()) return { name: obj[key].trim(), id: String(['userId','user_id','authorId','creatorId','author_id','creator_id','id','ownerId'].map(k => obj[k]).find(v => v != null && String(v).trim()) || '') };
        const author = obj.author || obj.authorInfo || obj.creator || obj.creatorInfo || obj.user || obj.userInfo || obj.owner || obj.createdBy || obj.createdByUser || obj.profile;
        const name = nameFrom(author);
        if (name) {
          const id = author && typeof author === 'object' ? (author.userId ?? author.user_id ?? author.authorId ?? author.creatorId ?? author.id ?? '') : '';
          return { name, id: String(id || '') };
        }
      }
      return { name: '', id: String(idKeys.map(k => roots.map(obj => obj[k]).find(v => v != null && String(v).trim())).find(v => v != null) || '') };
    }

    function getRoleSessionId(row, character) {
      const candidates = [row?.lastSessionId, row?.sessionId, row?.sourceSessionId, row?.last_session_id, row?.session?.id, row?.lastSession?.id, character?.lastSessionId, character?.sessionId];
      const found = candidates.find(value => value != null && String(value).trim());
      return found == null ? '' : String(found);
    }

    async function fetchAllPages(isFollowed, label) {
      const found = new Map();
      const seenPageSignatures = new Set();
      const pageSize = 20;
      const maxPages = 500;
      for (let page = 1; page <= maxPages; page++) {
        if (scanCancelRequested) return found;
        await waitIfPaused();
        updateStatus(`正在读取${label}第 ${page} 页，已找到 ${found.size} 个…`);
        pageProgressTicks += 1;
        // 总页数未知时用渐近进度显示；真正结束分页后再补到 100%。
        setPhase('阶段 1/2 · 扫描角色页面', Math.min(95, 2 + pageProgressTicks * 1.4));
        const url = `/api/characters/query_session?pageNum=${page}&pageSize=${pageSize}&isFollowed=${isFollowed}`;
        await waitIfPaused();
        const data = await apiRequest(url);
        await waitIfPaused();
        const rows = extractRows(data);
        if (!rows.length) break;

        const normalizedIds = [];
        for (const row of rows) {
          const c = row?.character || row;
          const rawId = c?.id ?? c?.characterId ?? row?.characterId;
          if (rawId === undefined || rawId === null || String(rawId) === '') continue;
          const id = String(rawId);
          normalizedIds.push(id);
          const existing = found.get(id);
          const role = {
            id,
            name: c?.name || c?.characterName || '未命名',
            url: extractRoleUrl(c) || extractRoleUrl(row),
            authorName: extractAuthorInfo(c).name || extractAuthorInfo(row).name || '未知作者',
            authorId: extractAuthorInfo(c).id || extractAuthorInfo(row).id || '',
            isFav: Boolean(isFollowed === 'true' || row?.isFollowed || row?.isFavorite),
            lastSessionId: getRoleSessionId(row, c),
            hasChatHistory: Boolean(getRoleSessionId(row, c)),
            maskId: null,
            maskName: '无面具',
            linkStatus: 'unknown'
          };
          if (!existing) found.set(id, role);
          else {
            if (role.isFav) existing.isFav = true;
            if (role.hasChatHistory) existing.hasChatHistory = true;
            if (role.lastSessionId) existing.lastSessionId = role.lastSessionId;
          }
        }

        const signature = normalizedIds.join('|');
        if (seenPageSignatures.has(signature)) break;
        seenPageSignatures.add(signature);
        if (rows.length < pageSize || !hasMorePages(data, rows, page, pageSize)) break;
        await sleep(60);
      }
      return [...found.values()];
    }

    let pageProgressTicks = 0;
    try {
      let roles = [];
      if (scanModeKind === 'pending') {
        // 把仍是「待确认」的卡标记为需要重读详情；其他卡保持原结果。
        for (const r of scannedRoles) if (!roleIsDeleted(r) && (!r.linkStatus || r.linkStatus === 'unknown')) { r._detailScanned = false; r.detailError = r.detailError || ''; }
      }
      // 上次结束时仍有未确认的角色：「开始扫描」只补扫这些角色；想完整刷新列表请用「重新扫描当前账号」。
      const hasUnresolved = !forceFreshScan && scannedRoles.length > 0 && scannedRoles.some(role => !role?._detailScanned && (!role.linkStatus || role.linkStatus === 'unknown' || role.detailError));
      const resumable = scanModeKind === 'pending' || scanModeKind !== 'update' && (hasUnresolved || savedResume?.phase === 'details');
      if (resumable && (scannedRoles.length || (Array.isArray(savedResume.roles) && savedResume.roles.length))) {
        // 4.2.6：断点只记阶段，角色和完成标记都以扫描缓存为准（兼容旧版把 roles 存在断点里的格式）。
        roles = scannedRoles.length ? scannedRoles : savedResume.roles;
        scannedRoles = roles;
        const done = roles.filter(role => role?._detailScanned).length;
        updateStatus(done < roles.length
          ? `已恢复未完成扫描：还有 ${roles.length - done}/${roles.length} 个角色待读取详情…`
          : `已恢复扫描记录：${roles.length} 个角色的详情均已完成，正在收尾…`);
        setPhase('阶段 2/2 · 恢复详情扫描', roles.length ? done / roles.length * 100 : 100);
        renderActiveTab(); updateReport();
      } else {
        updateStatus('正在分页读取会话与收藏列表…');
        setPhase('阶段 1/2 · 扫描角色页面', 0);
        const [chatList, favList] = await Promise.all([
          fetchAllPages('false', '会话'),
          fetchAllPages('true', '收藏')
        ]);
        if (scanCancelRequested) return;
        const roleMap = new Map();
        for (const role of [...chatList, ...favList]) {
          const old = roleMap.get(role.id);
          if (!old) roleMap.set(role.id, role);
          else {
            if (role.isFav) old.isFav = true;
            if (role.hasChatHistory) old.hasChatHistory = true;
            if (role.lastSessionId) old.lastSessionId = role.lastSessionId;
          }
        }
        let fetchedRoles = [...roleMap.values()];
        if (scanModeKind === 'update') {
          // 更新模式：已有的卡沿用原有结果（链接状态、标签、面具），只刷新收藏/聊天信息；新出现的卡才需要读详情。
          let added = 0;
          const merged = fetchedRoles.map(fresh => {
            const prior = priorRoleById.get(String(fresh.id));
            if (!prior) { added++; fresh._detailScanned = false; fresh.detailError = ''; fresh.linkStatus = fresh.linkStatus || 'unknown'; return fresh; }
            prior.isFav = Boolean(fresh.isFav);
            if (fresh.hasChatHistory) prior.hasChatHistory = true;
            if (fresh.lastSessionId) prior.lastSessionId = fresh.lastSessionId;
            if (fresh.name) prior.name = fresh.name;
            return prior;
          });
          const seen = new Set(merged.map(r => String(r.id)));
          for (const prior of priorRoleById.values()) if (!seen.has(String(prior.id))) merged.push(prior);
          roles = merged; scannedRoles = roles;
          saveScanCache(); updateReport(); renderActiveTab();
          const todo = roles.filter(r => !r._detailScanned).length;
          setPhase('阶段 1/2 · 列表更新完成', 100);
          updateStatus(`列表已更新：新增 ${added} 张卡；需要读取详情 ${todo} 张（新增 + 待确认）。`);
          fetchedRoles = null;
        }
        if (fetchedRoles) {
        for (const fresh of fetchedRoles) {
          const prior = priorRoleById.get(String(fresh.id));
          const cachedArchives = archiveCache.get(String(fresh.id));
          // 收藏列表有时不返回 lastSessionId；保留已有聊天记录，避免误判为「收藏未聊」。
          if ((Array.isArray(cachedArchives) && cachedArchives.length > 0) || (prior && roleHasChatHistory(prior))) fresh.hasChatHistory = true;
          if (prior && !fresh.lastSessionId && prior.lastSessionId) fresh.lastSessionId = prior.lastSessionId;
          carryOverRoleState(fresh, prior);
          fresh._detailScanned = false;
          fresh.detailError = '';
        }
        updateStatus('正在核对收藏夹中缺失的角色（用于补充已删除卡）…');
        const deletedFolderRoles = await discoverDeletedCardsFromFolders(fetchedRoles, priorRoleById);
        for (const deletedRole of deletedFolderRoles) {
          if (!roleMap.has(String(deletedRole.id))) { roleMap.set(String(deletedRole.id), deletedRole); fetchedRoles.push(deletedRole); }
        }
        roles = fetchedRoles; scannedRoles = roles;
        saveScanCache();
        updateReport();
        renderActiveTab();
        if (!roles.length) throw new Error('列表为空：接口没有返回角色，或当前登录状态无权访问。');
        setPhase('阶段 1/2 · 角色页面扫描完成', 100);
        updateStatus(`页面扫描完成，找到 ${roles.length} 个角色；准备逐个读取详情…`);
        }
      }
      await saveResumeState({ phase: 'details', total: roles.length });
      setPhase('阶段 2/2 · 逐个解析角色详情', roles.length ? roles.filter(role => role?._detailScanned).length / roles.length * 100 : 100);
      updateStatus(`已获取 ${roles.length} 个角色，准备读取面具库…`);
      const maskMap = new Map();
      try {
        // 面具库可能分页；读取多页并兼容常见名称字段，避免只显示面具 ID。
        const pageSize = 100;
        for (let page = 1; page <= 20; page++) {
          const maskData = await apiRequest('/api/masks/query', 'POST', { page, pageNum: page, pageSize });
          const masks = extractRows(maskData);
          for (const m of masks) {
            const ids = [m.maskId, m.id, m.mask_id].filter(v => v !== undefined && v !== null).map(String);
            const name = [m.maskName, m.name, m.remark, m.title, m.displayName, m.mask_name, m.label]
              .find(v => typeof v === 'string' && v.trim());
            if (name) ids.forEach(id => maskMap.set(id, name.trim()));
          }
          // 保存网站面具的完整字段；不触碰本地新增面具。
          if (page === 1) remoteMasks = [];
          remoteMasks.push(...masks.map(m => ({
            source: 'remote', maskId: String(m.maskId ?? m.id ?? m.mask_id ?? ''),
            maskName: String(m.maskName ?? m.name ?? ''), gender: String(m.gender ?? ''),
            description: String(m.description ?? ''), favorite: String(m.favorite ?? ''),
            command: String(m.command ?? ''), remark: String(m.remark ?? ''), createdAt: String(m.createdAt ?? '')
          })).filter(m => m.maskId));
          if (masks.length < pageSize || !hasMorePages(maskData, masks, page, pageSize)) break;
        }
        saveRemoteMasks();
        if (activeTab === 'masks') renderMaskPage();
      } catch (e) {
        console.warn('[MufyCard 4.2.6] 面具名称读取失败，继续扫描角色。', e);
      }

      // ---------- 4.2.6 详情阶段：失败分类 + 限流冷却 + 多轮补扫，结束时不留「无原因的待确认」 ----------
      let lastDetailProgressAt = Date.now(), lastDetailOkAt = 0;
      let cooldownUntil = 0, rateHits = 0, rateStreak = 0, authFailures = 0, successStreak = 0, lastRateAt = 0, roundsDirty = 0;
      // 4.2.6：自适应限速器。同时最多 4 个详情请求（起步 3 个）；被限流时降到 1 个、短暂冷却，
      // 并拉大请求间隔，之后每次成功逐步缩小间隔、回升并发，避免冷却结束后一窝蜂再次触发限流。
      const MAX_DETAIL_WORKERS = 4;
      let detailLimit = 3, activeRequests = 0, minGap = 0, lastStartAt = 0;
      const setCooldown = () => {
        rateHits++; rateStreak++; successStreak = 0; detailLimit = Math.max(1, detailLimit - 1); lastRateAt = Date.now();
        minGap = Math.min(2500, Math.max(250, minGap * 1.5));
        const wait = Math.min(15000, 700 * Math.pow(2, Math.min(4, rateStreak - 1)));
        cooldownUntil = Math.max(cooldownUntil, Date.now() + wait);
      };
      const acquireSlot = async () => {
        for (;;) {
          if (scanCancelRequested) return false;
          await waitIfPaused();
          await waitUntilPageReachable();
          await waitForCooldown();
          const now = Date.now();
          if (activeRequests < detailLimit && now - lastStartAt >= minGap) { activeRequests++; lastStartAt = now; return true; }
          await sleep(Math.max(40, Math.min(400, minGap - (now - lastStartAt))));
        }
      };
      const waitForCooldown = async () => {
        while (!scanCancelRequested && Date.now() < cooldownUntil) {
          updateStatus(`网站提示请求过快，冷却 ${Math.ceil((cooldownUntil - Date.now()) / 1000)} 秒后自动继续…`);
          await sleep(Math.min(1000, cooldownUntil - Date.now()));
        }
      };
      let uiTimer = 0, lastListRenderAt = 0;
      const refreshScanUi = (forceList = false) => {
        uiTimer = 0;
        // 4.3.8：扫描中不再每秒重画整个列表（卡多时这是最慢的一步，还会拖慢请求）。只更新数字和进度，列表最多 6 秒刷新一次。
        const listVisible = panel && !panel.hidden && listContainer && listContainer.style.display !== 'none' && ['roles', 'archives', 'masks'].includes(activeTab);
        if (listVisible && (forceList || Date.now() - lastListRenderAt > 6000)) { lastListRenderAt = Date.now(); renderActiveTab(); populateAuthorSelect(); }
        else if (forceList) populateAuthorSelect();
        updateReport();
        progressTick();
      };
      const scheduleScanUi = () => { if (!uiTimer) uiTimer = setTimeout(refreshScanUi, 900); };
      const progressTick = () => {
        const completed = roles.filter(item => item?._detailScanned).length;
        const pct = roles.length ? (completed / roles.length) * 100 : 100;
        setPhase('阶段 2/2 · 逐个解析角色详情', pct);
        updateStatus(`解析角色详情 ${completed}/${roles.length}（${Math.floor(pct)}%）`);
      };
      const applyDetail = async (role, detailData) => {
        const d = detailData?.data?.data || detailData?.data || detailData?.character || detailData;
        const foundTags = extractRoleTags(d);
        if (foundTags.length) role.tags = foundTags;
        { const sc = extractShareCodeFromDetail(d); if (sc) role.shareCode = sc; }
        const detailLooksLikeCharacter = Boolean(d && typeof d === 'object' && !Array.isArray(d) &&
          (d.id || d.characterId || d.name || d.characterName || d.authorId || d.authorName));
        const statusText = String(d?.status ?? d?.linkStatus ?? d?.state ?? '').toLowerCase();
        const detailExplicitlyDeleted = d?.isDeleted === true || d?.deleted === true || d?.isAvailable === false || d?.available === false ||
          /^(deleted|removed|expired|offline|unavailable|disabled|下架|已下架|已删除|失效)$/.test(statusText);
        role.linkStatus = (!detailLooksLikeCharacter || detailExplicitlyDeleted) ? 'deleted' : 'active';
        const authorInfo = extractAuthorInfo(d);
        if (authorInfo.name && authorInfo.name !== role.name) role.authorName = authorInfo.name;
        if (authorInfo.id) role.authorId = authorInfo.id;
        // 作者只有 ID 时，调用站点用户资料接口补全作者名称。
        if ((!role.authorName || role.authorName === '未知作者' || role.authorName === role.name) && role.authorId) {
          try {
            // 同一作者只请求一次资料（很多卡来自同一作者）。
            const authorKey = String(role.authorId);
            if (!authorProfileCache.has(authorKey)) authorProfileCache.set(authorKey, (async () => { if (!(await acquireSlot())) throw new Error('扫描已停止'); try { return await apiRequest(`/api/users/profiles?userId=${encodeURIComponent(authorKey)}`); } finally { activeRequests--; } })().catch(err => { authorProfileCache.delete(authorKey); throw err; }));
            const profileData = await authorProfileCache.get(authorKey);
            const profile = profileData?.data?.data || profileData?.data || profileData?.profile || profileData;
            rememberAuthorUid(profile, authorKey);
            const profileName = [profile?.username, profile?.nickname, profile?.nickName, profile?.name, profile?.displayName]
              .find(v => typeof v === 'string' && v.trim());
            if (profileName && profileName.trim() !== role.name) role.authorName = profileName.trim();
            // ChatMufy 用户资料接口不保证返回 profileUrl；作者主页实际路由为 /profile/role?id=<UUID>。
            const profileUserId = String(profile?.userId || profile?.user_id || role.authorId || '').trim();
            if (profileUserId) role.authorUrl = new URL(`/profile/role?id=${encodeURIComponent(profileUserId)}`, location.origin).href;
          } catch (profileError) {
            console.debug('[MufyCard 4.2.6] 作者资料读取失败：', role.authorId, profileError);
          }
        }
        if (role.authorName === role.name) role.authorName = '未知作者';
        const maskId = d?.defaultMaskId ?? d?.maskId ?? d?.default_mask_id;
        if (maskId != null) {
          role.maskId = String(maskId);
          role.maskName = maskMap.get(role.maskId) || d?.defaultMaskName || d?.maskName || d?.mask?.name || `面具ID:${role.maskId}`;
        }
      };
      // 读取一个角色：返回 true 表示得到明确结果（正常/删除），false 表示本轮未能确认，稍后补扫。
      const scanOneRole = async role => {
        if (markDelistedByName(role)) return true;
        for (let attempt = 0; attempt < 3 && !scanCancelRequested; attempt++) {
          if (!(await acquireSlot())) return false;
          let slotHeld = true;
          const releaseSlot = () => { if (slotHeld) { slotHeld = false; activeRequests--; } };
          try {
            const detailData = await apiRequest(`/api/characters/get?id=${encodeURIComponent(role.id)}`, 'GET', null, { timeoutMs: 15000 });
            releaseSlot();
            // 成功后逐步缩小间隔，在网站的限流线附近稳定运行。
            minGap = minGap < 20 ? 0 : minGap * 0.96; rateStreak = 0;
            await applyDetail(role, detailData);
            role._detailScanned = true; role.detailError = ''; role.lastCheckedAt = Date.now();
            authFailures = 0; lastDetailOkAt = Date.now();
            successStreak++;
            if (successStreak >= 10) rateHits = 0;
            if (successStreak >= 25 && detailLimit < MAX_DETAIL_WORKERS && Date.now() - lastRateAt > 20000) { detailLimit++; successStreak = 0; }
            return true;
          } catch (err) {
            releaseSlot();
            const msg = String(err?.message || err).slice(0, 220);
            // 安卓切后台/锁屏时网络被挂起：这次失败不算，回到前台后重新请求。
            if (pageIsUnreachable()) { attempt--; continue; }
            const kind = classifyDetailError(msg);
            if (kind === 'deleted') { role.linkStatus = 'deleted'; role._detailScanned = true; role.detailError = ''; role.lastCheckedAt = Date.now(); return true; }
            role.detailError = msg;
            // 4.3.9：超时的卡不在这一轮里反复等（以前一张卡最多要等 1 分钟，看起来像卡住），直接留到下一轮补扫。
            if (/超时/.test(msg)) { lastDetailProgressAt = Date.now(); return false; }
            if (kind === 'ratelimit') { setCooldown(); role._rateRetries = (role._rateRetries || 0) + 1; if (role._rateRetries > 6 || rateHits > 12) { role._rateRetries = 0; return false; } attempt--; continue; }
            if (kind === 'auth' && /HTTP 403|code=403/i.test(msg) && Date.now() - lastDetailOkAt < 60000) {
              // 别的卡刚刚还能正常读取，只有这张被拒：是这张卡不让看（下架/私密），不是登录问题。
              role.linkStatus = 'deleted'; role._detailScanned = true; role.detailError = '网站拒绝访问这张卡（可能已下架或设为私密）'; role.lastCheckedAt = Date.now(); return true;
            }
            if (kind === 'auth') {
              authFailures++;
              authToken = ''; scanStoredAuth();
              if (authFailures >= 3) {
                setScanPaused(true);
                updateStatus('⏸ 登录凭证失效：请在网站上随便打开一个角色聊天（让网站刷新登录），再点「继续扫描」。', 'err');
                authFailures = 0;
                await waitIfPaused();
                scanStoredAuth();
              }
              continue;
            }
            await sleep(600 * (attempt + 1));
          }
        }
        return false;
      };
      const runDetailQueue = async (queue, round) => {
        let cursor = 0;
        // 4.3.9：一段时间没进展时，告诉用户现在在等什么（不是卡死）。
        lastDetailProgressAt = Date.now();
        const watchdog = setInterval(() => {
          if (scanCancelRequested || scanPaused) return;
          const idle = Date.now() - lastDetailProgressAt; if (idle < 5000) return;
          const left = queue.filter(r => !r._detailScanned).length;
          if (cooldownUntil > Date.now()) updateStatus(`网站提示请求太频繁，先暂停 ${Math.ceil((cooldownUntil - Date.now()) / 1000)} 秒再继续（第 ${round + 1} 轮，还剩 ${left} 张）…`);
          else if (activeRequests > 0) updateStatus(`第 ${round + 1} 轮还剩 ${left} 张：正在等 ${activeRequests} 个请求的网站回应（网站有点慢；超过 15 秒没回应的卡会放到下一轮补扫）…`);
          else updateStatus(`第 ${round + 1} 轮还剩 ${left} 张，正在处理…`);
        }, 1000);
        const worker = async () => {
          while (!scanCancelRequested && cursor < queue.length) {
            const role = queue[cursor++];
            if (role._detailScanned) continue;
            await scanOneRole(role);
            lastDetailProgressAt = Date.now();
            saveScanCacheSoon();
            scheduleScanUi();
          }
        };
        try { await Promise.all(Array.from({ length: Math.max(1, Math.min(MAX_DETAIL_WORKERS, queue.length)) }, () => worker())); }
        finally { clearInterval(watchdog); }
        clearTimeout(uiTimer); refreshScanUi(true);
      };
      // 第 1 轮读全部；之后只补扫未确认的角色，等待时间逐轮拉长。连续两轮毫无进展才停止，不再「失败 8 个就放弃」。
      let pendingQueue = roles.filter(role => !role._detailScanned);
      let stalledRounds = 0;
      for (let round = 0; round < 6 && pendingQueue.length && !scanCancelRequested; round++) {
        if (round > 0) {
          const wait = Math.min(12000, 2000 * Math.pow(2, round - 1));
          for (let left = Math.ceil(wait / 1000); left > 0 && !scanCancelRequested; left--) {
            updateStatus(`还有 ${pendingQueue.length} 个角色没读到，${left} 秒后第 ${round} 轮补扫（不是卡住）…`);
            await sleep(1000);
          }
          await waitUntilPageReachable();
        }
        const before = pendingQueue.length;
        await runDetailQueue(pendingQueue, round);
        pendingQueue = roles.filter(role => !role._detailScanned);
        stalledRounds = pendingQueue.length >= before ? stalledRounds + 1 : 0;
        if (stalledRounds >= 2) break;
      }

      if (scanCancelRequested) return;
      // 仍未确认的角色：一定写明原因（这正是以前「只显示待确认」的情况）。
      for (const role of roles) {
        if (role._detailScanned) continue;
        if (!role.detailError) role.detailError = '本次未能读取详情（扫描被中断或尚未轮到）';
      }
      await saveScanCache();
      await clearResumeState();
      populateAuthorSelect();
      renderActiveTab(); updateReport();
      setPhase('阶段 2/2 · 扫描完成', 100);
      const unresolved = roles.filter(r => !r._detailScanned);
      const stillUnknown = unresolved.filter(r => !r.linkStatus || r.linkStatus === 'unknown').length;
      const stale = unresolved.length - stillUnknown;
      const tail = [stillUnknown ? `${stillUnknown} 个待确认` : '', stale ? `${stale} 个沿用上次结果` : ''].filter(Boolean).join('，');
      const changeLog = recordScanChanges(priorSnap, roles);
      const changeText = changeLog ? `；本次变化：${changeLog.summary}（在「更多 → 扫描变化记录」查看）` : '';
      updateStatus(tail ? `⚠️ 扫描完成，共 ${roles.length} 个角色；${tail}（列表里能看到原因），可再点「开始扫描」补扫${changeText}` : `✅ 扫描完成，共 ${roles.length} 个角色${changeText}`, tail ? 'err' : 'ok');
      notifyScanComplete(roles.length, tail);
    } catch (e) {
      // 读列表阶段失败：把上次的列表放回界面（缓存从未被删除）。
      if (!scannedRoles.length && priorRoleById.size) { scannedRoles = [...priorRoleById.values()]; renderActiveTab(); updateReport(); populateAuthorSelect(); }
      if (scanCancelRequested) return;
      console.error('[MufyCard 4.2.6] 扫描失败：', e);
      updateStatus(`❌ 扫描失败：${e.message || e}`, 'err');
      window.alert(`扫描失败：${e.message || e}`);
    } finally {
      scanRunning = false;
      scanPaused = false;
      scanCancelRequested = false;
      pauseWaiters.splice(0).forEach(resolve => resolve());
      btn.disabled = false;
      btn.textContent = '开始扫描';
      panel.querySelector('#btn-update-status').disabled = false;
      { const rp = panel.querySelector('#btn-retry-pending'); if (rp) rp.disabled = false; }
      updateReport();
      pauseBtn.disabled = true;
      pauseBtn.textContent = '暂停扫描';
      const controls = panel.querySelector('#scan-controls');
      controls.classList.remove('running'); controls.classList.add('single');
    }
  }

    function escapeHtml(value) {
    return String(value ?? '').replace(/[&<>"']/g, ch => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]));
  }

  function switchTab(tab) {
    activeTab = tab;
    panel.querySelector('#roles-toolbar').style.display = tab === 'roles' ? 'flex' : 'none';
    panel.querySelector('#archive-toolbar').style.display = tab === 'archives' ? 'flex' : 'none';
    panel.querySelector('#mask-toolbar').style.display = tab === 'masks' ? 'flex' : 'none';
    panel.querySelector('#list-container').style.display = 'block';
    panel.querySelector('#tab-roles').classList.toggle('active', tab === 'roles');
    panel.querySelector('#tab-archives').classList.toggle('active', tab === 'archives');
    panel.querySelector('#tab-masks').classList.toggle('active', tab === 'masks');
    panel.querySelector('#tab-more').classList.toggle('active', false);
    panel.querySelector('#more-page').classList.remove('active'); panel.querySelector('#wardrobe-page').classList.remove('active');
    panel.querySelector('#roles-toolbar').style.display = tab === 'roles' ? 'flex' : 'none';
    panel.querySelector('#archive-toolbar').style.display = tab === 'archives' ? 'flex' : 'none';
    panel.querySelector('#mask-toolbar').style.display = tab === 'masks' ? 'flex' : 'none';
    syncRoleActionVisibility();
    if (tab === 'roles') renderFilteredRoles();
    else if (tab === 'archives') renderArchivePage();
    else renderMaskPage();
  }

  const WARDROBE_KEY = 'mufycard_wardrobe_v1';
  const WARDROBE_DB = 'mufycard_wardrobe_db_v1';
  let wardrobeType = 'user';
  let wardrobeCategory = '全部';
  let wardrobeView = 'more';
  let wardrobeMultiSelect = false;
  let wardrobeSelectedIds = new Set();
  let wardrobeAudio = null;
  let wardrobeAudioObjectUrl = '';
  const WARDROBE_MUSIC_URL_KEY = 'mufycard_wardrobe_music_url_v1';
  const MUSIC_TRACKS_KEY = 'mufycard_music_tracks_v1';
  const MUSIC_STATE_KEY = 'mufycard_music_state_v1';
  const MUSIC_COVER_KEY = 'mufycard_music_cover_v1';
  const MUSIC_CATEGORIES_KEY = 'mufycard_music_categories_v1';
  let musicCategories = []; let musicSelectedIds = new Set(); let musicMultiSelect = false; let musicActiveCategory = '全部'; let musicLyricsTrackId = ''; let musicLyricsTimer = 0;
  // 可在脚本中预置歌曲：{title:'歌曲名', url:'https://.../song.mp3', cover:''}
  const PRESET_MUSIC_TRACKS = [];
  let musicPlayScope = '全部'; let musicTracks = []; let musicIndex = 0; let musicPlaybackRequestId = 0; let musicShuffleBag = []; let musicMode = 'sequence'; let musicCover = ''; let musicCoverSize = 35; let musicSeekTimer = 0; let musicRestoreTime = 0; let musicRestorePending = false; let musicSeeking = false; let musicAdvancing = false;
  const emptyWardrobe = () => ({ user: { categories: ['韩系','日系'], items: [] }, char: { categories: ['韩系','日系'], items: [] } });
  function openWardrobeDB() { return new Promise((resolve,reject)=>{ if(!W.indexedDB){reject(new Error('IndexedDB 不可用'));return;} const req=W.indexedDB.open(WARDROBE_DB,1);req.onupgradeneeded=()=>{if(!req.result.objectStoreNames.contains('data'))req.result.createObjectStore('data');};req.onsuccess=()=>resolve(req.result);req.onerror=()=>reject(req.error); }); }
  async function readWardrobeDB() { const db=await openWardrobeDB(); return new Promise((resolve,reject)=>{const tx=db.transaction('data','readonly');const req=tx.objectStore('data').get('wardrobe');req.onsuccess=()=>resolve(req.result||null);req.onerror=()=>reject(req.error);tx.oncomplete=()=>db.close();}); }
  async function writeWardrobeDB(value) { const db=await openWardrobeDB(); return new Promise((resolve,reject)=>{const tx=db.transaction('data','readwrite');tx.objectStore('data').put(value,'wardrobe');tx.oncomplete=()=>{db.close();resolve(true);};tx.onerror=()=>{const err=tx.error;db.close();reject(err);};tx.onabort=()=>{const err=tx.error;db.close();reject(err||new Error('事务中断'));};}); }
  function readWardrobe() { try { const v=JSON.parse(W.localStorage.getItem(WARDROBE_KEY)||'null'); if(v&&v.user&&v.char)return normalizeWardrobe(v); } catch(_) {} return emptyWardrobe(); }
  function normalizeWardrobe(v) { const base=emptyWardrobe(); for(const type of ['user','char']){const g=v?.[type];if(!g)continue;base[type].categories=[...new Set((Array.isArray(g.categories)?g.categories:[]).filter(x=>typeof x==='string'&&x.trim()))];base[type].items=(Array.isArray(g.items)?g.items:[]).filter(i=>i&&typeof i.description==='string').map(i=>({...i,id:i.id||('w'+Date.now()+Math.random().toString(16).slice(2)),description:String(i.description),categories:Array.isArray(i.categories)?i.categories:(i.category?[i.category]:[]),image:String(i.image||'')}));}return base; }
  let wardrobeData = readWardrobe();
  async function initializeWardrobeStorage() {
    let dbSaved=null;
    try { dbSaved=await readWardrobeDB(); } catch(e) { console.warn('[MufyCard] IndexedDB wardrobe init failed; trying script storage',e); }
    if(dbSaved){wardrobeData=normalizeWardrobe(dbSaved);return;}
    try {
      const backup=await persistentReadAsync(WARDROBE_KEY,null);
      const parsed=typeof backup==='string'?JSON.parse(backup):backup;
      if(parsed&&parsed.user&&parsed.char)wardrobeData=normalizeWardrobe(parsed);
      try{await writeWardrobeDB(wardrobeData);}catch(e){console.debug('[MufyCard] IndexedDB 不可用，继续使用独立脚本存储',e);}
    } catch(e) { console.warn('[MufyCard] 衣柜备份恢复失败',e); }
  }
  const wardrobeStorageReady=initializeWardrobeStorage();
  async function saveWardrobe() {
    const full=JSON.stringify(wardrobeData);
    const light=JSON.stringify({...wardrobeData,user:{...wardrobeData.user,items:wardrobeData.user.items.map(i=>({...i,image:''}))},char:{...wardrobeData.char,items:wardrobeData.char.items.map(i=>({...i,image:''}))}});
    let dbSaved=false,backupSaved=false;
    // 4.2.6：IndexedDB 存完整衣柜（含图片）。脚本管理器存储只在体积不大时存完整版，
    // 太大时只存不含图片的文字备份——以前每次保存都把十几 MB 写进脚本存储两遍并回读，安卓上会卡住。
    try{await withTimeoutMufy(writeWardrobeDB(wardrobeData),30000,'IndexedDB 保存超时');dbSaved=true;}catch(e){console.warn('[MufyCard] 衣柜 IndexedDB 保存失败，改用脚本独立存储',e);}
    try{
      if(full.length<=3000000)backupSaved=await withTimeoutMufy(persistentWrite(WARDROBE_KEY,full),20000,'脚本存储保存超时');
      else if(dbSaved)backupSaved=await withTimeoutMufy(quickScriptWrite(WARDROBE_KEY,light),20000,'脚本存储保存超时');
      else backupSaved=await withTimeoutMufy(quickScriptWrite(WARDROBE_KEY,full),30000,'脚本存储保存超时');
    }catch(e){console.warn('[MufyCard] 衣柜独立存储失败',e);}
    try{W.localStorage.setItem(WARDROBE_KEY,light);}catch(_){}
    if(dbSaved||backupSaved){showToast('衣柜已保存到本地。','ok');return true;}
    showToast('衣柜保存失败：浏览器本地存储不可用。请先导出备份后重试。','err');return false;
  }
  // 4.2.4：指令库/备忘录增加 IndexedDB 主存储（衣柜已验证在安卓 Edge 上可用），不受 localStorage 配额影响。
  const LIST_DB='mufycard_lists_db_v1';
  function openListDB(){return new Promise((resolve,reject)=>{if(!W.indexedDB){reject(new Error('IndexedDB 不可用'));return;}const req=W.indexedDB.open(LIST_DB,1);req.onupgradeneeded=()=>{if(!req.result.objectStoreNames.contains('lists'))req.result.createObjectStore('lists');};req.onsuccess=()=>resolve(req.result);req.onerror=()=>reject(req.error);});}
  async function readListRecord(key){const db=await openListDB();return new Promise((resolve,reject)=>{const tx=db.transaction('lists','readonly'),req=tx.objectStore('lists').get(key);req.onsuccess=()=>resolve(req.result||null);req.onerror=()=>reject(req.error);tx.oncomplete=()=>db.close();});}
  // 4.4.0：存二进制（字体、本地音乐）专用——不经过 JSON，否则文件内容会丢。
  async function writeBinaryRecord(key,items){const db=await openListDB();return new Promise((resolve,reject)=>{const tx=db.transaction('lists','readwrite');tx.objectStore('lists').put({revision:Date.now(),items},key);tx.oncomplete=()=>{db.close();resolve(true);};tx.onerror=()=>{const e=tx.error;db.close();reject(e);};tx.onabort=()=>{const e=tx.error;db.close();reject(e||new Error('事务中断（可能是手机存储空间不够）'));};});}
  async function writeListRecord(key,items){const db=await openListDB();return new Promise((resolve,reject)=>{const tx=db.transaction('lists','readwrite');tx.objectStore('lists').put({revision:Date.now(),items:JSON.parse(JSON.stringify(items))},key);tx.oncomplete=()=>{db.close();resolve(true);};tx.onerror=()=>{const e=tx.error;db.close();reject(e);};tx.onabort=()=>{const e=tx.error;db.close();reject(e||new Error('事务中断'));};});}
  // 按条目合并而不是“哪份长用哪份”：既不丢数据，也不会让已删除的条目复活。
  function mergeListSources(record,legacyLists){
    const keyOf=x=>String(x.id||x.name||x.title||JSON.stringify(x));
    const map=new Map(),revision=record?Number(record.revision)||0:0;
    if(record&&Array.isArray(record.items))for(const x of record.items)if(x)map.set(keyOf(x),x);
    for(const list of legacyLists)for(const x of list){
      if(!x)continue;const k=keyOf(x),old=map.get(k),t=Number(x.updatedAt)||0;
      if(old){if(t>(Number(old.updatedAt)||0))map.set(k,x);}
      else if(!record||t>revision)map.set(k,x);
    }
    return [...map.values()];
  }
  const COMMANDS_KEY = 'mufycard_command_library_v1';
  let commandItems = [];
  let commandCategoryFilter = '全部';
  let commandMultiSelect = false;
  const commandSelected = new Set();
  try { const saved = JSON.parse(W.localStorage.getItem(COMMANDS_KEY) || '[]'); if (Array.isArray(saved)) commandItems = saved.filter(x => x && typeof x.name === 'string' && typeof x.text === 'string'); } catch (_) {}
  async function readCommandArrayFromStorage(){
    const candidates=[];
    try{const raw=W.localStorage.getItem(COMMANDS_KEY);if(raw!==null){const v=JSON.parse(raw);if(Array.isArray(v))candidates.push(v.filter(x=>x&&typeof x.name==='string'&&typeof x.text==='string'));}}catch(e){console.debug('[MufyCard] 指令库 localStorage 数据无效',e);}
    try{if(typeof GM!=='undefined'&&typeof GM.getValue==='function'){const raw=await GM.getValue(COMMANDS_KEY,null);const v=typeof raw==='string'?JSON.parse(raw):raw;if(Array.isArray(v))candidates.push(v.filter(x=>x&&typeof x.name==='string'&&typeof x.text==='string'));}}catch(e){console.debug('[MufyCard] 指令库 GM.getValue 读取失败',e);}
    try{if(typeof GM_getValue==='function'){const raw=await GM_getValue(COMMANDS_KEY,null);const v=typeof raw==='string'?JSON.parse(raw):raw;if(Array.isArray(v))candidates.push(v.filter(x=>x&&typeof x.name==='string'&&typeof x.text==='string'));}}catch(e){console.debug('[MufyCard] 指令库 GM_getValue 读取失败',e);}
    let record=null;try{record=await readListRecord(COMMANDS_KEY);}catch(e){console.warn('[MufyCard] 指令库 IndexedDB 读取失败',e);}
    return mergeListSources(record,candidates);
  }
  async function loadCommandItemsPersistent(){
    try{commandItems=await readCommandArrayFromStorage();if(commandItems.length){writeListRecord(COMMANDS_KEY,commandItems).catch(e=>console.warn('[MufyCard] 指令库 IndexedDB 回写失败',e));const serialized=JSON.stringify(commandItems);try{W.localStorage.setItem(COMMANDS_KEY,serialized);}catch(_){}try{if(typeof GM!=='undefined'&&typeof GM.setValue==='function')await GM.setValue(COMMANDS_KEY,serialized);else if(typeof GM_setValue==='function')await GM_setValue(COMMANDS_KEY,serialized);}catch(e){console.debug('[MufyCard] 指令库恢复回写失败',e);}}}catch(e){console.debug('[MufyCard] 指令库持久化读取失败',e);}
  }
  let commandSaveQueue=Promise.resolve();
  function saveCommandItems(){
    const snapshot=JSON.stringify(commandItems),task=commandSaveQueue.catch(()=>{}).then(()=>writeCommandSnapshot(snapshot));
    commandSaveQueue=task;return task;
  }
  async function writeCommandSnapshot(serialized){
    let successes=0;
    try{await writeListRecord(COMMANDS_KEY,JSON.parse(serialized));successes++;}catch(e){console.warn('[MufyCard] 指令库 IndexedDB 写入失败',e);}
    try{W.localStorage.setItem(COMMANDS_KEY,serialized);if(W.localStorage.getItem(COMMANDS_KEY)===serialized)successes++;}catch(e){console.warn('[MufyCard] 指令库 localStorage 写入失败',e);}
    try{if(typeof GM!=='undefined'&&typeof GM.setValue==='function'){await GM.setValue(COMMANDS_KEY,serialized);if(typeof GM.getValue==='function'&&(await GM.getValue(COMMANDS_KEY,null))===serialized)successes++;}}catch(e){console.warn('[MufyCard] 指令库 GM 存储失败',e);}
    try{if(typeof GM_setValue==='function'){await GM_setValue(COMMANDS_KEY,serialized);if(typeof GM_getValue==='function'&&(await GM_getValue(COMMANDS_KEY,null))===serialized)successes++;}}catch(e){console.warn('[MufyCard] 指令库旧版 GM 存储失败',e);}
    if(!successes){showToast('保存失败：网页存储和脚本独立存储均不可用。请先导出备份后再试。','err');return false;}return true;
  }
  function commandCategories(){return [...new Set(commandItems.map(x=>String(x.category||'').trim()).filter(Boolean))].sort((a,b)=>a.localeCompare(b,'zh'));}
  function commandMatchesCategory(item, category=commandCategoryFilter){return category==='全部'||(category==='未分类'?!String(item.category||'').trim():String(item.category||'').trim()===category);}
  function commandMarkup(items){
    if(!items.length)return `<div style="color:var(--dim);font-size:12px;text-align:center;padding:28px 8px">${commandItems.length?'没有找到匹配的指令。':'还没有保存指令，点击右上角 ＋ 添加第一条。'}</div>`;
    return items.map(x=>`<div class="command-swipe" data-command-wrap="${escapeHtml(x.id)}"><div class="command-swipe-actions"><button type="button" data-command-pin="${escapeHtml(x.id)}">${x.pinned?'取消置顶':'置顶'}</button></div><article class="command-card" data-command-id="${escapeHtml(x.id)}">${commandMultiSelect?`<input type="checkbox" class="command-select" data-command-select="${escapeHtml(x.id)}" ${commandSelected.has(x.id)?'checked':''} aria-label="选择${escapeHtml(x.name)}">`:''}<div class="command-card-main"><div class="command-card-name">${x.pinned?'📌 ':''}${escapeHtml(x.name)}</div><div class="command-card-preview">${escapeHtml(x.text)}</div>${x.category?`<div class="command-card-tag">${escapeHtml(x.category)}</div>`:'<div class="command-card-tag">未分类</div>'}</div><button type="button" data-command-copy="${escapeHtml(x.id)}">复制</button><button type="button" data-command-edit="${escapeHtml(x.id)}">编辑</button></article></div>`).join('');
  }
  function openCommandPage() { wardrobeView = 'commands'; renderCommandPage(); }
  function renderCommandPage(query = '') {
    const page = panel.querySelector('#wardrobe-page');
    ['roles-toolbar','archive-toolbar','mask-toolbar','list-container'].forEach(id => panel.querySelector('#'+id).style.display='none');
    panel.querySelector('#more-page').classList.remove('active'); page.classList.add('active');
    panel.querySelectorAll('.tab-btn').forEach(b => b.classList.toggle('active', b.id === 'tab-more'));
    const categories=['全部','未分类',...commandCategories()];
    const q=String(query||'').trim().toLowerCase();
    const filtered=commandItems.filter(x=>commandMatchesCategory(x)&&(!q||`${x.name} ${x.text} ${x.category||''}`.toLowerCase().includes(q))).sort((a,b)=>(!!b.pinned-!!a.pinned)||(Number(b.updatedAt)||0)-(Number(a.updatedAt)||0));
    page.innerHTML=`<div class="wardrobe-head"><button id="command-back" type="button">← 返回</button><strong>💲指令库</strong><button id="command-add" type="button" title="新增指令">＋</button></div><div class="wardrobe-tools" style="display:flex;gap:6px;flex-wrap:wrap"><input id="command-search" type="search" placeholder="搜索指令名称、正文或分类…" value="${escapeHtml(query)}" style="flex:1 1 100%;min-width:0;background:#202027;color:var(--fg);border:1px solid var(--border);border-radius:7px;padding:8px"><select id="command-category-filter" style="flex:1;min-width:0;background:#202027;color:var(--fg);border:1px solid var(--border);border-radius:7px;padding:7px">${categories.map(c=>`<option value="${escapeHtml(c)}" ${c===commandCategoryFilter?'selected':''}>${escapeHtml(c==='全部'?'全部分类':c)}</option>`).join('')}</select><button id="command-multi" type="button">${commandMultiSelect?'退出多选':'多选'}</button>${commandMultiSelect?`<button id="command-select-category" type="button">一键勾选</button><button id="command-copy-selected" type="button">一键复制（${commandSelected.size}）</button>`:''}</div><div class="command-list" id="command-list">${commandMarkup(filtered)}</div>`;
    page.querySelector('#command-back').onclick=showMorePage;
    page.querySelector('#command-add').onclick=()=>editCommandItem(null,query);
    page.querySelector('#command-multi').onclick=()=>{commandMultiSelect=!commandMultiSelect;if(!commandMultiSelect)commandSelected.clear();renderCommandPage(query);};
    page.querySelector('#command-category-filter').onchange=e=>{commandCategoryFilter=e.target.value;commandSelected.clear();renderCommandPage(query);};
    page.querySelector('#command-search').addEventListener('input',e=>{const q=e.target.value;const list=page.querySelector('#command-list');const matches=commandItems.filter(x=>commandMatchesCategory(x)&&(!q.trim()||`${x.name} ${x.text} ${x.category||''}`.toLowerCase().includes(q.trim().toLowerCase()))).sort((a,b)=>(!!b.pinned-!!a.pinned)||(Number(b.updatedAt)||0)-(Number(a.updatedAt)||0));list.innerHTML=commandMarkup(matches);bindCommandResultActions(page,q);});
    page.querySelector('#command-select-category')?.addEventListener('click',()=>{const group=commandItems.filter(x=>commandMatchesCategory(x));const allSelected=group.length>0&&group.every(x=>commandSelected.has(x.id));if(allSelected)group.forEach(x=>commandSelected.delete(x.id));else group.forEach(x=>commandSelected.add(x.id));renderCommandPage(query);});
    page.querySelector('#command-copy-selected')?.addEventListener('click',async()=>{const ordered=commandItems.filter(x=>commandMatchesCategory(x)&&commandSelected.has(x.id)).sort((a,b)=>(!!b.pinned-!!a.pinned)||(Number(b.updatedAt)||0)-(Number(a.updatedAt)||0));if(!ordered.length){showToast('请先勾选要复制的指令。','err');return;}try{await copyText(ordered.map(x=>x.text).join('\n\n'));showToast(`已按当前分类顺序复制 ${ordered.length} 条指令。`,'ok');}catch(_){showToast('复制失败，请检查剪贴板权限。','err');}});
    bindCommandResultActions(page,query);
  }
  function bindCommandResultActions(page,query=''){
    page.querySelectorAll('[data-command-copy]').forEach(btn=>btn.onclick=async()=>{const item=commandItems.find(x=>x.id===btn.dataset.commandCopy);if(!item)return;try{await copyText(item.text);showToast('已复制指令。','ok');}catch(_){showToast('复制失败，请检查浏览器剪贴板权限。','err');}});
    page.querySelectorAll('[data-command-edit]').forEach(btn=>btn.onclick=()=>editCommandItem(btn.dataset.commandEdit,query));
    page.querySelectorAll('[data-command-select]').forEach(cb=>cb.onchange=()=>{if(cb.checked)commandSelected.add(cb.dataset.commandSelect);else commandSelected.delete(cb.dataset.commandSelect);const copyBtn=page.querySelector('#command-copy-selected');if(copyBtn)copyBtn.textContent=`一键复制（${commandSelected.size}）`;});
    page.querySelectorAll('[data-command-pin]').forEach(btn=>btn.onclick=async e=>{e.stopPropagation();const item=commandItems.find(x=>x.id===btn.dataset.commandPin);if(!item)return;item.pinned=!item.pinned;item.updatedAt=Date.now();if(await saveCommandItems())renderCommandPage(query);});
    page.querySelectorAll('[data-command-wrap]').forEach(wrap=>{const card=wrap.querySelector('.command-card');let sx=0,sy=0,dx=0,tracking=false;card.addEventListener('touchstart',e=>{const t=e.touches[0];sx=t.clientX;sy=t.clientY;dx=0;tracking=true;},{passive:true});card.addEventListener('touchmove',e=>{if(!tracking)return;const t=e.touches[0];dx=t.clientX-sx;const dy=t.clientY-sy;if(Math.abs(dy)>Math.abs(dx)){tracking=false;return;}if(dx<0)card.style.transform=`translateX(${Math.max(-62,dx)}px)`;},{passive:true});card.addEventListener('touchend',()=>{if(!tracking)return;tracking=false;card.style.transform='';if(dx<-35)card.classList.add('swiped');else if(dx>35)card.classList.remove('swiped');});});
  }
  function editCommandItem(id,query=''){
    const existing=id?commandItems.find(x=>x.id===id):null;
    const overlay=document.createElement('div');overlay.className='wardrobe-detail-backdrop';
    overlay.innerHTML=`<section class="wardrobe-detail"><div class="mc-dhead"><span></span><b class="mc-dt">${existing?'编辑指令':'新增指令'}</b><button type="button" data-close>×</button></div><label>指令名称<input id="command-name" type="text" maxlength="80" placeholder="例如：防止角色 OOC" value="${escapeHtml(existing?.name||'')}"></label><label>指令内容<textarea id="command-text" placeholder="粘贴或输入完整指令……" style="min-height:150px">${escapeHtml(existing?.text||'')}</textarea></label><label>分类（选填）<input id="command-category" type="text" maxlength="40" list="command-category-options" placeholder="例如：OOC、文风、剧情控制" value="${escapeHtml(existing?.category||'')}"><datalist id="command-category-options">${commandCategories().map(c=>`<option value="${escapeHtml(c)}"></option>`).join('')}</datalist></label><div class="detail-actions">${existing?'<button type="button" data-delete>删除</button>':''}<button type="button" data-save>保存</button><button type="button" data-cancel>取消</button></div></section>`;
    panel.appendChild(overlay);const close=()=>overlay.remove();overlay.querySelector('[data-close]').onclick=close;overlay.querySelector('[data-cancel]').onclick=close;
    overlay.querySelector('[data-save]').onclick=async()=>{const name=overlay.querySelector('#command-name').value.trim(),text=overlay.querySelector('#command-text').value.trim(),category=overlay.querySelector('#command-category').value.trim();if(!name||!text){showToast('请填写指令名称和指令内容。','err');return;}const value={id:existing?.id||('cmd-'+Date.now()+'-'+Math.random().toString(16).slice(2)),name,text,category,pinned:!!existing?.pinned,updatedAt:Date.now()};if(existing){const i=commandItems.findIndex(x=>x.id===existing.id);if(i>=0)commandItems[i]=value;}else commandItems.unshift(value);if(await saveCommandItems()){close();if(category)commandCategoryFilter=category;renderCommandPage(query);showToast('指令已保存。','ok');}};
    const del=overlay.querySelector('[data-delete]');if(del)del.onclick=async()=>{if(!confirm(`确定删除指令「${existing.name}」吗？`))return;commandItems=commandItems.filter(x=>x.id!==existing.id);commandSelected.delete(existing.id);if(await saveCommandItems()){close();renderCommandPage(query);showToast('指令已删除。','ok');}};
  }

  // ================= 4.1 Preview 4：小u表情包 =================
  const STICKER_KEY='mufycard_stickers_v1';
  let stickerData={categories:['默认'],items:[]},stickerCategory='默认',stickerMulti=false,stickerSelected=new Set();
  try{const x=JSON.parse(W.localStorage.getItem(STICKER_KEY)||'null');if(x&&Array.isArray(x.categories)&&Array.isArray(x.items))stickerData=x;}catch(_){}
  function saveStickers(){const raw=JSON.stringify(stickerData);let pageSaved=false;try{W.localStorage.setItem(STICKER_KEY,raw);pageSaved=true;}catch(e){console.warn('[MufyCard] 表情包网页存储失败，转存脚本空间',e);}const gmWrite=mirrorToScriptStorage(STICKER_KEY,raw);if(!pageSaved&&typeof GM==='undefined'&&typeof GM_setValue!=='function'){showToast('表情包保存失败：当前浏览器存储空间不足。','err');return false;}void gmWrite;return true;}
  function openStickerPage(){stickerCategory='默认';stickerMulti=false;stickerSelected.clear();renderStickerPage();}
  function renderStickerPage(){const page=panel.querySelector('#wardrobe-page');['roles-toolbar','archive-toolbar','mask-toolbar','list-container'].forEach(id=>panel.querySelector('#'+id).style.display='none');panel.querySelector('#more-page').classList.remove('active');page.classList.add('active');panel.querySelectorAll('.tab-btn').forEach(b=>b.classList.toggle('active',b.id==='tab-more'));const cats=['全部',...stickerData.categories];const items=stickerData.items.filter(x=>stickerCategory==='全部'||x.category===stickerCategory);page.innerHTML=`<div class="wardrobe-head"><button id="st-back">← 返回</button><strong>👀 小u表情包</strong><div style="display:flex;gap:6px"><button id="st-add">＋ 导入</button></div></div><div class="wardrobe-tools"><button id="st-newcat">＋ 分类</button><button id="st-catmanage">分类管理</button><button id="st-multi">${stickerMulti?'退出多选':'多选'}</button>${stickerMulti?'<button id="st-all">全选</button><button id="st-move">批量移动</button><button id="st-delete">批量删除</button><span>已选 '+stickerSelected.size+'</span>':''}</div><div class="sticker-layout"><nav class="sticker-cats">${cats.map(c=>`<button class="sticker-cat ${c===stickerCategory?'active':''}" data-cat="${escapeHtml(c)}">${escapeHtml(c)}</button>`).join('')}</nav><div class="sticker-content"><div class="sticker-grid">${items.length?items.map(x=>`<article class="sticker-card" data-sid="${escapeHtml(x.id)}">${stickerMulti?`<input class="sticker-select" type="checkbox" ${stickerSelected.has(x.id)?'checked':''}>`:''}<div class="sticker-preview"><img loading="lazy" src="${escapeHtml(x.url)}" alt="${escapeHtml(x.description)}" onerror="this.style.display='none';this.parentElement.textContent='图片加载失败'"/></div><div class="sticker-actions"><button class="sticker-copy" data-copy-sticker="${escapeHtml(x.id)}">一键复制</button><button class="sticker-edit" data-edit-sticker="${escapeHtml(x.id)}">编辑</button></div><button type="button" class="sticker-del" data-del-sticker="${escapeHtml(x.id)}" title="删除这个表情包" aria-label="删除这个表情包">🗑</button></article>`).join(''):'<div style="grid-column:1/-1;text-align:center;color:var(--dim);padding:30px 8px">这个分类还没有表情包</div>'}</div></div></div>`;
    page.querySelector('#st-back').onclick=showMorePage;page.querySelectorAll('[data-cat]').forEach(b=>b.onclick=()=>{stickerCategory=b.dataset.cat;stickerSelected.clear();renderStickerPage();});page.querySelector('#st-newcat').onclick=()=>{const n=prompt('请输入分类名称');if(!n||!n.trim())return;const name=n.trim();if(stickerData.categories.includes(name)){showToast('分类已存在。','err');return;}stickerData.categories.push(name);stickerCategory=name;saveStickers();renderStickerPage();};page.querySelector('#st-add').onclick=()=>showStickerImportChoices();page.querySelector('#st-catmanage').onclick=()=>showStickerCategoryManager();page.querySelector('#st-multi').onclick=()=>{stickerMulti=!stickerMulti;stickerSelected.clear();renderStickerPage();};const all=page.querySelector('#st-all');if(all)all.onclick=()=>{items.forEach(x=>stickerSelected.add(x.id));renderStickerPage();};const del=page.querySelector('#st-delete');if(del)del.onclick=()=>{if(!stickerSelected.size)return;if(!confirm(`确定删除选中的 ${stickerSelected.size} 个表情包？`))return;stickerData.items=stickerData.items.filter(x=>!stickerSelected.has(x.id));stickerSelected.clear();saveStickers();renderStickerPage();};const move=page.querySelector('#st-move');if(move)move.onclick=()=>{if(!stickerSelected.size)return;const opts=stickerData.categories.map((c,i)=>`${i+1}. ${c}`).join('\n');const n=prompt('输入目标分类序号：\n'+opts);const idx=Number(n)-1;if(!Number.isInteger(idx)||idx<0||idx>=stickerData.categories.length)return;const cat=stickerData.categories[idx];stickerData.items.forEach(x=>{if(stickerSelected.has(x.id))x.category=cat;});stickerSelected.clear();saveStickers();stickerCategory=cat;renderStickerPage();};page.querySelectorAll('.sticker-card').forEach(card=>{const cb=card.querySelector('.sticker-select');if(cb)cb.onchange=()=>{cb.checked?stickerSelected.add(card.dataset.sid):stickerSelected.delete(card.dataset.sid);};});page.querySelectorAll('[data-copy-sticker]').forEach(b=>b.onclick=async()=>{const x=stickerData.items.find(i=>i.id===b.dataset.copySticker);if(!x)return;const text=`$表情包：${x.description}：${x.url}`;try{await copyText(text);showToast('表情包内容已复制。','ok');}catch(_){showToast('复制失败，请检查剪贴板权限。','err');}});page.querySelectorAll('[data-edit-sticker]').forEach(b=>b.onclick=()=>editSticker(b.dataset.editSticker));page.querySelectorAll('[data-del-sticker]').forEach(b=>b.onclick=e=>{e.stopPropagation();const x=stickerData.items.find(i=>i.id===b.dataset.delSticker);if(!x)return;if(!confirm(`删除这个表情包？${x.description?`\n「${x.description.slice(0,30)}」`:''}`))return;stickerData.items=stickerData.items.filter(i=>i.id!==x.id);stickerSelected.delete(x.id);saveStickers();renderStickerPage();showToast('已删除。','ok');});}
  function showStickerCategoryManager(){
    const page=panel.querySelector('#wardrobe-page');
    const overlay=document.createElement('div');overlay.className='wardrobe-detail-backdrop';
    const counts=c=>stickerData.items.filter(x=>x.category===c).length;
    overlay.innerHTML=`<section class="wardrobe-detail" style="max-width:360px"><div class="mc-dhead"><span></span><b class="mc-dt">表情包分类管理</b><button type="button" data-close>×</button></div><p style="font-size:12px;color:#bdbdca">改名只改分类名，里面的表情包不变；删除分类时，里面的表情包会移到「默认」（「默认」分类不能删除）。按住右边的 ≡ 上下拖动可以调整顺序。</p><div style="display:grid;gap:7px">${stickerData.categories.map((c,i)=>`<div data-sort-row="${escapeHtml(c)}" style="display:flex;align-items:center;gap:6px;padding:7px;border:1px solid #484454;border-radius:8px"><span style="overflow-wrap:anywhere;flex:1;min-width:0">${escapeHtml(c)} <small style="color:var(--dim)">(${counts(c)})</small></span><button type="button" data-rename-sticker-cat="${escapeHtml(c)}">改名</button>${c==='默认'?'':`<button type="button" data-delete-sticker-cat="${escapeHtml(c)}">删除</button>`}<span class="drag-handle" data-drag title="按住拖动排序" aria-label="按住拖动排序">≡</span></div>`).join('')}</div></section>`;
    page.appendChild(overlay);
    overlay.querySelector('[data-close]').onclick=()=>overlay.remove();
    overlay.addEventListener('click',e=>{if(e.target===overlay)overlay.remove();});
    makeDragSortable(overlay,order=>{stickerData.categories=order.filter(c=>stickerData.categories.includes(c));saveStickers();renderStickerPage();if(!overlay.isConnected)showStickerCategoryManager();});
    overlay.querySelectorAll('[data-delete-sticker-cat]').forEach(btn=>btn.onclick=()=>{
      const name=btn.dataset.deleteStickerCat; if(name==='默认')return;
      const n=stickerData.items.filter(x=>x.category===name).length;
      if(!confirm(`删除分类「${name}」？${n?`里面的 ${n} 个表情包会移到「默认」。`:''}`))return;
      if(!stickerData.categories.includes('默认'))stickerData.categories.unshift('默认');
      stickerData.items.forEach(x=>{if(x.category===name)x.category='默认';});
      stickerData.categories=stickerData.categories.filter(c=>c!==name);
      if(stickerCategory===name)stickerCategory='默认';
      saveStickers();overlay.remove();renderStickerPage();showStickerCategoryManager();showToast(`已删除分类「${name}」${n?`，${n} 个表情包移到了「默认」`:''}。`,'ok');
    });
    overlay.querySelectorAll('[data-rename-sticker-cat]').forEach(btn=>btn.onclick=()=>{
      const oldName=btn.dataset.renameStickerCat;const next=askCategoryRename(oldName,stickerData.categories);if(!next)return;
      stickerData.categories=stickerData.categories.map(c=>c===oldName?next:c);
      stickerData.items.forEach(x=>{if(x.category===oldName)x.category=next;});
      if(stickerCategory===oldName)stickerCategory=next;
      saveStickers();overlay.remove();renderStickerPage();showStickerCategoryManager();showToast(`已改名为「${next}」。`,'ok');
    });
  }
  function showStickerImportChoices(){
    const page=panel.querySelector('#wardrobe-page');
    const overlay=document.createElement('div');overlay.className='wardrobe-detail-backdrop';
    overlay.innerHTML=`<section class="wardrobe-detail" style="max-width:360px"><div class="mc-dhead"><span></span><b class="mc-dt">导入表情包</b><button type="button" data-close>×</button></div><div class="detail-actions" style="display:grid;grid-template-columns:1fr 1fr;margin-top:16px"><button type="button" data-manual>手动导入</button><button type="button" data-file>文件导入</button></div></section>`;
    page.appendChild(overlay);overlay.querySelector('[data-close]').onclick=()=>overlay.remove();
    overlay.querySelector('[data-manual]').onclick=()=>{overlay.remove();stickerManualImport();};
    overlay.querySelector('[data-file]').onclick=()=>{overlay.remove();stickerFileImport();};
  }
  function stickerImportCategoryOptions(selected){
    return `<option value="">选择分类…</option>${stickerData.categories.map(c=>`<option value="${escapeHtml(c)}" ${c===selected?'selected':''}>${escapeHtml(c)}</option>`).join('')}<option value="__new__">＋ 新建分类</option>`;
  }
  function parseStickerLines(raw){
    const parsed=[];
    const lines=String(raw||'').replace(/\uFEFF/g,'').replace(/[\u200B-\u200D\u2060]/g,'').split(/\r\n|\n|\r/);
    for(const rawLine of lines){
      const line=rawLine.trim();if(!line)continue;
      // 兼容中文/英文冒号、复制文档时产生的空格，以及 URL 后面的标点。
      const match=line.match(/^(.*?)\s*[:：]\s*(https?:\/\/\S+)/i);
      if(!match)continue;
      const description=match[1].trim();
      let url=match[2].trim().replace(/[，。；;,]+$/,'');
      // 去除 URL 尾部常见的句末符号，但不触碰查询参数与签名。
      url=url.replace(/[)\]}>”’』」]+$/,'');
      if(!description||!/^https?:\/\//i.test(url))continue;
      try{const u=new URL(url);if(!/^https?:$/.test(u.protocol))continue;}catch(_){continue;}
      parsed.push({description,url});
    }
    return parsed;
  }
  function stickerImportForm(mode,raw,fileName=''){
    const page=panel.querySelector('#wardrobe-page'),overlay=document.createElement('div');overlay.className='wardrobe-detail-backdrop';
    const initial=stickerCategory==='全部'?'默认':stickerCategory;
    overlay.innerHTML=`<section class="wardrobe-detail" style="display:flex;flex-direction:column;max-height:90%;min-height:0;width:min(520px,94vw)"><div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex:0 0 auto"><strong>${mode==='manual'?'手动导入':'文件导入'}</strong><button type="button" data-close>×</button></div><label>导入到分类<select id="st-import-category" style="width:100%;margin-top:6px;background:#202027;color:var(--fg);border:1px solid var(--border);border-radius:7px;padding:9px">${stickerImportCategoryOptions(initial)}</select></label><div id="st-new-category-wrap" style="display:none"><input id="st-new-category" placeholder="输入新分类名称" style="width:100%;box-sizing:border-box;background:#202027;color:var(--fg);border:1px solid var(--border);border-radius:7px;padding:9px"></div>${mode==='manual'?`<label>表情包内容（默认一行一条）<textarea id="st-import-text" placeholder="开心：https://example.com/happy.png\n无语：https://example.com/blank.png" style="min-height:140px">${escapeHtml(raw||'')}</textarea></label>`:`<div style="font-size:12px;color:var(--dim);line-height:1.5">${escapeHtml(fileName||'已读取文件')}<br>请检查下面的识别预览；图片暂时无法加载也不会阻止导入。</div>`}<div id="st-import-count" style="font-size:12px;color:var(--dim);margin:4px 0"></div><div id="st-import-preview" style="display:grid;gap:7px;max-height:42vh;min-height:0;overflow-y:auto;-webkit-overflow-scrolling:touch;border-top:1px solid var(--border);padding-top:8px"></div><div class="detail-actions" style="flex:0 0 auto"><button type="button" data-confirm>确认导入</button><button type="button" data-cancel>取消</button></div></section>`;
    page.appendChild(overlay);
    const close=()=>overlay.remove();overlay.querySelector('[data-close]').onclick=close;overlay.querySelector('[data-cancel]').onclick=close;
    const cat=overlay.querySelector('#st-import-category'),newWrap=overlay.querySelector('#st-new-category-wrap');
    cat.onchange=()=>{newWrap.style.display=cat.value==='__new__'?'block':'none';};
    const text=overlay.querySelector('#st-import-text'),count=overlay.querySelector('#st-import-count'),preview=overlay.querySelector('#st-import-preview');
    const source=()=>mode==='manual'?(text?.value||''):raw;
    const update=()=>{
      const value=source(),parsed=parseStickerLines(value),total=value.split(/\r\n|\n|\r/).filter(x=>x.trim()).length,invalid=Math.max(0,total-parsed.length);
      count.textContent=`识别到 ${parsed.length} 条${invalid?`，另有 ${invalid} 行未识别`:''}。重复链接会保留；图片加载失败不影响导入。`;
      preview.innerHTML=parsed.length?parsed.map((x,i)=>`<div style="display:grid;grid-template-columns:58px minmax(0,1fr);gap:9px;align-items:center;padding:5px 0;border-bottom:1px solid var(--border)"><img src="${escapeHtml(x.url)}" alt="" loading="lazy" style="width:58px;height:58px;object-fit:contain;border-radius:6px;background:#17171d" onerror="this.style.opacity='.25';this.title='预览加载失败，仍可导入'"><div style="min-width:0"><div style="font-size:13px;color:var(--fg);overflow-wrap:anywhere">${escapeHtml(x.description)}</div><div style="font-size:11px;color:var(--dim);overflow-wrap:anywhere;margin-top:3px">${escapeHtml(x.url)}</div></div></div>`).join(''):'<div style="font-size:12px;color:var(--dim);padding:12px 4px">暂未识别到条目，请检查是否为“描述：图片链接”。</div>';
    };
    if(text)text.addEventListener('input',update);update();
    overlay.querySelector('[data-confirm]').onclick=()=>{
      let category=cat.value;if(category==='__new__')category=(overlay.querySelector('#st-new-category')?.value||'').trim();
      if(!category){showToast('请选择分类或新建分类。','err');return;}
      const parsed=parseStickerLines(source());
      if(!parsed.length){showToast('没有识别到有效内容，请检查描述和图片链接。','err');return;}
      if(!stickerData.categories.includes(category))stickerData.categories.push(category);
      parsed.forEach(x=>stickerData.items.unshift({id:'st-'+Date.now()+'-'+Math.random().toString(16).slice(2),...x,category,createdAt:Date.now()}));
      saveStickers();stickerCategory=category;stickerSelected.clear();close();renderStickerPage();showToast(`已导入 ${parsed.length} 个表情包。`,'ok');
    };
  }
  function stickerManualImport(){stickerImportForm('manual','');}
  async function stickerFileImport(){
    const input=document.createElement('input');input.type='file';input.accept='.txt,.docx,text/plain,application/vnd.openxmlformats-officedocument.wordprocessingml.document';
    input.onchange=async()=>{const file=input.files?.[0];if(!file)return;try{let raw='';if(/\.docx$/i.test(file.name)){if(typeof JSZip==='undefined')throw new Error('DOCX 解析组件未加载，请刷新页面后重试。');const zip=await JSZip.loadAsync(file);const doc=zip.file('word/document.xml');if(!doc)throw new Error('DOCX 文件中没有找到正文。');const xml=await doc.async('string');const parsed=new DOMParser().parseFromString(xml,'application/xml');raw=[...parsed.getElementsByTagName('w:p')].map(p=>[...p.getElementsByTagName('w:t')].map(t=>t.textContent||'').join('')).join('\n');}else{raw=await file.text();}if(!parseStickerLines(raw).length)throw new Error('没有识别到有效条目，请确认每行格式为「描述：URL」。');stickerImportForm('file',raw,file.name);}catch(e){showToast('文件读取失败：'+(e.message||'未知错误'),'err');}};input.click();
  }
  function editSticker(id){const x=stickerData.items.find(i=>i.id===id);if(!x)return;const d=prompt('编辑描述：',x.description);if(d===null)return;const u=prompt('编辑图片 URL：',x.url);if(u===null)return;let url;try{url=new URL(u.trim());if(!/^https?:$/.test(url.protocol))throw 0;}catch(_){showToast('URL 格式不正确。','err');return;}const c=prompt('所属分类：',x.category);if(c===null||!c.trim())return;const cat=c.trim();if(!stickerData.categories.includes(cat))stickerData.categories.push(cat);x.description=d.trim();x.url=url.href;x.category=cat;saveStickers();stickerCategory=cat;renderStickerPage();}
  async function copyText(text){let copied=false;if(W.navigator.clipboard?.writeText){try{await W.navigator.clipboard.writeText(String(text));return true;}catch(_){}}const ta=document.createElement('textarea');ta.value=String(text);ta.setAttribute('readonly','');ta.style.position='fixed';ta.style.left='0';ta.style.top='0';ta.style.width='1px';ta.style.height='1px';ta.style.opacity='0.01';document.body.appendChild(ta);ta.focus();ta.select();ta.setSelectionRange(0,ta.value.length);try{copied=document.execCommand('copy');}finally{ta.remove();}if(!copied)throw new Error('copy failed');return true;}

  // ================= 4.1：善用备忘录 =================
  const NOTES_KEY='mufycard_notes_v1';let noteItems=[];let noteCategoryFilter='全部';
  try{const x=JSON.parse(W.localStorage.getItem(NOTES_KEY)||'[]');if(Array.isArray(x))noteItems=x;}catch(_){}
  async function readNotesPersistent(){
    const candidates=[];
    try{const raw=W.localStorage.getItem(NOTES_KEY);if(raw!==null){const value=JSON.parse(raw);if(Array.isArray(value))candidates.push(value);}}catch(e){console.debug('[MufyCard] 备忘录网页存储读取失败',e);}
    try{if(typeof GM!=='undefined'&&typeof GM.getValue==='function'){const raw=await GM.getValue(NOTES_KEY,null);const value=typeof raw==='string'?JSON.parse(raw):raw;if(Array.isArray(value))candidates.push(value);}}catch(e){console.debug('[MufyCard] 备忘录 GM 存储读取失败',e);}
    try{if(typeof GM_getValue==='function'){const raw=await GM_getValue(NOTES_KEY,null);const value=typeof raw==='string'?JSON.parse(raw):raw;if(Array.isArray(value))candidates.push(value);}}catch(e){console.debug('[MufyCard] 备忘录旧版 GM 存储读取失败',e);}
    let record=null;try{record=await readListRecord(NOTES_KEY);}catch(e){console.warn('[MufyCard] 备忘录 IndexedDB 读取失败',e);}
    return mergeListSources(record,candidates);
  }
  // 备忘录采用串行写入：避免连续新增/编辑多条时，异步 GM 存储写入顺序颠倒，旧快照最后覆盖新快照。
  let notesSaveQueue=Promise.resolve();
  async function saveNotes(){
    const raw=JSON.stringify(noteItems);
    const writeTask=notesSaveQueue.catch(()=>{}).then(async()=>{
      let pageSaved=false,scriptSaved=false,dbSaved=false;
      try{await writeListRecord(NOTES_KEY,JSON.parse(raw));dbSaved=true;}catch(e){console.warn('[MufyCard] 备忘录 IndexedDB 写入失败',e);}
      // localStorage 同步写入，刷新/页面隐藏前也能立即留下最新完整列表。
      try{W.localStorage.setItem(NOTES_KEY,raw);pageSaved=W.localStorage.getItem(NOTES_KEY)===raw;}catch(e){console.warn('[MufyCard] 备忘录网页存储失败',e);}
      // GM 写入排队执行，防止多个保存请求并发完成时旧数据反向覆盖新数据。
      try{
        if(typeof GM!=='undefined'&&typeof GM.setValue==='function'){
          await GM.setValue(NOTES_KEY,raw);
          if(typeof GM.getValue==='function'){const check=await GM.getValue(NOTES_KEY,null);scriptSaved=(typeof check==='string'?check:JSON.stringify(check))===raw;}else scriptSaved=true;
        }else if(typeof GM_setValue==='function'){
          await GM_setValue(NOTES_KEY,raw);
          if(typeof GM_getValue==='function'){const check=await GM_getValue(NOTES_KEY,null);scriptSaved=(typeof check==='string'?check:JSON.stringify(check))===raw;}else scriptSaved=true;
        }
      }catch(e){console.warn('[MufyCard] 备忘录脚本存储失败',e);}
      if(!pageSaved&&!scriptSaved&&!dbSaved){showToast('备忘录保存失败：浏览器没有成功保存数据。','err');return false;}
      return true;
    });
    notesSaveQueue=writeTask;
    return writeTask;
  }
  // 页面切到后台或刷新时，再同步落一份最新列表到网页存储。
  function flushNotesToPageStorage(){try{W.localStorage.setItem(NOTES_KEY,JSON.stringify(noteItems));}catch(e){console.warn('[MufyCard] 备忘录刷新前保存失败',e);}}
  W.addEventListener('pagehide',flushNotesToPageStorage);
  W.addEventListener('beforeunload',flushNotesToPageStorage);

  // ================= 小u新头像：独立头像库 =================
  const AVATAR_DB = 'mufycard_avatar_library_db_v1';
  const AVATAR_KEY = 'mufycard_avatar_library_v1';
  let avatarData = { categories: ['默认'], items: [] };
  let avatarCategory = '全部';
  let avatarMulti = false;
  const avatarSelected = new Set();
  let avatarLoadPromise = null;
  function openAvatarDB() {
    return new Promise((resolve, reject) => {
      if (!W.indexedDB) { reject(new Error('IndexedDB 不可用')); return; }
      const req = W.indexedDB.open(AVATAR_DB, 1);
      req.onupgradeneeded = () => { if (!req.result.objectStoreNames.contains('data')) req.result.createObjectStore('data'); };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error || new Error('头像库数据库打开失败'));
    });
  }
  async function readAvatarDB() {
    const db = await openAvatarDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('data', 'readonly');
      const req = tx.objectStore('data').get('avatars');
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => reject(req.error);
      tx.oncomplete = () => db.close();
    });
  }
  async function writeAvatarDB(value) {
    const db = await openAvatarDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('data', 'readwrite');
      tx.objectStore('data').put(value, 'avatars');
      tx.oncomplete = () => { db.close(); resolve(true); };
      tx.onerror = () => { const error = tx.error; db.close(); reject(error); };
      tx.onabort = () => { const error = tx.error; db.close(); reject(error || new Error('头像库保存事务中断')); };
    });
  }
  function normalizeAvatarData(value) {
    const categories = Array.isArray(value?.categories) ? value.categories.map(x => String(x || '').trim()).filter(Boolean) : [];
    const items = Array.isArray(value?.items) ? value.items.filter(x => x && typeof x === 'object' && (x.url || x.image)).map((x, i) => ({
      id: String(x.id || `avatar-${Date.now()}-${i}-${Math.random().toString(36).slice(2,6)}`),
      name: String(x.name || '未命名头像'), url: String(x.url || x.image || ''), category: String(x.category || '默认'),
      order: Number.isFinite(Number(x.order)) ? Number(x.order) : i, createdAt: x.createdAt || Date.now()
    })) : [];
    return { categories: [...new Set(['默认', ...categories])], items };
  }
  async function loadAvatarData() {
    if (avatarLoadPromise) return avatarLoadPromise;
    avatarLoadPromise = (async () => {
      try {
        const saved = await readAvatarDB();
        if (saved) { avatarData = normalizeAvatarData(saved); return; }
      } catch (error) { console.warn('[MufyCard] 头像库 IndexedDB 读取失败，尝试备用存储', error); }
      try {
        const raw = await persistentReadAsync(AVATAR_KEY, null);
        if (raw) avatarData = normalizeAvatarData(typeof raw === 'string' ? JSON.parse(raw) : raw);
      } catch (error) { console.warn('[MufyCard] 头像库备用数据读取失败', error); }
    })();
    return avatarLoadPromise;
  }
  async function saveAvatarData() {
    avatarData.items.forEach((item, index) => { item.order = index; });
    try { await writeAvatarDB(avatarData); return true; }
    catch (error) {
      console.warn('[MufyCard] 头像库 IndexedDB 保存失败，尝试脚本存储', error);
      const ok = await persistentWrite(AVATAR_KEY, JSON.stringify(avatarData));
      if (!ok) showToast('头像保存失败：本地存储不可用或空间不足。', 'err');
      return ok;
    }
  }
  function avatarVisibleItems() {
    return avatarData.items.filter(item => avatarCategory === '全部' || item.category === avatarCategory).sort((a,b) => Number(a.order||0) - Number(b.order||0));
  }
  function renderAvatarPage() {
    const page = panel.querySelector('#wardrobe-page');
    ['roles-toolbar','archive-toolbar','mask-toolbar','list-container'].forEach(id => panel.querySelector('#'+id).style.display='none');
    panel.querySelector('#more-page').classList.remove('active'); page.classList.add('active');
    panel.querySelectorAll('.tab-btn').forEach(b => b.classList.toggle('active', b.id === 'tab-more'));
    const cats = ['全部', ...avatarData.categories];
    const items = avatarVisibleItems();
    const selectedVisible = items.filter(x => avatarSelected.has(x.id)).length;
    page.innerHTML = `<div class="wardrobe-head"><button id="avatar-back" type="button">← 返回</button><strong>💤小u新头像</strong><span aria-hidden="true"></span></div>
      <div class="avatar-tools"><button id="avatar-url-add" type="button">图片 URL</button><button class="avatar-file-picker" id="avatar-file-button" type="button">上传图片</button><input id="avatar-file-input" type="file" accept="image/*" aria-label="选择要上传的头像图片" style="display:none"><button id="avatar-category-add" type="button">＋ 分类</button><button id="avatar-category-manage" type="button">分类管理</button><button id="avatar-import" type="button">导入</button><button id="avatar-multi" type="button" class="${avatarMulti?'avatar-multi-active':''}">${avatarMulti?'退出多选':'多选'}</button>${avatarMulti?`<button id="avatar-all" type="button">${items.length && selectedVisible===items.length?'取消全选':'全选'}</button><button id="avatar-move" type="button">批量移动</button><button id="avatar-delete" type="button">批量删除</button><small>已选 ${selectedVisible}</small>`:''}<span>${items.length} 张</span></div>
      <div class="avatar-layout"><nav class="avatar-cats">${cats.map(c=>`<button type="button" class="avatar-cat ${c===avatarCategory?'active':''}" data-avatar-cat="${escapeHtml(c)}">${escapeHtml(c)}</button>`).join('')}</nav>
      <div class="avatar-grid" id="avatar-grid">${items.length ? items.map(item=>`<article class="avatar-card ${avatarSelected.has(item.id)?'is-selected':''}" data-avatar-id="${escapeHtml(item.id)}">${avatarMulti?`<input class="avatar-select" type="checkbox" data-avatar-select="${escapeHtml(item.id)}" ${avatarSelected.has(item.id)?'checked':''}>`:''}<div class="avatar-image-wrap"><img src="${escapeHtml(item.url)}" alt="${escapeHtml(item.name)}" loading="eager" decoding="async" onerror="this.dataset.failed='1';this.alt='图片加载失败';this.parentElement.classList.add('avatar-image-failed')"><button class="avatar-drag" type="button" title="按住拖动调整位置" aria-label="拖动调整位置">⠿</button></div><div class="avatar-name" title="${escapeHtml(item.name)}">${escapeHtml(item.name)}</div><div class="avatar-card-actions"><button class="avatar-copy" type="button" data-avatar-copy="${escapeHtml(item.id)}">一键复制</button><button class="avatar-edit" type="button" data-avatar-edit="${escapeHtml(item.id)}">编辑</button></div></article>`).join('') : '<div class="avatar-empty">这个分类还没有头像。可以通过图片 URL 或上传图片添加。</div>'}</div></div>`;
    page.querySelector('#avatar-back').onclick = showMorePage;
    page.querySelector('#avatar-url-add').onclick = addAvatarByUrl;
    const avatarFileInput=page.querySelector('#avatar-file-input');
    const avatarFileButton=page.querySelector('#avatar-file-button');
    if(avatarFileButton && avatarFileInput) avatarFileButton.addEventListener('click', event=>{ event.preventDefault(); event.stopPropagation(); avatarFileInput.click(); });
    if(avatarFileInput) avatarFileInput.addEventListener('change', event=>{ const file=event.target.files&&event.target.files[0]; if(file) void addAvatarByFile(file); event.target.value=''; });
    page.querySelector('#avatar-category-add').onclick = addAvatarCategory;
    page.querySelector('#avatar-category-manage').onclick = manageAvatarCategories;
    page.querySelector('#avatar-import').onclick = importAvatarLibrary;
    page.querySelector('#avatar-multi').onclick = () => { avatarMulti=!avatarMulti; avatarSelected.clear(); renderAvatarPage(); };
    page.querySelectorAll('[data-avatar-cat]').forEach(button => button.onclick = () => { avatarCategory = button.dataset.avatarCat; avatarSelected.clear(); renderAvatarPage(); });
    const allButton=page.querySelector('#avatar-all');
    if(allButton) allButton.onclick=()=>{ if(items.length && items.every(x=>avatarSelected.has(x.id))) items.forEach(x=>avatarSelected.delete(x.id)); else items.forEach(x=>avatarSelected.add(x.id)); renderAvatarPage(); };
    const moveButton=page.querySelector('#avatar-move');
    if(moveButton) moveButton.onclick=()=>{ if(!avatarSelected.size)return; const opts=avatarData.categories.map((c,i)=>`${i+1}. ${c}`).join('\n'); const n=prompt('输入目标分类序号：\n'+opts); if(n===null)return; const idx=Number(n)-1; if(!Number.isInteger(idx)||idx<0||idx>=avatarData.categories.length){showToast('分类序号无效。','err');return;} const cat=avatarData.categories[idx]; avatarData.items.forEach(x=>{if(avatarSelected.has(x.id))x.category=cat;}); avatarSelected.clear(); void saveAvatarData().then(()=>{avatarCategory=cat;renderAvatarPage();showToast('已批量移动头像。','ok');}); };
    const deleteButton=page.querySelector('#avatar-delete');
    if(deleteButton) deleteButton.onclick=()=>{ if(!avatarSelected.size)return; if(!confirm(`确定删除选中的 ${avatarSelected.size} 张头像吗？`))return; avatarData.items=avatarData.items.filter(x=>!avatarSelected.has(x.id)); avatarSelected.clear(); void saveAvatarData().then(ok=>{if(ok){renderAvatarPage();showToast('选中的头像已删除。','ok');}}); };
    page.querySelectorAll('[data-avatar-select]').forEach(cb=>cb.onchange=()=>{cb.checked?avatarSelected.add(cb.dataset.avatarSelect):avatarSelected.delete(cb.dataset.avatarSelect);cb.closest('.avatar-card')?.classList.toggle('is-selected',cb.checked);const small=page.querySelector('.avatar-tools small');if(small)small.textContent='已选 '+items.filter(x=>avatarSelected.has(x.id)).length;const all=page.querySelector('#avatar-all');if(all)all.textContent=items.length&&items.every(x=>avatarSelected.has(x.id))?'取消全选':'全选';});
    // 页面级事件委托，复制和编辑按钮在移动端也能稳定响应。
    page.onclick = async event => {
      const copyButton = event.target.closest('[data-avatar-copy]');
      const editButton = event.target.closest('[data-avatar-edit]');
      if (copyButton) {
        event.preventDefault(); event.stopPropagation();
        const item = avatarData.items.find(x => x.id === copyButton.dataset.avatarCopy); if (!item) return;
        try { await copyText(item.url); showToast('图片 URL 已复制。','ok'); }
        catch (_) { showToast('复制失败：浏览器未授予剪贴板权限。','err'); }
        return;
      }
      if (editButton) { event.preventDefault(); event.stopPropagation(); editAvatar(editButton.dataset.avatarEdit); }
    };
    bindAvatarReorder(page.querySelector('#avatar-grid'));
  }
  async function openAvatarPage() {
    await loadAvatarData();
    avatarCategory = '全部';
    avatarMulti = false; avatarSelected.clear();
    renderAvatarPage();
  }
  function addAvatarCategory() {
    const name = prompt('请输入新头像分类名称：');
    if (!name || !name.trim()) return;
    const category = name.trim();
    if (avatarData.categories.includes(category)) { showToast('这个分类已经存在。','err'); return; }
    avatarData.categories.push(category); avatarCategory = category; void saveAvatarData(); renderAvatarPage();
  }
  function manageAvatarCategories() {
    const categories = avatarData.categories;
    if (!categories.length) { showToast('目前没有可管理的分类。','err'); return; }
    const list = categories.map((name,index)=>`${index+1}. ${name}`).join('\n');
    const choice = prompt(`输入要管理的分类序号：\n${list}`);
    if (choice === null) return;
    const index = Number(choice)-1;
    if (!Number.isInteger(index) || index<0 || index>=categories.length) { showToast('分类序号无效。','err'); return; }
    const oldName = categories[index];
    const action = prompt(`分类：${oldName}\n输入 1 重命名，输入 2 删除。`, '1');
    if (action === '1') {
      const nextName = prompt('请输入新的分类名称：', oldName);
      if (nextName === null || !nextName.trim()) return;
      const clean = nextName.trim();
      if (clean !== oldName && categories.includes(clean)) { showToast('这个分类名称已经存在。','err'); return; }
      categories[index] = clean;
      avatarData.items.forEach(item=>{if(item.category===oldName)item.category=clean;});
      if (avatarCategory===oldName) avatarCategory=clean;
    } else if (action === '2') {
      if (!confirm(`删除分类「${oldName}」？其中的头像会移动到「默认」，不会删除头像图片。`)) return;
      avatarData.categories.splice(index,1);
      avatarData.items.forEach(item=>{if(item.category===oldName)item.category='默认';});
      if (avatarCategory===oldName) avatarCategory='全部';
    } else return;
    void saveAvatarData().then(()=>renderAvatarPage());
  }
  function addAvatarByUrl() {
    const urlText = prompt('请输入头像图片 URL（http 或 https）：');
    if (urlText === null || !urlText.trim()) return;
    let url;
    try { url = new URL(urlText.trim()); if (!/^https?:$/.test(url.protocol)) throw new Error('协议不支持'); }
    catch (_) { showToast('图片 URL 格式不正确。','err'); return; }
    const name = prompt('给这张头像起个名字：', '新头像');
    if (name === null) return;
    const category = avatarCategory === '全部' ? (avatarData.categories[0] || '默认') : avatarCategory;
    avatarData.items.push({ id:`avatar-${Date.now()}-${Math.random().toString(36).slice(2,7)}`, name:name.trim()||'新头像', url:url.href, category, order:avatarData.items.length, createdAt:Date.now() });
    void saveAvatarData().then(ok => { if(ok)showToast('头像已添加。','ok'); renderAvatarPage(); });
  }
  async function addAvatarByFile(file) {
    if (!file) return;
    try {
      if (!file.type || !/^image\//i.test(file.type)) { showToast('请选择图片文件。','err'); return; }
      if (file.size > 20 * 1024 * 1024) { showToast('图片超过 20MB，请先压缩后再上传。','err'); return; }
      // 安卓 Via / Edge 对超大 DataURL 与部分图片格式的处理差异较大：
      // 优先将图片缩放并转为通用 JPEG，显著降低 IndexedDB 存储体积；失败时回退原文件读取。
      async function makeCompactDataUrl(sourceFile) {
        let bitmap = null;
        let objectUrl = '';
        try {
          if (typeof W.createImageBitmap === 'function') bitmap = await W.createImageBitmap(sourceFile);
          else if (typeof URL !== 'undefined' && URL.createObjectURL) {
            objectUrl = URL.createObjectURL(sourceFile);
            bitmap = await new Promise((resolve, reject) => {
              const img = new Image();
              img.onload = () => resolve(img);
              img.onerror = () => reject(new Error('浏览器无法解码这张图片'));
              img.src = objectUrl;
            });
          }
          if (bitmap && W.document && W.document.createElement) {
            const width = Number(bitmap.width || bitmap.naturalWidth || 0);
            const height = Number(bitmap.height || bitmap.naturalHeight || 0);
            if (width > 0 && height > 0) {
              const scale = Math.min(1, 1600 / Math.max(width, height));
              const canvas = W.document.createElement('canvas');
              canvas.width = Math.max(1, Math.round(width * scale));
              canvas.height = Math.max(1, Math.round(height * scale));
              const ctx = canvas.getContext('2d');
              if (ctx) {
                ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
                const blob = await new Promise(resolve => {
                  if (canvas.toBlob) canvas.toBlob(resolve, 'image/webp', 0.86);
                  else resolve(null);
                });
                if (blob && blob.size) return await new Promise((resolve, reject) => {
                  const reader = new FileReader();
                  reader.onload = () => resolve(String(reader.result || ''));
                  reader.onerror = () => reject(reader.error || new Error('压缩图片读取失败'));
                  reader.readAsDataURL(blob);
                });
              }
            }
          }
        } finally {
          try { if (bitmap && typeof bitmap.close === 'function') bitmap.close(); } catch (_) {}
          try { if (objectUrl) URL.revokeObjectURL(objectUrl); } catch (_) {}
        }
        return await new Promise((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(String(reader.result || ''));
          reader.onerror = () => reject(reader.error || new Error('图片读取失败'));
          reader.onabort = () => reject(new Error('图片读取已取消'));
          reader.readAsDataURL(sourceFile);
        });
      }
      const dataUrl = await makeCompactDataUrl(file);
      if (!/^data:image\/(?:jpeg|png|gif|webp|bmp|svg\+xml);base64,/i.test(dataUrl)) throw new Error('浏览器没有读取到有效图片数据');
      // 保存前先让当前浏览器实际解码一次，避免把无法显示的内容写进头像库。
      await new Promise((resolve, reject) => {
        const test = new Image();
        test.onload = () => resolve(true);
        test.onerror = () => reject(new Error('图片已读取，但当前浏览器无法显示该图片格式'));
        test.src = dataUrl;
      });
      const name = prompt('给这张头像起个名字：', file.name.replace(/\.[^.]+$/, ''));
      if (name === null) return;
      const category = avatarCategory === '全部' ? (avatarData.categories[0] || '默认') : avatarCategory;
      avatarData.items.push({ id:`avatar-${Date.now()}-${Math.random().toString(36).slice(2,7)}`, name:name.trim()||'新头像', url:dataUrl, category, order:avatarData.items.length, createdAt:Date.now() });
      const ok = await saveAvatarData();
      if(ok){ renderAvatarPage(); showToast('本地头像已上传并保存。','ok'); }
      else {
        avatarData.items.pop();
        showToast('图片已读取，但浏览器本地存储失败。请减少图片数量或检查存储权限。','err');
      }
    } catch(error) { console.error('[MufyCard] 头像上传失败',error); showToast(`头像上传失败：${error?.message||error}`,'err'); }
  }

  function editAvatar(id) {
    const item = avatarData.items.find(x=>x.id===id); if(!item)return;
    const next = prompt('编辑头像图片 URL：\n输入新的 http/https URL；留空后可选择删除。', /^https?:\/\//i.test(item.url) ? item.url : item.url);
    if(next===null)return;
    const value=next.trim();
    if(!value){
      if(!confirm(`URL 留空。确定删除头像「${item.name}」吗？`))return;
      avatarData.items=avatarData.items.filter(x=>x.id!==id); avatarSelected.delete(id);
      void saveAvatarData().then(ok=>{if(ok){renderAvatarPage();showToast('头像已删除。','ok');}}); return;
    }
    try { const parsed=new URL(value); if(!/^https?:$/.test(parsed.protocol))throw new Error('协议不支持'); item.url=parsed.href; }
    catch(_){showToast('图片 URL 格式不正确，请使用 http 或 https 地址。','err');return;}
    void saveAvatarData().then(ok=>{if(ok)showToast('图片 URL 已更新。','ok');renderAvatarPage();});
  }
  function changeAvatarUrl(id) {
    const item = avatarData.items.find(x=>x.id===id); if(!item)return;
    const next = prompt('输入这张头像的图片 URL（http/https）。如果是本地上传的图片，替换为 URL 后将改为使用网络图片：', /^https?:\/\//i.test(item.url) ? item.url : '');
    if(next===null)return;
    const value=next.trim();
    if(!value){showToast('图片 URL 不能为空；如需保留本地图片，请取消操作。','err');return;}
    try { const parsed=new URL(value); if(!/^https?:$/.test(parsed.protocol))throw new Error('协议不支持'); item.url=parsed.href; }
    catch(_){showToast('图片 URL 格式不正确，请使用 http 或 https 地址。','err');return;}
    void saveAvatarData().then(ok=>{if(ok)showToast('图片 URL 已更新。','ok');renderAvatarPage();});
  }
  function bindAvatarReorder(grid) {
    if(!grid)return;
    let dragging=null, pointerId=null, moved=false;
    const cards=()=>[...grid.querySelectorAll('.avatar-card')];
    const finish=async()=>{
      if(!dragging)return;
      dragging.classList.remove('is-dragging');
      const ids=cards().map(x=>x.dataset.avatarId);
      const orderMap=new Map(ids.map((id,i)=>[id,i]));
      const visibleSet=new Set(ids);
      avatarData.items.forEach(item=>{if(visibleSet.has(item.id))item.order=orderMap.get(item.id);});
      const visibleItems=avatarData.items.filter(x=>visibleSet.has(x.id)).sort((a,b)=>a.order-b.order);
      const hiddenItems=avatarData.items.filter(x=>!visibleSet.has(x.id));
      avatarData.items=[...visibleItems,...hiddenItems];
      dragging=null; pointerId=null;
      await saveAvatarData();
      if(moved)showToast('头像排列已保存。','ok');
    };
    grid.querySelectorAll('.avatar-card').forEach(card=>{
      const handle=card.querySelector('.avatar-drag');
      handle.addEventListener('pointerdown',e=>{
        e.preventDefault(); e.stopPropagation();
        dragging=card; pointerId=e.pointerId; moved=false;
        card.classList.add('is-dragging');
        try{grid.setPointerCapture(e.pointerId);}catch(_){}
      });
    });
    grid.addEventListener('pointermove',e=>{
      if(!dragging || (pointerId!==null && e.pointerId!==pointerId))return;
      const target=cards().find(card=>{
        if(card===dragging)return false;
        const r=card.getBoundingClientRect();
        return e.clientX>=r.left && e.clientX<=r.right && e.clientY>=r.top && e.clientY<=r.bottom;
      });
      if(!target)return;
      const rect=target.getBoundingClientRect();
      const before=e.clientY<rect.top+rect.height/2 || (Math.abs(e.clientY-rect.top-rect.height/2)<rect.height*.25 && e.clientX<rect.left+rect.width/2);
      grid.insertBefore(dragging,before?target:target.nextSibling); moved=true;
    });
    grid.addEventListener('pointerup',e=>{if(pointerId===null||e.pointerId===pointerId)void finish();});
    grid.addEventListener('pointercancel',()=>void finish());
    grid.addEventListener('lostpointercapture',()=>{if(dragging)void finish();});
  }
  function importAvatarLibrary() {
    const input=document.createElement('input'); input.type='file'; input.accept='.json,application/json';
    input.onchange=()=>{
      const file=input.files?.[0]; if(!file)return;
      const reader=new FileReader(); reader.onload=async()=>{
        try {
          const parsed=JSON.parse(String(reader.result||''));
          if(!Array.isArray(parsed.items)||!Array.isArray(parsed.categories))throw new Error('文件格式不正确');
          const imported=normalizeAvatarData(parsed);
          if(!confirm(`备份中有 ${imported.items.length} 张头像。选择“确定”将合并导入，重复 ID 会跳过；取消则不导入。`))return;
          const ids=new Set(avatarData.items.map(x=>x.id));
          imported.items.forEach(item=>{if(ids.has(item.id))return;ids.add(item.id);avatarData.items.push(item);});
          imported.categories.forEach(category=>{if(!avatarData.categories.includes(category))avatarData.categories.push(category);});
          const ok=await saveAvatarData(); if(ok){showToast('头像库备份已合并导入。','ok');renderAvatarPage();}
        } catch(error) { showToast(`导入失败：${error.message||error}`,'err'); }
      };
      reader.readAsText(file);
    };
    input.click();
  }

  function openNotesPage(){renderNotesPage();}
  function noteTitle(n){return (n.title||n.body?.split(/\r?\n/)[0]||'新备忘录').trim().slice(0,80);}
  function noteCategories(){return [...new Set(noteItems.map(n=>String(n.category||'').trim()).filter(Boolean))].sort((a,b)=>a.localeCompare(b,'zh'));}
  // 4.4.1：把文字放进网站的聊天输入框（不会自动发送，自己检查后再点发送）
  function findChatTextarea() {
    const box = document.querySelector('#mufy_chat_input_box');
    const ta = box ? (box.matches('textarea,[contenteditable="true"]') ? box : box.querySelector('textarea,[contenteditable="true"]')) : null;
    if (ta) return ta;
    if (!/^\/chat/.test(location.pathname)) return null;
    return [...document.querySelectorAll('textarea')].filter(t => !host.contains(t) && t.offsetParent !== null).pop() || null;
  }
  function insertIntoChatBox(text) {
    text = String(text || ''); if (!text.trim()) { showToast('这篇备忘录是空的。', 'err'); return false; }
    const ta = findChatTextarea();
    if (!ta) { showToast('先进入一个聊天页面，再点「填入聊天」。', 'err'); return false; }
    try {
      if (ta.isContentEditable) { ta.focus(); document.execCommand('insertText', false, text); }
      else {
        const cur = ta.value || ''; const next = cur && !/\s$/.test(cur) ? `${cur}\n${text}` : cur + text;
        const setter = Object.getOwnPropertyDescriptor(W.HTMLTextAreaElement.prototype, 'value')?.set;
        if (setter) setter.call(ta, next); else ta.value = next;
        ta.dispatchEvent(new Event('input', { bubbles: true })); ta.dispatchEvent(new Event('change', { bubbles: true }));
      }
      panel.hidden = true; try { saveFloatingState(); } catch (_) {}
      setTimeout(() => { try { ta.focus(); const L = (ta.value || '').length; ta.setSelectionRange?.(L, L); ta.scrollTop = ta.scrollHeight; } catch (_) {} }, 60);
      showToast('已填入聊天框，检查一下再发送。', 'ok'); return true;
    } catch (e) { showToast(`填入失败：${e?.message || e}`, 'err'); return false; }
  }
  function renderNotesPage(query=''){
    const page=panel.querySelector('#wardrobe-page');
    ['roles-toolbar','archive-toolbar','mask-toolbar','list-container'].forEach(id=>panel.querySelector('#'+id).style.display='none');
    panel.querySelector('#more-page').classList.remove('active');page.classList.add('active');
    panel.querySelectorAll('.tab-btn').forEach(b=>b.classList.toggle('active',b.id==='tab-more'));
    const q=String(query||'').toLowerCase();
    const categories=['全部','未分类',...noteCategories()];
    const list=noteItems.filter(n=>(noteCategoryFilter==='全部'||(noteCategoryFilter==='未分类'?!String(n.category||'').trim():String(n.category||'').trim()===noteCategoryFilter))&&(!q||`${n.title||''} ${n.body||''} ${n.category||''}`.toLowerCase().includes(q))).sort((a,b)=>(!!b.pinned-!!a.pinned)||(b.updatedAt||0)-(a.updatedAt||0));
    const noteEmptyMarkup = noteItems.length ? '<div style="text-align:center;color:var(--dim);padding:30px">这个分类下还没有备忘录。</div>' : '<div style="text-align:center;color:var(--dim);padding:30px">还没有备忘录，点击右上角 ＋ 开始记录。</div>';
    page.innerHTML=`<div class="wardrobe-head"><button id="notes-back">← 返回</button><strong>📝 善用备忘录</strong><button id="notes-add">＋</button></div><div class="wardrobe-tools" style="display:flex;gap:6px;flex-wrap:wrap"><input id="notes-search" type="search" placeholder="搜索备忘录…" value="${escapeHtml(query)}" style="flex:1 1 100%;min-width:0;background:#202027;color:var(--fg);border:1px solid var(--border);border-radius:7px;padding:8px"><select id="notes-category-filter" style="flex:1;min-width:0;background:#202027;color:var(--fg);border:1px solid var(--border);border-radius:7px;padding:7px">${categories.map(c=>`<option value="${escapeHtml(c)}" ${c===noteCategoryFilter?'selected':''}>${escapeHtml(c==='全部'?'全部分类':c)}</option>`).join('')}</select><button id="notes-category-manage" type="button" style="flex:0 0 auto;padding:6px 10px;border-radius:7px">管理分类</button></div><div class="note-list">${list.length?list.map(n=>`<div class="note-swipe" data-swipe-wrap="${escapeHtml(n.id)}"><div class="note-swipe-actions"><button type="button" data-note-fill="${escapeHtml(n.id)}">填入聊天</button><button type="button" data-note-pin="${escapeHtml(n.id)}">${n.pinned?'取消置顶':'置顶'}</button><button type="button" data-note-category="${escapeHtml(n.id)}">分类</button><button type="button" data-note-delete="${escapeHtml(n.id)}">删除</button></div><article class="note-row" data-note="${escapeHtml(n.id)}"><div class="note-title">${n.pinned?'📌 ':''}${escapeHtml(noteTitle(n))}</div><div class="note-preview">${escapeHtml((n.body||'').replace(/\s+/g,' ').slice(0,100))}</div><div class="note-meta">${escapeHtml(n.category||'未分类')} · ${new Date(n.updatedAt||Date.now()).toLocaleString()}</div></article></div>`).join(''):noteEmptyMarkup}</div>`;
    page.querySelector('#notes-back').onclick=showMorePage;
    page.querySelector('#notes-add').onclick=()=>editNote(null);
    page.querySelector('#notes-category-filter').onchange=e=>{noteCategoryFilter=e.target.value;renderNotesPage(query);};
    {const mb=page.querySelector('#notes-category-manage');if(mb)mb.onclick=()=>openNoteCategoryManager(query);}
    {const si=page.querySelector('#notes-search');let composing=false;const rerun=input=>{const pos=input.selectionStart;renderNotesPage(input.value);const next=panel.querySelector('#notes-search');next.focus();try{next.setSelectionRange(pos,pos);}catch(_){}};
      // 4.4.0：中文拼音输入时（输入法还在选字）不刷新页面，选完字再搜，否则输入法会被打断，只能打英文
      si.addEventListener('compositionstart',()=>{composing=true;});
      si.addEventListener('compositionend',e=>{composing=false;rerun(e.target);});
      si.oninput=e=>{if(composing||e.isComposing)return;rerun(e.target);};}
    page.querySelectorAll('[data-note]').forEach(row=>row.onclick=()=>{if(row.classList.contains('swiped')){row.classList.remove('swiped');return;}editNote(row.dataset.note);});
    page.querySelectorAll('[data-note-fill]').forEach(btn=>btn.onclick=e=>{e.stopPropagation();const n=noteItems.find(x=>x.id===btn.dataset.noteFill);if(n)insertIntoChatBox(n.body||n.title||'');});
    page.querySelectorAll('[data-note-pin]').forEach(btn=>btn.onclick=()=>{const n=noteItems.find(x=>x.id===btn.dataset.notePin);if(!n)return;n.pinned=!n.pinned;n.updatedAt=Date.now();saveNotes();renderNotesPage(query);});
    page.querySelectorAll('[data-note-category]').forEach(btn=>btn.onclick=()=>showNoteCategoryPicker(btn.dataset.noteCategory,query));
    page.querySelectorAll('[data-note-delete]').forEach(btn=>btn.onclick=()=>{const n=noteItems.find(x=>x.id===btn.dataset.noteDelete);if(!n)return;if(!confirm('确定删除这篇备忘录？'))return;noteItems=noteItems.filter(x=>x.id!==n.id);saveNotes();renderNotesPage(query);});
    page.querySelectorAll('[data-swipe-wrap]').forEach(wrap=>{const row=wrap.querySelector('.note-row');let sx=0,sy=0,dx=0,tracking=false;row.addEventListener('touchstart',e=>{const t=e.touches[0];sx=t.clientX;sy=t.clientY;dx=0;tracking=true;},{passive:true});row.addEventListener('touchmove',e=>{if(!tracking)return;const t=e.touches[0];dx=t.clientX-sx;const dy=t.clientY-sy;if(Math.abs(dy)>Math.abs(dx)){tracking=false;return;}if(dx<0)row.style.transform=`translateX(${Math.max(-248,dx)}px)`;},{passive:true});row.addEventListener('touchend',()=>{if(!tracking)return;tracking=false;row.style.transform='';if(dx<-45)row.classList.add('swiped');else if(dx>45)row.classList.remove('swiped');});});
  }
  // 4.4.0：备忘录分类管理——改名、删除（删除后里面的备忘录变成「未分类」，不会删掉备忘录本身）
  function openNoteCategoryManager(query=''){
    const old=panel.querySelector('#note-cat-manager');if(old)old.remove();
    const overlay=document.createElement('div');overlay.className='wardrobe-detail-backdrop';overlay.id='note-cat-manager';
    const render=()=>{const cats=noteCategories();
      overlay.innerHTML=`<section class="wardrobe-detail" style="max-width:360px;width:100%;display:grid;gap:10px"><div class="mc-dhead"><span></span><b class="mc-dt">管理分类</b><button type="button" data-close>×</button></div>
        ${cats.length?`<div style="display:grid;gap:6px">${cats.map(c=>{const n=noteItems.filter(x=>String(x.category||'').trim()===c).length;return `<div style="display:flex;align-items:center;gap:6px;padding:7px 8px;border:1px solid var(--border);border-radius:9px"><span style="flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:13px">${escapeHtml(c)} <small style="color:var(--dim)">（${n} 篇）</small></span><button type="button" data-rename="${escapeHtml(c)}" style="padding:4px 9px;font-size:12px;border-radius:7px">改名</button><button type="button" data-del="${escapeHtml(c)}" style="padding:4px 9px;font-size:12px;border-radius:7px">删除</button></div>`;}).join('')}</div><small style="color:var(--dim);font-size:11px;line-height:1.5">删除分类只是把里面的备忘录改成「未分类」，备忘录本身不会被删掉。</small>`:'<div style="text-align:center;color:var(--dim);padding:20px;font-size:12px">还没有分类。在备忘录上左滑，点「分类」就能新建。</div>'}
      </section>`;
      overlay.querySelector('[data-close]').onclick=()=>{overlay.remove();renderNotesPage(query);};
      overlay.querySelectorAll('[data-del]').forEach(b=>b.onclick=()=>{const c=b.dataset.del;if(!confirm(`删除分类「${c}」？里面的备忘录会变成「未分类」。`))return;noteItems.forEach(x=>{if(String(x.category||'').trim()===c){x.category='';x.updatedAt=Date.now();}});if(noteCategoryFilter===c)noteCategoryFilter='全部';saveNotes();showToast(`已删除分类「${c}」。`,'ok');render();});
      overlay.querySelectorAll('[data-rename]').forEach(b=>b.onclick=()=>{const c=b.dataset.rename;const nv=(prompt('新的分类名称：',c)||'').trim().slice(0,40);if(!nv||nv===c)return;noteItems.forEach(x=>{if(String(x.category||'').trim()===c){x.category=nv;x.updatedAt=Date.now();}});if(noteCategoryFilter===c)noteCategoryFilter=nv;saveNotes();showToast(`已改名为「${nv}」。`,'ok');render();});
    };
    panel.appendChild(overlay);render();
  }
  function showNoteCategoryPicker(id,query=''){
    const note=noteItems.find(n=>n.id===id);if(!note)return;
    const overlay=document.createElement('div');overlay.className='wardrobe-detail-backdrop';
    const cats=noteCategories();
    overlay.innerHTML=`<section class="wardrobe-detail"><div class="mc-dhead"><span></span><b class="mc-dt">设置备忘录分类</b><button type="button" data-close>×</button></div><label>选择分类<select id="note-category-choice" style="width:100%;background:#202027;color:var(--fg);border:1px solid var(--border);border-radius:7px;padding:8px"><option value="">不分类</option>${cats.map(c=>`<option value="${escapeHtml(c)}" ${String(note.category||'')===c?'selected':''}>${escapeHtml(c)}</option>`).join('')}</select></label><label>或新建分类<input id="note-category-new" maxlength="40" placeholder="输入新分类名称"></label><div class="detail-actions"><button type="button" data-save>保存</button><button type="button" data-cancel>取消</button></div></section>`;
    panel.appendChild(overlay);const close=()=>overlay.remove();overlay.querySelector('[data-close]').onclick=close;overlay.querySelector('[data-cancel]').onclick=close;
    overlay.querySelector('[data-save]').onclick=()=>{const created=overlay.querySelector('#note-category-new').value.trim();note.category=created||overlay.querySelector('#note-category-choice').value||'';note.updatedAt=Date.now();saveNotes();close();renderNotesPage(query);showToast(note.category?`已归入「${note.category}」。`:'已设为不分类。','ok');};
  }
  function editNote(id){
    const isNew=!id;
    const n=id?noteItems.find(x=>x.id===id):{id:'note-'+Date.now()+'-'+Math.random().toString(36).slice(2,7),title:'',body:'',pinned:false,createdAt:Date.now(),updatedAt:Date.now()};if(!n)return;
    let committed=!isNew;
    const page=panel.querySelector('#wardrobe-page'),editor=document.createElement('section');editor.className='note-editor';
    editor.innerHTML=`<div class="note-toolbar"><button type="button" data-back>‹ 返回</button><span style="font-size:11px;color:var(--dim)" data-status>${isNew?'输入内容后自动保存':'已自动保存'}</span><button type="button" data-fill-chat style="margin-left:auto;padding:4px 9px;font-size:11px;border-radius:7px">填入聊天框</button></div><input id="note-title" placeholder="标题" value="${escapeHtml(n.title||'')}"><textarea id="note-body" placeholder="开始记录…">${escapeHtml(n.body||'')}</textarea>`;
    page.appendChild(editor);const title=editor.querySelector('#note-title'),body=editor.querySelector('#note-body');let timer;
    editor.querySelector('[data-fill-chat]').onclick=()=>{const ta=body;const sel=ta.selectionStart!==ta.selectionEnd?ta.value.slice(ta.selectionStart,ta.selectionEnd):'';insertIntoChatBox(sel||ta.value||title.value);};
    const save=()=>{
      const hasContent=!!(title.value.trim()||body.value.trim());
      if(isNew&&!committed&&!hasContent){editor.querySelector('[data-status]').textContent='输入内容后自动保存';return;}
      n.title=title.value;n.body=body.value;n.updatedAt=Date.now();
      if(isNew&&!committed){noteItems.unshift(n);committed=true;}
      const statusEl=editor.querySelector('[data-status]');statusEl.textContent='正在保存…';Promise.resolve(saveNotes()).then(ok=>{statusEl.textContent=ok?'已保存':'保存失败';}).catch(()=>{statusEl.textContent='保存失败';});
    };
    [title,body].forEach(el=>el.addEventListener('input',()=>{editor.querySelector('[data-status]').textContent='正在保存…';clearTimeout(timer);timer=setTimeout(save,250);}));
    editor.querySelector('[data-back]').onclick=()=>{clearTimeout(timer);save();editor.remove();renderNotesPage();};title.focus();
  }

  // 点击顶部「更多」标签只切换可见区域，不重置当前子页面。
  // 只有子页面左上角的「返回」才会调用 showMorePage() 并回到更多列表。
  function showMoreTab() {
    ['roles-toolbar','archive-toolbar','mask-toolbar','list-container'].forEach(id => panel.querySelector('#'+id).style.display='none');
    const more = panel.querySelector('#more-page');
    const child = panel.querySelector('#wardrobe-page');
    if (wardrobeView === 'more') {
      more.classList.add('active'); child.classList.remove('active');
    } else {
      more.classList.remove('active'); child.classList.add('active');
    }
    panel.querySelectorAll('.tab-btn').forEach(b=>b.classList.toggle('active',b.id==='tab-more'));
    panel.querySelector('#tab-more').classList.add('active');
  }
  function showMorePage() {
    wardrobeView = 'more';
    ['roles-toolbar','archive-toolbar','mask-toolbar','list-container'].forEach(id => panel.querySelector('#'+id).style.display='none');
    panel.querySelector('#more-page').classList.add('active'); panel.querySelector('#wardrobe-page').classList.remove('active');
    panel.querySelectorAll('.tab-btn').forEach(b=>b.classList.toggle('active',b.id==='tab-more'));
    panel.querySelector('#tab-more').classList.add('active');
  }
  async function openWardrobe(type) {
    try{await wardrobeStorageReady;}catch(e){console.warn('[MufyCard] 衣柜存储初始化未完成',e);}
    wardrobeType = type; wardrobeCategory = '全部'; wardrobeView='wardrobe'; renderWardrobe();
  }
  function renderWardrobe() {
    const page=panel.querySelector('#wardrobe-page');
    ['roles-toolbar','archive-toolbar','mask-toolbar','list-container'].forEach(id => panel.querySelector('#'+id).style.display='none');
    panel.querySelector('#more-page').classList.remove('active'); page.classList.add('active');
    panel.querySelectorAll('.tab-btn').forEach(b=>b.classList.toggle('active',b.id==='tab-more'));
    const group=wardrobeData[wardrobeType];
    const categories=['全部',...group.categories];
    page.innerHTML=`<div class="wardrobe-head"><button id="wardrobe-back" type="button">← 返回</button><strong>${wardrobeType==='user'?'🎀 User 衣柜':'👔 Char 衣柜'}</strong><button id="wardrobe-add" type="button" title="新增预设">＋</button></div><div class="wardrobe-tools"><select id="wardrobe-filter" aria-label="筛选分类">${categories.map(c=>`<option ${c===wardrobeCategory?'selected':''}>${escapeHtml(c)}</option>`).join('')}</select><button id="wardrobe-category-add" type="button">＋ 分类</button><button id="wardrobe-category-manage" type="button">分类管理</button><button id="wardrobe-word-import" type="button">导入衣柜</button><button id="wardrobe-word-export" type="button">导出衣柜</button><button id="wardrobe-multiselect" type="button">${wardrobeMultiSelect?'退出多选':'多选'}</button>${wardrobeMultiSelect?`<button id="wardrobe-select-all" type="button">全选</button><button id="wardrobe-bulk-move" type="button">批量移动分类</button><button id="wardrobe-bulk-delete" type="button">批量删除</button><span class="wardrobe-bulk-status">已选 ${wardrobeSelectedIds.size} 件</span>`:''}</div><div class="wardrobe-grid" id="wardrobe-grid"></div>`;;
    page.querySelector('#wardrobe-back').onclick=showMorePage;
    page.querySelector('#wardrobe-add').onclick=()=>editWardrobeItem(null);
    page.querySelector('#wardrobe-filter').onchange=e=>{wardrobeCategory=e.target.value;wardrobeSelectedIds.clear();renderWardrobe();};
    page.querySelector('#wardrobe-category-add').onclick=()=>{const name=prompt('请输入新分类名称');if(!name||!name.trim())return;const n=name.trim();if(group.categories.includes(n)){showToast('该分类已存在。','err');return;}group.categories.push(n);wardrobeCategory=n;void saveWardrobe();renderWardrobe();};
    page.querySelector('#wardrobe-category-manage').onclick=()=>showWardrobeCategoryManager();
    page.querySelector('#wardrobe-multiselect').onclick=()=>{wardrobeMultiSelect=!wardrobeMultiSelect;wardrobeSelectedIds.clear();renderWardrobe();};
    const grid=page.querySelector('#wardrobe-grid');
    const items=group.items.filter(i=>wardrobeCategory==='全部'||(Array.isArray(i.categories)?i.categories:(i.category?[i.category]:[])).includes(wardrobeCategory));
    if(!items.length){grid.innerHTML='<div style="grid-column:1/-1;text-align:center;color:#b8b8c5;padding:28px 8px">还没有这个分类的预设，点击右上角 ＋ 添加。</div>';}
    else {
      grid.innerHTML=items.map(i=>`<article class="wardrobe-card ${wardrobeSelectedIds.has(i.id)?'is-selected':''}" data-id="${escapeHtml(i.id)}">${(()=>{const cs=Array.isArray(i.categories)?i.categories:(i.category?[i.category]:[]);if(!cs.length)return '';const show=wardrobeCategory!=='全部'&&cs.includes(wardrobeCategory)?wardrobeCategory:cs[0];return `<span class="wardrobe-cattag" title="${escapeHtml(cs.join('、'))}">${escapeHtml(show)}${cs.length>1?` +${cs.length-1}`:''}</span>`;})()}${wardrobeMultiSelect?`<input class="wardrobe-select-box" type="checkbox" aria-label="选择此预设" ${wardrobeSelectedIds.has(i.id)?'checked':''}>`:''}${i.image?`<img class="wardrobe-thumb" src="${i.image}" alt="穿搭参考图">`:'<div class="wardrobe-noimg">暂无图片</div>'}<div class="wardrobe-cardtext"><div class="wardrobe-desc">${escapeHtml(i.description)}</div>${wardrobeMultiSelect?'':'<button class="wardrobe-copy" type="button" data-copy="'+escapeHtml(i.id)+'">复制</button>'}</div></article>`).join('');
      grid.querySelectorAll('.wardrobe-card').forEach(card=>{card.addEventListener('click',e=>{if(e.target.closest('[data-copy]'))return;if(wardrobeMultiSelect){const id=card.dataset.id;if(wardrobeSelectedIds.has(id))wardrobeSelectedIds.delete(id);else wardrobeSelectedIds.add(id);renderWardrobe();return;}showWardrobeDetail(card.dataset.id);});});
      grid.querySelectorAll('.wardrobe-select-box').forEach(cb=>cb.addEventListener('click',e=>{e.stopPropagation();const id=cb.closest('.wardrobe-card').dataset.id;if(cb.checked)wardrobeSelectedIds.add(id);else wardrobeSelectedIds.delete(id);renderWardrobe();}));
      grid.querySelectorAll('[data-copy]').forEach(b=>b.onclick=async e=>{e.stopPropagation();const i=group.items.find(x=>x.id===b.dataset.copy);if(!i)return;try{await W.navigator.clipboard.writeText(i.description);showToast('已复制完整穿搭描述。','ok');}catch(_){const ta=document.createElement('textarea');ta.value=i.description;page.appendChild(ta);ta.select();document.execCommand('copy');ta.remove();showToast('已复制完整穿搭描述。','ok');}});
    }
    const allBtn=page.querySelector('#wardrobe-select-all'); if(allBtn)allBtn.onclick=()=>{const all=items.every(i=>wardrobeSelectedIds.has(i.id));items.forEach(i=>all?wardrobeSelectedIds.delete(i.id):wardrobeSelectedIds.add(i.id));renderWardrobe();};
    const bulkBtn=page.querySelector('#wardrobe-bulk-move'); if(bulkBtn)bulkBtn.onclick=()=>showBulkCategoryDialog();
    const bulkDeleteBtn=page.querySelector('#wardrobe-bulk-delete'); if(bulkDeleteBtn)bulkDeleteBtn.onclick=async()=>{const ids=[...wardrobeSelectedIds];if(!ids.length){showToast('请先勾选需要删除的衣服。','err');return;}if(!confirm(`确定删除选中的 ${ids.length} 件穿搭吗？此操作无法撤销。`))return;group.items=group.items.filter(item=>!ids.includes(item.id));wardrobeSelectedIds.clear();if(await saveWardrobe()){wardrobeMultiSelect=false;renderWardrobe();showToast(`已删除 ${ids.length} 件穿搭。`,'ok');}};
    attachDirectFilePicker(page.querySelector('#wardrobe-word-import'),file=>importWardrobeFile(file));
    page.querySelector('#wardrobe-word-export').onclick=()=>exportWardrobeDocx(wardrobeType);
  }
  // 4.2.7：分类改名的通用校验。返回新名称；取消或无效时返回 null。
  function askCategoryRename(oldName,existing){
    const input=prompt(`把分类「${oldName}」改成：`,oldName);
    if(input===null)return null;
    const clean=String(input).trim();
    if(!clean){showToast('分类名称不能为空。','err');return null;}
    if(clean===oldName)return null;
    if(['全部','未分类'].includes(clean)){showToast(`「${clean}」是保留名称，请换一个。`,'err');return null;}
    if(existing.includes(clean)){showToast('这个分类名称已经存在。','err');return null;}
    return clean;
  }
  // 4.3.3：按住行尾的 ≡ 上下拖动排序（手机触摸和电脑鼠标都可用；靠近列表上下边缘会自动滚动）。
  function makeDragSortable(root,onDone){
    root.querySelectorAll('[data-sort-row] [data-drag]').forEach(handle=>{
      handle.addEventListener('pointerdown',e=>{
        if(e.button!==undefined&&e.button!==0)return;
        e.preventDefault();e.stopPropagation();
        const row=handle.closest('[data-sort-row]'),list=row.parentElement;
        const before=[...list.querySelectorAll(':scope > [data-sort-row]')].map(r=>r.dataset.sortRow);
        let scroller=list;while(scroller&&scroller!==root&&!(scroller.scrollHeight>scroller.clientHeight+2&&/(auto|scroll)/.test(getComputedStyle(scroller).overflowY)))scroller=scroller.parentElement;
        const grab=e.clientY-row.getBoundingClientRect().top;let lastY=e.clientY,raf=0;
        try{handle.setPointerCapture(e.pointerId);}catch(_){}
        row.classList.add('sort-dragging');
        const place=()=>{
          row.style.transform='';
          let prev=row.previousElementSibling,next=row.nextElementSibling;
          while(prev&&prev.matches('[data-sort-row]')){const r=prev.getBoundingClientRect();if(lastY<r.top+r.height/2){list.insertBefore(row,prev);prev=row.previousElementSibling;}else break;}
          while(next&&next.matches('[data-sort-row]')){const r=next.getBoundingClientRect();if(lastY>r.top+r.height/2){list.insertBefore(next,row);next=row.nextElementSibling;}else break;}
          row.style.transform=`translateY(${lastY-grab-row.getBoundingClientRect().top}px)`;
        };
        const tick=()=>{raf=0;if(scroller&&scroller!==root){const r=scroller.getBoundingClientRect();if(lastY<r.top+36)scroller.scrollTop-=8;else if(lastY>r.bottom-36)scroller.scrollTop+=8;else{place();return;}place();raf=requestAnimationFrame(tick);}else place();};
        const move=ev=>{ev.preventDefault();lastY=ev.clientY;if(!raf)raf=requestAnimationFrame(tick);};
        const up=()=>{
          handle.removeEventListener('pointermove',move);handle.removeEventListener('pointerup',up);handle.removeEventListener('pointercancel',up);
          if(raf)cancelAnimationFrame(raf);row.style.transform='';row.classList.remove('sort-dragging');
          const after=[...list.querySelectorAll(':scope > [data-sort-row]')].map(r=>r.dataset.sortRow);
          if(after.join('\u0001')!==before.join('\u0001'))onDone(after);
        };
        handle.addEventListener('pointermove',move);handle.addEventListener('pointerup',up);handle.addEventListener('pointercancel',up);
      });
    });
  }
  function showWardrobeCategoryManager(){
    const group=wardrobeData[wardrobeType], page=panel.querySelector('#wardrobe-page');
    const overlay=document.createElement('div'); overlay.className='wardrobe-detail-backdrop';
    overlay.innerHTML=`<section class="wardrobe-detail"><div class="mc-dhead"><span></span><b class="mc-dt">分类管理</b><button type="button" data-close>×</button></div><p style="font-size:12px;color:#bdbdca">改名只改分类名，衣服的描述和图片不变、仍在这个分类里。删除分类只会移除分类及衣服与该分类的关联，不会删除衣服、图片或描述。</p><div style="display:grid;gap:7px">${group.categories.length?group.categories.map((c,i)=>`<div data-sort-row="${escapeHtml(c)}" style="display:flex;align-items:center;justify-content:space-between;gap:6px;padding:7px;border:1px solid #484454;border-radius:8px"><span style="overflow-wrap:anywhere;flex:1;min-width:0">${escapeHtml(c)}</span><button type="button" data-rename-category="${escapeHtml(c)}">改名</button><button type="button" data-delete-category="${escapeHtml(c)}">删除分类</button><span class="drag-handle" data-drag title="按住拖动排序" aria-label="按住拖动排序">≡</span></div>`).join(''):'<div style="font-size:12px;color:#aaaab8">暂无分类</div>'}</div></section>`;
    page.appendChild(overlay); overlay.querySelectorAll('[data-close]').forEach(b=>b.onclick=()=>overlay.remove());
    // 4.3.3：分类排序（顺序会影响筛选下拉框和衣柜页的分类显示顺序）。
    makeDragSortable(overlay,async order=>{group.categories=order.filter(c=>group.categories.includes(c));if(await saveWardrobe()){renderWardrobe();if(!overlay.isConnected)showWardrobeCategoryManager();}});
    overlay.querySelectorAll('[data-rename-category]').forEach(btn=>btn.onclick=async()=>{
      const oldName=btn.dataset.renameCategory;const next=askCategoryRename(oldName,group.categories);if(!next)return;
      group.categories=group.categories.map(c=>c===oldName?next:c);
      for(const item of group.items){const old=Array.isArray(item.categories)?item.categories:(item.category?[item.category]:[]);item.categories=[...new Set(old.map(c=>c===oldName?next:c))];delete item.category;}
      if(wardrobeCategory===oldName)wardrobeCategory=next;
      if(await saveWardrobe()){overlay.remove();renderWardrobe();showWardrobeCategoryManager();showToast(`已改名为「${next}」。`,'ok');}
    });
    overlay.querySelectorAll('[data-delete-category]').forEach(btn=>btn.onclick=async()=>{const name=btn.dataset.deleteCategory;if(!confirm(`确定删除分类「${name}」吗？衣服本身不会删除。`))return;group.categories=group.categories.filter(c=>c!==name);for(const item of group.items){const old=Array.isArray(item.categories)?item.categories:(item.category?[item.category]:[]);item.categories=old.filter(c=>c!==name);delete item.category;}if(wardrobeCategory===name)wardrobeCategory='全部';if(await saveWardrobe()){overlay.remove();renderWardrobe();showWardrobeCategoryManager();}});
  }
  function bindWardrobeMusicControls(page){
    const urlInput=page.querySelector('#wardrobe-music-url'), status=page.querySelector('#wardrobe-music-status'), play=page.querySelector('#wardrobe-music-play'), loop=page.querySelector('#wardrobe-music-loop'), volume=page.querySelector('#wardrobe-music-volume');
    if(!wardrobeAudio)return;
    try{if(urlInput&&!urlInput.value)urlInput.value=W.localStorage.getItem(WARDROBE_MUSIC_URL_KEY)||'';}catch(_){}
    const updateStatus=()=>{if(!status)return;status.textContent=wardrobeAudio.error?'播放失败：请确认是可直接访问的音频文件链接。':wardrobeAudio.src?(wardrobeAudio.paused?'已加载音频，点击播放。':'正在播放'+(wardrobeAudio.loop?'（循环）':'')):'请粘贴音频直链或选择本地音频文件。';if(play)play.textContent=wardrobeAudio.paused?'▶':'Ⅱ';play.setAttribute('aria-label',wardrobeAudio.paused?'播放':'暂停');play.title=wardrobeAudio.paused?'播放':'暂停';};
    if(volume){volume.value=String(wardrobeAudio.volume);volume.oninput=()=>{wardrobeAudio.volume=Number(volume.value);};}
    if(loop){loop.checked=wardrobeAudio.loop;loop.onchange=()=>{wardrobeAudio.loop=loop.checked;updateStatus();};}
    if(urlInput)urlInput.onkeydown=e=>{if(e.key==='Enter')page.querySelector('#wardrobe-music-load').click();};
    page.querySelector('#wardrobe-music-load').onclick=()=>{const url=(urlInput.value||'').trim();if(!url){showToast('请先粘贴直接音频链接。','err');return;}try{const parsed=new URL(url);if(!/^https?:$/.test(parsed.protocol))throw new Error('protocol');if(wardrobeAudioObjectUrl){URL.revokeObjectURL(wardrobeAudioObjectUrl);wardrobeAudioObjectUrl='';}wardrobeAudio.src=parsed.href;wardrobeAudio.load();try{W.localStorage.setItem(WARDROBE_MUSIC_URL_KEY,parsed.href);}catch(_){}updateStatus();}catch(_){showToast('音频链接格式不正确。','err');}};
    play.onclick=async()=>{if(!wardrobeAudio.src){showToast('请先加载音频链接或选择本地文件。','err');return;}if(!wardrobeAudio.paused){wardrobeAudio.pause();updateStatus();return;}try{await wardrobeAudio.play();updateStatus();}catch(e){console.warn('[MufyCard] 音乐播放失败',e);if(status)status.textContent='播放被浏览器阻止或音频链接不可用，请再次点击播放并检查链接。';}};
    page.querySelector('#wardrobe-music-stop').onclick=()=>{wardrobeAudio.pause();try{wardrobeAudio.currentTime=0;}catch(_){}updateStatus();};
    const fileInput=page.querySelector('#wardrobe-music-file');page.querySelector('#wardrobe-music-pick').onclick=()=>fileInput.click();fileInput.onchange=()=>{const file=fileInput.files&&fileInput.files[0];if(!file)return;if(!file.type.startsWith('audio/')){showToast('请选择音频文件。','err');return;}if(wardrobeAudioObjectUrl)URL.revokeObjectURL(wardrobeAudioObjectUrl);wardrobeAudioObjectUrl=URL.createObjectURL(file);try{W.localStorage.removeItem(WARDROBE_MUSIC_URL_KEY);}catch(_){}wardrobeAudio.src=wardrobeAudioObjectUrl;wardrobeAudio.load();if(urlInput)urlInput.value='';updateStatus();};
    wardrobeAudio.onplay=updateStatus;wardrobeAudio.onpause=updateStatus;wardrobeAudio.onended=updateStatus;wardrobeAudio.onerror=updateStatus;updateStatus();
  }
  function showBulkCategoryDialog(){
    const group=wardrobeData[wardrobeType], ids=[...wardrobeSelectedIds]; if(!ids.length){showToast('请先勾选需要修改的衣服。','err');return;}
    const overlay=document.createElement('div');overlay.className='wardrobe-detail-backdrop';
    overlay.innerHTML=`<section class="wardrobe-detail"><div class="mc-dhead"><span></span><b class="mc-dt">批量修改分类（${ids.length} 件）</b><button type="button" data-close>×</button></div><label>操作方式<select id="bulk-mode"><option value="add">添加分类（保留原分类）</option><option value="replace">替换分类（清除原分类）</option></select></label><label>选择分类<div id="bulk-cats" style="display:grid;grid-template-columns:1fr 1fr;gap:6px">${group.categories.map(c=>`<label style="display:flex;gap:6px;align-items:center"><input type="checkbox" value="${escapeHtml(c)}" style="width:auto">${escapeHtml(c)}</label>`).join('')}</div></label><div class="detail-actions"><button type="button" data-apply>确认</button><button type="button" data-close>取消</button></div></section>`;
    panel.querySelector('#wardrobe-page').appendChild(overlay);overlay.querySelectorAll('[data-close]').forEach(b=>b.onclick=()=>overlay.remove());
    overlay.querySelector('[data-apply]').onclick=async()=>{const cats=[...overlay.querySelectorAll('#bulk-cats input:checked')].map(x=>x.value);if(!cats.length){showToast('请至少选择一个分类。','err');return;}const mode=overlay.querySelector('#bulk-mode').value;for(const item of group.items.filter(i=>ids.includes(i.id))){const old=Array.isArray(item.categories)?item.categories:(item.category?[item.category]:[]);item.categories=mode==='replace'?[...cats]:[...new Set([...old,...cats])];delete item.category;}if(await saveWardrobe()){overlay.remove();wardrobeSelectedIds.clear();wardrobeMultiSelect=false;renderWardrobe();}};
  }
  // 4.2.6：把一个真实的（透明）文件输入框直接盖在按钮上，手指点到的就是输入框本身。
  // 以前是用代码去点一个藏起来的 2px 输入框，安卓 Edge 上经常「选完文件没反应」。
  function attachDirectFilePicker(button,onFile,accept=''){
    if(!button||button.dataset.directPicker==='1')return;
    button.dataset.directPicker='1';
    const wrap=document.createElement('span');
    wrap.style.cssText='position:relative;display:inline-flex;overflow:hidden;min-width:0;';button.style.flex='1 1 auto';
    button.parentNode.insertBefore(wrap,button);wrap.appendChild(button);
    button.tabIndex=-1;button.onclick=null;
    const input=document.createElement('input');
    input.type='file';if(accept)input.accept=accept;
    input.setAttribute('aria-label',(button.textContent||'选择文件').trim());
    input.title=(button.textContent||'选择文件').trim();
    input.style.cssText='position:absolute;left:0;top:0;width:100%;height:100%;opacity:0;cursor:pointer;font-size:200px;z-index:3;margin:0;padding:0;border:0;';
    let busy=false,poll=0;
    const take=()=>{
      const file=input.files&&input.files[0];if(!file||busy)return;
      busy=true;clearInterval(poll);
      Promise.resolve().then(()=>onFile(file)).catch(e=>{console.error('[MufyCard] 文件处理失败',e);showToast('导入失败：'+(e&&e.message||'文件内容无法识别'),'err');})
        .finally(()=>{busy=false;try{input.value='';}catch(_){}});
    };
    input.addEventListener('change',take);input.addEventListener('input',take);
    // 少数安卓版本选完文件不触发 change：回到页面后再主动检查几次。
    input.addEventListener('click',()=>{
      clearInterval(poll);let n=0;poll=setInterval(()=>{take();if(++n>90)clearInterval(poll);},700);
      const again=()=>{setTimeout(take,80);setTimeout(take,900);};
      W.addEventListener('focus',again,{once:true});document.addEventListener('visibilitychange',again,{once:true});
    });
    wrap.appendChild(input);
    return input;
  }
  function setWardrobeImportStatus(text,type=''){
    const page=panel?.querySelector('#wardrobe-page');if(!page)return;
    let line=page.querySelector('#wardrobe-import-status');
    if(!text){if(line)line.remove();return;}
    if(!line){line=document.createElement('div');line.id='wardrobe-import-status';line.setAttribute('role','status');line.style.cssText='margin:6px 8px;padding:7px 9px;border:1px solid #6558a5;border-radius:8px;font-size:12px;line-height:1.45;color:#f2efff;background:#2a2540;overflow-wrap:anywhere;';const tools=page.querySelector('.wardrobe-tools');if(tools)tools.after(line);else page.prepend(line);}
    line.style.borderColor=type==='err'?'#a64b5b':'#6558a5';
    line.textContent=text;
  }
  // 衣柜图片压缩：长边最多 1080px、JPEG 质量 0.82。安卓上 78 张原图约 15MB，压缩后通常只剩几 MB。
  const WARDROBE_IMAGE_MAX_SIDE=1080;
  function loadImageFromUrl(url){return new Promise((resolve,reject)=>{const img=new Image();img.decoding='async';img.onload=()=>resolve(img);img.onerror=()=>reject(new Error('图片解码失败'));img.src=url;});}
  async function compressWardrobeImageBytes(bytes,mime,fallbackDataUrl,maxSide=WARDROBE_IMAGE_MAX_SIDE){
    const toDataUrl=()=>{if(fallbackDataUrl)return fallbackDataUrl;let binary='';for(let i=0;i<bytes.length;i+=0x8000)binary+=String.fromCharCode.apply(null,bytes.subarray(i,Math.min(i+0x8000,bytes.length)));return `data:${mime};base64,${btoa(binary)}`;};
    let img=null,objectUrl='';
    try{objectUrl=URL.createObjectURL(new Blob([bytes],{type:mime}));img=await withTimeoutMufy(loadImageFromUrl(objectUrl),15000,'图片解码超时');}
    catch(_){try{img=await withTimeoutMufy(loadImageFromUrl(toDataUrl()),15000,'图片解码超时');}catch(__){img=null;}}
    finally{if(objectUrl)setTimeout(()=>{try{URL.revokeObjectURL(objectUrl);}catch(_){}},0);}
    if(!img||!img.naturalWidth||!img.naturalHeight)return toDataUrl();
    const scale=Math.min(1,maxSide/Math.max(img.naturalWidth,img.naturalHeight));
    if(scale===1&&bytes.length<250000)return toDataUrl();
    try{
      const canvas=document.createElement('canvas');canvas.width=Math.max(1,Math.round(img.naturalWidth*scale));canvas.height=Math.max(1,Math.round(img.naturalHeight*scale));
      const ctx=canvas.getContext('2d');ctx.fillStyle='#fff';ctx.fillRect(0,0,canvas.width,canvas.height);ctx.drawImage(img,0,0,canvas.width,canvas.height);
      const out=canvas.toDataURL('image/jpeg',0.82);canvas.width=canvas.height=0;
      return out.length<bytes.length*1.37?out:toDataUrl();
    }catch(e){console.warn('[MufyCard] 衣柜图片压缩失败，保留原图',e);return toDataUrl();}
  }
  // 4.2.4：统一的文件选择。部分安卓浏览器选完文件后 change 事件不触发，所以回到页面时再主动检查一次。
  let activeFilePickerCleanup=null;
  function pickFileRobust(accept,onFile){
    if(activeFilePickerCleanup)activeFilePickerCleanup();
    const input=document.createElement('input');
    input.type='file';
    input.accept=accept;
    input.style.cssText='position:fixed;left:1px;top:1px;width:2px;height:2px;opacity:0.01;z-index:2147483647;pointer-events:none;';
    input.setAttribute('aria-hidden','true');
    let handled=false,poll=0,expire=0;
    const check=()=>{if(handled)return;const file=input.files&&input.files[0];if(!file)return;handled=true;cleanup();Promise.resolve().then(()=>onFile(file)).catch(e=>{console.error('[MufyCard] 文件处理失败',e);showToast('导入失败：'+(e&&e.message||'文件内容无法识别'),'err');});};
    const onVisible=()=>{setTimeout(check,50);setTimeout(check,800);};
    const cleanup=()=>{clearInterval(poll);clearTimeout(expire);W.removeEventListener('focus',onVisible);document.removeEventListener('visibilitychange',onVisible);try{input.remove();}catch(_){}if(activeFilePickerCleanup===cleanup)activeFilePickerCleanup=null;};
    activeFilePickerCleanup=cleanup;
    input.addEventListener('change',check);
    input.addEventListener('input',check);
    W.addEventListener('focus',onVisible);
    document.addEventListener('visibilitychange',onVisible);
    poll=setInterval(check,700);
    expire=setTimeout(cleanup,10*60*1000);
    (document.body||document.documentElement).appendChild(input);
    try{input.click();}catch(e){console.warn('[MufyCard] 文件选择器启动失败',e);showToast('无法打开文件选择器，请重试。','err');cleanup();}
  }
  function withTimeoutMufy(promise,ms,message){let timer;return Promise.race([Promise.resolve(promise),new Promise((_,reject)=>{timer=setTimeout(()=>reject(new Error(message)),ms);})]).finally(()=>clearTimeout(timer));}
  async function readFileBufferRobust(file){
    let buffer;
    try{
      buffer=await withTimeoutMufy(new Promise((resolve,reject)=>{const r=new FileReader();r.onload=()=>resolve(r.result);r.onerror=()=>reject(r.error||new Error('文件读取失败'));r.onabort=()=>reject(new Error('文件读取已取消'));r.readAsArrayBuffer(file);}),30000,'读取文件超时');
    }catch(readerError){
      if(typeof file.arrayBuffer!=='function')throw readerError;
      console.warn('[MufyCard] FileReader 失败，改用 arrayBuffer',readerError);
      buffer=await withTimeoutMufy(file.arrayBuffer(),30000,'读取文件超时，请把文件保存到手机本地后再选择');
    }
    // 复制到脚本自己的上下文，避免脚本管理器沙盒里跨上下文的 ArrayBuffer 被 JSZip 判为无效。
    return new Uint8Array(new Uint8Array(buffer)).buffer;
  }
  function wardrobeInflateRaw(src,expectedSize){
    let out=new Uint8Array(Math.max(expectedSize||0,1024)),op=0,ip=0,bitBuf=0,bitCnt=0;
    const need=n=>{if(op+n<=out.length)return;let size=out.length*2;while(size<op+n)size*=2;const next=new Uint8Array(size);next.set(out.subarray(0,op));out=next;};
    const bits=n=>{while(bitCnt<n){if(ip>=src.length)throw new Error('压缩数据不完整');bitBuf|=src[ip++]<<bitCnt;bitCnt+=8;}const v=bitBuf&((1<<n)-1);bitBuf>>>=n;bitCnt-=n;return v;};
    const build=lengths=>{const count=new Uint16Array(16),symbol=new Uint16Array(lengths.length),offs=new Uint16Array(16);for(const l of lengths)count[l]++;count[0]=0;for(let i=1;i<15;i++)offs[i+1]=offs[i]+count[i];lengths.forEach((l,s)=>{if(l)symbol[offs[l]++]=s;});return {count,symbol};};
    const decode=h=>{let code=0,first=0,index=0;for(let len=1;len<=15;len++){code|=bits(1);const c=h.count[len];if(code-c<first)return h.symbol[index+(code-first)];index+=c;first+=c;first<<=1;code<<=1;}throw new Error('压缩数据无效');};
    const LB=[3,4,5,6,7,8,9,10,11,13,15,17,19,23,27,31,35,43,51,59,67,83,99,115,131,163,195,227,258],LE=[0,0,0,0,0,0,0,0,1,1,1,1,2,2,2,2,3,3,3,3,4,4,4,4,5,5,5,5,0];
    const DB=[1,2,3,4,5,7,9,13,17,25,33,49,65,97,129,193,257,385,513,769,1025,1537,2049,3073,4097,6145,8193,12289,16385,24577],DE=[0,0,0,0,1,1,2,2,3,3,4,4,5,5,6,6,7,7,8,8,9,9,10,10,11,11,12,12,13,13];
    let fixedL=null,fixedD=null,last=0;
    while(!last){
      last=bits(1);const type=bits(2);
      if(type===0){bitBuf=0;bitCnt=0;if(ip+4>src.length)throw new Error('压缩数据不完整');const len=src[ip]|(src[ip+1]<<8);ip+=4;if(ip+len>src.length)throw new Error('压缩数据不完整');need(len);out.set(src.subarray(ip,ip+len),op);op+=len;ip+=len;continue;}
      if(type===3)throw new Error('压缩数据无效');
      let hl,hd;
      if(type===1){if(!fixedL){const l=new Array(288);for(let i=0;i<288;i++)l[i]=i<144?8:i<256?9:i<280?7:8;fixedL=build(l);fixedD=build(new Array(30).fill(5));}hl=fixedL;hd=fixedD;}
      else{
        const nlen=bits(5)+257,ndist=bits(5)+1,ncode=bits(4)+4,order=[16,17,18,0,8,7,9,6,10,5,11,4,12,3,13,2,14,1,15],cl=new Array(19).fill(0);
        for(let i=0;i<ncode;i++)cl[order[i]]=bits(3);
        const hc=build(cl),lengths=new Array(nlen+ndist).fill(0);
        for(let i=0;i<nlen+ndist;){const s=decode(hc);if(s<16){lengths[i++]=s;continue;}let prev=0,rep;if(s===16){if(!i)throw new Error('压缩数据无效');prev=lengths[i-1];rep=3+bits(2);}else if(s===17)rep=3+bits(3);else rep=11+bits(7);if(i+rep>nlen+ndist)throw new Error('压缩数据无效');while(rep--)lengths[i++]=prev;}
        hl=build(lengths.slice(0,nlen));hd=build(lengths.slice(nlen));
      }
      for(;;){
        const s=decode(hl);
        if(s<256){need(1);out[op++]=s;continue;}
        if(s===256)break;
        if(s>285)throw new Error('压缩数据无效');
        const len=LB[s-257]+bits(LE[s-257]),ds=decode(hd);
        if(ds>29)throw new Error('压缩数据无效');
        const dist=DB[ds]+bits(DE[ds]);
        if(dist>op)throw new Error('压缩数据无效');
        need(len);for(let i=0;i<len;i++,op++)out[op]=out[op-dist];
      }
    }
    return out.subarray(0,op);
  }
  function wardrobeReadZipDirectory(bytes){
    const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
    let eocd=-1;
    for(let i=bytes.length-22;i>=0&&i>=bytes.length-65557;i--){if(view.getUint32(i,true)===0x06054b50){eocd=i;break;}}
    if(eocd<0)throw new Error('找不到 ZIP 目录');
    const total=view.getUint16(eocd+10,true);let p=view.getUint32(eocd+16,true);
    const entries=new Map(),decoder=new TextDecoder('utf-8');
    for(let n=0;n<total;n++){
      if(view.getUint32(p,true)!==0x02014b50)throw new Error('ZIP 目录损坏');
      const method=view.getUint16(p+10,true),csize=view.getUint32(p+20,true),usize=view.getUint32(p+24,true),nameLen=view.getUint16(p+28,true),extra=view.getUint16(p+30,true),comment=view.getUint16(p+32,true),local=view.getUint32(p+42,true);
      entries.set(decoder.decode(bytes.subarray(p+46,p+46+nameLen)),{method,csize,usize,local});
      p+=46+nameLen+extra+comment;
    }
    return entries;
  }
  // 优先走 JSZip（保持苹果 Safari、Via 原有路径）；JSZip 加载失败、报错或卡住时，换内置解压继续。
  async function openWardrobeZip(buffer){
    const bytes=new Uint8Array(buffer);
    let directory=null,jszip=null,jszipBroken=false;
    try{directory=wardrobeReadZipDirectory(bytes);}catch(e){console.warn('[MufyCard] 内置 ZIP 目录读取失败',e);}
    try{await withTimeoutMufy(ensureWardrobeJSZip(),8000,'JSZip 加载超时');jszip=await withTimeoutMufy(JSZip.loadAsync(bytes),15000,'JSZip 打开超时');}
    catch(e){console.warn('[MufyCard] JSZip 不可用，改用内置解压',e);}
    if(!jszip&&!directory)throw new Error('文件不是有效的 DOCX/ZIP 文档');
    const readBuiltin=(name,type)=>{
      const e=directory.get(name);
      const start=e.local+30+new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength).getUint16(e.local+26,true)+new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength).getUint16(e.local+28,true);
      const raw=bytes.subarray(start,start+e.csize);
      if(e.method!==0&&e.method!==8)throw new Error('不支持的压缩方式');
      const data=e.method===8?wardrobeInflateRaw(raw,e.usize):raw;
      return type==='string'?new TextDecoder('utf-8').decode(data):data;
    };
    const names=new Set(directory?[...directory.keys()]:Object.keys(jszip.files));
    const file=name=>names.has(name)?{name,dir:/\/$/.test(name),async:async type=>{
      if(jszip&&!jszipBroken&&jszip.file(name)){
        try{return await withTimeoutMufy(jszip.file(name).async(type),15000,'JSZip 解压超时');}
        catch(e){if(!directory)throw e;console.warn('[MufyCard] JSZip 解压失败，改用内置解压',e);jszipBroken=true;}
      }
      if(!directory)throw new Error('文件解压失败');
      return readBuiltin(name,type);
    }}:null;
    return {file,names:[...names]};
  }
  async function importWardrobeFile(directFile){
    // 接受所有文件，由内容特征决定解析方式；不要只依赖扩展名/MIME（移动端文件提供器经常不给 MIME）。
    const handle=async file=>{
      try{
        const sizeMb=(Number(file.size)||0)/1048576;
        setWardrobeImportStatus(`① 已收到「${file.name||'文件'}」（${sizeMb.toFixed(1)} MB），正在读取…`);
        const result=await parseWardrobeImportFile(file,msg=>setWardrobeImportStatus(msg));
        setWardrobeImportStatus('');
        const parsed=result.items||[];
        const backup=result.backup||null;
        const total=backup?(['user','char'].reduce((n,t)=>n+(backup[t]?.items?.length||0),0)):parsed.length;
        const hasBackupCategories=!!backup&&(['user','char'].some(t=>backup[t].categories.length>0));
        if(!total&&!hasBackupCategories)throw new Error('没有识别到有效的衣服条目或衣柜备份内容');
        const summary=backup?`User：${backup.user.items.length} 件，Char：${backup.char.items.length} 件`:`当前 ${wardrobeType==='user'?'User':'Char'} 衣柜：${parsed.length} 件`;
        panel.hidden=false;
        const overlay=document.createElement('div');overlay.className='wardrobe-detail-backdrop';
        overlay.innerHTML=`<section class="wardrobe-detail" style="display:flex;flex-direction:column;max-height:90%;min-height:0"><div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex:0 0 auto"><strong>导入预览（${escapeHtml(file.name||'所选文件')}）</strong><button type="button" data-close aria-label="关闭预览">×</button></div><div style="display:flex;align-items:center;gap:8px;justify-content:space-between;margin:8px 0;flex:0 0 auto"><p style="color:#bdbdca;font-size:12px;line-height:1.4;margin:0;flex:1">${escapeHtml(summary)}。导入会合并内容，不会清空现有衣柜。</p><button type="button" data-import style="flex:0 0 auto;white-space:nowrap">确认导入</button></div><div style="display:grid;gap:8px;max-height:60vh;min-height:0;overflow-y:auto;-webkit-overflow-scrolling:touch;overscroll-behavior:contain">${backup?['user','char'].map(t=>`<div style="padding:8px;border-bottom:1px solid #484454"><strong>${t==='user'?'User 衣柜':'Char 衣柜'}</strong><div style="font-size:12px;color:#bdbdca;margin-top:4px">分类 ${backup[t].categories.length} 个 · 预设 ${backup[t].items.length} 件</div>${backup[t].items.slice(0,8).map(x=>`<div style="font-size:12px;padding:4px 0;overflow-wrap:anywhere">${escapeHtml(x.description.slice(0,180))}</div>`).join('')}</div>`).join('') : parsed.slice(0,40).map(x=>`<div style="display:grid;grid-template-columns:80px minmax(0,1fr);gap:8px;border-bottom:1px solid #484454;padding:6px 0">${x.image?`<img src="${x.image}" style="width:80px;height:85px;object-fit:cover;object-position:center 42%;border-radius:6px">`:'<div style="color:#aaa">无图片</div>'}<div style="font-size:12px;white-space:pre-wrap;overflow-wrap:anywhere">${escapeHtml(x.description.slice(0,600))}</div></div>`).join('')}${!backup&&parsed.length>40?`<div style="font-size:12px;color:#aaa">另有 ${parsed.length-40} 件未在预览中展开</div>`:''}</div></section>`;
        panel.querySelector('#wardrobe-page').appendChild(overlay);
        overlay.querySelectorAll('[data-close]').forEach(b=>b.onclick=()=>overlay.remove());
        overlay.querySelector('[data-import]').onclick=async()=>{
          if(backup){
            mergeWardrobeBackup(backup);
          }else{
            const group=wardrobeData[wardrobeType];
            const importedCats=[...new Set(parsed.flatMap(x=>Array.isArray(x.categories)?x.categories:[]).map(c=>String(c||'').trim()).filter(Boolean))];
            group.categories=[...new Set([...group.categories,...importedCats])];
            for(const x of [...parsed].reverse())group.items.unshift({id:'w'+Date.now()+Math.random().toString(16).slice(2),description:x.description,categories:Array.isArray(x.categories)?x.categories:[],image:x.image||''});
          }
          const importBtn=overlay.querySelector('[data-import]');importBtn.disabled=true;importBtn.textContent='保存中…';
          if(await saveWardrobe()){overlay.remove();wardrobeCategory='全部';wardrobeMultiSelect=false;wardrobeSelectedIds.clear();renderWardrobe();showToast(`已导入 ${total} 件衣服。`,'ok');}
          else{importBtn.disabled=false;importBtn.textContent='确认导入';}
        };
      }catch(e){console.error('[MufyCard] 衣柜导入失败',e);panel.hidden=false;setWardrobeImportStatus('导入失败：'+(e&&e.message?e.message:'文件内容无法识别'),'err');showToast('导入失败：'+(e&&e.message?e.message:'文件内容无法识别'),'err');}
    };
    if(directFile)return handle(directFile);
    pickFileRobust('',handle);
  }
  // 合并衣柜备份：重复导入同一份文件时，不会把相同的衣服再加一遍。
  function mergeWardrobeBackup(backup){
    let added=0,skipped=0;
    for(const type of ['user','char']){
      const src=backup[type],dest=wardrobeData[type];
      dest.categories=[...new Set([...dest.categories,...src.categories])];
      const seen=new Set(dest.items.map(i=>i.description+'\n'+(i.image||'')));
      for(const item of src.items){
        const key=item.description+'\n'+(item.image||'');
        if(seen.has(key)){skipped++;continue;}
        seen.add(key);added++;
        dest.items.unshift({...item,id:'w'+Date.now()+Math.random().toString(16).slice(2),categories:Array.isArray(item.categories)?item.categories:(item.category?[item.category]:[]),image:String(item.image||'')});
      }
    }
    return {added,skipped};
  }
  // ================= 4.2.6：衣柜导出为 Word（与导入模板同一格式） =================
  // 自带极简 ZIP 写入器（不压缩，图片本身已是 JPEG），不依赖 JSZip/网络，安卓上也能导出。
  const WARDROBE_CRC_TABLE=(()=>{const t=new Uint32Array(256);for(let n=0;n<256;n++){let c=n;for(let k=0;k<8;k++)c=c&1?0xEDB88320^(c>>>1):c>>>1;t[n]=c>>>0;}return t;})();
  function wardrobeCrc32(bytes){let c=0xFFFFFFFF;for(let i=0;i<bytes.length;i++)c=WARDROBE_CRC_TABLE[(c^bytes[i])&0xFF]^(c>>>8);return (c^0xFFFFFFFF)>>>0;}
  function buildStoredZip(files){
    const enc=new TextEncoder(),parts=[],central=[];let offset=0;
    const d=new Date(),dosTime=(d.getHours()<<11)|(d.getMinutes()<<5)|(d.getSeconds()>>1),dosDate=((d.getFullYear()-1980)<<9)|((d.getMonth()+1)<<5)|d.getDate();
    for(const f of files){
      const name=enc.encode(f.name),data=typeof f.data==='string'?enc.encode(f.data):f.data,crc=wardrobeCrc32(data);
      const h=new DataView(new ArrayBuffer(30));
      h.setUint32(0,0x04034b50,true);h.setUint16(4,20,true);h.setUint16(6,0x0800,true);h.setUint16(8,0,true);h.setUint16(10,dosTime,true);h.setUint16(12,dosDate,true);
      h.setUint32(14,crc,true);h.setUint32(18,data.length,true);h.setUint32(22,data.length,true);h.setUint16(26,name.length,true);h.setUint16(28,0,true);
      parts.push(new Uint8Array(h.buffer),name,data);
      const c=new DataView(new ArrayBuffer(46));
      c.setUint32(0,0x02014b50,true);c.setUint16(4,20,true);c.setUint16(6,20,true);c.setUint16(8,0x0800,true);c.setUint16(10,0,true);c.setUint16(12,dosTime,true);c.setUint16(14,dosDate,true);
      c.setUint32(16,crc,true);c.setUint32(20,data.length,true);c.setUint32(24,data.length,true);c.setUint16(28,name.length,true);c.setUint32(42,offset,true);
      central.push(new Uint8Array(c.buffer),name);
      offset+=30+name.length+data.length;
    }
    const cdSize=central.reduce((n,x)=>n+x.length,0),e=new DataView(new ArrayBuffer(22));
    e.setUint32(0,0x06054b50,true);e.setUint16(8,files.length,true);e.setUint16(10,files.length,true);e.setUint32(12,cdSize,true);e.setUint32(16,offset,true);
    return new Blob([...parts,...central,new Uint8Array(e.buffer)],{type:'application/vnd.openxmlformats-officedocument.wordprocessingml.document'});
  }
  function wordXmlEscape(v){return String(v??'').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g,'').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');}
  async function wardrobeImageForWord(src){
    // 返回 {bytes, ext, width, height}；非 JPEG/PNG/GIF 的图片转成 JPEG，保证 Word 能打开。
    if(!/^data:image\//i.test(String(src||'')))return null;
    const m=String(src).match(/^data:(image\/[a-z0-9.+-]+)(;base64)?,(.*)$/i);if(!m)return null;
    let mime=m[1].toLowerCase(),bytes;
    try{if(m[2]){const bin=atob(m[3]);bytes=new Uint8Array(bin.length);for(let i=0;i<bin.length;i++)bytes[i]=bin.charCodeAt(i);}else bytes=new TextEncoder().encode(decodeURIComponent(m[3]));}catch(_){return null;}
    let img=null;try{img=await withTimeoutMufy(loadImageFromUrl(src),15000,'图片解码超时');}catch(_){}
    let width=img?.naturalWidth||600,height=img?.naturalHeight||800;
    let ext=({'image/jpeg':'jpeg','image/jpg':'jpeg','image/png':'png','image/gif':'gif'})[mime];
    if(!ext){
      if(!img)return null;
      const canvas=document.createElement('canvas');canvas.width=width;canvas.height=height;const ctx=canvas.getContext('2d');ctx.fillStyle='#fff';ctx.fillRect(0,0,width,height);ctx.drawImage(img,0,0);
      const out=canvas.toDataURL('image/jpeg',0.9);canvas.width=canvas.height=0;const bin=atob(out.split(',')[1]);bytes=new Uint8Array(bin.length);for(let i=0;i<bin.length;i++)bytes[i]=bin.charCodeAt(i);ext='jpeg';
    }
    return {bytes,ext,width,height};
  }
  async function exportWardrobeDocx(type){
    try{await wardrobeStorageReady;}catch(_){}
    const group=wardrobeData[type];const label=type==='user'?'User':'Char';
    if(!group||!group.items.length){showToast(`${label} 衣柜还没有衣服可以导出。`,'err');return;}
    const items=[...group.items]; // 按衣柜里看到的顺序编号，从 1 开始
    const para=t=>`<w:p><w:r><w:t xml:space="preserve">${wordXmlEscape(t)}</w:t></w:r></w:p>`;
    const body=[],media=[],rels=[];let warned=0;
    if(wardrobeView==='wardrobe')setWardrobeImportStatus(`正在生成 ${label} 衣柜 Word 文件…`);
    for(let i=0;i<items.length;i++){
      const it=items[i];
      if(wardrobeView==='wardrobe'&&i%5===0)setWardrobeImportStatus(`正在生成 Word：${i+1}/${items.length}…`);
      body.push(para(`编号${i+1}：`),para('描述：'));
      for(const line of String(it.description||'').split(/\r?\n/))body.push(para(line));
      const cats=(Array.isArray(it.categories)?it.categories:(it.category?[it.category]:[])).filter(Boolean);
      if(cats.length)body.push(para(`分类：${cats.join('、')}`));
      const pic=it.image?await wardrobeImageForWord(it.image):null;
      if(pic){
        const n=media.length+1,rid=`rIdImg${n}`,file=`image${n}.${pic.ext}`;
        media.push({name:`word/media/${file}`,data:pic.bytes});
        rels.push(`<Relationship Id="${rid}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/${file}"/>`);
        const maxW=2743200,cx=maxW,cy=Math.round(maxW*pic.height/Math.max(1,pic.width));
        body.push(para('图片：'));
        body.push(`<w:p><w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent cx="${cx}" cy="${cy}"/><wp:docPr id="${n}" name="图片 ${n}"/><wp:cNvGraphicFramePr><a:graphicFrameLocks noChangeAspect="1"/></wp:cNvGraphicFramePr><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic><pic:nvPicPr><pic:cNvPr id="${n}" name="${file}"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="${rid}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>`);
      }else if(/^https?:\/\//i.test(String(it.image||''))){body.push(para(`图片：${it.image}`));}
      else{if(it.image)warned++;body.push(para('图片：'));}
      body.push('<w:p/>');
    }
    const doc=`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><w:body>${body.join('')}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="851" w:footer="992" w:gutter="0"/></w:sectPr></w:body></w:document>`;
    const files=[
      {name:'[Content_Types].xml',data:`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="jpeg" ContentType="image/jpeg"/><Default Extension="png" ContentType="image/png"/><Default Extension="gif" ContentType="image/gif"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`},
      {name:'_rels/.rels',data:`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`},
      {name:'word/document.xml',data:doc},
      {name:'word/_rels/document.xml.rels',data:`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${rels.join('')}</Relationships>`},
      ...media
    ];
    const blob=buildStoredZip(files);
    downloadBlobFile(`MufyCard_${label}衣柜_${new Date().toISOString().slice(0,10)}.docx`,blob);
    if(wardrobeView==='wardrobe')setWardrobeImportStatus('');
    showToast(`已导出 ${label} 衣柜 ${items.length} 件（Word，${(blob.size/1048576).toFixed(1)} MB）${warned?`；${warned} 张图片格式无法写入`:''}。可直接用「导入衣柜」导回。`,'ok');
  }
  let wardrobeJSZipLoadPromise=null;
  async function ensureWardrobeJSZip(){
    if(typeof JSZip!=='undefined')return JSZip;
    if(!wardrobeJSZipLoadPromise){
      wardrobeJSZipLoadPromise=new Promise((resolve,reject)=>{
        const script=document.createElement('script');
        script.src='https://cdnjs.cloudflare.com/ajax/libs/jszip/3.10.1/jszip.min.js';
        script.onload=()=>typeof JSZip!=='undefined'?resolve(JSZip):reject(new Error('JSZip 脚本已加载但组件不可用'));
        script.onerror=()=>reject(new Error('无法加载 DOCX 解压组件，请检查 Edge 网络或脚本管理器权限'));
        (document.head||document.documentElement).appendChild(script);
      }).catch(err=>{wardrobeJSZipLoadPromise=null;throw err;});
    }
    return wardrobeJSZipLoadPromise;
  }
  async function parseDocxWardrobe(zip,progress=()=>{}){
    const docEntry=zip.file('word/document.xml');
    if(!docEntry) throw new Error('文件中缺少 word/document.xml，不是有效的 DOCX 文件');
    const xmlText = await docEntry.async('string');
    const xml = new DOMParser().parseFromString(xmlText,'application/xml');
    if(xml.querySelector('parsererror')) throw new Error('Word 文档 XML 解析失败');
    const relEntry=zip.file('word/_rels/document.xml.rels');
    const rels=new Map();
    if(relEntry){
      const rx=new DOMParser().parseFromString(await relEntry.async('string'),'application/xml');
      [...rx.getElementsByTagName('*')].filter(e=>(e.localName||'')==='Relationship').forEach(r=>{
        const id=r.getAttribute('Id'), target=r.getAttribute('Target');
        if(id&&target) rels.set(id,target);
      });
    }
    const imageCache=new Map();let imageCount=0;
    async function imageForRid(rid){
      if(!rid) return '';
      const target=rels.get(rid); if(!target) return '';
      let path=target.startsWith('/')?target.slice(1):'word/'+target.replace(/^\.\//,'');
      const parts=[];
      for(const seg of path.split('/')){if(seg==='..')parts.pop();else if(seg!=='.'&&seg)parts.push(seg);}
      path=parts.join('/');
      if(imageCache.has(path)) return imageCache.get(path);
      const entry=zip.file(path); if(!entry) return '';
      const bytes=new Uint8Array(await entry.async('uint8array'));
      const ext=(path.split('.').pop()||'png').toLowerCase();
      const mime=({jpg:'image/jpeg',jpeg:'image/jpeg',png:'image/png',gif:'image/gif',webp:'image/webp',bmp:'image/bmp',tif:'image/tiff',tiff:'image/tiff'})[ext]||'application/octet-stream';
      imageCount++;progress(`③ 正在压缩第 ${imageCount} 张图片（长边 ${WARDROBE_IMAGE_MAX_SIDE}px）…`);
      const result=await compressWardrobeImageBytes(bytes,mime); imageCache.set(path,result); return result;
    }
    const WNS='http://schemas.openxmlformats.org/wordprocessingml/2006/main';
    const RNS='http://schemas.openxmlformats.org/officeDocument/2006/relationships';
    const paragraphs=[...xml.getElementsByTagNameNS(WNS,'p')];
    const items=[]; let current=null;
    const getText=p=>[...p.getElementsByTagNameNS(WNS,'t')].map(t=>t.textContent||'').join('');
    const getRids=p=>[...p.getElementsByTagName('*')].map(el=>el.getAttributeNS(RNS,'embed')||el.getAttribute('r:embed')).filter(Boolean);
    const flush=()=>{if(current&&(current.description.trim()||current.image))items.push(current);};
    progress(`② 已解压，正在识别 ${paragraphs.length} 个段落…`);
    for(const para of paragraphs){
      // 4.2.6：「描述：」「图片：」与正文写在同一行时，只去掉标签、保留正文；行尾多出的「图片：」也去掉。
      const rawTxt=getText(para).trim(); const rids=[...new Set(getRids(para))];
      const labelOnly=/^(?:(?:描述|图片)\s*[:：]\s*)+$/.test(rawTxt);
      // 导出的 Word 里有「分类：a、b」与「图片：https://…」行，重新导入时还原分类与网络图片。
      const catLine=rawTxt.match(/^分类\s*[:：]\s*(.*)$/);
      if(catLine){if(!current)current={description:'',image:''};current.categories=catLine[1].split(/[、,，|/]/).map(x=>x.trim()).filter(Boolean);continue;}
      const urlLine=rawTxt.match(/^图片(?:链接)?\s*[:：]\s*(https?:\/\/\S+)$/);
      if(urlLine&&!rids.length){if(!current)current={description:'',image:''};if(!current.image)current.image=urlLine[1];continue;}
      const txt=labelOnly?rawTxt:rawTxt.replace(/^(?:(?:描述|图片)\s*[:：]\s*)+/,'').replace(/\s*图片\s*[:：]\s*$/,'').trim();
      const numberMatch=txt.match(/^(?:编号\s*)?(\d+)\s*[:：.、．)）]?\s*$/) || txt.match(/^编号\s*(\d+)\s*[:：]?\s*$/);
      if(numberMatch){flush();current={description:'',image:''};continue;}
      const fullNumber=txt.match(/^编号\s*\d+\s*[:：]?\s*(.*)$/);
      if(fullNumber){flush();current={description:fullNumber[1]||'',image:''};}
      else if(labelOnly||!txt||/^描述\s*[:：]?\s*$/.test(txt)||/^图片\s*[:：]?\s*$/.test(txt)){
        // Label-only paragraphs are structural markers, not garment text.
      } else {
        if(!current&&(txt||rids.length))current={description:'',image:''};
        if(current&&txt)current.description+=(current.description?'\n':'')+txt;
      }
      if(current&&rids.length&&!current.image){for(const rid of rids){const data=await imageForRid(rid);if(data){current.image=data;break;}}}
    }
    flush();
    return items.filter(x=>x.description.trim()).map(x=>({description:x.description.trim(),image:x.image||'',categories:Array.isArray(x.categories)?x.categories:[]}));
  }

  async function ensureWardrobePdfJs(){
    if(W.pdfjsLib)return W.pdfjsLib;
    if(!wardrobePdfLoadPromise){
      wardrobePdfLoadPromise=new Promise((resolve,reject)=>{
        const script=document.createElement('script');script.src='https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js';
        script.onload=()=>{if(W.pdfjsLib){W.pdfjsLib.GlobalWorkerOptions.workerSrc='https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';resolve(W.pdfjsLib);}else reject(new Error('PDF 解析组件加载失败'));};
        script.onerror=()=>reject(new Error('无法加载 PDF 解析组件，请检查网络后重试'));
        (document.head||document.documentElement).appendChild(script);
      }).catch(e=>{wardrobePdfLoadPromise=null;throw e;});
    }
    return wardrobePdfLoadPromise;
  }
  let wardrobePdfLoadPromise=null;
  function normalizeImportedWardrobeBackup(obj){
    const root=obj&&obj.data&&typeof obj.data==='object'?obj.data:obj;
    if(!root||!root.user||!root.char)return null;
    const out={};
    for(const type of ['user','char']){
      const src=root[type]||{};
      out[type]={categories:[...new Set((Array.isArray(src.categories)?src.categories:[]).map(x=>String(x||'').trim()).filter(Boolean))],items:(Array.isArray(src.items)?src.items:[]).filter(x=>x&&typeof (x.description||x.desc||x.text)==='string').map(x=>({description:String(x.description||x.desc||x.text).trim(),image:String(x.image||x.imageUrl||x.image_url||''),categories:Array.isArray(x.categories)?x.categories:(x.category?[String(x.category)]:[])})).filter(x=>x.description)};
    }
    return out;
  }
  function parseWardrobeJsonItems(obj){
    const candidates=[];
    const visit=(v,depth=0)=>{
      if(depth>4||!v)return;
      if(Array.isArray(v)){for(const x of v)visit(x,depth+1);return;}
      if(typeof v!=='object')return;
      const desc=v.description??v.desc??v.text??v.content??v.outfit??v.clothingDescription;
      if(typeof desc==='string'&&desc.trim()){
        const image=v.image??v.imageUrl??v.image_url??v.cover??v.url??'';
        candidates.push({description:desc.trim(),image:typeof image==='string'&&/^data:image\//i.test(image)||typeof image==='string'&&/^https?:\/\//i.test(image)?image:'',categories:Array.isArray(v.categories)?v.categories.filter(x=>typeof x==='string'):v.category?[String(v.category)]:[]});
        return;
      }
      for(const key of ['items','clothes','outfits','wardrobe','data','list','records'])if(v[key])visit(v[key],depth+1);
    };
    visit(obj);
    const seen=new Set();return candidates.filter(x=>{const k=x.description+'\n'+x.image;if(seen.has(k))return false;seen.add(k);return true;});
  }
  function parseWardrobePlainText(raw){
    let text=String(raw||'').replace(/^\uFEFF/,'').replace(/\r\n?/g,'\n');
    // RTF 转普通文本；HTML 先抽取正文并保留图片链接。
    if(/^\s*\{\\rtf/i.test(text))text=text.replace(/\\'([0-9a-f]{2})/gi,(_,h)=>String.fromCharCode(parseInt(h,16))).replace(/\\par[d]?\b/g,'\n').replace(/\\tab\b/g,'\t').replace(/\\[a-z]+-?\d* ?/gi,'').replace(/[{}]/g,'');
    if(/<\s*(?:html|body|div|p|table|ul|ol)\b/i.test(text)){
      const doc=new DOMParser().parseFromString(text,'text/html');
      const imgs=[...doc.querySelectorAll('img')].map(i=>i.getAttribute('src')||'').filter(Boolean);
      text=(doc.body?.innerText||doc.body?.textContent||'')+'\n'+imgs.map(x=>'图片：'+x).join('\n');
    }
    text=text.replace(/\u00a0/g,' ').trim();if(!text)return [];
    const blocks=[];let current=[];
    const flush=()=>{const b=current.join('\n').trim();if(b)blocks.push(b);current=[];};
    for(const line of text.split('\n')){
      const t=line.trim();
      if(!t){flush();continue;}
      if(/^(?:[-=*_]{3,}|第\s*\d+\s*(?:件|套)|(?:编号\s*)?\d+\s*[:：.、．)）]?)$/.test(t)&&current.length){flush();continue;}
      current.push(t);
    }
    flush();
    const result=[];
    for(const block of blocks){
      let image='';const lines=block.split('\n').filter(Boolean),desc=[];
      for(let line of lines){
        const im=line.match(/^(?:图片|图片链接|image|imageurl|图片地址)\s*[:：]\s*(https?:\/\/\S+|data:image\/\S+)$/i);
        if(im){image=im[1];continue;}
        line=line.replace(/^(?:描述|穿搭描述|衣服描述)\s*[:：]\s*/,'').replace(/^(?:编号\s*)?\d+\s*[:：.、．)）]\s*/,'');
        if(line.trim()&&!/^分类\s*[:：]/.test(line))desc.push(line);
      }
      const description=desc.join('\n').trim();if(description)result.push({description,image,categories:[]});
    }
    // 没有空行分段时，按连续编号/描述标签尝试拆分，避免整份文档只变成一件衣服。
    if(result.length<=1){
      const lines=text.split('\n').map(x=>x.trim()).filter(Boolean),split=[],buf=[];
      for(const line of lines){if(/^(?:编号\s*)?\d+\s*[:：.、．)）]\s*/.test(line)&&buf.length){split.push(buf.join('\n'));buf.length=0;}buf.push(line);}if(buf.length)split.push(buf.join('\n'));
      if(split.length>1)return split.map(b=>({description:b.split('\n').map(x=>x.replace(/^(?:编号\s*)?\d+\s*[:：.、．)）]\s*/, '').replace(/^描述\s*[:：]\s*/, '')).filter(Boolean).join('\n').trim(),image:'',categories:[]})).filter(x=>x.description);
    }
    return result;
  }
  function parseWardrobeCsv(raw){
    const rows=[];let row=[],cell='',quoted=false;
    for(let i=0;i<String(raw).length;i++){
      const ch=String(raw)[i],next=String(raw)[i+1];
      if(ch==='"'&&quoted&&next==='"'){cell+='"';i++;}
      else if(ch==='"')quoted=!quoted;
      else if(ch===','&&!quoted){row.push(cell.trim());cell='';}
      else if((ch==='\n'||ch==='\r')&&!quoted){if(ch==='\r'&&next==='\n')i++;row.push(cell.trim());if(row.some(x=>x))rows.push(row);row=[];cell='';}
      else cell+=ch;
    }
    row.push(cell.trim());if(row.some(x=>x))rows.push(row);
    if(!rows.length)return [];
    const keys=rows[0].map(x=>x.toLowerCase().replace(/[\s_-]/g,''));
    const find=names=>keys.findIndex(k=>names.includes(k));
    const descIndex=find(['description','desc','text','content','outfit','clothingdescription','衣服描述','穿搭描述','描述','内容']);
    const nameIndex=find(['name','title','衣服名称','名称','标题']);
    const imageIndex=find(['image','imageurl','image_url','图片','图片链接','图片地址']);
    const categoryIndex=find(['category','categories','分类']);
    const hasHeader=descIndex>=0||nameIndex>=0;
    const dataRows=hasHeader?rows.slice(1):rows;
    return dataRows.map(r=>{
      const get=i=>i>=0?String(r[i]||'').trim():'';
      const description=hasHeader?[get(nameIndex),get(descIndex)].filter(Boolean).join('\n'):r.filter(Boolean).join(' | ');
      const image=get(imageIndex),category=get(categoryIndex);
      return {description,image:/^(?:https?:\/\/|data:image\/)/i.test(image)?image:'',categories:category?category.split(/[|，,、]/).map(x=>x.trim()).filter(Boolean):[]};
    }).filter(x=>x.description);
  }
  async function parseWardrobeImportFile(file,progress=()=>{}){
    if(!file||!file.size)throw new Error('文件为空（如果是网盘/微信里的文件，请先保存到手机本地再选）');
    const buffer=await readFileBufferRobust(file);
    const bytes=new Uint8Array(buffer),head=String.fromCharCode(...bytes.slice(0,Math.min(8,bytes.length)));
    const decode=()=>new TextDecoder('utf-8').decode(bytes).replace(/^\uFEFF/,'');
    const isZip=bytes.length>=4&&bytes[0]===0x50&&bytes[1]===0x4b&&[0x03,0x05,0x07].includes(bytes[2]);
    const isPdf=head.startsWith('%PDF-');
    if(bytes.length>=8&&head.startsWith('\u00d0\u00cf\u0011\u00e0'))throw new Error('检测到旧版 .doc 二进制 Word 文件；请另存为 .docx 或 PDF 后导入');
    if(isZip){
      progress('② 正在解压 Word 文件…');
      const zip=await openWardrobeZip(buffer);
      const doc=zip.file('word/document.xml');if(doc)return {items:await parseDocxWardrobe(zip,progress)};
      const odt=zip.file('content.xml');if(odt){const xml=new DOMParser().parseFromString(await odt.async('string'),'application/xml');const paragraphs=[...xml.getElementsByTagName('*')].filter(e=>['p','h'].includes(e.localName));const txt=paragraphs.map(e=>e.textContent||'').join('\n');return {items:parseWardrobePlainText(txt)};}
      const jsonFiles=zip.names.filter(x=>!/\/$/.test(x)&&/\.json$/i.test(x)).map(x=>zip.file(x));
      for(const entry of jsonFiles){try{const obj=JSON.parse(await entry.async('string'));const backup=normalizeImportedWardrobeBackup(obj);if(backup)return {backup};const items=parseWardrobeJsonItems(obj);if(items.length)return {items};}catch(_){}}
      throw new Error('这是 ZIP 文件，但其中没有可识别的 DOCX、ODT 或衣柜 JSON 内容');
    }
    if(isPdf){
      const pdfjs=await ensureWardrobePdfJs(),pdf=await pdfjs.getDocument({data:bytes}).promise,parts=[];
      for(let n=1;n<=pdf.numPages;n++){const page=await pdf.getPage(n),content=await page.getTextContent();parts.push(content.items.map(x=>x.str||'').join(' '));}
      return {items:parseWardrobePlainText(parts.join('\n\n'))};
    }
    const raw=decode(),trim=raw.trim();
    if(/\.csv$/i.test(String(file.name||''))||/text\/csv/i.test(String(file.type||''))){const csvItems=parseWardrobeCsv(raw);if(csvItems.length)return {items:csvItems};}
    if(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(raw))throw new Error('该文件是无法直接读取的二进制格式，请转换为 DOCX、PDF、TXT 或 JSON 后再导入');
    if(/^[\[{]/.test(trim)){
      try{const obj=JSON.parse(trim),backup=normalizeImportedWardrobeBackup(obj);if(backup)return {backup};const items=parseWardrobeJsonItems(obj);if(items.length)return {items};throw new Error('JSON 中没有识别到衣柜条目');}catch(e){if(e instanceof SyntaxError)throw new Error('文件看起来是 JSON，但内容格式不正确');throw e;}
    }
    return {items:parseWardrobePlainText(raw)};
  }
  async function readMusicArrayFromStorage(){
    const candidates=[];
    try{const raw=W.localStorage.getItem(MUSIC_TRACKS_KEY);if(raw!==null){const v=JSON.parse(raw);if(Array.isArray(v))candidates.push(v.filter(t=>t&&t.url).map(t=>({...t,preset:false,favorite:!!t.favorite})));}}catch(e){console.debug('[MufyCard] 音乐 localStorage 数据无效',e);}
    try{if(typeof GM!=='undefined'&&typeof GM.getValue==='function'){const raw=await GM.getValue(MUSIC_TRACKS_KEY,null);const v=typeof raw==='string'?JSON.parse(raw):raw;if(Array.isArray(v))candidates.push(v.filter(t=>t&&t.url).map(t=>({...t,preset:false,favorite:!!t.favorite})));}}catch(e){console.debug('[MufyCard] 音乐 GM.getValue 读取失败',e);}
    try{if(typeof GM_getValue==='function'){const raw=await GM_getValue(MUSIC_TRACKS_KEY,null);const v=typeof raw==='string'?JSON.parse(raw):raw;if(Array.isArray(v))candidates.push(v.filter(t=>t&&t.url).map(t=>({...t,preset:false,favorite:!!t.favorite})));}}catch(e){console.debug('[MufyCard] 音乐 GM_getValue 读取失败',e);}
    return candidates.sort((a,b)=>b.length-a.length)[0]||[];
  }
  async function loadMusicState(){
    // 读取方式以4.1.1正式版为基准：先读网页本地歌曲数据；GM备份只作补充，不允许备份异常阻断播放器打开。
    let loaded=[];
    try{const raw=W.localStorage.getItem(MUSIC_TRACKS_KEY);if(raw){const parsed=JSON.parse(raw);if(Array.isArray(parsed))loaded=parsed.filter(t=>t&&t.url).map(t=>({...t,preset:false,lyrics:String(t.lyrics||''),categories:Array.isArray(t.categories)?t.categories:[],favorite:!!t.favorite}));}}catch(e){console.warn('[MufyCard] 音乐列表网页数据读取失败',e);}
    if(!loaded.length){try{loaded=await readMusicArrayFromStorage();}catch(e){console.warn('[MufyCard] 音乐备份读取失败，继续打开空播放器',e);}}
    if(loaded.length)musicTracks=loaded.map(t=>({...t,preset:false,lyrics:String(t.lyrics||''),categories:Array.isArray(t.categories)?t.categories:[],favorite:!!t.favorite}));
    musicTracks=[...PRESET_MUSIC_TRACKS.map((t,i)=>({...t,id:t.id||'preset-'+i,preset:true})),...musicTracks];
    try{const raw=W.localStorage.getItem(MUSIC_CATEGORIES_KEY);const cats=raw?JSON.parse(raw):[];musicCategories=Array.isArray(cats)?[...new Set(cats.map(x=>String(x).trim()).filter(Boolean))]:[];}catch(e){musicCategories=[];}
    try{const raw=W.localStorage.getItem(MUSIC_STATE_KEY);const st=raw?JSON.parse(raw):{};musicIndex=Math.max(0,Math.min(Math.max(0,musicTracks.length-1),Number(st.index)||0));musicMode=['sequence','single','shuffle'].includes(st.mode)?st.mode:'sequence';musicPlayScope=typeof st.scope==='string'&&st.scope?st.scope:'全部';musicRestoreTime=Math.max(0,Number(st.time)||0);musicCover=W.localStorage.getItem(MUSIC_COVER_KEY)||'';musicCoverSize=Math.min(100,Math.max(25,Number(st.coverSize)||35));}catch(e){console.debug('[MufyCard] 音乐状态读取失败',e);}
    await preloadLocalMusic();
    if(wardrobeAudio){syncMusicNativeLoop();const saved=musicTracks[musicIndex];const src=saved?getPlayableMusicUrl(saved.url):'';if(src&&!wardrobeAudio.src){wardrobeAudio.src=src;musicRestorePending=true;}}
  }
  function saveMusicState(){const raw=JSON.stringify({index:musicIndex,mode:musicMode,scope:musicPlayScope,time:wardrobeAudio?.currentTime||0,coverSize:musicCoverSize});try{W.localStorage.setItem(MUSIC_STATE_KEY,raw);}catch(e){console.debug('[MufyCard] 音乐状态网页存储失败',e);}void mirrorToScriptStorage(MUSIC_STATE_KEY,raw);}
  function saveCustomTracks(){const raw=JSON.stringify(musicTracks.filter(t=>!t.preset).map(({id,title,url,cover,lyrics,categories,favorite})=>({id,title,url,cover:cover||'',lyrics:lyrics||'',categories:Array.isArray(categories)?categories:[],favorite:!!favorite})));let pageSaved=false;try{W.localStorage.setItem(MUSIC_TRACKS_KEY,raw);pageSaved=W.localStorage.getItem(MUSIC_TRACKS_KEY)===raw;}catch(e){console.warn('[MufyCard] 音乐列表网页存储失败',e);}const gmSaved=mirrorToScriptStorage(MUSIC_TRACKS_KEY,raw);Promise.resolve(gmSaved).then(()=>{if(!pageSaved&&typeof GM==='undefined'&&typeof GM_setValue!=='function')showToast('歌曲列表保存失败：当前浏览器存储空间不足。','err');});}
  // 先立即进入音乐子页面，再异步读取音乐数据；避免 GM 存储读取延迟/异常时点击后毫无反应。
  let musicPageLoadingToken=0;
  function openMusicPage(){
    const token=++musicPageLoadingToken;
    wardrobeView='music';
    const page=panel.querySelector('#wardrobe-page');
    ['roles-toolbar','archive-toolbar','mask-toolbar','list-container'].forEach(id=>{const el=panel.querySelector('#'+id);if(el)el.style.display='none';});
    panel.querySelector('#more-page').classList.remove('active');
    page.classList.add('active');
    panel.querySelectorAll('.tab-btn').forEach(b=>b.classList.toggle('active',b.id==='tab-more'));
    try{renderMusicPage();}catch(err){console.error('[MufyCard] 音乐页面初始渲染失败',err);page.innerHTML='<div class="wardrobe-head"><button id="music-back" type="button">← 返回</button><strong>♫ 音乐播放器</strong></div><div style="padding:18px;color:var(--dim)">音乐页面加载中…</div>';page.querySelector('#music-back').onclick=showMorePage;}
    (async()=>{
      try{
        await loadMusicState();
        if(!musicCover){try{const dbCover=await loadMusicCoverFromDB();if(dbCover)musicCover=dbCover;}catch(err){console.debug('[MufyCard] 唱片封面读取失败',err);}}
        if(token===musicPageLoadingToken&&wardrobeView==='music'){
          try{renderMusicPage();}
          catch(renderErr){console.error('[MufyCard] 音乐页面渲染失败',renderErr);showToast('播放器界面渲染失败，请返回后重试。','err');}
        }
      }catch(err){
        console.error('[MufyCard] 音乐页面数据加载失败',err);
        if(token===musicPageLoadingToken&&wardrobeView==='music')showToast('音乐数据读取失败；原有歌曲数据已保留，请返回后重试。','err');
      }
    })();
  }
  function renderMusicPage(){
    const page=panel.querySelector('#wardrobe-page');
    // 关键：音乐页本身 overflow:hidden，真正发生滚动的可能是面板/外层容器。
    // 旧实现只保存 page 内部「有 id 且 scrollTop>0」的元素，因此多选、筛选或切歌重绘后会丢失外层滚动位置。
    const scrollSnapshot=[];
    const scrollCandidates=new Set();
    let ancestor=page;
    while(ancestor){scrollCandidates.add(ancestor);ancestor=ancestor.parentElement;}
    (page?.querySelectorAll('*')||[]).forEach(el=>scrollCandidates.add(el));
    scrollCandidates.add(document.scrollingElement||document.documentElement);
    for(const el of scrollCandidates){
      if(!el)continue;
      const st=el.scrollTop||0,sl=el.scrollLeft||0;
      const cs=W.getComputedStyle(el);
      const canScroll=el===document.scrollingElement||el.scrollHeight>el.clientHeight+1||el.scrollWidth>el.clientWidth+1||/(auto|scroll|overlay)/.test(`${cs.overflowY} ${cs.overflowX}`);
      if(canScroll)scrollSnapshot.push({el,st,sl,id:el.id||'',cls:typeof el.className==='string'?el.className.split(' ').filter(Boolean)[0]||'':'',tag:el.tagName||''});
    }
    const savedWindowScrollX=W.scrollX||0;
    const savedWindowScrollY=W.scrollY||0;
    const current=musicTracks[musicIndex];
    page.innerHTML=`<div class="wardrobe-head music-player-page"><button id="music-back" type="button">← 返回</button><strong>♫ 音乐播放器</strong><span aria-hidden="true"></span></div><div class="music-player-page" style="padding:8px;overflow:hidden;min-height:0;flex:1;text-align:center"><div id="music-visual-pages" style="position:relative;width:100%;min-height:min(54vw,230px);height:min(42vh,360px);margin:8px auto 16px;perspective:1100px;transform-style:preserve-3d"><div id="music-page-flipper" style="position:absolute;inset:0;transform-style:preserve-3d;transform:rotateY(0deg);transition:transform .72s cubic-bezier(.22,.72,.22,1)"><div id="music-vinyl" class="music-page-face music-vinyl-face" style="width:min(54vw,210px);height:min(54vw,210px);margin:0 auto;border-radius:50%;background:transparent;display:flex;align-items:center;justify-content:center;position:absolute;left:50%;top:50%;transform:translate(-50%,-50%) rotateY(0deg);backface-visibility:hidden;z-index:2"><div id="music-vinyl-disc" style="width:100%;height:100%;border-radius:50%;background:radial-gradient(circle at 34% 27%,#1b1724 0%,#121019 35%,#0d0b13 68%,#09080e 86%,#191324 94%,#0d0b12 100%);display:flex;align-items:center;justify-content:center;box-shadow:0 5px 24px #0008;position:relative;overflow:hidden;animation:${!wardrobeAudio?.paused?'music-spin 4s linear infinite':'none'}"><div id="music-cover-center" aria-hidden="true" style="width:35%;height:35%;border-radius:50%;background:radial-gradient(circle at 32% 28%,#b6a0ed 0%,#8b73cb 42%,#5a467f 78%,#34283f 100%);border:2px solid #282231;box-shadow:inset 0 1px 3px #ffffff24,0 1px 4px #0007;box-sizing:border-box;display:flex;align-items:center;justify-content:center;font-size:13px;position:relative;z-index:1">♫</div><div id="music-cover-art" role="button" tabindex="0" aria-label="自定义唱片图片" title="点击自定义图片" style="position:absolute;inset:0;width:100%;height:100%;border-radius:50%;display:flex;align-items:center;justify-content:center;z-index:2;cursor:pointer;overflow:hidden;background:transparent">${(current?.cover||musicCover)?'<img id="music-cover-image" src="'+escapeHtml(current?.cover||musicCover)+'" alt="唱片图片" style="display:block;width:'+musicCoverSize+'%;height:'+musicCoverSize+'%;max-width:none;object-fit:cover;border-radius:50%;position:absolute;left:50%;top:50%;transform:translate(-50%,-50%)">':''}</div></div></div><div id="music-lyrics-stage" aria-hidden="true" class="music-page-face music-lyrics-face" style="display:flex;position:absolute;inset:0;width:100%;height:100%;margin:0;color:inherit;padding:8px 4px;box-sizing:border-box;overflow:hidden;backface-visibility:hidden;flex-direction:column;transform:rotateY(180deg);z-index:1"><div id="music-lyrics-title" style="font-size:15px;font-weight:700;text-align:center;padding:2px 8px 10px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis"></div><div id="music-lyrics-lines" style="width:100%;height:calc(100% - 34px);min-height:0;flex:1;overflow-y:auto;display:flex;flex-direction:column;align-items:stretch;justify-content:flex-start;gap:15px;text-align:center;scrollbar-width:none"></div></div></div></div><style>#music-visual-pages{transform-style:preserve-3d;perspective:1200px;touch-action:pan-y;user-select:none;-webkit-user-select:none}#music-page-flipper{transform-style:preserve-3d;will-change:transform}#music-vinyl,#music-lyrics-stage{backface-visibility:hidden}#music-vinyl{display:flex!important;opacity:1!important;visibility:visible!important;width:min(54vw,210px)!important;height:min(54vw,210px)!important;min-height:min(54vw,210px)!important;flex:0 0 auto!important}#music-vinyl-disc{width:min(54vw,210px)!important;height:min(54vw,210px)!important;min-width:0!important;min-height:0!important;flex:0 0 auto!important;flex-shrink:0!important}#music-lyrics-stage{display:flex!important;opacity:1!important;visibility:visible!important;background:transparent!important}#music-visual-pages.is-lyrics #music-vinyl{pointer-events:none}#music-visual-pages:not(.is-lyrics) #music-lyrics-stage{pointer-events:none}#music-vinyl #music-vinyl-disc{animation-play-state:${wardrobeAudio?.paused?'paused':'running'}}#music-lyrics-stage{pointer-events:none}#music-visual-pages.is-lyrics #music-lyrics-stage{pointer-events:auto}#music-lyrics-stage #music-lyrics-lines{position:relative}#music-lyrics-stage [data-lyric-line]{display:grid;touch-action:pan-y;user-select:none;-webkit-user-select:none;grid-template-columns:minmax(0,1fr) 42px;align-items:center;gap:8px;width:100%;text-align:left;cursor:pointer}#music-lyrics-stage .lyric-text{min-width:0;text-align:center}#music-lyrics-stage .lyric-time{font-size:10px;color:var(--dim);opacity:.8;text-align:right;font-variant-numeric:tabular-nums}#music-lyrics-stage [data-lyric-line].active .lyric-time{color:var(--fg);opacity:1}#music-lyrics-stage #music-lyrics-title{position:sticky;top:0;z-index:2;background:var(--panel,#17151e)}@keyframes music-spin{to{transform:rotate(360deg)}}#music-progress{appearance:none;-webkit-appearance:none;height:14px;background:transparent;cursor:pointer;display:block;margin:0 auto}#music-progress::-webkit-slider-runnable-track{height:2px;border-radius:999px;background:linear-gradient(to right,#a894e8 0%,#a894e8 var(--music-pct,0%),#514d5b var(--music-pct,0%),#514d5b 100%)}#music-progress::-webkit-slider-thumb{-webkit-appearance:none;width:10px;height:10px;border-radius:50%;background:#d8cef9;border:0;margin-top:-4px;box-shadow:0 0 0 2px #17151e}#music-progress::-moz-range-track{height:2px;border-radius:999px;background:#514d5b}#music-progress::-moz-range-progress{height:3px;border-radius:999px;background:#a894e8}#music-progress::-moz-range-thumb{width:10px;height:10px;border-radius:50%;background:#d8cef9;border:0}#music-prev,#music-next,#music-play{border:0!important;background:transparent!important;box-shadow:none!important;color:#eee9ff!important;font-size:25px;line-height:1;padding:7px 10px!important;min-width:42px;min-height:40px;border-radius:0!important}#music-play{font-size:27px!important}#music-url-row{display:flex;gap:7px;margin:0 0 12px}#music-url-input{flex:1;min-width:0;background:#252331!important;color:#f4f1ff!important;border:1px solid #514965!important;border-radius:8px;padding:10px 9px!important;font-size:12px}#music-url-import{background:#302a48!important;border:1px solid #665a91!important;color:#f2efff!important;border-radius:8px;padding:8px 10px!important;font-size:12px;white-space:nowrap}#music-mode{background:#252331!important;border:1px solid #514965!important;color:#e7defe!important;border-radius:999px!important;padding:7px 14px!important;font-size:12px!important;box-shadow:none!important}.wardrobe-detail-backdrop .wardrobe-detail .detail-actions button{background:#302a48!important;color:#f2efff!important;border:1px solid #665a91!important;box-shadow:none!important}#music-list button[data-edit-track]{background:#302a48!important;color:#f2efff!important;border:1px solid #665a91!important;border-radius:7px!important;padding:6px 10px!important;box-shadow:none!important;font-size:11px!important}#music-list button[data-favorite-track]{background:transparent!important;box-shadow:none!important}#music-list button[data-delete-track]{border:0!important;background:transparent!important;box-shadow:none!important;color:#fff!important;font-size:22px;line-height:1;padding:3px 8px!important;min-width:34px}</style><div id="music-current-title" style="font-size:16px;font-weight:700;overflow-wrap:anywhere">${escapeHtml(current?.title||'尚未选择歌曲')}</div><div id="music-time" style="font-size:11px;color:#aaa;margin:8px 0">00:00 / 00:00</div><input id="music-progress" type="range" min="0" max="1000" value="0" aria-label="播放进度" style="width:100%;accent-color:#a894e8"><div style="display:flex;justify-content:center;align-items:center;gap:10px;margin:12px 0"><button id="music-prev" type="button" aria-label="上一首" title="上一首">‹‹</button><button id="music-play" type="button" aria-label="${wardrobeAudio?.paused?'播放':'暂停'}" title="${wardrobeAudio?.paused?'播放':'暂停'}">${wardrobeAudio?.paused?'▶':'Ⅱ'}</button><button id="music-next" type="button" aria-label="下一首" title="下一首">››</button></div><div style="display:flex;justify-content:center;gap:8px;flex-wrap:wrap;margin-bottom:12px"><button id="music-mode" type="button">${musicMode==='sequence'?'⇢ 顺序播放':musicMode==='single'?'① 单曲循环':'🔀 随机播放'}</button><label style="display:flex;align-items:center;gap:4px;font-size:12px;color:var(--dim)">只播<select id="music-scope" style="font-size:16px;max-width:150px">${['全部','♥',...musicCategories.filter(c=>c&&c!=='全部')].map(c=>`<option value="${escapeHtml(c)}" ${c===musicPlayScope?'selected':''}>${c==='全部'?'全部歌曲':c==='♥'?'♥ 喜欢':escapeHtml(c)}</option>`).join('')}${musicPlayScope!=='全部'&&musicPlayScope!=='♥'&&!musicCategories.includes(musicPlayScope)?`<option value="${escapeHtml(musicPlayScope)}" selected>${escapeHtml(musicPlayScope)}</option>`:''}</select></label></div><div id="music-url-row"><input id="music-url-input" type="url" placeholder="粘贴音乐 URL…" aria-label="音乐 URL"><button id="music-url-import" type="button">导入音乐 URL</button></div><div style="display:flex;gap:6px;align-items:center;margin-top:6px"><button id="music-file-import" type="button" style="flex:1">📂 从手机导入音频文件</button><input id="music-file-input" type="file" accept="audio/*,.mp3,.m4a,.aac,.wav,.flac,.ogg,.opus" multiple style="display:none"></div><div id="music-status" aria-live="polite" style="display:none"></div><div style="text-align:left;border-top:1px solid #484454;padding-top:10px"><div style="display:flex;gap:5px;flex-wrap:wrap;align-items:center;margin-bottom:8px"><strong style="flex:1;min-width:90px">播放列表（${musicTracks.length}）</strong><button id="music-multi-toggle" type="button" style="font-size:11px;padding:5px 8px">${musicMultiSelect?'退出多选':'多选'}</button><button id="music-category-manage" type="button" style="font-size:11px;padding:5px 7px">管理分类</button><button id="music-add-category" type="button" style="font-size:11px;padding:5px 7px" ${musicMultiSelect?'':'disabled title="请先开启多选"'}>批量分类</button>${musicMultiSelect?'<button id="music-select-all" type="button" style="font-size:11px;padding:5px 7px">全选</button><button id="music-bulk-delete" type="button" style="font-size:11px;padding:5px 7px">批量删除</button>':''}</div><div id="music-category-filter" style="display:flex;gap:6px;flex-wrap:wrap;margin-bottom:8px">${['全部','收藏夹',...musicCategories.filter(c=>c!=='收藏夹')].map(c=>`<button type="button" data-music-cat="${escapeHtml(c)}" style="border:1px solid #514965;border-radius:999px;padding:4px 9px;background:${musicActiveCategory===c?'#554574':'#252331'};color:#eee;font-size:11px">${escapeHtml(c)}</button>`).join('')}</div><div id="music-list" style="display:grid;gap:6px;margin-top:8px">${musicTracks.map((t,i)=>({t,i})).filter(({t})=>musicActiveCategory==='全部'||(musicActiveCategory==='收藏夹'?!!t.favorite:(t.categories||[]).includes(musicActiveCategory))).map(({t,i})=>`<div class="music-track-row ${String(t.lyrics||'').trim()?'has-lyrics':''} ${i===musicIndex?'is-playing':''}" data-track-row="${i}" style="padding:0;border:1px solid ${i===musicIndex?'var(--accent,#b86670)':'var(--border)'};border-radius:8px;background:${i===musicIndex?'rgba(184,102,112,.18)':'transparent'};opacity:${i===musicIndex?'1':'.78'}"><div class="music-track-main" style="padding:7px">${musicMultiSelect?`<input type="checkbox" data-music-select="${i}" aria-label="选择歌曲" ${musicSelectedIds.has(String(t.id))?'checked':''}>`:''}<button type="button" data-play-track="${i}" style="flex:1;text-align:left;border:0;background:transparent;min-width:0;overflow-wrap:anywhere;color:#eee">${i===musicIndex?'♫ ':''}${escapeHtml(t.title||'未命名歌曲')}${t.preset?' · 预设':''}${(t.categories||[]).length?`<small style="display:block;color:#aaa">${escapeHtml(t.categories.join(' · '))}</small>`:''}</button><button type="button" data-favorite-track="${i}" aria-label="${t.favorite?'取消收藏':'收藏歌曲'}" title="${t.favorite?'取消收藏':'收藏歌曲'}" style="border:0;background:transparent;color:${t.favorite?'var(--accent,#b86670)':'var(--dim)'};padding:4px 7px;font-size:18px">${t.favorite?'♥':'♡'}</button>${!t.preset?`<button type="button" data-edit-track="${i}" title="编辑歌曲与歌词">编辑</button>`:''}</div></div>`).join('')||'<div style="color:#aaa;font-size:12px">当前分类暂无歌曲。</div>'}</div><div id="music-lyrics-panel" aria-hidden="true" style="display:none"></div></div></div>`;
    // 4.1.16：唱片整页与歌词整页左右并排，拖动时页面位置实时跟随手指。
    try {
      const body=page.querySelector('.music-player-page:not(.wardrobe-head)');
      const oldPages=body?.querySelector('#music-visual-pages');
      const oldFlipper=oldPages?.querySelector('#music-page-flipper');
      const vinyl=oldFlipper?.querySelector('#music-vinyl');
      const lyricStage=oldFlipper?.querySelector('#music-lyrics-stage');
      if(body&&oldPages&&oldFlipper&&vinyl&&lyricStage){
        const movable=[...body.children].filter(n=>n!==oldPages);
        const viewport=document.createElement('div');viewport.id='music-visual-pages';
        viewport.style.cssText='position:relative;flex:1;min-height:0;width:100%;overflow:hidden;touch-action:pan-y;margin:0 auto;';
        const flipper=document.createElement('div');flipper.id='music-page-flipper';
        flipper.style.cssText='position:absolute;inset:0 auto 0 0;width:200%;display:flex;transform:translate3d(0,0,0);transition:transform .35s cubic-bezier(.2,.7,.2,1);will-change:transform;';
        const front=document.createElement('section');front.className='music-whole-face music-whole-front';
        front.style.cssText='position:relative;flex:0 0 50%;width:50%;height:100%;overflow-y:auto;overflow-x:hidden;display:flex;flex-direction:column;align-items:stretch;padding:8px 10px 16px;box-sizing:border-box;';
        const back=document.createElement('section');back.className='music-whole-face music-whole-back';
        back.style.cssText='position:relative;flex:0 0 50%;width:50%;height:100%;overflow:hidden;display:flex;flex-direction:column;box-sizing:border-box;padding:12px 10px 16px;background:var(--panel,#17151e);';
        oldPages.remove();vinyl.style.cssText='width:min(54vw,210px);height:min(54vw,210px);margin:20px auto 22px;border-radius:50%;background:transparent;display:flex;align-items:center;justify-content:center;position:relative;transform:none;';
        front.appendChild(vinyl);movable.forEach(n=>front.appendChild(n));
        lyricStage.style.cssText='display:flex!important;position:relative;inset:auto;width:100%;height:100%;margin:0;color:inherit;padding:0;box-sizing:border-box;overflow:hidden;flex:1;flex-direction:column;background:var(--panel,#17151e);';
        const title=lyricStage.querySelector('#music-lyrics-title');
        if(title)title.outerHTML='<div id="music-lyrics-title" style="display:flex;align-items:center;justify-content:space-between;gap:10px;font-size:15px;font-weight:700;text-align:left;padding:2px 8px 12px;white-space:nowrap;overflow:hidden;min-height:38px;border-bottom:1px solid var(--border);margin-bottom:10px"><span id="music-lyrics-song-name" style="overflow:hidden;text-overflow:ellipsis"></span><button id="music-lyrics-favorite" type="button" aria-label="收藏歌曲" style="flex:0 0 auto;background:transparent;border:0;color:var(--dim);font-size:22px;padding:0 6px">♡</button></div>';
        const lines=lyricStage.querySelector('#music-lyrics-lines');
        if(lines)lines.insertAdjacentHTML('beforebegin','<div id="music-lyrics-clock" style="text-align:center;font-size:12px;color:var(--dim);padding:3px 0 12px;font-variant-numeric:tabular-nums">00:00</div>');
        back.appendChild(lyricStage);flipper.append(front,back);viewport.appendChild(flipper);body.appendChild(viewport);body.style.padding='0';body.style.overflow='hidden';body.style.display='flex';body.style.flexDirection='column';
        const css=document.createElement('style');css.textContent=`#music-visual-pages{overflow:hidden!important;touch-action:pan-y}#music-page-flipper{transform-style:flat!important}#music-lyrics-stage,#music-lyrics-stage #music-lyrics-lines{background:var(--panel,#17151e)!important}#music-lyrics-stage [data-lyric-line]{display:block!important;width:100%;text-align:left!important;cursor:pointer;padding:3px 2px}#music-lyrics-stage .lyric-text{display:block;text-align:left!important}#music-lyrics-stage [data-lyric-line]{display:grid!important;grid-template-columns:minmax(0,1fr) 42px!important;align-items:center;gap:8px}#music-lyrics-stage .lyric-text{display:block;text-align:left!important;min-width:0}#music-lyrics-stage .lyric-time{display:block!important;text-align:right!important;font-size:10px;color:var(--dim);opacity:.78;font-variant-numeric:tabular-nums}#music-lyrics-stage [data-lyric-line].active .lyric-time{color:var(--fg);opacity:1}#music-lyrics-stage [data-lyric-line].active{color:var(--fg)!important;opacity:1!important}#music-list button[data-edit-track],#music-category-manage,#music-add-category,#music-url-import,.wardrobe-detail-backdrop .wardrobe-detail button{background:#302a48!important;color:#f2efff!important;border:1px solid #665a91!important;box-shadow:none!important;border-radius:7px!important}#music-category-filter button{background:#252331!important;color:#eee!important;border:1px solid #514965!important}#music-category-filter button[style*="554574"]{background:#554574!important}#music-list button[data-play-track]{background:transparent!important;color:#eee!important}#music-list .music-track-row{transition:background .15s,border-color .15s,opacity .15s}#music-list .music-track-row:has([data-play-track]){cursor:pointer}#music-multi-toggle{background:#554574!important;color:#fff!important;border:1px solid #79669d!important;border-radius:7px!important}#music-add-category:disabled{opacity:.42!important}#music-list button[data-favorite-track]{background:transparent!important;color:var(--dim)!important}#music-list button[data-edit-track]{padding:5px 9px!important;font-size:11px!important}#music-list .music-track-row,#music-list .music-track-main{background:transparent!important}#music-list .music-track-main{padding:6px 7px!important}#music-list button[data-delete-track],#music-list button[data-edit-track]{background:#302a48!important;color:#f2efff!important;border:1px solid #665a91!important}#music-list button{color:#eee!important}#music-list button[data-favorite-track]{color:var(--accent,#b86670)!important}#music-url-import{white-space:nowrap}
#music-multi-toggle,#music-select-all,#music-bulk-delete,#music-category-manage,#music-add-category{background:#302a48!important;color:#f2efff!important;border:1px solid #665a91!important;border-radius:7px!important;box-shadow:none!important;}
#music-multi-toggle:disabled,#music-select-all:disabled,#music-bulk-delete:disabled,#music-add-category:disabled{background:#252331!important;color:#8d879b!important;border-color:#514965!important;opacity:.65!important;}
#music-list .music-track-main{display:flex;align-items:center;gap:7px;}
#music-list input[data-music-select]{flex:0 0 16px;width:16px;height:16px;margin:0 3px 0 1px;accent-color:#a894e8;}
#music-list .music-track-row.is-playing{background:#3b3152!important;border-color:#9b86ce!important;box-shadow:inset 3px 0 0 #b9a5f0!important;opacity:1!important;}
#music-list .music-track-row.is-playing [data-play-track]{color:#fff!important;font-weight:700!important;}
#music-list .music-track-row:not(.is-playing){opacity:.78;}
#music-url-import{white-space:nowrap}`;page.appendChild(css);
      }
    } catch(err){console.warn('[MufyCard] 整页左右翻页布局初始化失败',err);}
    page.querySelector('#music-back').onclick=showMorePage;
    const coverArt=page.querySelector('#music-cover-art');
    const coverImage=page.querySelector('#music-cover-image');if(coverImage)coverImage.onerror=()=>{coverImage.remove();if(coverArt)coverArt.textContent='图片加载失败';showToast('图片已保存，但当前浏览器无法读取该图片数据。','err');};
    const openCoverMenu=()=>{
      const menu=document.createElement('div');menu.className='wardrobe-detail-backdrop';
      menu.innerHTML=`<section class="wardrobe-detail" style="max-width:330px"><div class="mc-dhead"><span></span><b class="mc-dt">全局默认唱片中心图片</b><button type="button" data-close>×</button></div><div style="display:grid;gap:10px;margin-top:14px"><button type="button" data-import-cover>导入图片</button><label style="font-size:12px;color:#d7d3e2">图片覆盖唱片比例：<span id="cover-size-label">${musicCoverSize}%</span><input id="cover-size-range" type="range" min="25" max="100" step="1" value="${musicCoverSize}" style="width:100%"></label><button type="button" data-reset-cover>恢复默认</button></div></section>`;
      page.appendChild(menu);menu.querySelector('[data-close]').onclick=()=>menu.remove();menu.addEventListener('click',e=>{if(e.target===menu)menu.remove();});
      const range=menu.querySelector('#cover-size-range');range.oninput=()=>{musicCoverSize=Number(range.value);menu.querySelector('#cover-size-label').textContent=musicCoverSize+'%';const img=coverArt?.querySelector('#music-cover-image');if(img){img.style.width=musicCoverSize+'%';img.style.height=musicCoverSize+'%';}saveMusicState();};
      menu.querySelector('[data-import-cover]').onclick=()=>{const input=document.createElement('input');input.type='file';input.accept='image/*';input.onchange=async()=>{const file=input.files&&input.files[0];if(!file)return;if(!String(file.type||'').toLowerCase().startsWith('image/')){showToast('请选择图片文件。','err');return;}if(file.size>25*1024*1024){showToast('原始图片超过 25MB，请选择较小文件。','err');return;}try{const dataUrl=await compressMusicCoverFile(file);await saveMusicCoverToDB(dataUrl);musicCover=dataUrl;musicCoverSize=Math.max(25,Math.min(100,musicCoverSize||35));menu.remove();renderMusicPage();showToast('全局默认唱片中心图片已保存。','ok');}catch(err){console.error('[MufyCard] 唱片图片保存失败',err);showToast('图片导入失败：'+(err&&err.message?err.message:'本地存储不可用'), 'err');}};input.click();};
      menu.querySelector('[data-reset-cover]').onclick=async()=>{musicCover='';musicCoverSize=35;try{await saveMusicCoverToDB('');}catch(_){}try{W.localStorage.removeItem(MUSIC_COVER_KEY);}catch(_){}saveMusicState();menu.remove();renderMusicPage();showToast('已清除全局默认图片；未设置专属封面的歌曲恢复紫色默认唱片。','ok');};
    };
    if(coverArt){coverArt.onclick=openCoverMenu;coverArt.onkeydown=e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();openCoverMenu();}};}
    // 播放按钮采用4.1.1正式版的逐元素绑定方式，点击列表歌曲立即切歌并播放。
    page.querySelectorAll('[data-play-track]').forEach(b=>b.onclick=e=>{e.preventDefault();e.stopPropagation();if(!musicMultiSelect)void playMusicAt(Number(b.dataset.playTrack),true);});
    page.querySelector('#music-prev').onclick=()=>void playMusicAt(musicMode==='shuffle'?randomMusicIndex():stepMusicIndex(-1),true);
    page.querySelector('#music-next').onclick=()=>void playMusicAt(musicMode==='shuffle'?randomMusicIndex():stepMusicIndex(1),true);
    { const sc=page.querySelector('#music-scope'); if(sc) sc.onchange=()=>{musicPlayScope=sc.value;resetMusicShuffleBag();saveMusicState();const n=musicTracks.filter(t=>trackInMusicScope(t)).length;showToast(sc.value==='全部'?'播放范围：全部歌曲':n?`播放范围：${sc.value==='♥'?'♥ 喜欢':sc.value}（${n} 首）`:'这个范围里还没有歌，暂时按全部播放',n||sc.value==='全部'?'ok':'err');if(n&&!trackInMusicScope(musicTracks[musicIndex])&&!wardrobeAudio?.paused)void playMusicAt(stepMusicIndex(1),true);}; }
    page.querySelector('#music-play').onclick=async()=>{if(!wardrobeAudio.src&&musicTracks[musicIndex])wardrobeAudio.src=getPlayableMusicUrl(musicTracks[musicIndex].url);if(!wardrobeAudio.src){showToast('请先添加或选择一首歌曲。','err');return;}if(wardrobeAudio.paused){try{await wardrobeAudio.play();}catch(err){showMusicPlaybackError(err,wardrobeAudio.currentSrc||wardrobeAudio.src);}}else wardrobeAudio.pause();updateMusicProgress();};
    page.querySelector('#music-mode').onclick=(e)=>{e.preventDefault();e.stopPropagation();musicMode=musicMode==='sequence'?'shuffle':musicMode==='shuffle'?'single':'sequence';if(musicMode==='shuffle')resetMusicShuffleBag();else musicShuffleBag=[];syncMusicNativeLoop();saveMusicState();const labels={sequence:'⇢ 顺序播放',single:'① 单曲循环',shuffle:'🔀 随机播放'};const btn=page.querySelector('#music-mode');if(btn)btn.textContent=labels[musicMode];};
    { const fi=page.querySelector('#music-file-input'); page.querySelector('#music-file-import').onclick=()=>fi.click(); fi.onchange=async()=>{const files=[...(fi.files||[])];fi.value='';if(files&&files.length){showToast('正在导入…','ok');await importLocalMusicFiles(files);}}; }
    page.querySelector('#music-url-import').onclick=()=>{
      const input=page.querySelector('#music-url-input');
      const raw=(input?.value||'').trim();
      if(!raw){showToast('请先粘贴音乐 URL。','err');input?.focus();return;}
      let u;try{u=new URL(raw,location.href);}catch(_){showToast('链接格式不正确，请检查 URL。','err');return;}
      if(!/^https?:$/.test(u.protocol)){showToast('仅支持 http/https 链接。','err');return;}
      let suggested='';try{suggested=decodeURIComponent(u.pathname.split('/').pop()||'').replace(/\.(mp3|m4a|aac|ogg|wav|flac)$/i,'').replace(/[+_]/g,' ').trim();}catch(_){suggested='';}
      const entered=prompt('请输入歌曲名称（留空则自动命名）',suggested);
      if(entered===null)return;
      const track={id:'custom-'+Date.now()+'-'+Math.random().toString(36).slice(2,7),title:entered.trim()||suggested||'未命名歌曲',url:u.href,cover:'',lyrics:'',categories:[],favorite:false,preset:false};
      try{musicTracks.push(track);saveCustomTracks();if(input)input.value='';renderMusicPage();showToast('歌曲已加入播放列表。','ok');}
      catch(err){musicTracks=musicTracks.filter(t=>t.id!==track.id);console.error('[MufyCard] 音乐导入失败',err);showToast('歌曲保存失败，请重试。','err');}
    };
    // 歌曲点击由上方委托事件统一处理。
    page.querySelectorAll('[data-music-select]').forEach(b=>b.onchange=()=>{const t=musicTracks[Number(b.dataset.musicSelect)];if(!t)return;b.checked?musicSelectedIds.add(String(t.id)):musicSelectedIds.delete(String(t.id));});
    page.querySelector('#music-multi-toggle')?.addEventListener('click',()=>{
      musicMultiSelect=!musicMultiSelect;
      if(!musicMultiSelect)musicSelectedIds.clear();
      const toggle=page.querySelector('#music-multi-toggle');if(toggle)toggle.textContent=musicMultiSelect?'退出多选':'多选';
      const bulk=page.querySelector('#music-add-category');if(bulk){bulk.disabled=!musicMultiSelect;bulk.title=musicMultiSelect?'':'请先开启多选';}
      let selectAll=page.querySelector('#music-select-all'),bulkDelete=page.querySelector('#music-bulk-delete');
      const bar=toggle?.parentElement;
      if(musicMultiSelect&&bar){if(!selectAll){selectAll=document.createElement('button');selectAll.id='music-select-all';selectAll.type='button';selectAll.textContent='全选';selectAll.style.cssText='font-size:11px;padding:5px 7px';bar.appendChild(selectAll);}if(!bulkDelete){bulkDelete=document.createElement('button');bulkDelete.id='music-bulk-delete';bulkDelete.type='button';bulkDelete.textContent='批量删除';bulkDelete.style.cssText='font-size:11px;padding:5px 7px';bar.appendChild(bulkDelete);}}
      else{selectAll?.remove();bulkDelete?.remove();}
      page.querySelectorAll('[data-track-row]').forEach(row=>{const idx=Number(row.dataset.trackRow),track=musicTracks[idx];let cb=row.querySelector('[data-music-select]');if(musicMultiSelect&&!cb&&track){cb=document.createElement('input');cb.type='checkbox';cb.dataset.musicSelect=String(idx);cb.setAttribute('aria-label','选择歌曲');cb.checked=musicSelectedIds.has(String(track.id));row.querySelector('.music-track-main')?.prepend(cb);cb.onchange=()=>{cb.checked?musicSelectedIds.add(String(track.id)):musicSelectedIds.delete(String(track.id));};}else if(!musicMultiSelect&&cb)cb.remove();});
      const bindSelectAll=()=>{const visible=[...page.querySelectorAll('[data-track-row]')].map(row=>musicTracks[Number(row.dataset.trackRow)]).filter(Boolean);const all=visible.length&&visible.every(t=>musicSelectedIds.has(String(t.id)));visible.forEach(t=>all?musicSelectedIds.delete(String(t.id)):musicSelectedIds.add(String(t.id)));page.querySelectorAll('[data-music-select]').forEach(cb=>{const t=musicTracks[Number(cb.dataset.musicSelect)];cb.checked=!!t&&musicSelectedIds.has(String(t.id));});};
      if(selectAll)selectAll.onclick=bindSelectAll;
      if(bulkDelete)bulkDelete.onclick=()=>{const chosen=musicTracks.filter(t=>musicSelectedIds.has(String(t.id))&&!t.preset);if(!chosen.length){showToast('请先选择自定义歌曲。','err');return;}if(!confirm(`确定删除选中的 ${chosen.length} 首歌曲吗？`))return;const activeId=musicTracks[musicIndex]?.id,ids=new Set(chosen.map(t=>String(t.id)));musicTracks=musicTracks.filter(t=>!ids.has(String(t.id)));musicSelectedIds.clear();const idx=musicTracks.findIndex(t=>String(t.id)===String(activeId));musicIndex=idx>=0?idx:Math.min(musicIndex,Math.max(0,musicTracks.length-1));saveCustomTracks();saveMusicState();renderMusicPage();};
    });
    page.querySelector('#music-select-all')?.addEventListener('click',()=>{const visible=[...page.querySelectorAll('[data-track-row]')].map(row=>musicTracks[Number(row.dataset.trackRow)]).filter(Boolean);const all=visible.length&&visible.every(t=>musicSelectedIds.has(String(t.id)));visible.forEach(t=>all?musicSelectedIds.delete(String(t.id)):musicSelectedIds.add(String(t.id)));page.querySelectorAll('[data-music-select]').forEach(cb=>{const t=musicTracks[Number(cb.dataset.musicSelect)];cb.checked=!!t&&musicSelectedIds.has(String(t.id));});});
    page.querySelectorAll('[data-music-cat]').forEach(b=>b.onclick=()=>{musicActiveCategory=b.dataset.musicCat||'全部';renderMusicPage();});
    page.querySelector('#music-category-manage')?.addEventListener('click',openMusicCategoryManager);
    page.querySelector('#music-add-category')?.addEventListener('click',assignSelectedMusicCategory);
    page.querySelectorAll('[data-favorite-track]').forEach(b=>b.onclick=e=>{e.preventDefault();e.stopPropagation();const t=musicTracks[Number(b.dataset.favoriteTrack)];if(!t)return;t.favorite=!t.favorite;saveCustomTracks();b.textContent=t.favorite?'♥':'♡';b.style.color=t.favorite?'var(--accent,#b86670)':'var(--dim)';b.setAttribute('aria-label',t.favorite?'取消收藏':'收藏歌曲');b.title=t.favorite?'取消收藏':'收藏歌曲';const lyricFav=page.querySelector('#music-lyrics-favorite');if(String(t.id)===String(musicTracks[musicIndex]?.id)&&lyricFav){lyricFav.textContent=t.favorite?'♥':'♡';lyricFav.style.color=t.favorite?'var(--accent,#b86670)':'var(--dim)';}showToast(t.favorite?'已加入收藏夹。':'已从收藏夹移除。','ok');});
    page.querySelectorAll('[data-edit-track]').forEach(b=>b.onclick=()=>openMusicTrackEditor(Number(b.dataset.editTrack)));
    const musicPageGesture=page.querySelector('#music-visual-pages');
    if(musicPageGesture){
      let sx=0,sy=0,dx=0,started=false,dragging=false,base=musicLyricsTrackId?1:0,pointerId=null;
      const hasLyrics=()=>!!musicTracks[musicIndex]?.lyrics;
      const flipper=()=>page.querySelector('#music-page-flipper');
      const setOffset=(progress)=>{const f=flipper();if(f){f.style.transition='none';f.style.transform=`translate3d(${-Math.max(0,Math.min(1,progress))*50}%,0,0)`;}};
      musicPageGesture.addEventListener('pointerdown',e=>{if(e.target?.closest?.('#music-progress,button,input,textarea,select,[data-lyric-line]'))return;if(e.pointerType==='mouse'&&e.button!==0)return;if(!hasLyrics()&&!musicLyricsTrackId)return;sx=e.clientX;sy=e.clientY;dx=0;started=true;dragging=false;base=musicLyricsTrackId?1:0;pointerId=e.pointerId;const f=flipper();if(f)f.style.transition='none';},{passive:true});
      musicPageGesture.addEventListener('pointermove',e=>{if(!started||e.pointerId!==pointerId)return;dx=e.clientX-sx;const dy=e.clientY-sy;if(!dragging&&Math.abs(dy)>Math.abs(dx)*1.15){started=false;return;}if(Math.abs(dx)>3)dragging=true;if(dragging){const w=Math.max(1,musicPageGesture.clientWidth);const progress=Math.max(0,Math.min(1,base-dx/w));setOffset(progress);if(e.cancelable)e.preventDefault();}},{passive:false});
      const finish=e=>{if(!started||e.pointerId!==pointerId)return;started=false;const w=Math.max(1,musicPageGesture.clientWidth),progress=Math.max(0,Math.min(1,base-dx/w));const toLyrics=dragging?(Math.abs(dx)>Math.max(34,w*0.20)?(dx<0):(base===1)):(base===1);const final=toLyrics&&hasLyrics()?1:0;const f=flipper();if(f){f.style.transition='transform .38s cubic-bezier(.2,.7,.2,1)';f.style.transform=`translate3d(${-final*50}%,0,0)`;}if(final){showMusicLyrics(musicTracks[musicIndex],true);}else hideMusicLyrics(true);};
      musicPageGesture.addEventListener('pointerup',finish);musicPageGesture.addEventListener('pointercancel',e=>{if(!started||e.pointerId!==pointerId)return;started=false;const f=flipper();if(f){f.style.transition='transform .24s ease-out';f.style.transform=`translate3d(${-base*50}%,0,0)`;}});
    }
    if(musicLyricsTrackId){const t=musicTracks.find(x=>String(x.id)===musicLyricsTrackId);if(t?.lyrics)showMusicLyrics(t,false);}
    const seek=page.querySelector('#music-progress');
    seek.style.touchAction='none';
    ['pointerdown','pointermove','pointerup','touchstart','touchmove','touchend','click'].forEach(type=>seek.addEventListener(type,e=>e.stopPropagation(),{passive:type!=='touchmove'}));
    seek.addEventListener('pointerdown',()=>{musicSeeking=true;});
    seek.addEventListener('touchstart',()=>{musicSeeking=true;},{passive:true});
    seek.addEventListener('input',e=>{
      const duration=wardrobeAudio?.duration;
      if(Number.isFinite(duration)&&duration>0){
        const ratio=Math.max(0,Math.min(1,Number(e.target.value)/1000));
        wardrobeAudio.currentTime=ratio*duration;
        e.target.style.setProperty('--music-pct',`${ratio*100}%`);
        const fmt=n=>`${Math.floor(n/60).toString().padStart(2,'0')}:${Math.floor(n%60).toString().padStart(2,'0')}`;
        const time=page.querySelector('#music-time');if(time)time.textContent=`${fmt(ratio*duration)} / ${fmt(duration)}`;
      }
    });
    const endSeek=()=>{musicSeeking=false;updateMusicProgress();};
    seek.addEventListener('change',endSeek);seek.addEventListener('pointerup',endSeek);seek.addEventListener('touchend',endSeek,{passive:true});
    updateMusicProgress();if(!musicSeekTimer)musicSeekTimer=W.setInterval(updateMusicProgress,500);
    const restoreMusicScroll=()=>{
      if(!page?.isConnected)return;
      for(const item of scrollSnapshot){let target=item.el?.isConnected?item.el:null;if(!target&&item.id)target=page.querySelector('#'+W.CSS.escape(item.id));if(!target&&item.cls&&item.tag)target=page.querySelector(item.tag.toLowerCase()+'.'+W.CSS.escape(item.cls));if(target){target.scrollTop=item.st;target.scrollLeft=item.sl;}}
      if(W.scrollX!==savedWindowScrollX||W.scrollY!==savedWindowScrollY)W.scrollTo(savedWindowScrollX,savedWindowScrollY);
    };
    // DOM 替换、移动端焦点滚动和布局回流可能分不同帧发生；连续恢复，确保不被后续回流覆盖。
    W.requestAnimationFrame(()=>{restoreMusicScroll();W.requestAnimationFrame(restoreMusicScroll);});
    W.setTimeout(restoreMusicScroll,80);
  }
  function persistMusicCategories(){const raw=JSON.stringify(musicCategories);try{W.localStorage.setItem(MUSIC_CATEGORIES_KEY,raw);}catch(_){}void mirrorToScriptStorage(MUSIC_CATEGORIES_KEY,raw);}
  function openMusicCategoryManager(){
    const overlay=document.createElement('div');overlay.className='wardrobe-detail-backdrop';
    overlay.innerHTML=`<section class="wardrobe-detail"><div class="mc-dhead"><span></span><b class="mc-dt">音乐分类管理</b><button data-close type="button">×</button></div><div style="display:flex;gap:6px;margin:12px 0"><input id="music-cat-name" placeholder="新建分类名称" maxlength="30" style="flex:1"><button data-create type="button">新建</button></div><div id="music-cat-list" style="display:grid;gap:6px">${musicCategories.map((c,i)=>`<div style="display:flex;justify-content:space-between;align-items:center;padding:7px;border:1px solid var(--border);border-radius:8px"><span>${escapeHtml(c)}</span><button type="button" data-del-cat="${i}">删除</button></div>`).join('')||'<small>还没有自定义分类</small>'}</div></section>`;
    panel.appendChild(overlay);const close=()=>overlay.remove();overlay.querySelector('[data-close]').onclick=close;overlay.addEventListener('click',e=>{if(e.target===overlay)close();});
    overlay.querySelector('[data-create]').onclick=()=>{const v=overlay.querySelector('#music-cat-name').value.trim();if(!v)return;if(musicCategories.includes(v)){showToast('分类已存在。','err');return;}musicCategories.push(v);persistMusicCategories();close();renderMusicPage();};
    overlay.querySelectorAll('[data-del-cat]').forEach(b=>b.onclick=()=>{const c=musicCategories[Number(b.dataset.delCat)];if(!confirm(`删除分类「${c}」？歌曲不会被删除，只会解除该分类。`))return;musicCategories.splice(Number(b.dataset.delCat),1);musicTracks.forEach(t=>t.categories=(t.categories||[]).filter(x=>x!==c));persistMusicCategories();saveCustomTracks();close();renderMusicPage();});
  }
  function assignSelectedMusicCategory(){
    if(!musicMultiSelect){showToast('请先开启多选。','err');return;}
    const tracks=musicTracks.filter(t=>musicSelectedIds.has(String(t.id)));if(!tracks.length){showToast('请先勾选要分类的歌曲。','err');return;}
    const overlay=document.createElement('div');overlay.className='wardrobe-detail-backdrop';overlay.innerHTML=`<section class="wardrobe-detail"><div class="mc-dhead"><span></span><b class="mc-dt">加入音乐分类（${tracks.length} 首）</b><button data-close type="button">×</button></div><div style="display:grid;gap:7px;margin:12px 0">${musicCategories.map((c,i)=>`<label><input type="checkbox" value="${escapeHtml(c)}" checked> ${escapeHtml(c)}</label>`).join('')||'<small>请先创建分类。</small>'}</div><div style="display:flex;gap:6px"><input id="music-new-cat" placeholder="也可新建分类" maxlength="30" style="flex:1"><button data-save type="button">确认</button></div></section>`;
    panel.appendChild(overlay);const close=()=>overlay.remove();overlay.querySelector('[data-close]').onclick=close;overlay.addEventListener('click',e=>{if(e.target===overlay)close();});overlay.querySelector('[data-save]').onclick=()=>{const chosen=[...overlay.querySelectorAll('input[type=checkbox]:checked')].map(x=>x.value);const fresh=overlay.querySelector('#music-new-cat').value.trim();if(fresh&&!musicCategories.includes(fresh))musicCategories.push(fresh);if(fresh)chosen.push(fresh);if(!chosen.length){showToast('请选择或新建至少一个分类。','err');return;}tracks.forEach(t=>t.categories=[...new Set([...(t.categories||[]),...chosen])]);persistMusicCategories();saveCustomTracks();musicSelectedIds.clear();close();renderMusicPage();showToast(`已将 ${tracks.length} 首歌曲加入分类。`,'ok');};
  }
  function openMusicTrackEditor(index){const t=musicTracks[index];if(!t||t.preset)return;const overlay=document.createElement('div');overlay.className='wardrobe-detail-backdrop';overlay.innerHTML=`<section class="wardrobe-detail"><div class="mc-dhead"><span></span><b class="mc-dt">编辑歌曲</b><button data-close type="button">×</button></div><label>歌曲名称<input id="edit-music-title" value="${escapeHtml(t.title||'')}" maxlength="100"></label><label>音乐 URL<input id="edit-music-url" value="${escapeHtml(t.url||'')}" type="url"></label><label>封面 URL（可选）<input id="edit-music-cover" value="${escapeHtml(String(t.cover||'').startsWith('data:image/')?'':(t.cover||''))}" type="url" placeholder="图片链接"></label><label>或导入本地封面图片<input id="edit-music-cover-file" type="file" accept="image/*"></label><button type="button" data-clear-cover style="display:block;width:100%;box-sizing:border-box;margin:2px 0 10px">清除这首歌的专属封面</button><label style="display:block;width:100%">歌词（支持普通文本或 LRC 时间轴）<textarea id="edit-music-lyrics" rows="9" placeholder="粘贴歌词；LRC 格式可按时间同步滚动">${escapeHtml(t.lyrics||'')}</textarea></label><div class="detail-actions"><button data-save type="button">保存</button><button data-cancel type="button">取消</button></div></section>`;panel.appendChild(overlay);const close=()=>overlay.remove();overlay.querySelector('[data-close]').onclick=close;overlay.querySelector('[data-cancel]').onclick=close;overlay.addEventListener('click',e=>{if(e.target===overlay)close();});overlay.querySelector('[data-clear-cover]').onclick=()=>{t.cover='';overlay.querySelector('#edit-music-cover').value='';const f=overlay.querySelector('#edit-music-cover-file');if(f)f.value='';};overlay.querySelector('[data-save]').onclick=async()=>{const url=overlay.querySelector('#edit-music-url').value.trim();try{const u=new URL(url,location.href);if(!/^https?:$/.test(u.protocol))throw 0;t.title=overlay.querySelector('#edit-music-title').value.trim()||'未命名歌曲';t.url=u.href;let coverUrl=overlay.querySelector('#edit-music-cover').value.trim();const file=overlay.querySelector('#edit-music-cover-file')?.files?.[0];if(file){if(!String(file.type||'').startsWith('image/'))throw new Error('请选择图片文件');if(file.size>25*1024*1024)throw new Error('图片超过25MB');coverUrl=await compressMusicCoverFile(file);}t.cover=coverUrl;t.lyrics=overlay.querySelector('#edit-music-lyrics').value.trim();saveCustomTracks();if(musicIndex===index&&wardrobeAudio.src!==t.url){wardrobeAudio.src=t.url;wardrobeAudio.load();}close();renderMusicPage();showToast('歌曲信息、歌词与专属封面已保存。','ok');}catch(err){showToast(err?.message==='音乐 URL 格式不正确。'?err.message:(err?.message||'音乐 URL 格式不正确。'),'err');}};}
  function parseMusicLyrics(text){
    const raw=String(text||'').replace(/\r/g,'');
    const out=[];
    // LRC 经常从网页/手机剪贴板粘贴成单行；不能只按换行拆分。
    const timeTag=/\[(\d{1,3}):(\d{2})(?:[.:](\d{1,3}))?\]/g;
    let match;
    while((match=timeTag.exec(raw))!==null){
      const start=timeTag.lastIndex;
      const next=raw.indexOf('[',start);
      const lyric=raw.slice(start,next<0?raw.length:next).trim();
      const fraction=match[3]?Number('0.'+match[3]):0;
      out.push({time:Number(match[1])*60+Number(match[2])+fraction,text:lyric});
    }
    if(out.length){return out.filter(x=>x.text||x.time===0);}
    // 普通文本歌词保持原样逐行滚动。
    return raw.split(/\n+/).map(line=>line.trim()).filter(Boolean).map(text=>({time:null,text}));
  }
  function showMusicLyrics(track,animate=true){
    const stage=panel.querySelector('#music-lyrics-stage'),vinyl=panel.querySelector('#music-vinyl'),pages=panel.querySelector('#music-visual-pages');if(!stage||!vinyl||!pages||!track?.lyrics)return;
    musicLyricsTrackId=String(track.id);const lines=parseMusicLyrics(track.lyrics);const timed=lines.some(x=>x.time!==null)&&String(track.id)===String(musicTracks[musicIndex]?.id);
    const title=stage.querySelector('#music-lyrics-song-name');if(title)title.textContent=track.title||'未命名歌曲';const fav=stage.querySelector('#music-lyrics-favorite');if(fav){fav.textContent=track.favorite?'♥':'♡';fav.style.color=track.favorite?'var(--accent,#b86670)':'var(--dim)';fav.onclick=e=>{e.preventDefault();e.stopPropagation();track.favorite=!track.favorite;saveCustomTracks();fav.textContent=track.favorite?'♥':'♡';fav.style.color=track.favorite?'var(--accent,#b86670)':'var(--dim)';fav.setAttribute('aria-label',track.favorite?'取消收藏':'收藏歌曲');const listFav=panel.querySelector('#music-list [data-favorite-track="'+musicIndex+'"]');if(listFav){listFav.textContent=track.favorite?'♥':'♡';listFav.style.color=track.favorite?'var(--accent,#b86670)':'var(--dim)';listFav.setAttribute('aria-label',track.favorite?'取消收藏':'收藏歌曲');}};}
    const area=stage.querySelector('#music-lyrics-lines');area.innerHTML=lines.map((x,i)=>`<div data-lyric-line="${i}" data-lyric-time="${x.time===null?'':x.time}" role="button" tabindex="0" aria-label="跳转到 ${x.time===null?'':formatMusicClock(x.time)}"><span class="lyric-text">${escapeHtml(x.text)}</span><span class="lyric-time">${x.time===null?'':formatMusicClock(x.time)}</span></div>`).join('');
    stage.setAttribute('aria-hidden','false');vinyl.setAttribute('aria-hidden','true');pages.classList.add('is-lyrics');const flipper=panel.querySelector('#music-page-flipper');if(flipper){flipper.style.transition=animate?'transform .38s cubic-bezier(.2,.7,.2,1)':'none';flipper.style.transform='translate3d(-50%,0,0)';}
    if(musicLyricsTimer)clearInterval(musicLyricsTimer);let lastActive=-1;
    const setActive=(active)=>{const clock=stage.querySelector('#music-lyrics-clock');if(clock)clock.textContent=formatMusicClock(wardrobeAudio?.currentTime||0);if(active<0||active>=lines.length)return;if(active!==lastActive){lastActive=active;area.querySelectorAll('[data-lyric-line]').forEach((n,i)=>n.classList.toggle('active',i===active));const el=area.querySelector(`[data-lyric-line="${active}"]`);if(el){const a=area.getBoundingClientRect(),r=el.getBoundingClientRect();const target=area.scrollTop+(r.top-a.top)-(area.clientHeight-r.height)/2;area.scrollTo({top:Math.max(0,target),behavior:'smooth'});}}};
    // 使用歌词容器捕获事件委托，避免页面重排/触摸翻页监听导致单行 click 丢失。
    // 只响应浏览器确认的 click；滑动经过歌词行不会触发定位。
    let lastLyricSeekAt=0;
    const seekLyricTarget=(e)=>{
      const row=e.target?.closest?.('[data-lyric-line]');
      if(!row||!area.contains(row))return false;
      const rawTime=row.getAttribute('data-lyric-time');
      if(rawTime===null||rawTime.trim()==='')return false;
      const seconds=Number(rawTime);
      if(!Number.isFinite(seconds)||seconds<0||!wardrobeAudio)return false;
      e.preventDefault?.();e.stopPropagation?.();
      const now=Date.now();
      if(now-lastLyricSeekAt<280)return true;
      lastLyricSeekAt=now;
      try{
        // 先更新播放位置，再尝试播放；即使浏览器阻止自动播放，定位本身仍然生效。
        wardrobeAudio.currentTime=seconds;
        setActive(Number(row.dataset.lyricLine));
        const playResult=wardrobeAudio.play();
        if(playResult&&typeof playResult.catch==='function')playResult.catch(()=>{});
      }catch(err){console.warn('[MufyCard] 歌词定位失败',err);showToast('这句歌词暂时无法定位，请检查歌曲音频是否可拖动。','err');}
      return true;
    };
    area.addEventListener('click',e=>{seekLyricTarget(e);},true);
    area.addEventListener('keydown',e=>{if(e.key==='Enter'||e.key===' '){seekLyricTarget(e);}},true);
    if(timed){const sync=()=>{if(String(musicTracks[musicIndex]?.id)!==musicLyricsTrackId)return;const now=(Number(wardrobeAudio?.currentTime)||0)+0.7;let active=-1;lines.forEach((x,i)=>{if(x.time!==null&&x.time<=now)active=i;});setActive(active);};sync();musicLyricsTimer=W.setInterval(sync,100);
    }else{const sync=()=>{if(!area||wardrobeAudio?.paused)return;const duration=Number(wardrobeAudio?.duration)||0,now=Number(wardrobeAudio?.currentTime)||0;if(duration>0){const active=Math.min(lines.length-1,Math.floor(now/duration*lines.length));setActive(active);}};sync();musicLyricsTimer=W.setInterval(sync,150);}
  }
  function formatMusicClock(seconds){const n=Math.max(0,Number(seconds)||0);return `${Math.floor(n/60).toString().padStart(2,'0')}:${Math.floor(n%60).toString().padStart(2,'0')}`;}
  function hideMusicLyrics(animate=true){if(musicLyricsTimer)clearInterval(musicLyricsTimer);musicLyricsTimer=0;const pages=panel.querySelector('#music-visual-pages'),vinyl=panel.querySelector('#music-vinyl'),stage=panel.querySelector('#music-lyrics-stage');if(pages){pages.classList.remove('is-lyrics');const flipper=panel.querySelector('#music-page-flipper');if(flipper){flipper.style.transition=animate?'transform .38s cubic-bezier(.2,.7,.2,1)':'none';flipper.style.transform='translate3d(0,0,0)';}}if(stage)stage.setAttribute('aria-hidden','true');if(vinyl)vinyl.setAttribute('aria-hidden','false');musicLyricsTrackId='';}

  function getPlayableMusicUrl(rawUrl){/* 保留用户提供的原始音频直链及签名参数；QQ 音乐 vkey 可能与协议/重定向绑定，禁止擅自把 http 改成 https。 */const u=String(rawUrl||'').trim();if(u.startsWith(LOCAL_MUSIC_PREFIX))return localMusicUrls.get(u.slice(LOCAL_MUSIC_PREFIX.length))||'';return u;}
  // 4.4.0：从手机导入的本地音频文件。文件存在浏览器的本地数据库里，播放时用本地地址；不占网络、不怕链接过期。
  const LOCAL_MUSIC_PREFIX='mufylocal:',LOCAL_MUSIC_KEY='mufycard_music_file_v1';const localMusicUrls=new Map();
  async function preloadLocalMusic(){const ids=musicTracks.filter(t=>String(t.url||'').startsWith(LOCAL_MUSIC_PREFIX)).map(t=>t.url.slice(LOCAL_MUSIC_PREFIX.length)).filter(id=>!localMusicUrls.has(id));for(const id of ids){try{const rec=await readListRecord(`${LOCAL_MUSIC_KEY}:${id}`);const it=rec?.items;if(it?.data){const blob=it.data instanceof Blob?it.data:new Blob([it.data],{type:it.type||'audio/mpeg'});localMusicUrls.set(id,URL.createObjectURL(blob));}}catch(e){console.warn('[MufyCard] 本地音乐读取失败',id,e);}}}
  async function importLocalMusicFiles(files){
    const list=[...(files||[])].filter(f=>/^audio\//i.test(f.type||'')||/\.(mp3|m4a|aac|wav|flac|ogg|opus|amr)$/i.test(f.name||''));
    if(!list.length){showToast('请选择音频文件（mp3/m4a/wav/flac 等）。','err');return 0;}
    let ok=0;
    for(const f of list){
      if(f.size>60*1024*1024){showToast(`「${f.name}」太大（超过 60MB），已跳过。`,'err');continue;}
      try{
        const id='m'+Date.now().toString(36)+Math.random().toString(36).slice(2,6);
        const buf=await f.arrayBuffer();
        await writeBinaryRecord(`${LOCAL_MUSIC_KEY}:${id}`,{name:f.name,type:f.type||'audio/mpeg',size:f.size,data:buf,savedAt:Date.now()});
        localMusicUrls.set(id,URL.createObjectURL(new Blob([buf],{type:f.type||'audio/mpeg'})));
        musicTracks.push({id:'custom-'+id,title:String(f.name||'本地音乐').replace(/\.[^.]+$/,'').trim()||'本地音乐',url:LOCAL_MUSIC_PREFIX+id,cover:'',lyrics:'',categories:[],favorite:false,preset:false,local:true});
        ok++;
      }catch(e){console.warn('[MufyCard] 本地音乐保存失败',e);showToast(`「${f.name}」保存失败：${String(e?.message||e).slice(0,40)}`,'err');}
    }
    if(ok){saveCustomTracks();renderMusicPage();showToast(`已导入 ${ok} 首本地音乐。`,'ok');}
    return ok;
  }
  let lastMusicErrorKey='',lastMusicErrorAt=0;
  let musicGmBusy=false,musicGmBlobUrl='';
  function setMusicStatus(text){const status=panel?.querySelector('#music-status');if(status){status.style.display='block';status.textContent=text;}}
  function tryMusicGmFallback(){
    const request=typeof GM_xmlhttpRequest==='function'?GM_xmlhttpRequest:(typeof GM!=='undefined'&&typeof GM.xmlHttpRequest==='function'?GM.xmlHttpRequest:null);
    const raw=String(musicTracks[musicIndex]?.url||'').trim();
    if(!request||!/^https?:/i.test(raw)||/^blob:/i.test(String(wardrobeAudio?.src||'')))return false;
    musicGmBusy=true;setMusicStatus('浏览器无法直接播放，正在用备用方式加载…');
    const stillCurrent=()=>String(musicTracks[musicIndex]?.url||'').trim()===raw;
    const fail=text=>{musicGmBusy=false;if(!stillCurrent())return;setMusicStatus('歌曲无法播放：'+text+'。');showToast('歌曲播放失败：'+text,'err');};
    try{request({method:'GET',url:raw,responseType:'blob',timeout:120000,
      onload:res=>{
        const code=Number(res.status)||0,body=res.response;
        if(code<200||code>=300||!body||!(body.size>1024)){musicGmBusy=false;if(!stillCurrent())return;return fail(code>=400&&code<500?`链接返回 HTTP ${code}，已过期或被服务器拒绝，需要重新获取这首歌的链接`:`服务器返回 HTTP ${code||'异常'}，没有拿到音频`);}
        musicGmBusy=false;if(!stillCurrent())return;
        const ext=(raw.split('?')[0].split('.').pop()||'').toLowerCase();
        const blob=/^(audio|video)\//i.test(body.type||'')?body:new Blob([body],{type:ext==='mp3'?'audio/mpeg':ext==='flac'?'audio/flac':ext==='ogg'?'audio/ogg':ext==='wav'?'audio/wav':'audio/mp4'});
        if(musicGmBlobUrl){try{URL.revokeObjectURL(musicGmBlobUrl);}catch(_){}}
        musicGmBlobUrl=URL.createObjectURL(blob);wardrobeAudio.src=musicGmBlobUrl;wardrobeAudio.load();
        Promise.resolve(wardrobeAudio.play()).then(()=>{const s=panel?.querySelector('#music-status');if(s)s.style.display='none';}).catch(e=>{if(e&&e.name==='NotAllowedError')setMusicStatus('歌曲已加载好，请再点一次播放。');else if(!(e&&e.name==='AbortError'))showMusicPlaybackError(e,musicGmBlobUrl);});
      },
      onerror:()=>fail('网络请求失败，链接可能已失效，或脚本管理器没有获得访问这个音乐网站的授权'),
      ontimeout:()=>fail('下载音频超时')
    });return true;}catch(e){musicGmBusy=false;console.warn('[MufyCard] 备用音频加载失败',e);return false;}
  }
  function describeMusicFailure(err,url){
    const raw=String(url||wardrobeAudio?.currentSrc||wardrobeAudio?.src||'');
    if(err&&err.name==='NotAllowedError')return '浏览器拦截了这次自动播放，请手动再点一次播放';
    if(/^blob:/i.test(raw))return '备用方式已下载音频，但浏览器或网站仍不允许播放';
    const code=wardrobeAudio?.error?.code;
    if(code===2)return '网络中断，音频没能下载完';
    if(code===3)return '音频文件解码失败，文件可能损坏';
    if(/[?&](?:vkey|sign|token|expires?)=/i.test(raw))return '链接打不开，这种带签名的直链有时效，过期后需要重新获取';
    if(/^http:/i.test(raw)&&location.protocol==='https:')return '这是 http 链接，而网站是 https，手机浏览器通常会拦截，请换 https 直链';
    return '链接打不开：可能已过期、被防盗链拒绝，或不是浏览器支持的音频直链';
  }
  function showMusicPlaybackError(err,url){
    // 切歌时上一次 play() 被打断属于正常现象，不是播放失败。
    if(err&&err.name==='AbortError')return;
    if(musicGmBusy)return;
    // 4.2.5：浏览器直接播放失败时，用脚本管理器下载一次：既能绕过 http/防盗链限制，也能拿到真实的 HTTP 状态码。
    if(!(err&&err.name==='NotAllowedError')&&tryMusicGmFallback())return;
    const message=describeMusicFailure(err,url);
    const key=String(url||wardrobeAudio?.currentSrc||wardrobeAudio?.src||'')+'|'+message;
    const now=Date.now();
    console.warn('[MufyCard] 音乐播放失败：',url||'',err||'');
    const status=panel?.querySelector('#music-status');
    if(status){status.style.display='block';status.textContent='歌曲无法播放：'+message+'。';}
    if(key!==lastMusicErrorKey||now-lastMusicErrorAt>2500){showToast('歌曲播放失败：'+message,'err');lastMusicErrorKey=key;lastMusicErrorAt=now;}
  }
  function refreshMusicTrackUI(){
    if(wardrobeView!=='music')return;
    const page=panel.querySelector('#wardrobe-page');
    const title=page?.querySelector('#music-current-title');
    const track=musicTracks[musicIndex];
    if(title)title.textContent=track?.title||'尚未选择歌曲';
    page?.querySelectorAll('[data-track-row]').forEach(row=>{
      const active=Number(row.dataset.trackRow)===musicIndex;
      row.classList.toggle('is-playing',active);
      row.style.borderColor=active?'var(--accent,#b86670)':'var(--border)';
      row.style.background=active?'rgba(184,102,112,.18)':'transparent';
      row.style.opacity=active?'1':'.78';
      const button=row.querySelector('[data-play-track]');
      if(button){const t=musicTracks[Number(row.dataset.trackRow)];if(t)button.textContent=(active?'♫ ':'')+(t.title||'未命名歌曲')+(t.preset?' · 预设':'');}
    });
    const disc=page?.querySelector('#music-vinyl-disc');if(disc)disc.style.animationPlayState=wardrobeAudio?.paused?'paused':'running';
    // 每次切歌都按当前歌曲重新计算封面，不能沿用上一首歌的 DOM 图片。
    const coverArt=page?.querySelector('#music-cover-art');
    if(coverArt){
      const coverSource=String(track?.cover||musicCover||'').trim();
      let coverImg=coverArt.querySelector('#music-cover-image');
      if(coverSource){
        if(!coverImg){coverImg=document.createElement('img');coverImg.id='music-cover-image';coverImg.alt='唱片图片';coverArt.appendChild(coverImg);}
        coverImg.src=coverSource;
        coverImg.style.cssText=`display:block;width:${musicCoverSize}%;height:${musicCoverSize}%;max-width:none;object-fit:cover;border-radius:50%;position:absolute;left:50%;top:50%;transform:translate(-50%,-50%)`;
      }else if(coverImg){coverImg.remove();}
    }
    updateMusicProgress();
  }
  async function compressMusicCoverFile(file){
    // 将普通手机照片先缩放并压缩，再写入 IndexedDB，避免原始大图的 Base64 超出存储配额。
    const sourceUrl=await new Promise((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(String(reader.result||''));reader.onerror=()=>reject(reader.error||new Error('图片读取失败'));reader.readAsDataURL(file);});
    const image=await new Promise((resolve,reject)=>{const img=new Image();img.onload=()=>resolve(img);img.onerror=()=>reject(new Error('浏览器无法解码这张图片'));img.src=sourceUrl;});
    const width=image.naturalWidth||image.width,height=image.naturalHeight||image.height;
    if(!width||!height)throw new Error('图片尺寸无效');
    const maxSide=1200,scale=Math.min(1,maxSide/Math.max(width,height));
    const canvas=document.createElement('canvas');canvas.width=Math.max(1,Math.round(width*scale));canvas.height=Math.max(1,Math.round(height*scale));
    const ctx=canvas.getContext('2d');if(!ctx)throw new Error('当前浏览器无法处理图片');
    ctx.fillStyle='#ffffff';ctx.fillRect(0,0,canvas.width,canvas.height);ctx.drawImage(image,0,0,canvas.width,canvas.height);
    let compressed=canvas.toDataURL('image/jpeg',0.82);
    // 极端情况下再次降低质量和尺寸，尽量将存储体积控制在约 1MB 内。
    if(compressed.length>1400000){const scale2=0.75;const c2=document.createElement('canvas');c2.width=Math.max(1,Math.round(canvas.width*scale2));c2.height=Math.max(1,Math.round(canvas.height*scale2));const x2=c2.getContext('2d');if(!x2)throw new Error('图片压缩失败');x2.fillStyle='#fff';x2.fillRect(0,0,c2.width,c2.height);x2.drawImage(canvas,0,0,c2.width,c2.height);compressed=c2.toDataURL('image/jpeg',0.72);}
    canvas.width=canvas.height=1;image.src='';
    return compressed;
  }
  async function saveMusicCoverToDB(value){const db=await openWardrobeDB();return new Promise((resolve,reject)=>{const tx=db.transaction('data','readwrite');tx.objectStore('data').put(value,'musicCover');tx.oncomplete=()=>{db.close();resolve(true);};tx.onerror=()=>{const err=tx.error;db.close();reject(err||new Error('本地数据库写入失败'));};tx.onabort=()=>{const err=tx.error;db.close();reject(err||new Error('本地数据库写入中断'));};});}
  async function loadMusicCoverFromDB(){const db=await openWardrobeDB();return new Promise((resolve,reject)=>{const tx=db.transaction('data','readonly');const req=tx.objectStore('data').get('musicCover');req.onsuccess=()=>resolve(req.result||'');req.onerror=()=>reject(req.error||new Error('本地数据库读取失败'));tx.oncomplete=()=>db.close();tx.onerror=()=>{db.close();reject(tx.error||new Error('本地数据库读取失败'));};});}
  function bindMusicAudioEvents(){
    if(!wardrobeAudio || wardrobeAudio.__mufyCardMusicBound) return;
    wardrobeAudio.__mufyCardMusicBound = true;
    wardrobeAudio.addEventListener('loadedmetadata',()=>{
      if(musicRestorePending && musicRestoreTime>0 && Number.isFinite(wardrobeAudio.duration)){
        try{wardrobeAudio.currentTime=Math.min(musicRestoreTime,Math.max(0,wardrobeAudio.duration-1));}catch(_){}
      }
      musicRestorePending=false;
    });
    wardrobeAudio.addEventListener('ended',()=>{
      if(musicMode==='single') return;
      if(musicTracks.length>1){ void advanceMusicAfterEnded(); }
      else if(musicTracks.length===1){
        try{
          wardrobeAudio.currentTime=0;
          const p=wardrobeAudio.play();
          if(p&&p.catch)p.catch(err=>showMusicPlaybackError(err,wardrobeAudio.currentSrc||wardrobeAudio.src));
        }catch(err){showMusicPlaybackError(err,wardrobeAudio.currentSrc||wardrobeAudio.src);}
      }else saveMusicState();
    });
    wardrobeAudio.addEventListener('error',()=>{
      // 页面打开时预加载上次的歌失败，用户并没有点播放，不弹错误；点播放时会正常提示。
      if(musicRestorePending){musicRestorePending=false;return;}
      if(wardrobeAudio.error) showMusicPlaybackError(null,wardrobeAudio.currentSrc||wardrobeAudio.src);
    });
    wardrobeAudio.addEventListener('play',()=>{
      const v=panel.querySelector('#music-vinyl-disc');
      if(v)v.style.animationPlayState='running';
    });
    wardrobeAudio.addEventListener('pause',()=>{
      const v=panel.querySelector('#music-vinyl-disc');
      if(v)v.style.animationPlayState='paused';
    });
  }
  function syncMusicNativeLoop(){if(wardrobeAudio)wardrobeAudio.loop=(musicMode==='single'||musicTracks.length===1);}
  // 等待新音源真正进入可播放状态，再调用 play()；不能只换 src 后立刻假定下一首已准备好。
  function waitForMusicCanPlay(audio,timeoutMs=15000){
    return new Promise((resolve,reject)=>{
      if(!audio)return reject(new Error('音频播放器不存在'));
      if(audio.readyState>=HTMLMediaElement.HAVE_FUTURE_DATA)return resolve();
      let settled=false;
      const cleanup=()=>{audio.removeEventListener('canplay',onReady);audio.removeEventListener('error',onError);clearTimeout(timer);};
      const finish=(fn,value)=>{if(settled)return;settled=true;cleanup();fn(value);};
      const onReady=()=>finish(resolve);
      const onError=()=>finish(reject,new Error('下一首歌曲加载失败'));
      const timer=setTimeout(()=>finish(reject,new Error('等待下一首歌曲加载超时')),timeoutMs);
      audio.addEventListener('canplay',onReady,{once:true});
      audio.addEventListener('error',onError,{once:true});
      // 防止监听器安装前后 readyState 刚好变化。
      if(audio.readyState>=HTMLMediaElement.HAVE_FUTURE_DATA)onReady();
    });
  }
  // 4.3.8：播放范围——只在一个分类（或 ♥ 喜欢）里顺序/随机/上一首/下一首。范围里没有歌时退回全部。
  function trackInMusicScope(t,scope=musicPlayScope){if(!t)return false;if(scope==='全部')return true;if(scope==='♥')return Boolean(t.favorite);return Array.isArray(t.categories)&&t.categories.includes(scope);}
  function musicScopeIndices(){const list=musicTracks.map((t,i)=>trackInMusicScope(t)?i:-1).filter(i=>i>=0);return list.length?list:musicTracks.map((_,i)=>i);}
  function stepMusicIndex(dir){const list=musicScopeIndices();if(!list.length)return 0;const pos=list.indexOf(musicIndex);if(pos<0)return dir<0?list[list.length-1]:list[0];return list[(pos+dir+list.length)%list.length];}
  function resetMusicShuffleBag(){
    musicShuffleBag=musicScopeIndices().filter(i=>i!==musicIndex);
    for(let i=musicShuffleBag.length-1;i>0;i--){const j=Math.floor(Math.random()*(i+1));[musicShuffleBag[i],musicShuffleBag[j]]=[musicShuffleBag[j],musicShuffleBag[i]];}
    // 每轮洗牌都包含全部歌曲；当前歌曲作为本轮起点，不会立刻重复。
  }
  function randomMusicIndex(){
    if(musicTracks.length<=1)return 0;
    if(!Array.isArray(musicShuffleBag)||musicShuffleBag.length===0)resetMusicShuffleBag();
    // 歌曲列表发生增删时，丢弃越界项并确保新加入的歌曲也能进入下一轮。
    { const inScope=new Set(musicScopeIndices()); musicShuffleBag=musicShuffleBag.filter(i=>i>=0&&i<musicTracks.length&&i!==musicIndex&&inScope.has(i)); }
    if(musicScopeIndices().length<=1)return musicScopeIndices()[0]??0;
    if(!musicShuffleBag.length){resetMusicShuffleBag();}
    return musicShuffleBag.length?musicShuffleBag.shift():stepMusicIndex(1);
  }
  async function advanceMusicAfterEnded(){
    if(!wardrobeAudio||!musicTracks.length||musicAdvancing)return;
    musicAdvancing=true;
    try{
      const nextIndex=musicMode==='shuffle'?randomMusicIndex():stepMusicIndex(1);
      musicIndex=nextIndex;
      const nextTrack=musicTracks[musicIndex];
      if(!nextTrack?.url)return;
      syncMusicNativeLoop();
      // 延续 4.1.1 正式版已使用的连续播放方式：只切换 src 并立即 play，
      // 不在 ended 回调里额外 pause/load，避免打断浏览器的媒体播放队列。
      const nextUrl=getPlayableMusicUrl(nextTrack.url);
      wardrobeAudio.src=nextUrl;
      saveMusicState();
      try{
        const playPromise=wardrobeAudio.play();
        if(playPromise&&typeof playPromise.then==='function')await playPromise;
        refreshMusicTrackUI();
      }catch(err){
        showMusicPlaybackError(err,nextUrl);
        refreshMusicTrackUI();
      }
    }finally{
      musicAdvancing=false;
    }
  }
  async function playMusicAt(index,autoplay){
    if(!musicTracks.length){showToast('播放列表为空。','err');return;}
    if(musicMode==='shuffle'&&(index<0||index>=musicTracks.length))index=randomMusicIndex();
    else{if(index<0)index=musicTracks.length-1;if(index>=musicTracks.length)index=0;}
    musicIndex=index;const track=musicTracks[musicIndex];if(!track?.url)return;
    ++musicPlaybackRequestId;
    syncMusicNativeLoop();
    try{
      wardrobeAudio.pause();
      wardrobeAudio.src=getPlayableMusicUrl(track.url);
      wardrobeAudio.load();
      saveMusicState();
      refreshMusicTrackUI();
      if(autoplay)await wardrobeAudio.play();
    }catch(err){showMusicPlaybackError(err,track.url);}
  }
  function updateMusicProgress(){if(!wardrobeAudio||wardrobeView!=='music')return;const p=panel.querySelector('#music-progress'),time=panel.querySelector('#music-time');if(!p||!time)return;const d=wardrobeAudio.duration||0,c=wardrobeAudio.currentTime||0;if(!musicSeeking){p.value=d?String(Math.round(c/d*1000)):'0';p.style.setProperty('--music-pct',`${d?Math.round(c/d*1000)/10:0}%`);}const fmt=n=>`${Math.floor(n/60).toString().padStart(2,'0')}:${Math.floor(n%60).toString().padStart(2,'0')}`;time.textContent=`${fmt(c)} / ${fmt(d)}`;const vinyl=panel.querySelector('#music-vinyl-disc');if(vinyl)vinyl.style.animationPlayState=wardrobeAudio.paused?'paused':'running';const play=panel.querySelector('#music-play');if(play)play.textContent=wardrobeAudio.paused?'▶':'Ⅱ';play.setAttribute('aria-label',wardrobeAudio.paused?'播放':'暂停');play.title=wardrobeAudio.paused?'播放':'暂停';saveMusicState();}
  // 4.1.38：不在模块顶层读取音乐状态或绑定 audio 事件；
  // 音乐数据在 openMusicPage() 中读取，事件在 initUI() 创建 audio 后绑定。

  function showWardrobeDetail(id) {
    const page=panel.querySelector('#wardrobe-page'), group=wardrobeData[wardrobeType], item=group.items.find(i=>i.id===id);if(!item)return;
    const overlay=document.createElement('div');overlay.className='wardrobe-detail-backdrop';
    overlay.innerHTML=`<section class="wardrobe-detail"><div class="mc-dhead"><span></span><b class="mc-dt">穿搭详情</b><button type="button" data-close>×</button></div>${item.image?`<img src="${item.image}" alt="穿搭参考图">`:''}<div class="detail-desc">${escapeHtml(item.description)}</div><div style="font-size:11px;color:var(--dim)">分类：${escapeHtml((item.categories|| (item.category?[item.category]:[])).join('、')||'未选择')}</div><div class="detail-actions"><button type="button" data-copy>复制完整描述</button><button type="button" data-edit>编辑</button><button type="button" data-delete>删除</button></div></section>`;
    page.appendChild(overlay);overlay.querySelector('[data-close]').onclick=()=>overlay.remove();overlay.addEventListener('click',e=>{if(e.target===overlay)overlay.remove();});
    overlay.querySelector('[data-copy]').onclick=async()=>{try{await W.navigator.clipboard.writeText(item.description);}catch(_){const ta=document.createElement('textarea');ta.value=item.description;overlay.appendChild(ta);ta.select();document.execCommand('copy');ta.remove();}showToast('已复制完整穿搭描述。','ok');};
    overlay.querySelector('[data-edit]').onclick=()=>{overlay.remove();editWardrobeItem(item);};
    overlay.querySelector('[data-delete]').onclick=()=>{if(confirm('确定删除这条穿搭预设吗？')){group.items=group.items.filter(x=>x.id!==id);void saveWardrobe();renderWardrobe();}};
  }
  function editWardrobeItem(existing) {
    const group=wardrobeData[wardrobeType], page=panel.querySelector('#wardrobe-page');
    const overlay=document.createElement('div');overlay.className='wardrobe-detail-backdrop';
    const cats=group.categories;
    overlay.innerHTML=`<section class="wardrobe-detail"><div class="mc-dhead"><span></span><b class="mc-dt">${existing?'编辑预设':'新增预设'}</b><button type="button" data-close>×</button></div><label>分类（可多选；不选则只显示在「全部」）<div id="w-cats" style="display:grid;grid-template-columns:1fr 1fr;gap:6px;margin:8px 0">${cats.map(c=>`<label style="display:flex;align-items:center;gap:6px;margin:0"><input type="checkbox" value="${escapeHtml(c)}" style="width:auto;margin:0">${escapeHtml(c)}</label>`).join('')}</div><button type="button" id="w-add-category">＋ 新建分类</button></label><label>完整穿搭描述<textarea id="w-desc" placeholder="输入完整服装描述……"></textarea></label><label>参考图片（可选）<input id="w-image" type="file" accept="image/*"></label><div id="w-image-note" style="font-size:11px;color:var(--dim)">图片会压缩后保存在本地；建议使用较小图片。</div><div class="detail-actions"><button type="button" data-save>保存</button><button type="button" data-cancel>取消</button></div></section>`;
    page.appendChild(overlay);const q=s=>overlay.querySelector(s);if(existing){q('#w-desc').value=existing.description;const selected=existing.categories|| (existing.category?[existing.category]:[]);q('#w-cats').querySelectorAll('input[type=checkbox]').forEach(cb=>cb.checked=selected.includes(cb.value));}
    q('[data-close]').onclick=q('[data-cancel]').onclick=()=>overlay.remove();
    q('#w-add-category').onclick=()=>{const n=prompt('请输入新分类名称');if(!n||!n.trim())return;const name=n.trim();if(group.categories.includes(name)){showToast('该分类已存在。','err');return;}group.categories.push(name);const label=document.createElement('label');label.style.cssText='display:flex;align-items:center;gap:6px;margin:0';const cb=document.createElement('input');cb.type='checkbox';cb.value=name;cb.checked=true;cb.style.cssText='width:auto;margin:0';label.append(cb,document.createTextNode(name));q('#w-cats').appendChild(label);void saveWardrobe();};
    q('[data-save]').onclick=async()=>{const description=q('#w-desc').value.trim(),categories=[...q('#w-cats').querySelectorAll('input[type=checkbox]:checked')].map(cb=>cb.value);if(!description){showToast('请填写完整穿搭描述。','err');return;}let image=existing?.image||'';const file=q('#w-image').files?.[0];if(file){if(file.size>8*1024*1024){showToast('图片请小于 8MB。','err');return;}try{image=await resizeWardrobeImage(file);}catch(_){showToast('图片读取失败，请换一张图片。','err');return;}}const value={id:existing?.id||('w'+Date.now()+Math.random().toString(16).slice(2)),description,categories,image};if(existing){const idx=group.items.findIndex(x=>x.id===existing.id);if(idx>=0)group.items[idx]=value;}else group.items.unshift(value);if(await saveWardrobe()){overlay.remove();wardrobeCategory='全部';renderWardrobe();}};
  }
  function resizeWardrobeImage(file) { return new Promise((resolve,reject)=>{const reader=new FileReader();reader.onerror=reject;reader.onload=()=>{const img=new Image();img.onerror=reject;img.onload=()=>{const max=900,scale=Math.min(1,max/Math.max(img.width,img.height)),canvas=document.createElement('canvas');canvas.width=Math.round(img.width*scale);canvas.height=Math.round(img.height*scale);canvas.getContext('2d').drawImage(img,0,0,canvas.width,canvas.height);resolve(canvas.toDataURL('image/jpeg',0.78));};img.src=reader.result;};reader.readAsDataURL(file);});}

  function renderActiveTab() {
    if (activeTab === 'roles') renderFilteredRoles();
    else if (activeTab === 'archives') renderArchivePage();
    else if (activeTab === 'masks') renderMaskPage();
  }

  async function refreshRemoteMasks() {
    const button = panel?.querySelector('#mask-refresh-btn');
    const status = panel?.querySelector('#mask-status');
    if (button?.disabled) return;
    if (button) { button.disabled = true; button.textContent = '正在扫描网站面具…'; }
    if (status) status.textContent = '正在读取网站面具列表，请稍候…';
    const previousRemoteMasks = remoteMasks.slice();
    try {
      scanStoredAuth();
      const extractMaskRows = (value, depth = 0) => {
        if (Array.isArray(value)) return value;
        if (!value || typeof value !== 'object' || depth > 5) return [];
        for (const key of ['data', 'list', 'rows', 'records', 'items', 'content', 'results']) {
          if (Array.isArray(value[key])) return value[key];
        }
        for (const key of ['result', 'page', 'pagination']) {
          if (value[key] && typeof value[key] === 'object') {
            const rows = extractMaskRows(value[key], depth + 1);
            if (rows.length) return rows;
          }
        }
        return [];
      };
      const nextMasks = [];
      const pageSize = 100;
      for (let page = 1; page <= 50; page++) {
        const response = await apiRequest('/api/masks/query', 'POST', { page, pageNum: page, pageSize });
        const rows = extractMaskRows(response);
        nextMasks.push(...rows.map(m => ({
          source: 'remote', maskId: String(m.maskId ?? m.id ?? m.mask_id ?? ''),
          maskName: String(m.maskName ?? m.name ?? ''), gender: String(m.gender ?? ''),
          description: String(m.description ?? ''), favorite: String(m.favorite ?? ''),
          command: String(m.command ?? ''), remark: String(m.remark ?? ''), createdAt: String(m.createdAt ?? '')
        })).filter(m => m.maskId));
        const pageUnique = new Map();
        for (const m of nextMasks) pageUnique.set(m.maskId, m);
        remoteMasks = [...pageUnique.values()];
        if (activeTab === 'masks') renderMaskPage();
        if (status) status.textContent = `正在扫描网站面具：已读取 ${remoteMasks.length} 个…`;
        const total = Number(response?.total ?? response?.totalCount ?? response?.pagination?.total);
        const hasNext = response?.hasNext ?? response?.hasMore ?? response?.pagination?.hasNext;
        if (!rows.length || hasNext === false || (Number.isFinite(total) && total > 0 && nextMasks.length >= total) || (hasNext !== true && rows.length < pageSize)) break;
      }
      // 只有成功拿到响应后才替换远端缓存；失败时保留旧数据，且绝不触碰本地面具。
      if (!nextMasks.length) throw new Error('接口没有返回面具数据；原有缓存已保留。');
      const unique = new Map();
      for (const m of nextMasks) unique.set(m.maskId, m);
      remoteMasks = [...unique.values()];
      saveRemoteMasks();
      if (status) status.textContent = `网站面具刷新完成：${remoteMasks.length} 个；本地面具 ${localMasks.length} 个。`;
      renderMaskPage();
    } catch (e) {
      remoteMasks = previousRemoteMasks || remoteMasks;
      console.warn('[MufyCard 4.1.1 正式版] 面具刷新失败：', e);
      if (status) status.textContent = `刷新失败：${e?.message || e}（旧缓存已保留）`;
      if (activeTab === 'masks') renderMaskPage();
    } finally {
      if (button) { button.disabled = false; button.textContent = '↻ 扫描/刷新网站面具'; }
    }
  }

  // 4.4.1：导入文件更宽容——文件被聊天软件/文件 App 转存后常见的几种变形都能读：
  // 开头有 BOM 或杂字、被再包了一层字符串（"{\"localMasks\":…}"）、整段被存成 data:…;base64,…
  function parseImportText(text) {
    let t = String(text || '').replace(/^﻿/, '').trim();
    const b64 = t.match(/^data:[^,]*;base64,(.*)$/s);
    if (b64) { try { const bin = atob(b64[1].replace(/\s+/g, '')); t = new TextDecoder('utf-8').decode(Uint8Array.from(bin, c => c.charCodeAt(0))).replace(/^﻿/, '').trim(); } catch (_) {} }
    let v;
    try { v = JSON.parse(t); }
    catch (e) { const i = t.search(/[\[{]/), j = Math.max(t.lastIndexOf('}'), t.lastIndexOf(']')); if (i >= 0 && j > i) v = JSON.parse(t.slice(i, j + 1)); else throw e; }
    for (let k = 0; k < 2 && typeof v === 'string'; k++) { try { v = JSON.parse(v.replace(/^﻿/, '').trim()); } catch (_) { break; } }
    return v;
  }
  const looksLikeMask = x => x && typeof x === 'object' && !Array.isArray(x) && ['maskName', 'remark', 'description', 'favorite', 'command', 'maskId', 'localId'].some(k => k in x);
  // 在文件里找面具：先找固定位置，再找完整备份里存的面具，最后整份文件里搜「长得像面具」的数组。
  function extractMasksFromImport(parsed) {
    const asArr = v => { if (typeof v === 'string') { try { v = JSON.parse(v); } catch (_) { return null; } } if (Array.isArray(v)) return v; if (v && typeof v === 'object') { const vals = Object.values(v); if (vals.length && vals.every(looksLikeMask)) return vals; } return null; };
    if (Array.isArray(parsed)) return { local: parsed, remote: [] };
    if (!parsed || typeof parsed !== 'object') return null;
    if (looksLikeMask(parsed) && !parsed.localMasks && !parsed.remoteMasks) return { local: [parsed], remote: [] }; // 只有一个面具
    const roots = [parsed, parsed.data, parsed.payload, parsed.backup].filter(x => x && typeof x === 'object');
    for (const r of roots) {
      const local = asArr(r.localMasks) || asArr(r.masks) || asArr(r.local); const remote = asArr(r.remoteMasks) || asArr(r.remote) || [];
      if (local || remote.length) return { local: local || [], remote };
    }
    // 完整备份：面具存在 stores 里的面具缓存键
    const stores = parsed.stores || parsed.data?.stores;
    if (stores && typeof stores === 'object') {
      for (const bucket of Object.values(stores)) { if (!bucket || typeof bucket !== 'object') continue;
        for (const [k, v] of Object.entries(bucket)) { if (/mask/i.test(k) && !/remote/i.test(k)) { const arr = asArr(v); if (arr && arr.some(looksLikeMask)) return { local: arr, remote: [] }; } } }
    }
    // 兜底：整份文件里找面具数组
    const q = [parsed], seen = new Set(); let steps = 0;
    while (q.length && steps++ < 4000) { const o = q.shift(); if (!o || typeof o !== 'object' || seen.has(o)) continue; seen.add(o);
      if (Array.isArray(o)) { if (o.length && o.filter(looksLikeMask).length >= Math.ceil(o.length / 2)) return { local: o, remote: [] }; o.forEach(x => q.push(x)); }
      else Object.values(o).forEach(x => { if (typeof x === 'string' && /^\s*[\[{]/.test(x) && x.length < 2e6) { try { q.push(JSON.parse(x)); } catch (_) {} } else q.push(x); }); }
    return null;
  }
  function describeImportShape(parsed) {
    if (parsed == null) return '空文件'; if (typeof parsed !== 'object') return `内容是${typeof parsed === 'string' ? '一段文字' : typeof parsed}`;
    if (Array.isArray(parsed)) return `一个列表（${parsed.length} 项）`;
    return `里面有：${Object.keys(parsed).slice(0, 8).join('、') || '（没有内容）'}`;
  }
  async function importLocalMasksFromFile() {
    pickFileRobust('.json,application/json', async file => {
      try { await importLocalMasksFromParsed(parseImportText(new TextDecoder('utf-8').decode(await readFileBufferRobust(file)))); }
      catch (e) { console.error('[MufyCard] 导入本地面具失败', e); showToast(`导入失败：${e?.message || e}`, 'err'); }
    });
  }
  async function importLocalMasksFromParsed(parsed) {
    {
      try {
        if (typeof parsed === 'string') parsed = parseImportText(parsed);
        const found = extractMasksFromImport(parsed);
        if (!found) throw new Error(`这个文件里没有找到面具（${describeImportShape(parsed)}）。请确认选的是 MufyCard 导出的「面具信息」或完整备份文件；如果确认没选错，可以把文件发给作者看看。`);
        let candidates = found.local;
        // 本地面具是空的、只有网站面具时：问一下要不要把网站面具也导进来当本地面具
        // 4.4.1：「导出面具信息」的文件里同时有本地面具和网站面具，一次导入时两种都可以带上
        const remoteAsLocal = (found.remote || []).filter(x => x && typeof x === 'object').map(({ maskId, source, ...rest }) => rest);
        if (!candidates.filter(looksLikeMask).length && remoteAsLocal.length) {
          if (!confirm(`这个文件里没有本地面具，但有 ${remoteAsLocal.length} 个网站面具。要把它们导入成本地面具吗？`)) return;
          candidates = remoteAsLocal;
        } else if (remoteAsLocal.length && confirm(`这个文件里有 ${candidates.length} 个本地面具，还有 ${remoteAsLocal.length} 个网站面具。\n\n点「确定」：两种都导入成本地面具（重复的会自动跳过）\n点「取消」：只导入本地面具`)) {
          candidates = [...candidates, ...remoteAsLocal];
        }
        const signature = item => [item.remark,item.maskName,item.gender,item.description,item.favorite,item.command].map(v=>String(v||'').trim()).join('\u241f');
        const existing = new Set(localMasks.map(signature));
        const incoming = candidates.filter(x => x && typeof x === 'object').map((x,i) => ({
          ...x,
          remark: String(x.remark ?? x.note ?? ''),
          maskName: String(x.maskName ?? x.name ?? ''),
          gender: String(x.gender ?? ''),
          description: String(x.description ?? x.desc ?? ''),
          favorite: String(x.favorite ?? x.likes ?? ''),
          command: String(x.command ?? x.instruction ?? ''),
          localId: `local-import-${Date.now()}-${i}-${Math.random().toString(36).slice(2,7)}`,
          source: 'local', createdAt: x.createdAt || new Date().toISOString()
        })).filter(x => x.remark || x.maskName || x.description || x.favorite || x.command || x.gender);
        const unique = incoming.filter(x => { const sig=signature(x); if(existing.has(sig)) return false; existing.add(sig); return true; });
        if (!unique.length) { showToast('文件中没有可新增的面具（可能已全部导入）。', 'err'); return; }
        localMasks = [...unique.reverse(), ...localMasks];
        if (await saveLocalMasks()) { maskView='local'; expandedMaskId=''; renderMaskPage(); showToast(`已导入 ${unique.length} 个本地面具，重复项已自动跳过。`, 'ok'); }
      } catch (e) { showToast(`面具导入失败：${e?.message || e}`, 'err'); }
    }
  }

  function renderMaskPage() {
    if (!listContainer) return;
    listContainer.classList.remove('archive-list');
    panel.querySelector('#mask-view-local')?.classList.toggle('active', maskView === 'local');
    panel.querySelector('#mask-view-cached')?.classList.toggle('active', maskView === 'remote');
    const all = maskView === 'local'
      ? localMasks.map(m => ({ ...m, _key: `local:${m.localId}`, _source: '本地面具' }))
      : remoteMasks.map(m => ({ ...m, _key: `remote:${m.maskId}`, _source: '已缓存面具' }));
    const q = String(maskSearchQuery || '').trim().toLocaleLowerCase();
    const filtered = all.filter(m => !q || [m.remark,m.maskName,m.gender,m.description,m.favorite,m.command].some(v => String(v||'').toLocaleLowerCase().includes(q)));
    listContainer.innerHTML = '';
    if (!filtered.length) {
      const empty = document.createElement('div'); empty.style.cssText = 'text-align:center;color:#8e8e9e;padding:24px 12px;font-size:12px';
      empty.textContent = all.length ? '没有匹配的面具' : (maskView === 'local' ? '还没有本地面具，点击上方「新增本地面具」创建。' : '还没有已缓存面具，点击上方「扫描/刷新网站面具」读取。'); listContainer.appendChild(empty); return;
    }
    for (const m of filtered) {
      const card = document.createElement('section'); card.className = 'mask-card';
      const remark = document.createElement('div'); remark.className = 'mask-remark';
      remark.textContent = m.remark.trim() || '未填写备注';
      const source = document.createElement('small'); source.textContent = m._source; remark.appendChild(source); card.appendChild(remark);
      const preview = document.createElement('div'); preview.className = 'mask-preview';
      const title = document.createElement('strong'); title.textContent = m.maskName || '未命名面具'; preview.appendChild(title);
      const gender = document.createElement('div'); gender.textContent = `性别：${m.gender || '未填写'}`; preview.appendChild(gender);
      const desc = document.createElement('div'); desc.className = 'mask-snippet'; desc.textContent = `描述：${m.description || '暂无描述'}`; preview.appendChild(desc);
      const fav = document.createElement('div'); fav.className = 'mask-snippet'; fav.textContent = `喜好：${m.favorite || '暂无喜好'}`; preview.appendChild(fav); card.appendChild(preview);
      const boundRoles = m.maskId ? scannedRoles.filter(r => String(r.maskId ?? '') === String(m.maskId)) : [];
      const bound = document.createElement('div');
      bound.className = 'mask-snippet';
      bound.textContent = `绑定角色卡：${boundRoles.length ? boundRoles.map(r => r.name || `角色 ${r.id}`).join('、') : '暂未从已扫描角色中识别到'}`;
      preview.appendChild(bound);
      const expanded = expandedMaskId === m._key;
      card.onclick = () => { expandedMaskId = expanded ? '' : m._key; renderMaskPage(); };
      if (expanded) {
        const detail = document.createElement('div'); detail.className = 'mask-detail';
        for (const [label,value] of [['备注',m.remark],['名称',m.maskName],['性别',m.gender],['我的描述',m.description],['我的喜好',m.favorite],['指令',m.command]]) {
          const l = document.createElement('label'); l.textContent = label; detail.appendChild(l);
          const v = document.createElement('div'); v.textContent = value || '（未填写）'; detail.appendChild(v);
        }
        const boundDetail = document.createElement('div');
        const boundLabel = document.createElement('label'); boundLabel.textContent = '已绑定的角色卡'; boundDetail.appendChild(boundLabel);
        const boundValue = document.createElement('div'); boundValue.textContent = boundRoles.length ? boundRoles.map(r => r.name || `角色 ${r.id}`).join('、') : '暂未从已扫描角色中识别到'; boundDetail.appendChild(boundValue); detail.appendChild(boundDetail);
        {
          const actions = document.createElement('div'); actions.className = 'mask-actions';
          const copy = document.createElement('button'); copy.textContent = '一键复制全部内容'; copy.onclick = async e => { e.stopPropagation(); const text = [['备注',m.remark],['名称',m.maskName],['性别',m.gender],['我的描述',m.description],['我的喜好',m.favorite],['指令',m.command],['已绑定的角色卡',boundRoles.map(r=>r.name||`角色 ${r.id}`).join('、')]].map(([k,v])=>`${k}：${v||''}`).join('\n'); try { await copyText(text); showToast('面具内容已全部复制。','ok'); } catch (_) { showToast('复制失败，请检查剪贴板权限。','err'); } };
          actions.appendChild(copy);
          if (m._source === '已缓存面具') {
            const save = document.createElement('button'); save.textContent = '保存到本地'; save.onclick = async e => { e.stopPropagation(); await saveOneCachedMask(m, save); };
            actions.appendChild(save);
          }
          if (m._source === '本地面具') {
            const edit = document.createElement('button'); edit.textContent = '编辑'; edit.onclick = e => { e.stopPropagation(); renderMaskForm(m); };
            const del = document.createElement('button'); del.textContent = '删除本地面具'; del.onclick = async e => { e.stopPropagation(); if (confirm(`确定删除本地面具「${m.remark || m.maskName || '未命名'}」吗？`)) { localMasks = localMasks.filter(x => x.localId !== m.localId); await saveLocalMasks(); expandedMaskId=''; renderMaskPage(); } };
            actions.append(edit,del);
          }
          detail.appendChild(actions);
        }
        card.appendChild(detail);
      }
      listContainer.appendChild(card);
    }
  }

  function setMaskView(view) {
    maskView = view === 'remote' ? 'remote' : 'local';
    renderMaskPage();
  }

  async function saveOneCachedMask(remote, button) {
    if (!remote || remote._source !== '已缓存面具') return;
    const remoteId = String(remote.maskId || '');
    const fallbackKey = `${String(remote.maskName || '').trim()}|${String(remote.description || '').trim()}|${String(remote.gender || '').trim()}`;
    const duplicate = localMasks.some(item => {
      const sameId = remoteId && String(item.originalRemoteMaskId || item.maskId || '') === remoteId;
      const sameContent = !remoteId && `${String(item.maskName || '').trim()}|${String(item.description || '').trim()}|${String(item.gender || '').trim()}` === fallbackKey;
      return sameId || sameContent;
    });
    if (duplicate) { showToast('这份面具已经保存到本地，无需重复保存。', 'ok'); return; }
    if (button) { button.disabled = true; button.textContent = '保存中…'; }
    try {
      const copy = { ...remote };
      delete copy._key; delete copy._source;
      localMasks.unshift({ ...copy, localId:`local-import-${remoteId || Date.now()}-${Math.random().toString(36).slice(2,7)}`, originalRemoteMaskId:remoteId, source:'local', createdAt:new Date().toISOString() });
      if (!(await saveLocalMasks())) { localMasks.shift(); throw new Error('本地存储写入失败'); }
      showToast('当前面具已保存到本地面具。', 'ok');
      renderMaskPage();
    } catch (error) {
      console.error('[MufyCard] 保存单个已缓存面具失败', error);
      showToast(`保存到本地失败：${error?.message || error}`, 'err');
      if (button) { button.disabled = false; button.textContent = '保存到本地'; }
    }
  }

  function renderMaskForm(mask = null) {
    if (activeTab !== 'masks') switchTab('masks');
    // 表单独立放在面具栏目容器之上，不放进会随扫描进度重绘的列表里。
    panel.querySelector('#mask-modal')?.remove();
    const modal = document.createElement('div'); modal.className = 'mask-modal'; modal.id = 'mask-modal';
    const form = document.createElement('div'); form.className = 'mask-form';
    const heading = document.createElement('strong'); heading.textContent = mask ? '编辑本地面具' : '新增本地面具'; form.appendChild(heading);
    const fields = [
      ['remark','备注','例如：角色 A',false], ['maskName','名称','面具名称',false], ['gender','性别','性别',false],
      ['description','我的描述','填写角色描述',true], ['favorite','我的喜好','填写喜好',true], ['command','指令','填写指令',true]
    ];
    const inputs = {};
    for (const [key,label,placeholder,multi] of fields) {
      const input = document.createElement(multi ? 'textarea' : 'input'); input.placeholder = placeholder; input.value = mask?.[key] || ''; input.style.color = '#fff'; input.setAttribute('aria-label',label); inputs[key] = input;
      const lab = document.createElement('label'); lab.textContent = label; form.appendChild(lab); form.appendChild(input);
    }
    const buttons = document.createElement('div'); buttons.className = 'form-buttons';
    const save = document.createElement('button'); save.textContent = '保存'; save.onclick = async () => {
      const value = {}; for (const [key] of fields) value[key] = inputs[key].value.trim();
      if (!value.remark && !value.maskName) { alert('请至少填写备注或名称。'); return; }
      if (mask) {
        const existing = localMasks.find(x => x.localId === mask.localId);
        if (existing) Object.assign(existing, value);
      } else localMasks.unshift({ ...value, localId: `local-${Date.now()}-${Math.random().toString(36).slice(2,7)}`, source: 'local', createdAt: new Date().toISOString() });
      const saved = await saveLocalMasks(); if (!saved) return; modal.remove(); maskView = 'local'; renderMaskPage();
    };
    const cancel = document.createElement('button'); cancel.textContent = '取消'; cancel.onclick = () => modal.remove();
    buttons.append(save,cancel); form.appendChild(buttons); modal.appendChild(form);
    modal.addEventListener('click', e => { if (e.target === modal) modal.remove(); });
    panel.appendChild(modal); form.scrollTop = 0;
  }

  // ================= Preview 8：完整备份 / 恢复 =================
  const BACKUP_SCHEMA = 'mufycard-full-backup-v1';
  const PERSONA_KEY = 'mufycard_persona_saved_v1';
  const PERSONA_LIBRARY_KEY = 'mufycard_persona_library_v1';
  function downloadBlobFile(name, blob) {
    const url=URL.createObjectURL(blob);const a=document.createElement('a');a.href=url;a.download=name;a.rel='noopener';a.style.display='none';
    document.body.appendChild(a);try{a.dispatchEvent(new MouseEvent('click',{bubbles:true,cancelable:true,view:W}));}catch(_){try{a.click();}catch(__){}}
    a.remove();setTimeout(()=>{try{URL.revokeObjectURL(url);}catch(_){}},60000);return url;
  }
  function backupDownload(name, data) {
    return downloadBlobFile(name,new Blob([JSON.stringify(data,null,2)],{type:'application/json;charset=utf-8'}));
  }
  function getPageLocalData() {
    const out={};
    try { for(let i=0;i<W.localStorage.length;i++){const k=W.localStorage.key(i);if(k && /^mufycard_/i.test(k)){out[k]=W.localStorage.getItem(k);}} } catch(e) { throw new Error('读取网页本地数据失败：'+e.message); }
    return out;
  }
  async function getGMData() {
    const out={}; let keys=[];
    try { if(typeof GM!=='undefined' && typeof GM.listValues==='function') keys=await GM.listValues(); else if(typeof GM_listValues==='function') keys=await GM_listValues(); } catch(e) { console.warn('[MufyCard] GM key listing unavailable',e); }
    for(const k of keys){try{let v;if(typeof GM!=='undefined'&&typeof GM.getValue==='function')v=await GM.getValue(k);else if(typeof GM_getValue==='function')v=await GM_getValue(k);out[k]=v;}catch(e){console.warn('Skip GM key',k,e);}}
    return out;
  }
  async function readWardrobeBackupDB(){try{return await readWardrobeDB();}catch(_){return null;}}
  async function makeFullBackup(){
    await scanCacheWriteQueue.catch(()=>{});
    const payload={format:BACKUP_SCHEMA,app:'MufyCard',version:'4.1.1',createdAt:new Date().toISOString(),accountScope:ACCOUNT_CACHE_ID,stores:{pageLocalStorage:getPageLocalData(),gm:await getGMData(),indexedDB:{[WARDROBE_DB]:{wardrobe:await readWardrobeBackupDB()},[LIST_DB]:{[COMMANDS_KEY]:await readListRecord(COMMANDS_KEY).catch(()=>null),[NOTES_KEY]:await readListRecord(NOTES_KEY).catch(()=>null),[CHAT_BG_KEY]:await readListRecord(CHAT_BG_KEY).catch(()=>null)}}}};
    return payload;
  }
  function showBackupChoices(){
    const old=panel.querySelector('#backup-chooser');if(old)old.remove();
    const overlay=document.createElement('div');overlay.id='backup-chooser';overlay.className='wardrobe-detail-backdrop';
    overlay.innerHTML='<section class="wardrobe-detail" style="max-width:360px"><div class="mc-dhead"><span></span><b class="mc-dt">数据备份</b><button type="button" data-close>×</button></div><div class="detail-actions" style="display:grid;grid-template-columns:1fr 1fr;margin-top:16px"><button type="button" data-export>导出</button><button type="button" data-import>导入</button></div><p style="font-size:11px;color:var(--dim);line-height:1.5;margin:12px 0 0">导出 MufyCard 本地数据；导入会恢复备份中的数据，并覆盖当前同名 MufyCard 数据。建议先导出当前数据留档。</p></section>';
    panel.appendChild(overlay);overlay.querySelector('[data-close]').onclick=()=>overlay.remove();overlay.addEventListener('click',e=>{if(e.target===overlay)overlay.remove();});
    overlay.querySelector('[data-export]').onclick=async()=>{try{showToast('正在整理本地数据…','ok');const data=await makeFullBackup();backupDownload(`MufyCard_Backup_${new Date().toISOString().slice(0,10)}.json`,data);showToast('完整备份已导出。','ok');}catch(e){console.error(e);showToast('备份失败：'+e.message,'err');}};
    attachDirectFilePicker(overlay.querySelector('[data-import]'),async file=>{try{showToast(`已选择「${file.name||'文件'}」，正在读取…`,'ok');const obj=parseImportText(new TextDecoder('utf-8').decode(await readFileBufferRobust(file)));
      // 4.2.4：这里同时认识“完整备份”“单独导出的衣柜”“单独导出的面具”三种文件。
      if(obj?.format===BACKUP_SCHEMA&&obj.stores?.pageLocalStorage&&obj.stores?.gm){if(!confirm('即将恢复备份。备份中的 MufyCard 本地数据会覆盖当前同名数据，其他网站数据不会被修改。建议确认你已另存当前数据。继续吗？'))return;await restoreFullBackup(obj);overlay.remove();showToast('备份恢复完成，请刷新页面。','ok');return;}
      const wardrobeBackup=normalizeImportedWardrobeBackup(obj);
      if(wardrobeBackup){await wardrobeStorageReady;if(!confirm(`这是衣柜备份（User ${wardrobeBackup.user.items.length} 件，Char ${wardrobeBackup.char.items.length} 件）。导入会合并到现有衣柜，不会清空。继续吗？`))return;const result=mergeWardrobeBackup(wardrobeBackup);if(await saveWardrobe()){overlay.remove();if(wardrobeView==='wardrobe')renderWardrobe();showToast(`衣柜备份已导入：新增 ${result.added} 件，跳过重复 ${result.skipped} 件。`,'ok');}return;}
      if(extractMasksFromImport(obj)){overlay.remove();await importLocalMasksFromParsed(obj);return;}
      throw new Error(`无法识别这个文件（${describeImportShape(obj)}）；支持 MufyCard 的完整备份、衣柜备份和面具备份。`);
    }catch(e){console.error('[MufyCard] restore failed',e);showToast('导入失败：'+(e instanceof SyntaxError?'文件不是有效的 JSON':e.message),'err');}});
  }
  async function restoreFullBackup(obj){
    const page=obj.stores.pageLocalStorage||{}, gm=obj.stores.gm||{};
    // Validate everything before changing storage.
    for(const [k,v] of Object.entries(page)){if(!/^mufycard_/i.test(k)||typeof v!=='string')throw new Error('备份中包含无效网页存储项');}
    // Restore local keys as a scoped replacement, preserving unrelated site keys.
    const existing=[];for(let i=0;i<W.localStorage.length;i++){const k=W.localStorage.key(i);if(k&&/^mufycard_/i.test(k))existing.push(k);}existing.forEach(k=>W.localStorage.removeItem(k));
    for(const [k,v] of Object.entries(page))W.localStorage.setItem(k,v);
    // Restore userscript storage. Remove current script keys missing from the backup, then write all archived values.
    let current=[];try{if(typeof GM!=='undefined'&&typeof GM.listValues==='function')current=await GM.listValues();else if(typeof GM_listValues==='function')current=await GM_listValues();}catch(_){}
    for(const k of current){if(!(k in gm)){try{if(typeof GM!=='undefined'&&typeof GM.deleteValue==='function')await GM.deleteValue(k);else if(typeof GM_deleteValue==='function')await GM_deleteValue(k);}catch(e){console.warn('Could not remove GM key',k,e);}}}
    for(const [k,v] of Object.entries(gm)){if(typeof GM!=='undefined'&&typeof GM.setValue==='function')await GM.setValue(k,v);else if(typeof GM_setValue==='function')await GM_setValue(k,v);}
    const wardrobe=obj.stores.indexedDB?.[WARDROBE_DB]?.wardrobe;if(wardrobe)await writeWardrobeDB(wardrobe);
    // 4.2.4：指令库和备忘录以 IndexedDB 为准，恢复时要同步更新，否则刷新后仍显示旧内容。
    for(const key of [COMMANDS_KEY,NOTES_KEY]){
      let items=obj.stores.indexedDB?.[LIST_DB]?.[key]?.items;
      if(!Array.isArray(items)){for(const raw of [page[key],gm[key]]){try{const v=typeof raw==='string'?JSON.parse(raw):raw;if(Array.isArray(v)&&(!items||v.length>items.length))items=v;}catch(_){}}}
      if(Array.isArray(items))await writeListRecord(key,items);
    }
    // 4.3.3：聊天背景（每张卡的背景图）也一起恢复；旧备份里没有这项就保持现状。
    const bg=obj.stores.indexedDB?.[LIST_DB]?.[CHAT_BG_KEY]?.items;
    if(bg&&typeof bg==='object'&&!Array.isArray(bg)){await writeListRecord(CHAT_BG_KEY,bg);chatBackgrounds=bg;try{applyChatBackground(true);}catch(_){}}
  }

  // ================= 4.1：以角色关系为核心的人设灵感（扩充素材库） =================
  // 不生成姓名、年龄、外貌；世界观、身份类别、关系和性格可自定义。
  const personaLibrary = {
    modern: [
      '私人幕僚','专属顾问','私人造型师','独立调停人','私人史官','专属伴读','私人心理倾听师','小众手作匠人','隐退企业管理者','低调世家后人','匿名博主','幕后策划人','隐形投资人','私人收藏者','独立研究者','长期隐居者',
      '档案管理员','文物修复员','气象观测员','地质勘测员','航道监测员','档案馆文员','宠物殡葬师','整理收纳师','酒店试睡员','茶叶品鉴师','香氛评测师','文具品鉴师','陪诊师','商业代拍摄影师','短视频脚本策划','影视场务','灯光师','现场收音师','剪辑助理','艺人经纪助理','粉丝站摄影师','幕后词曲创作者','影视调色师',
      '危机干预接线员','殡葬礼仪师','法医技术助理','警犬训导员','海关查验员','随行口译员','古籍整理师','独立策展人','私人图书管理员','宠物行为顾问','植物养护师','钟表维修师','标本制作师','档案数字化专员','城市观察记录者','自由旅居者','全职陪伴者','隐秘收藏爱好者','小众社群组织者','私圈活动策划人','独立调香师','私人礼宾顾问',
      '买手店主理人','画廊运营','拍卖行图录编辑','艺术品经纪人','版权代理','出版社责任编辑','有声书导演','配音演员','舞台监督','道具师','服装管理','艺人宣传','公关顾问','品牌危机公关','用户研究员','数据标注质检员','产品体验测试员','无障碍体验顾问','社区运营','论坛版主','独立游戏编剧','婚礼策划师','私人管家','家庭教师','留学文书顾问','遗产事务助理','保险理赔调查员','物业管家','房屋托管人','宠物寄养家庭经营者','花艺师','古董修复师','皮具护理师','鞋履修复师','香水调配师','咖啡烘焙师','烘焙研发师','食品感官评价员','睡眠产品测试员','展会搭建统筹','活动执行导演','无人机航拍摄影师','潜水摄影师','气象播报编辑','科研项目协调员','临床研究协调员','实验室样本管理员','病案编码员','医疗器械临床专员','社区社工','职业规划顾问','调解员','遗嘱执行事务助理','私人旅行定制师','航空地勤协调员','船舶代理','港口调度员','铁路信号维护员','园林养护师','生态调查员','野生动物救护员','水族馆饲养员','马术教练','宠物美容师','犬只行为训练师'
    ],
    ancient: [
      '尚宫局女官','御厨学徒','御医学徒','守陵人','宫门值守','传旨内侍','行宫留守','货郎','走方郎中','说书人','戏班后台乐师','裱糊匠','磨刀匠','摆渡人','驿站驿卒','当铺朝奉','情报贩子','江湖掮客','镖队账房','药童','守山人','渡客','隐世医者','市井打手','帮派文书','罪臣之后','流放归乡人','商户庶出','世家弃子','入赘婿','守孝人','义庄看守','民间接生婆','香烛铺掌柜','戏服修补匠','抄书人','碑刻匠','茶肆跑堂','船家','更夫','典当行学徒','园林匠人','宫中花匠','宗族账房','私塾先生'
    ],
    fictional: ['架空世界中的普通居民','异世界旅人','人造生命','拟态生物','精灵族成员','兽人族成员','神明的代理人','守界人','位面旅人','拥有特殊能力的普通职业者','其他自定义架空身份'],
    nonhuman: ['动物','拟人动物','灵物','精灵','神明或神使','人造生命','AI意识体','其他非人存在'],
    relations: [
      '普通朋友','认识多年的旧友','刚认识却异常投缘','童年玩伴','失散多年的亲人','没有血缘关系的兄弟姐妹','继兄弟／继姐妹','名义上的家人','收养者与被收养者','监护人与被监护者','邻居','合租室友','房东与租客','同学','同桌','学长／学姐与学弟／学妹','老师与学生','补习老师与学生','社团前辈与后辈','竞争对手','死对头','宿敌','前任','分手后仍有牵连的人','暗恋对象','双向暗恋但无人挑明','暧昧对象','网恋对象','网友奔现','曾经的约定对象','被迫联姻对象','契约伴侣','名义伴侣','秘密恋人','旧情复燃','替身与被替代者','白月光','求而不得的人','曾经背叛自己的人','被自己辜负的人','救命恩人与被救者','债主与欠债人','委托人与受托人','雇主与私人助理','上司与下属','老板与合伙人','同事','客户与专属顾问','医生与长期患者','律师与委托人','艺人与经纪人','艺人与私人造型师','创作者与灵感缪斯','作者与责任编辑','房东与神秘租客','邻里之间的秘密盟友','互相利用的合作关系','表面合作的竞争者','共同保守秘密的人','被安排在身边监视的人','负责保护自己的人','暗中保护自己的人','被自己保护的人','彼此身份互换的人','失忆前就认识的人','只在特定场合见面的人','曾经的搭档','被迫组成的搭档','师徒','引路人与追随者','信徒与信仰对象','守护者与被守护者','主人与宠物','饲养者与动物','动物与常来照顾它的人','自定义关系'
    ],
    traits: ['外热内冷','外冷内热','慢热谨慎','温柔但有距离感','嘴硬心软','表面圆滑、内心固执','情绪稳定','敏感细腻','观察力敏锐','责任感很强','不擅长表达','擅长察言观色','习惯性伪装','社交能力强但喜欢独处','清醒理性','温柔悲观','乐观随性','控制欲较强','占有欲明显','边界感很强','讨好倾向','防备心重','容易心软','记仇但不主动报复','幽默毒舌','礼貌疏离','看似散漫实则可靠','极度自律','随性自由','缺乏安全感','极度独立','依赖熟悉的人','双面反差','不轻易信任别人','共情能力强','习惯把情绪藏起来'],
    hooks: ['隐藏真实身份','有一段不愿提起的过去','被某人暗中守护','背负家族秘密','曾被当作替代品','与对方有一份未兑现的约定','两人之间存在信息差','曾经不告而别','一直隐瞒一件小事','被寄托了某种希望','看似偶然的相遇其实早有缘由','曾经站在关系的另一边','双方记忆中的同一件事并不一样','因为某个误会保持距离','只有对方知道自己的另一面','关系中存在未说出口的亏欠','过去曾经互相帮助却没有认出彼此','正在寻找失联的人','曾经隐退，如今被旧事牵回','与某个地方有未解的羁绊'],
    relationsExtra: [
      '对方曾经的邻居，如今因工作再次相遇','对方家人的旧友','对方最信任之人的竞争者','对方秘密委托的调查顾问','对方曾经帮助过、却早已忘记的人','对方一直误认身份的人','对方的匿名倾诉对象','对方作品的长期支持者','对方曾经的直属上司','对方的临时监护人','对方的合作方代表','对方的旧友的现任伴侣','对方家族生意的合作伙伴','对方曾经的室友的朋友','对方不愿公开的商业伙伴','对方的长期客户','对方的私人医生或顾问','对方曾经的救助对象','对方的失联联系人','对方的秘密知情者','对方在陌生城市的引路人','对方的债务担保人','对方曾经的面试官','对方的匿名竞争者','对方的远房亲戚','对方的社交圈边缘熟人','对方被迫共事的搭档','对方的旧项目合作者','对方的邻居兼临时照看者','对方唯一知道其真实处境的人'
    ],
    meeting: ['在一次临时委托中认识','因共同朋友而熟悉','曾在同一地点长期生活却未深交','一次意外事件后保持联系','因工作往来逐渐熟悉','在网络社群相识，后来在线下见面','曾经关系亲近，因生活变化疏远','最初互相误解，后来不得不合作','由一段共同保守的秘密牵连','在对方人生低谷时出现','因一件遗失物品重新联系','原本只是点头之交，后来产生交集','被共同的第三人介绍认识','曾经短暂共事，留下深刻印象','在某个固定场所反复遇见'],
    habits: ['习惯先听完再表达意见','会记住别人随口提过的小事','遇到压力时整理桌面或物品','不喜欢即时回复消息，但会认真回复','习惯提前规划，也会留出意外空间','说话前常短暂停顿','习惯用行动代替安慰','喜欢收集票根、标签或小纸片','对熟人会不自觉地操心','独处时会反复琢磨对话细节','做事有固定顺序，不喜欢被打断','常把重要事项写在纸上','不擅长拒绝临时请求','习惯观察环境后才加入谈话','对承诺过的事情记得很清楚','心情不好时会减少社交','喜欢给日常物品分类','会在不经意间讲冷笑话','不爱解释自己的决定','习惯用问题代替直接表达关心'],
    values: ['重视承诺胜过漂亮话','认为个人边界不可随意越过','看重长期稳定的关系','更相信实际行动而非身份地位','无法接受利用弱者获利','认为诚实重要，但隐私同样重要','重视自由，不喜欢被安排人生','把家人和亲近之人放在优先位置','认为公平比效率更重要','不愿为了合群放弃原则','相信每个人都应有重新开始的机会','看重专业能力与可靠程度','认为关系需要双向维护','珍惜独处与精神空间','不喜欢亏欠别人，也不轻易接受施舍'],
    motives: ['想弥补过去一次没有兑现的承诺','希望证明自己并非他人眼中的样子','想保护某个不愿公开的人','正在寻找一个可靠的合作机会','希望摆脱长期被安排的生活','想弄清一段关系为何中断','想守住来之不易的平静生活','希望获得真正的认可','正在偿还一份旧日人情','想把某项技能或事业做出成果','希望重新建立对他人的信任','想隐瞒一次并无恶意的失误'],
    conflicts: ['习惯独立，却又希望有人主动理解','重视坦诚，却隐瞒了关键背景','渴望稳定，却总在关键时刻改变计划','擅长照顾别人，却不愿接受帮助','原则感强，但对特定的人容易妥协','外表随和，实际很难改变决定','希望被理解，却很少解释自己','讨厌冲突，却总会指出不合理之处','对过去已经释怀，但仍保留某件旧物','看重自由，却承担着无法轻易推卸的责任'],
    hooksExtra: ['保存着一份与两人有关的旧记录','曾经替对方承担过一件小事但从未提起','知道一段传闻的真实版本','有一个与当前身份不太相符的长期爱好','正在悄悄准备一次告别或转变','曾经做过一个影响两人关系的决定','对某个共同地点有特殊记忆','一直误解对方当年的某句话','有一项能力只有熟悉的人才知道','最近正面临一次职业或生活选择'],
    // 4.1 人设丰满度扩充：反差性格、特殊习惯、表达方式与古早戏剧关系素材
    traitExtra: [
      '冷脸萌：表情淡淡，实际很容易害羞','热脸贱：自来熟、嘴欠、爱逗人，熟悉后更放飞','冷脸贱：面无表情地说出最损的话','冷脸撩人：不刻意示好，却总能让人心跳漏拍','热情疯感：情绪外放、行动力强、脑回路跳跃','美强惨：能力出众却总被命运和处境为难','外乖内坏：看似无害，心里自有算盘','外凶内软：看起来难接近，实际很容易心软','阴间系：审美和思路清奇，行为常出人意料','阴湿系：沉默敏锐，情绪深而复杂，执念不轻易示人','抽象系：脑回路清奇，常用意想不到的方式解决问题','戏精型：擅长演绎情绪，遇到熟人尤其爱演','端水大师：对所有人都周到，却很少透露真实偏好','反骨型：不喜欢被安排，越被要求越想自己决定','口嫌体正直：嘴上拒绝，行动上总会帮忙','纯爱战神：认定一个人后很难真正放下','表面散漫实则极度认真','表面强势实则很怕被讨厌','看似迟钝其实观察入微','看似圆滑其实原则感极强','温柔但记仇，账本记得清清楚楚','理智清醒却容易在特定的人面前失控','自尊心强但很渴望被肯定','擅长照顾别人却不会照顾自己','喜欢热闹但社交后需要长时间独处','社交高手但对亲密关系笨拙','高冷只是慢热，不擅长主动开启话题','有强烈胜负欲但输赢后都装作无所谓','爱逞强，越难受越说没事','对外人礼貌，对熟人完全不客气','有点小恶趣味，喜欢观察别人反应','浪漫主义却习惯用现实理由掩饰','看似玩世不恭，实际责任感很重','容易吃醋但不承认','擅长撒娇却只对极少数人使用','习惯先自嘲，避免别人看穿在意之处','控制感强，遇到计划外事件会明显不自在','拥有强烈好奇心，容易被冷门事物吸引','情绪表达笨拙，但共情能力很强','外向健谈，真正重要的事反而沉默','表面佛系，内心胜负欲惊人','看似胆大，其实怕被抛下','看似脆弱，关键时刻异常坚韧','习惯把委屈转化成玩笑','喜欢掌控节奏，却会为某个人让步','有距离感但并不冷漠','自我要求过高，难以接受失误','对小事随便，对承诺极其认真','有点坏心眼但懂得分寸','情感浓度高，表达方式却很克制'
    ],
    habitsExtra: [
      '紧张时反复整理袖口、衣角或桌面','说谎时反而会变得格外礼貌','不高兴时开始收拾周围物品','会记住别人随口说过的小事，并在很久以后提起','习惯给熟人取只有自己会用的奇怪绰号','明明很在意，却故意隔一阵才回复','收藏票根、包装纸、旧标签等不起眼的小东西','独处时会提前模拟可能发生的对话','尴尬时突然讲冷笑话转移注意力','习惯观察房间出口和座位安排','思考时会无意识转动戒指或笔','心情不好时整理衣柜或重新排列书架','习惯把重要物品放在固定位置','看到有趣的东西会先拍下来，之后才分享','说到熟悉领域会不自觉讲得很多','不擅长安慰人，但会默默把问题解决','会给常用物品起名字','习惯保存聊天记录或手写便条','困倦时反而话变多','紧张时会反复确认门窗或行程','喜欢把饮料标签完整撕下来','遇到不知如何回应的话题会摸摸耳垂','习惯用反问代替直接表达关心','会在脑中给每个人设计代号','不喜欢浪费，连小纸片也会留着备用','对熟悉路线有自己的固定走法','有一套只有自己懂的物品分类方式','会偷偷练习某人的口头禅或签名式笔迹','收到礼物后会研究很久才舍得使用','情绪复杂时会做重复性的小手工','习惯把真正重要的消息置顶却不回复','喜欢在深夜整理照片和旧文件','遇到喜欢的人会不自觉降低音量','会把不想说的话写进备忘录又删掉','习惯用食物表达关心，却说成顺手买的','看到熟人会先观察对方心情再靠近','喜欢给物品贴标签，连冰箱也不放过','压力大时会异常安静并开始列清单','会记得别人不吃什么，却忘记自己吃过什么'
    ],
    speechStyles: ['说话慢条斯理，偶尔一句话直击重点','习惯用反问回应，不轻易正面表态','嘴欠爱吐槽，但会及时观察对方是否介意','语气礼貌得近乎疏离','熟悉后语速明显变快，话题跳跃','很少说漂亮话，表达直接甚至有些笨拙','喜欢一本正经地讲冷笑话','擅长用轻描淡写掩饰在意','不爱解释，常用行动收尾','说话带一点戏谑，认真时反而很轻声','喜欢给人起外号，称呼变化代表亲疏','情绪越强烈，语气反而越平静','习惯先讲事实，再慢慢透露感受','会用夸张比喻描述日常小事','常把关心包装成提醒或嫌弃'],
    emotionalStyles: ['开心时会变得话多，难过时反而安静','生气时不提高音量，而是变得异常客气','吃醋时会故意转移话题','受到夸奖会装作没听见，之后却记很久','不安时会反复确认对方是否还在','难过时倾向独处，缓过来才解释','情绪来得快，表达直接，消散也快','习惯先压住情绪，独处时才慢慢消化','被关心时容易不知所措','越在意越容易表现得挑剔','习惯把脆弱藏进玩笑里','很少主动求助，但会留下明显求助信号'],
    socialStyles: ['对陌生人礼貌周全，对熟人随意得过分','在人群中负责活跃气氛，散场后需要独处','不主动加入话题，但会记住所有细节','擅长照顾场面，却不擅长接受照顾','喜欢一对一交流，讨厌被多人同时关注','社交时看似游刃有余，实际全靠提前准备','对喜欢的人反而容易变得拘谨','习惯用玩笑试探彼此边界','不喜欢欠人情，会尽快找机会还回去','在人前可靠稳重，私下有很多幼稚爱好'],
    darkTraits: ['有较强的占有欲，但努力尊重对方选择','容易陷入执念，明知不合适仍难以释怀','习惯把关系中的得失记得很清楚','对背叛极度敏感，很难重新建立信任','有控制局面的倾向，失控时会焦虑','擅长隐藏真实情绪，常让人误判想法','道德标准有灰度，会为重要的人破例','不轻易原谅，但也不主动伤害无关的人','容易把愧疚误认为责任','习惯用疏远保护自己，也因此伤到别人','对特定旧事有长期执念','表面已经释怀，实际仍会被细节触发'],
    dramaRelations: ['曾被双方家族拆散的旧识','因一场身份误认而错过多年的人','曾经互相扶持，如今立场对立','被迫联姻后才发现彼此早有旧缘','一方以为自己是替代品，另一方却从未这样看待','曾经救过对方，却被误认为另一个人','因长辈旧怨而被迫保持距离','一纸旧婚约牵出的意外关系','曾经不告而别，如今带着未说完的真相回来','彼此都保存着同一段往事的不同证据','一方隐瞒身份接近，后来产生真实牵挂','曾是最亲密的搭档，却因一次选择决裂','对方曾在低谷时给予帮助，多年后身份逆转','被安排成为对方的监护人或照看者，却发现旧事相连','一场误会让两人分别站在故事的两端','曾经被视为家族污点，如今成为唯一能解决危机的人','对方以为自己被抛弃，实际当年另有隐情','一方记得约定，另一方因故忘记','两人都在替第三个人守着同一个秘密','曾经互相利用，后来只有一方动了真心','旧日竞争对手，如今必须共同守住秘密','对方最信任的人，恰好是自己最不愿面对的人','曾经身份悬殊，如今处境完全倒转','因为遗嘱、旧信或失物重新产生交集','一方曾替另一方承担责任，却从未解释原因'],
    dramaHooks: ['多年前一封未寄出的信突然出现','一份旧档案揭开两人相识的另一版本','被认错的救命恩人其实一直就在身边','一场家族安排让两人不得不重新合作','曾经的承诺在最不合时宜的时候被提起','某件旧物证明当年的告别并非出于本意','一方即将离开，另一方才发现误会多年','身份公开后，双方对过去的理解彻底改变','被隐藏的继承权让旧关系重新浮出水面','一场公开场合的偶遇打破多年平静','双方都以为自己是被替代的那一个','当年看似背叛的决定其实是在承担代价','某个第三人突然回来，带来被隐瞒的真相','一份约定有两个版本，只有一方知道全部','过去的竞争结果影响着现在的合作','两人共同保守的秘密即将被公开','曾经属于对方的物品被转交回来','一个看似普通的名字牵出旧日身份','某段录音或旧照片改变了故事走向','一场误会被澄清时，关系已经发生变化'],
    situations: ['普通工薪家庭','小康家庭','富裕但低调','隐性富裕／世家背景','寄人篱下','被收养','独自打拼','异地独居','长期隐居','流亡在外','自由旅居','经济拮据','家族掌权者','普通学生／初入职场','身份特殊但不公开','生活稳定但关系复杂','表面光鲜、实际负担沉重','拥有资源但缺乏自由']
  };
  const pPick=a=>a[Math.floor(Math.random()*a.length)];
  function personaMakeOne(opts={}){
    const world=opts.world||'现代', identity=opts.identity||'人类';
    const customIdentity=(opts.customIdentity||'').trim(), customJob=(opts.customJob||'').trim();
    const customRelation=(opts.customRelation||'').trim(), customTrait=(opts.customTrait||'').trim();
    const customHabit=(opts.customHabit||'').trim(), customSpeech=(opts.customSpeech||'').trim(), customEmotion=(opts.customEmotion||'').trim(), customSocial=(opts.customSocial||'').trim(), customDark=(opts.customDark||'').trim(), customHook=(opts.customHook||'').trim();
    const gender=opts.gender||'随机';
    let species=identity==='非人类'?(customIdentity||opts.nonhumanType||pPick(personaLibrary.nonhuman)):'人类';
    let role=customJob||pPick(world==='古代'?personaLibrary.ancient:world==='架空'?personaLibrary.fictional:personaLibrary.modern);
    if(identity==='非人类' && /^(动物|猫|狗|兔|鸟|狐狸)/.test(species) && !/成精|化形|人形|拟人/.test(species) && !customJob) role='动物本身的身份与生活状态（不附加人类职业）';
    const relationPool=[...personaLibrary.relations.filter(x=>x!=='自定义关系'),...personaLibrary.relationsExtra,...personaLibrary.dramaRelations];
    const relation=customRelation||pPick(relationPool);
    const trait=customTrait||[pPick([...personaLibrary.traits,...personaLibrary.traitExtra]),pPick(personaLibrary.traitExtra)].filter((v,i,a)=>i===0||v!==a[0]).join('；');
    const meeting=pPick(personaLibrary.meeting), habit=customHabit||[pPick(personaLibrary.habits),pPick(personaLibrary.habitsExtra)].join('；'), value=pPick(personaLibrary.values);
    const speech=customSpeech||pPick(personaLibrary.speechStyles), emotion=customEmotion||pPick(personaLibrary.emotionalStyles), social=customSocial||pPick(personaLibrary.socialStyles), dark=customDark||pPick(personaLibrary.darkTraits);
    const motive=pPick(personaLibrary.motives), conflict=pPick(personaLibrary.conflicts);
    const hook=customHook||pPick([...personaLibrary.hooks,...personaLibrary.hooksExtra,...personaLibrary.dramaHooks]);
    const situation=pPick(personaLibrary.situations);
    const g=gender==='随机'?pPick(['男','女','非二元','不设定']):gender;
    const lines=[`世界观：${world}`,`身份类别：${identity}${identity==='非人类'?'（'+species+'）':''}`];
    if(g!=='不设定')lines.push(`性别：${g}`);
    lines.push(`身份／职业：${role}`,`与角色卡人物的关系：${relation}`,`相识经历：${meeting}`,`性格：${trait}；${speech}；${emotion}；${social}；${dark}`,`行为习惯：${habit}`,`价值观：${value}`,`个人动机：${motive}`,`内在矛盾：${conflict}`,`背景处境：${situation}`,`隐藏剧情：${hook}`);
    const description=lines.join('\n');
    return {id:'persona-'+Date.now()+'-'+Math.random().toString(36).slice(2,8),world,species,gender:g,job:role,relation,trait,hook,status:situation,description,createdAt:new Date().toISOString()};
  }
  let personaSaved=[];try{const v=JSON.parse(W.localStorage.getItem(PERSONA_KEY)||'[]');if(Array.isArray(v))personaSaved=v;}catch(_){}
  // 趋势榜只读取用户确认过的 POST /api/characters/query 第一页，不自动翻页。
  const TREND_CACHE_KEY = 'mufycard_trending_page1_cache_v1';
  let trendCache = null;
  let trendRescanning = false;
  const TREND_COUNT_KEY = 'mufycard_trend_count_v1';
  const TREND_COUNT_OPTIONS = [16, 32, 48, 64, 96, 160];
  void persistentReadAsync(TREND_COUNT_KEY).then(v => { try { if (v && !W.localStorage.getItem(TREND_COUNT_KEY)) W.localStorage.setItem(TREND_COUNT_KEY, String(v)); } catch (_) {} }).catch(() => {});
  function trendScanCount() { let n = 16; try { n = Number(W.localStorage.getItem(TREND_COUNT_KEY)) || 16; } catch (_) {} return TREND_COUNT_OPTIONS.includes(n) ? n : 16; }
  const trendSelectedIds = new Set();
  try { const saved = JSON.parse(W.localStorage.getItem(TREND_CACHE_KEY) || 'null'); if (saved && Array.isArray(saved.items)) trendCache = saved; } catch (_) {}
  function renderTrendInline() {
    const items = Array.isArray(trendCache?.items) ? trendCache.items : [];
    listContainer.innerHTML = ''; listContainer.classList.remove('archive-list');
    // 4.2.7：趋势榜单独重新扫描（只读趋势榜，不会重扫角色卡）。
    const bar=document.createElement('div'); bar.style.cssText='display:flex;align-items:center;gap:8px;padding:7px 9px;border-bottom:1px solid var(--border)';
    bar.innerHTML=`<select data-trend-count aria-label="扫描前多少个" style="flex:0 0 auto;font-size:16px;height:32px;padding:0 6px;border:1px solid #6558a5;border-radius:7px;background:#22222c;color:#fff">${TREND_COUNT_OPTIONS.map(n=>`<option value="${n}" ${n===trendScanCount()?'selected':''}>前 ${n}</option>`).join('')}</select><button type="button" data-trend-rescan style="flex:0 0 auto;border:1px solid #6558a5;border-radius:7px;background:#3b326c;color:#fff;padding:6px 10px;font-size:12px">${trendRescanning?'正在扫描…':'↻ 重新扫描趋势榜'}</button><span style="flex:1;min-width:0;color:var(--dim);font-size:11px;overflow-wrap:anywhere">${items.length?`前 ${items.length} 个角色 · 更新于 ${escapeHtml(new Date(trendCache.savedAt).toLocaleString())}`:'还没有趋势榜数据'}</span>`;
    const rescanBtn=bar.querySelector('[data-trend-rescan]'); rescanBtn.disabled=trendRescanning;
    const countSel=bar.querySelector('[data-trend-count]'); countSel.disabled=trendRescanning; countSel.onchange=()=>{ try{ W.localStorage.setItem(TREND_COUNT_KEY,countSel.value); }catch(_){} void persistentWrite(TREND_COUNT_KEY,countSel.value); };
    rescanBtn.onclick=async()=>{ if(trendRescanning)return; trendRescanning=true; rescanBtn.disabled=true; rescanBtn.textContent='正在扫描…';
      const before=trendCache?.savedAt; try{ await scanTrendFirstPage(true); }finally{ trendRescanning=false; }
      if(trendCache?.savedAt && trendCache.savedAt!==before) showToast(`趋势榜已更新：${trendCache.items.length} 个角色。`,'ok'); else showToast('趋势榜扫描失败，请稍后再试。','err');
      if(activeRoleFilter==='trending') renderTrendInline(); };
    listContainer.appendChild(bar);
    if (!items.length) { const empty=document.createElement('div'); empty.style.cssText='text-align:center;color:#aaa6bb;padding:24px 10px;font-size:12px'; empty.textContent='选好扫描前多少个，再点「重新扫描趋势榜」。'; listContainer.appendChild(empty); return; }
    items.forEach((item,index)=>{ const holder=document.createElement('div'); holder.innerHTML=renderTrendCard(item,index); listContainer.appendChild(holder.firstElementChild); });
    bindTrendCardActions(listContainer);
    updateSelectVisibleButtonLabel(); updateRoleBulkButtonState();
  }

  function bindTrendCardActions(root) {
    root.querySelectorAll('[data-trend-select]').forEach(box=>box.addEventListener('change',()=>{
      const id=String(box.dataset.trendSelect||''); if(box.checked)trendSelectedIds.add(id);else trendSelectedIds.delete(id);
      updateSelectVisibleButtonLabel(); updateRoleBulkButtonState();
    }));
    root.querySelectorAll('[data-trend-star]').forEach(button=>button.addEventListener('click',async()=>{
      const item=trendCache?.items?.find(x=>String(x.characterId)===String(button.dataset.trendStar));
      if(item) await toggleTrendFavorite(item,button);
      updateRoleBulkButtonState();
    }));
  }

  // 趋势榜与普通扫描列表共用 scannedRoles 的收藏状态。
  // 新的趋势榜角色收藏成功后也加入扫描缓存，使其立即出现在「收藏未聊」中；
  // 已存在的角色只更新 isFav，不覆盖聊天记录、存档或其他扫描信息。
  function syncTrendFavoriteToScannedRole(item, target) {
    const id = String(item?.characterId ?? item?.id ?? '');
    if (!id) return null;
    let role = scannedRoles.find(row => String(row.id ?? row.characterId) === id);
    if (!role && target) {
      role = {
        id,
        name: String(item.name || '未命名角色'),
        url: `https://chat.mufy.ai/chat?roleId=${encodeURIComponent(id)}`,
        authorName: String(item.creatorName || '未知作者'),
        authorId: String(item.creatorId || ''),
        tags: Array.isArray(item.tags) ? item.tags.map(String) : [],
        isFav: true,
        lastSessionId: null,
        hasChatHistory: false,
        maskId: null,
        maskName: '无面具',
        // 趋势榜是网站实时返回的公开卡，链接一定有效；详情（面具等）留到下次扫描补齐。
        linkStatus: 'active',
        _detailScanned: false,
        _fromTrend: true
      };
      scannedRoles.push(role);
    } else if (role) {
      role.isFav = !!target;
      if ((!role.name || role.name === '未命名') && item.name) role.name = String(item.name);
      if ((!role.authorName || role.authorName === '未知作者') && item.creatorName) role.authorName = String(item.creatorName);
      if ((!Array.isArray(role.tags) || !role.tags.length) && Array.isArray(item.tags)) role.tags = item.tags.map(String);
    }
    return role;
  }

  async function persistTrendFavoriteSync() {
    try { W.localStorage.setItem(TREND_CACHE_KEY, JSON.stringify(trendCache)); } catch (e) { console.error('[MufyCard] 保存趋势榜收藏状态失败', e); }
    await saveScanCache();
    updateReport();
    populateAuthorSelect();
    updateRoleBulkButtonState();
    if (activeRoleFilter !== 'trending') renderFilteredRoles();
  }

  async function toggleTrendFavorite(item, button) {
    if(button.disabled)return;
    const target=!item.isFav; button.disabled=true;
    try{
      await apiRequest('/api/characters/follow','POST',{characterId:item.characterId,isFavorite:target});
      item.isFav=target;
      syncTrendFavoriteToScannedRole(item, target);
      await persistTrendFavoriteSync();
      button.classList.toggle('is-fav',target); button.textContent=target?'★':'☆'; button.setAttribute('aria-label',target?'取消收藏':'收藏');
      showToast(target?`「${item.name}」已收藏，并已同步到「收藏未聊/收藏已聊」统计。`:`已取消收藏「${item.name}」，扫描列表已同步。`,'ok');
    }catch(error){showToast(`「${item.name}」收藏失败：${error?.message||error}`,'err');}
    finally{button.disabled=false;}
  }

  function openTrendPage() {
    wardrobeView = 'trend';
    renderTrendPage();
  }

  function renderTrendPage(message = '') {
    const page = panel.querySelector('#wardrobe-page');
    ['roles-toolbar','archive-toolbar','mask-toolbar','list-container'].forEach(id => panel.querySelector('#'+id).style.display='none');
    panel.querySelector('#more-page').classList.remove('active');
    page.classList.add('active');
    panel.querySelectorAll('.tab-btn').forEach(b => b.classList.toggle('active', b.id === 'tab-more'));
    const items = Array.isArray(trendCache?.items) ? trendCache.items : [];
    const savedAt = trendCache?.savedAt ? new Date(trendCache.savedAt).toLocaleString() : '尚未扫描';
    page.innerHTML = `<div class="wardrobe-head"><button id="trend-back" type="button">← 返回</button><strong>📈 趋势榜</strong><span aria-hidden="true"></span></div>
      <div class="trend-toolbar"><button id="trend-scan" type="button">↻ 扫描第一页</button><span class="trend-summary" id="trend-summary">${items.length ? `已缓存 ${items.length} / ${Number(trendCache.total)||'未知'} 条` : '尚未获取趋势榜数据'}</span></div>
      <div class="status" id="trend-status" style="padding:6px 9px">${escapeHtml(message || (items.length ? `上次扫描：${savedAt} · 仅保存第一页` : '点击「扫描第一页」读取趋势榜前 16 个角色。'))}</div>
      <div class="trend-list" id="trend-list">${items.length ? items.map(renderTrendCard).join('') : '<div style="text-align:center;color:#aaa6bb;padding:28px 10px;font-size:12px">暂无趋势榜缓存，点击上方按钮开始扫描。</div>'}</div>`;
    page.querySelector('#trend-back').onclick = showMorePage;
    page.querySelector('#trend-scan').onclick = scanTrendFirstPage;
    const trendList=page.querySelector('#trend-list'); if(items.length && trendList){ bindTrendCardActions(trendList); }
  }

  // 趋势榜复用普通扫描角色卡的 row / row-top / role-title-wrap / role-select / role-name / fav-btn / row-meta / role-tags 结构；仅省略趋势榜不需要的面具、链接和链接状态，不单独增加头像或收藏操作栏。
  function renderTrendCard(item) {
    const id = String(item.characterId || item.id || '');
    const name = String(item.name || '未命名角色');
    const isFav = Boolean(item.isFav);
    const tags = Array.isArray(item.tags) && item.tags.length
      ? `<div class="role-tags">${item.tags.map(tag => `<span class="role-tag">${escapeHtml(tag)}</span>`).join('')}</div>`
      : '';
    return `<div class="row"><div class="row-top"><div class="role-title-wrap"><input class="role-select" type="checkbox" data-trend-select="${escapeHtml(id)}" aria-label="选择角色 ${escapeHtml(name)}" ${trendSelectedIds.has(id) ? 'checked' : ''}><span class="role-name">${escapeHtml(name)}</span></div><button type="button" class="fav-btn ${isFav ? 'is-fav' : ''}" data-trend-star="${escapeHtml(id)}" aria-label="${isFav ? '取消收藏' : '收藏'}">${isFav ? '★' : '☆'}</button></div><div class="row-meta"><div>作者：${escapeHtml(item.creatorName || '未知作者')}</div>${tags}</div></div>`;
  }

  async function scanTrendFirstPage(background = false) {
    const page = panel.querySelector('#wardrobe-page');
    const button = page?.querySelector('#trend-scan');
    const status = page?.querySelector('#trend-status');
    const list = page?.querySelector('#trend-list');
    if (!background && (!button || !status || !list)) return;
    if (button && !background) { button.disabled = true; button.textContent = '正在扫描…'; }
    if (status && !background) status.textContent = `正在读取趋势榜前 ${trendScanCount()} 个…`;
    try {
      // 4.4.0：可以选扫描趋势榜前多少个；每页 16 个，按需翻页，翻页之间稍等一下避免限流。
      const want = trendScanCount();
      let result = null; const rows = []; const seenIds = new Set();
      for (let pageNum = 1; rows.length < want && pageNum <= Math.ceil(want / 16) + 1; pageNum++) {
        if (pageNum > 1) { await new Promise(r => setTimeout(r, 500)); if (status && !background) status.textContent = `正在读取趋势榜第 ${pageNum} 页…（已拿到 ${rows.length} 个）`; }
        result = await apiRequest('/api/characters/query', 'POST', {
          pageNum, pageSize: 16, sortBy: 'trending', genderText: '全性别', tags: [], search: '', showNsfw: false
        });
        const pageRows = Array.isArray(result?.data) ? result.data : [];
        for (const item of pageRows) { const cid = String(item?.characterId || ''); if (cid && seenIds.has(cid)) continue; if (cid) seenIds.add(cid); rows.push(item); if (rows.length >= want) break; }
        if (!pageRows.length || !result?.hasNext) break;
      }
      if (!rows.length) throw new Error('接口请求成功，但没有返回角色列表。');
      trendCache = {
        page: Number(result.page || 1), pageSize: Number(result.pageSize || 16), total: Number(result.total || rows.length), hasNext: Boolean(result.hasNext), savedAt: new Date().toISOString(),
        items: rows.map(item => ({ characterId:String(item.characterId||''), name:String(item.name||'未命名角色'), description:String(item.description||''), creatorId:String(item.creatorId||''), creatorName:String(item.creatorName||'未知作者'), avatarUrl:String(item.avatarUrl||''), backgroundUrl:String(item.backgroundUrl||''), totalChats:Number(item.totalChats||0), totalLikes:Number(item.totalLikes||0), totalFollowers:Number(item.totalFollowers||0), totalShares:Number(item.totalShares||0), tags:Array.isArray(item.tags)?item.tags.map(String):[], isFav:Boolean(item.isFollowed ?? item.isFavorite ?? item.isFav ?? false), updatedAt:String(item.updatedAt||'') }))
      };
      W.localStorage.setItem(TREND_CACHE_KEY, JSON.stringify(trendCache));
      updateReport();
      if (activeRoleFilter === 'trending') renderTrendInline();
      if (status && !background) status.textContent = `扫描完成：获取前 ${rows.length} 个（共 ${trendCache.total} 个）。`;
      if (!background) showToast(`趋势榜扫描完成，共获取 ${rows.length} 个角色。`, 'ok');
      else console.info(`[MufyCard] 随角色卡扫描同步读取趋势榜第一页：${rows.length} 条`);
    } catch (error) {
      console.error('[MufyCard] 趋势榜第一页扫描失败：', error);
      if (status && !background) status.textContent = `扫描失败：${error?.message || error}`;
      if (!background) showToast(`趋势榜扫描失败：${error?.message || error}`, 'err');
    } finally {
      if (button && !background) { button.disabled = false; button.textContent = '↻ 重新扫描第一页'; }
    }
  }

  function openPersonaPage(){renderPersonaPage();}
  function renderPersonaPage(){
    const page=panel.querySelector('#wardrobe-page');
    ['roles-toolbar','archive-toolbar','mask-toolbar','list-container'].forEach(id=>panel.querySelector('#'+id).style.display='none');
    panel.querySelector('#more-page').classList.remove('active');page.classList.add('active');
    panel.querySelectorAll('.tab-btn').forEach(b=>b.classList.toggle('active',b.id==='tab-more'));
    const field='background:#252033;color:#eee9fb;border:1px solid #65558f;border-radius:7px';
    page.innerHTML=`<div class="wardrobe-head"><button id="persona-back" type="button">← 返回</button><strong>🎭 人设灵感</strong><button id="persona-generate" type="button">生成灵感</button></div>
      <div class="persona-wrap" style="padding:11px;display:grid;gap:10px;overflow:auto;min-height:0;flex:1;color:var(--fg)">
        <div class="persona-field"><label>世界观</label><select id="persona-world" style="${field};width:100%;padding:9px;margin-top:5px"><option>现代</option><option>古代</option><option>架空</option><option>自定义</option></select><input id="persona-world-custom" placeholder="输入自定义世界观" style="${field};display:none;box-sizing:border-box;width:100%;padding:9px;margin-top:6px"></div>
        <div class="persona-field"><label>身份类别</label><select id="persona-identity" style="${field};width:100%;padding:9px;margin-top:5px"><option>人类</option><option>非人类</option></select></div>
        <div class="persona-field" id="persona-nonhuman-wrap" style="display:none"><label>具体是什么非人类</label><select id="persona-nonhuman" style="${field};width:100%;padding:9px;margin-top:5px"><option>动物</option><option>拟人动物</option><option>灵物</option><option>精灵</option><option>神明或神使</option><option>人造生命</option><option>AI意识体</option><option>其他</option></select><input id="persona-nonhuman-custom" placeholder="没有合适选项？自定义填写" style="${field};display:none;box-sizing:border-box;width:100%;padding:9px;margin-top:6px"></div>
        <div class="persona-field"><label>性别</label><select id="persona-gender" style="${field};width:100%;padding:9px;margin-top:5px"><option>随机</option><option>男</option><option>女</option><option>非二元</option><option>不设定</option></select></div>
        <div class="persona-field"><label>身份／职业（可自定义）</label><input id="persona-job" placeholder="留空则按世界观随机；也可输入具体身份或职业" style="${field};box-sizing:border-box;width:100%;padding:9px;margin-top:5px"></div>
        <div class="persona-field"><label>与角色卡人物的关系（重点）</label><select id="persona-relation" style="${field};width:100%;padding:9px;margin-top:5px"><option value="">随机关系</option>${[...personaLibrary.relations,...(personaLibrary.relationsExtra||[]),...(personaLibrary.dramaRelations||[])].map(x=>`<option>${escapeHtml(x)}</option>`).join('')}</select><input id="persona-relation-custom" placeholder="也可以自定义关系，例如：对方的秘密债主" style="${field};box-sizing:border-box;width:100%;padding:9px;margin-top:6px"></div>
        <div class="persona-field"><label>性格（可自定义）</label><select id="persona-trait" style="${field};width:100%;padding:9px;margin-top:5px"><option value="">随机性格</option>${[...personaLibrary.traits,...(personaLibrary.traitExtra||[])].map(x=>`<option>${escapeHtml(x)}</option>`).join('')}</select><input id="persona-trait-custom" placeholder="自定义性格；填写后优先采用" style="${field};box-sizing:border-box;width:100%;padding:9px;margin-top:6px"></div>
        <div class="persona-field"><label>生成数量</label><select id="persona-count" style="${field};width:100%;padding:9px;margin-top:5px"><option>1</option><option>3</option><option>5</option></select></div>
        <button id="persona-open-advanced" type="button" style="width:100%;padding:10px;background:#302747;color:#eee9fb;border:1px solid #65558f;border-radius:7px">高级自定义 · 更多人设细节　⌄</button>
        <div id="persona-results" style="display:grid;gap:9px"></div>
      </div>
      <style>.persona-wrap button{background:#302747!important;color:#eee9fb!important;border:1px solid #65558f!important;border-radius:7px;padding:7px 10px;box-shadow:none!important}.persona-wrap input,.persona-wrap select{font-size:13px;outline:none}.persona-wrap input::placeholder{color:#a99fbe}.persona-wrap .persona-card{background:#211d2d;border:1px solid #51486f;border-radius:9px;padding:10px}.persona-wrap .persona-card pre{white-space:pre-wrap;overflow-wrap:anywhere;font:12px/1.65 inherit;color:#e6e0f5;margin:8px 0}.persona-advanced-shade{position:absolute;inset:0;z-index:30;background:rgba(10,8,16,.78);display:flex;align-items:center;justify-content:center;padding:14px;box-sizing:border-box}.persona-advanced-box{width:min(100%,460px);max-height:88%;overflow:auto;background:#211d2d;border:1px solid #65558f;border-radius:11px;padding:13px;color:#eee9fb;display:grid;gap:10px;box-sizing:border-box}.persona-advanced-box input{${field};box-sizing:border-box;width:100%;padding:9px;margin-top:5px;font-size:13px}.persona-advanced-box label{font-size:12px;color:#d9cff5}.persona-advanced-actions{display:flex;justify-content:flex-end;gap:7px;position:sticky;bottom:0;background:#211d2d;padding-top:5px}</style>`;
    const identitySel=page.querySelector('#persona-identity'),nhWrap=page.querySelector('#persona-nonhuman-wrap'),nhSel=page.querySelector('#persona-nonhuman'),nhCustom=page.querySelector('#persona-nonhuman-custom'),worldSel=page.querySelector('#persona-world'),worldCustom=page.querySelector('#persona-world-custom');
    identitySel.onchange=()=>nhWrap.style.display=identitySel.value==='非人类'?'block':'none';
    nhSel.onchange=()=>nhCustom.style.display=nhSel.value==='其他'?'block':'none';
    worldSel.onchange=()=>worldCustom.style.display=worldSel.value==='自定义'?'block':'none';
    let advanced={habit:'',speech:'',emotion:'',social:'',dark:'',hook:''};
    page.querySelector('#persona-open-advanced').onclick=()=>{
      if(page.querySelector('.persona-advanced-shade'))return;
      const shade=document.createElement('div');shade.className='persona-advanced-shade';
      shade.innerHTML=`<section class="persona-advanced-box"><div style="display:flex;align-items:center;justify-content:space-between"><strong style="font-size:14px">高级自定义 · 更多人设细节</strong><button type="button" data-close>✕</button></div><div style="font-size:11px;color:#aaa0bf;line-height:1.5">只填写想指定的项目即可；留空的项目会照常随机生成。关闭后直接生成即可。</div>
        <div><label>特殊行为习惯</label><input data-key="habit" placeholder="例如：紧张时反复整理袖口；收藏旧票根" value="${escapeHtml(advanced.habit)}"></div>
        <div><label>说话方式</label><input data-key="speech" placeholder="例如：冷脸说冷笑话；习惯用反问表达关心" value="${escapeHtml(advanced.speech)}"></div>
        <div><label>情绪表达方式</label><input data-key="emotion" placeholder="例如：越生气越礼貌；被夸会装作没听见" value="${escapeHtml(advanced.emotion)}"></div>
        <div><label>社交模式</label><input data-key="social" placeholder="例如：对外人礼貌，对熟人嘴欠" value="${escapeHtml(advanced.social)}"></div>
        <div><label>阴暗面／执念／性格缺陷</label><input data-key="dark" placeholder="例如：自尊心强、难以释怀旧事" value="${escapeHtml(advanced.dark)}"></div>
        <div><label>隐藏剧情／狗血钩子</label><input data-key="hook" placeholder="例如：多年误会、身份错认、旧约重逢" value="${escapeHtml(advanced.hook)}"></div>
        <div class="persona-advanced-actions"><button type="button" data-cancel>取消</button><button type="button" data-save>保存设置</button></div></section>`;
      page.appendChild(shade);
      const close=()=>shade.remove();
      shade.querySelector('[data-close]').onclick=close;shade.querySelector('[data-cancel]').onclick=close;
      shade.querySelector('[data-save]').onclick=()=>{shade.querySelectorAll('[data-key]').forEach(input=>advanced[input.dataset.key]=input.value.trim());close();showToast('高级自定义已保存；未填写的项目仍会随机生成。','ok');};
      shade.addEventListener('click',e=>{if(e.target===shade)close();});
    };
    const draw=()=>{
      const world=worldSel.value==='自定义'?(worldCustom.value.trim()||'架空'):worldSel.value;
      const opts={world,identity:identitySel.value,nonhumanType:nhSel.value,customIdentity:nhCustom.value,gender:page.querySelector('#persona-gender').value,customJob:page.querySelector('#persona-job').value,customRelation:page.querySelector('#persona-relation-custom').value||page.querySelector('#persona-relation').value,customTrait:page.querySelector('#persona-trait-custom').value||page.querySelector('#persona-trait').value,customHabit:advanced.habit,customSpeech:advanced.speech,customEmotion:advanced.emotion,customSocial:advanced.social,customDark:advanced.dark,customHook:advanced.hook};
      const results=Array.from({length:Number(page.querySelector('#persona-count').value)},()=>personaMakeOne(opts));
      const box=page.querySelector('#persona-results');
      const render=()=>{box.innerHTML=results.map((x,i)=>`<article class="persona-card"><strong>${escapeHtml(x.world)} · ${escapeHtml(x.species)}</strong><pre>${escapeHtml(x.description)}</pre><div style="display:flex;gap:6px;flex-wrap:wrap"><button type="button" data-save="${i}">保存到面具</button><button type="button" data-copy="${i}">复制</button><button type="button" data-reroll="${i}">重新生成</button></div></article>`).join('');
        box.querySelectorAll('[data-save]').forEach(btn=>btn.onclick=async()=>{const v=results[Number(btn.dataset.save)];localMasks.unshift({remark:'人设灵感',maskName:'人设灵感',gender:v.gender,description:v.description,favorite:'',command:'',localId:`local-${Date.now()}-${Math.random().toString(36).slice(2,7)}`,source:'local',createdAt:new Date().toISOString()});if(await saveLocalMasks())showToast('已保存到本地面具。','ok');});
        box.querySelectorAll('[data-copy]').forEach(btn=>btn.onclick=()=>copyText(results[Number(btn.dataset.copy)].description).then(()=>showToast('人设灵感已复制。','ok')));
        box.querySelectorAll('[data-reroll]').forEach(btn=>btn.onclick=()=>{const i=Number(btn.dataset.reroll);results[i]=personaMakeOne(opts);render();});};render();
    };
    page.querySelector('#persona-back').onclick=showMorePage;page.querySelector('#persona-generate').onclick=draw;
  }

  function archiveUrl(role, archive) {
    const url = new URL('/chat', location.origin);
    url.searchParams.set('roleId', String(role.id));
    const sessionId = archive?.sourceSessionId || archive?.sessionId || '';
    if (sessionId) url.searchParams.set('sessionId', String(sessionId));
    return url.href;
  }

  async function loadArchivesForRole(role) {
    const id = String(role.id);
    if (archiveLoadingIds.has(id)) return;
    archiveLoadingIds.add(id);
    renderArchivePage();
    try {
      const data = await apiRequest(`/api/sessions/query_archives?characterId=${encodeURIComponent(id)}`);
      const rows = Array.isArray(data) ? data : (Array.isArray(data?.data) ? data.data : (Array.isArray(data?.data?.data) ? data.data.data : []));
      archiveCache.set(id, rows);
      const scannedRole = scannedRoles.find(item => String(item.id) === id);
      if (scannedRole && rows.length > 0) { scannedRole.hasChatHistory = true; scannedRole.archiveCount = rows.length; saveScanCache(); updateReport(); renderFilteredRoles(); }
      expandedArchiveIds.add(id);
      saveArchiveCache();
      showToast(`「${role.name}」读取到 ${rows.length} 条存档。`);
    } catch (e) {
      // 失败状态只保留在当前页面，不写入持久缓存，避免把登录失败当成已缓存结果。
      archiveCache.set(id, { error: e?.message || String(e) });
      expandedArchiveIds.add(id);
      showToast(`读取「${role.name}」存档失败：${e?.message || e}`, 'err');
    } finally {
      archiveLoadingIds.delete(id);
      renderArchivePage();
    }
  }

  // ================= 4.2.7：角色存档单独扫描 + 聊天记录实时搜索（接口：/api/dialogs/query） =================
  // 每条消息：{ dialogsId, content:[{type:'text', text}], createdTime, sessionId, characterId, role:'user'|'assistant' }
  const ROUNDS_KEY = `mufycard_rounds_v1_${ACCOUNT_CACHE_ID}`, ARCHIVE_ROLES_KEY = `mufycard_archive_roles_v1_${ACCOUNT_CACHE_ID}`, ROUNDS_SORT_KEY = 'mufycard_rounds_sort_v1', ROLE_SORT_KEY = 'mufycard_role_sort_v1';
  let roleSort = 'default';
  // 按轮数排序；没有轮数的卡放在最后，并保持原来的相对顺序。
  function sortRolesByRounds(list, mode) {
    if (mode !== 'desc' && mode !== 'asc') return list;
    const dir = mode === 'desc' ? -1 : 1, total = r => { const v = roundsCache[String(r.id)]; return v && !v.error && Number.isFinite(v.total) ? v.total : null; };
    return list.map((r, i) => [r, i]).sort((a, b) => { const x = total(a[0]), y = total(b[0]); if (x == null && y == null) return a[1] - b[1]; if (x == null) return 1; if (y == null) return -1; return (x - y) * dir || a[1] - b[1]; }).map(p => p[0]);
  }
  let roundsCache = {}; let roundsSort = 'default';
  const roundsJob = { running: false, cancel: false, current: '' };
  try { const raw = W.localStorage.getItem(ROUNDS_KEY); if (raw) roundsCache = JSON.parse(raw) || {}; } catch (_) {}
  void persistentReadAsync(ROUNDS_KEY, null).then(raw => { try { const v = raw ? JSON.parse(raw) : null; if (v && typeof v === 'object') { roundsCache = { ...v, ...roundsCache }; if (activeTab === 'archives') renderArchivePage(); } } catch (_) {} });
  function saveRoundsCache() { const raw = JSON.stringify(roundsCache); try { W.localStorage.setItem(ROUNDS_KEY, raw); } catch (_) {} void persistentWrite(ROUNDS_KEY, raw); }
  function archiveSessionId(archive) { return String(archive?.sourceSessionId || archive?.sessionId || '').trim(); }
  // 「扫描存档」自己读到的聊天列表（不依赖角色卡扫描）。
  let archiveRoles = [];
  try { const raw = W.localStorage.getItem(ARCHIVE_ROLES_KEY); if (raw) archiveRoles = JSON.parse(raw) || []; } catch (_) {}
  void persistentReadAsync(ARCHIVE_ROLES_KEY, null).then(raw => { try { const v = raw ? JSON.parse(raw) : null; if (Array.isArray(v) && v.length > archiveRoles.length) { archiveRoles = v; if (activeTab === 'archives') renderArchivePage(); } } catch (_) {} });
  function saveArchiveRoles() { const raw = JSON.stringify(archiveRoles); try { W.localStorage.setItem(ARCHIVE_ROLES_KEY, raw); } catch (_) {} void persistentWrite(ARCHIVE_ROLES_KEY, raw); }
  // 存档页显示：角色卡扫描里聊过的卡 + 「扫描存档」读到的卡（同一张卡只出现一次，以角色卡扫描的信息为准）。
  function archiveRoleUniverse() {
    const map = new Map();
    for (const r of scannedRoles) if (r._detailScanned || r.lastSessionId || roleHasChatHistory(r)) map.set(String(r.id), r);
    for (const r of archiveRoles) { const id = String(r.id); const known = map.get(id); if (!known) map.set(id, r); else if (!known.lastSessionId && r.lastSessionId) known.lastSessionId = r.lastSessionId; }
    return [...map.values()];
  }
  function archiveVisibleRoles() {
    const query = String(panel.querySelector('#archive-search')?.value || '').trim().toLocaleLowerCase();
    const roles = archiveRoleUniverse().filter(r => (!query || String(r.name || '').toLocaleLowerCase().includes(query) || String(r.authorName || '').toLocaleLowerCase().includes(query)));

    if (roundsSort === 'name') return [...roles].sort((a, b) => String(a.name || '').localeCompare(String(b.name || ''), 'zh-Hans-CN'));
    return roles;
  }
  // 简单限速：同时最多 3 个请求；被限流时等一会儿再试。
  // 同时最多 3 个请求、每个请求至少间隔 120ms；被限流时等待加倍（3、6、12、24 秒）再试。
  let dialogActive = 0, dialogLastStart = 0, dialogCooldownUntil = 0;
  async function dialogApi(path) {
    for (;;) {
      const now = Date.now();
      if (dialogActive < 3 && now >= dialogCooldownUntil && now - dialogLastStart >= 120) break;
      await sleep(Math.max(40, Math.min(1000, Math.max(dialogCooldownUntil - now, 120 - (now - dialogLastStart)))));
    }
    dialogActive++; dialogLastStart = Date.now();
    try {
      for (let attempt = 0; ; attempt++) {
        try { return await apiRequest(path); }
        catch (e) {
          const msg = String(e?.message || e);
          if (attempt < 3 && /429|频繁|too many|HTTP 50[23]|timeout|超时|Failed to fetch|NetworkError|Load failed/i.test(msg)) {
            const wait = 3000 * Math.pow(2, attempt); dialogCooldownUntil = Math.max(dialogCooldownUntil, Date.now() + wait);
            await sleep(wait); continue;
          }
          if (/HTTP 401|code=401/i.test(msg) && attempt < 1) { authToken = ''; scanStoredAuth(); await sleep(800); continue; }
          throw e;
        }
      }
    } finally { dialogActive--; }
  }
  // 失败原因归类（搜索结果里统计显示）。
  function dialogFailReason(e) {
    const m = String(e?.message || e);
    if (/HTTP 404|code=404|不存在|not found/i.test(m)) return '会话不存在（已跳过）';
    if (/429|频繁|too many/i.test(m)) return '被网站限流（HTTP 429）';
    if (/HTTP 401|HTTP 403|code=401|code=403|登录/i.test(m)) return '登录凭证失效（HTTP 401/403）';
    if (/HTTP 5\d\d|code=5\d\d/i.test(m)) return `服务器错误（${(m.match(/HTTP 5\d\d|code=5\d\d/) || ['5xx'])[0]}）`;
    if (/Failed to fetch|NetworkError|Load failed|timeout|超时/i.test(m)) return '网络中断或超时';
    return '其他：' + m.slice(0, 40);
  }
  let lastChatSearchSummary = null;
  function dialogUrl(roleId, sessionId, pageNum, pageSize) {
    return `/api/dialogs/query?sessionId=${encodeURIComponent(sessionId)}&pageNum=${pageNum}&pageSize=${pageSize}&characterId=${encodeURIComponent(roleId)}`;
  }
  async function sessionMessageTotal(roleId, sessionId) {
    const data = await dialogApi(dialogUrl(roleId, sessionId, 1, 1));
    const total = Number(data?.total ?? data?.data?.total);
    return Number.isFinite(total) ? total : (Array.isArray(data?.data) ? data.data.length : 0);
  }
  async function ensureArchivesLoaded(role) {
    const id = String(role.id);
    const cached = archiveCache.get(id);
    if (Array.isArray(cached)) return cached;
    const data = await dialogApi(`/api/sessions/query_archives?characterId=${encodeURIComponent(id)}`);
    const rows = Array.isArray(data) ? data : (Array.isArray(data?.data) ? data.data : (Array.isArray(data?.data?.data) ? data.data.data : []));
    archiveCache.set(id, rows); saveArchiveCache();
    return rows;
  }
  // ---- 存档对应的会话：存档对象里哪个 ID 字段才能读到这段聊天，网站没说明，所以逐个试：
  //      能读到最多消息的那个就是；试出来后记住字段名，之后的存档直接用（读不到再重新试）。
  const ARCHIVE_FIELD_KEY = 'mufycard_archive_session_field_v1';
  let learnedArchiveField = ''; try { learnedArchiveField = W.localStorage.getItem(ARCHIVE_FIELD_KEY) || ''; } catch (_) {}
  const archiveFieldVotes = {};
  const ARCHIVE_ID_EXCLUDE = /^(character|user|creator|author|mask|model|modeltemplate|owner|account|commentator|folder)_?id$/i;
  function archiveIdCandidates(archive) {
    const out = [], seen = new Set();
    for (const [k, v] of Object.entries(archive || {})) {
      if (!/id$/i.test(k) || ARCHIVE_ID_EXCLUDE.test(k)) continue;
      if (v == null || typeof v === 'object') continue;
      const value = String(v).trim(); if (!value || seen.has(value)) continue;
      seen.add(value); out.push({ field: k, value });
    }
    return out;
  }
  const resolvedArchiveSessions = new Map(); // 候选 ID 组合 -> {sessionId, field, total}
  // notOwn：和当前对话相同、或被多个存档共用的 ID（那是「从哪个会话存出来的」，不是存档自己的会话）。
  async function resolveArchiveSession(roleId, archive, notOwn = new Set()) {
    const all = archiveIdCandidates(archive); if (!all.length) return null;
    const own = all.filter(c => !notOwn.has(c.value));
    const cands = own.length ? own : all;
    const key = roleId + '|' + cands.map(c => c.value).join(',');
    if (resolvedArchiveSessions.has(key)) return resolvedArchiveSessions.get(key);
    const probe = async c => { try { return await sessionMessageTotal(roleId, c.value); } catch (_) { return -1; } };
    let best = null;
    const learned = learnedArchiveField && cands.find(c => c.field === learnedArchiveField);
    if (learned) { const t = await probe(learned); if (t > 0) best = { sessionId: learned.value, field: learned.field, total: t }; }
    if (!best) {
      for (const c of cands) { const t = await probe(c); if (t > (best?.total ?? 0)) best = { sessionId: c.value, field: c.field, total: t }; }
      if (best) {
        archiveFieldVotes[best.field] = (archiveFieldVotes[best.field] || 0) + 1;
        if (archiveFieldVotes[best.field] >= 3 && learnedArchiveField !== best.field) { learnedArchiveField = best.field; try { W.localStorage.setItem(ARCHIVE_FIELD_KEY, best.field); } catch (_) {} }
      }
    }
    resolvedArchiveSessions.set(key, best);
    return best;
  }
  function archiveLabel(a, i) { return `存档：${String(a?.remark || a?.name || '').trim() || (a?.createdAt ? new Date(a.createdAt).toLocaleString('zh-CN', { hour12: false }) : `存档 ${i + 1}`)}`; }
  // 一张卡的全部会话：当前对话 + 每个存档。返回的 total 是已经读到的消息数（避免重复请求）。
  async function roleSessions(role) {
    const id = String(role.id);
    const list = [];
    const current = String(role.lastSessionId || '').trim();
    if (current) list.push({ sessionId: current, label: '当前对话', archive: null, archiveIndex: -1 });
    const archives = await ensureArchivesLoaded(role);
    const notOwn = new Set(current ? [current] : []);
    const seenCount = new Map();
    for (const a of archives) for (const c of archiveIdCandidates(a)) seenCount.set(c.value, (seenCount.get(c.value) || 0) + 1);
    if (archives.length > 1) for (const [v, n] of seenCount) if (n > 1) notOwn.add(v);
    for (let i = 0; i < archives.length; i++) {
      const a = archives[i];
      const resolved = await resolveArchiveSession(id, a, notOwn);
      const sid = resolved?.sessionId || archiveSessionId(a);
      if (!sid) continue;
      list.push({ sessionId: sid, label: archiveLabel(a, i), archive: a, archiveIndex: i, total: resolved?.total });
    }
    return list;
  }
  // 「扫描存档」：读取聊天列表 → 每张聊过的卡读取存档列表。'update'：先看是否换账号；没换只处理还没有存档结果的卡。
  async function readChatListForArchives(onPage) {
    const found = new Map();
    for (let page = 1; page <= 500; page++) {
      if (roundsJob.cancel) break;
      const data = await dialogApi(`/api/characters/query_session?pageNum=${page}&pageSize=20&isFollowed=false`);
      const rows = [data?.list, data?.data, data?.rows, data?.items, Array.isArray(data) ? data : null].find(Array.isArray) || [];
      let fresh = 0;
      for (const row of rows) {
        const c = row?.character || row; const rawId = c?.id ?? c?.characterId ?? row?.characterId;
        if (rawId == null || String(rawId) === '') continue; const id = String(rawId);
        if (found.has(id)) continue; fresh++;
        const sid = [row?.lastSessionId, row?.sessionId, row?.sourceSessionId, row?.last_session_id, row?.session?.id, row?.lastSession?.id, c?.lastSessionId, c?.sessionId].find(v => v != null && String(v).trim());
        found.set(id, { id, name: String(c?.name || c?.characterName || '未命名'), authorName: String(c?.authorName || c?.creatorName || ''), lastSessionId: sid == null ? '' : String(sid), hasChatHistory: true });
      }
      onPage?.(page, found.size);
      const total = Number(data?.total);
      if (!rows.length || !fresh || rows.length < 20 || (Number.isFinite(total) && found.size >= total)) break;
      await sleep(60);
    }
    return [...found.values()];
  }
  async function runArchiveScan(mode) {
    if (mode === 'update') {
      const previousToken = authToken; authToken = ''; scanStoredAuth(); if (!authToken) authToken = previousToken;
      const nowId = currentAccountCacheId();
      if (ACCOUNT_CACHE_ID !== 'anonymous' && nowId !== 'anonymous' && nowId !== ACCOUNT_CACHE_ID) {
        if (!confirm('检测到已经换了账号。需要刷新页面，然后为新账号扫描。现在刷新吗？')) return;
        location.reload(); return;
      }
    }
    const scanBtn = panel.querySelector('#archive-scan'), updBtn = panel.querySelector('#archive-update'), status = panel.querySelector('#archive-status');
    roundsJob.running = true; roundsJob.cancel = false;
    const activeBtn = mode === 'update' ? updBtn : scanBtn, otherBtn = mode === 'update' ? scanBtn : updBtn;
    activeBtn.textContent = '停止'; otherBtn.disabled = true;
    let done = 0, failed = 0, targets = [];
    try {
      status.textContent = '正在读取聊天列表…';
      const list = await readChatListForArchives((page, n) => { status.textContent = `正在读取聊天列表第 ${page} 页，已找到 ${n} 张聊过的卡…`; });
      if (roundsJob.cancel) return;
      const known = new Map(archiveRoles.map(r => [String(r.id), r]));
      for (const r of list) { const old = known.get(r.id); if (old) Object.assign(old, r); else { archiveRoles.push(r); known.set(r.id, r); } }
      saveArchiveRoles(); renderArchivePage();
      const query = String(panel.querySelector('#archive-search')?.value || '').trim();
      const pool = query ? archiveVisibleRoles().filter(r => r.lastSessionId || roleHasChatHistory(r)) : list;
      targets = mode === 'update' ? pool.filter(r => !Array.isArray(archiveCache.get(String(r.id)))) : pool;
      if (!targets.length) { status.textContent = mode === 'update' ? `没有新增的卡（共 ${list.length} 张聊过的卡）。` : '没有聊过的卡。'; return; }
      // 4.3.8：同时读 3 张卡的存档（以前一张一张读），遇到「请求太频繁」会自动等一会儿再试。
      const queue = targets.slice(); let lastRender = 0;
      const worker = async () => {
        while (queue.length && !roundsJob.cancel) {
          const role = queue.shift(); roundsJob.current = String(role.id);
          let ok = false;
          for (let attempt = 0; attempt < 3 && !ok && !roundsJob.cancel; attempt++) {
            try { if (mode === 'full') archiveCache.delete(String(role.id)); const rows = await ensureArchivesLoaded(role); const sr = scannedRoles.find(x => String(x.id) === String(role.id)); if (sr) { sr.archiveCount = rows.length; if (rows.length) sr.hasChatHistory = true; } ok = true; }
            catch (e) { const kind = classifyDetailError(String(e?.message || e)); if (kind !== 'ratelimit' && !/超时/.test(String(e?.message || ''))) break; status.textContent = `网站提示请求太频繁，等 ${3 * (attempt + 1)} 秒再继续…`; await sleep(3000 * (attempt + 1)); }
          }
          if (!ok) failed++;
          done++;
          status.textContent = `正在扫描存档 ${done}/${targets.length}${failed ? `（失败 ${failed}）` : ''}：${role.name || ''}`;
          if (Date.now() - lastRender > 3000) { lastRender = Date.now(); renderArchivePage(); }
          await sleep(120);
        }
      };
      await Promise.all([worker(), worker(), worker()]);
    } catch (e) {
      status.textContent = `扫描存档失败：${e?.message || e}`; return;
    } finally {
      roundsJob.running = false; roundsJob.current = '';
      scanBtn.textContent = '扫描存档'; updBtn.textContent = '更新存档'; scanBtn.disabled = false; updBtn.disabled = false;
      saveArchiveCache(); renderArchivePage();
      if (activeTab === 'roles') renderFilteredRoles();
    }
    status.textContent = `${roundsJob.cancel ? '已停止，' : ''}存档扫描完成 ${done}/${targets.length}${failed ? `，失败 ${failed}` : ''}。点每张卡的「读取存档」可以展开查看。`;
  }
  // ---- 聊天搜索（不写入本机存储；同一次打开页面期间读过的会话留在内存里，重复搜索更快） ----
  const dialogMemory = new Map(); // sessionId -> [{role, text, time}]（按时间从早到晚）
  const chatSearchState = { running: false, cancel: false, box: null };
  function dialogPlainText(msg) {
    let t = (Array.isArray(msg?.content) ? msg.content : []).map(p => typeof p?.text === 'string' ? p.text : '').join('\n');
    t = t.replace(/<think>[\s\S]*?<\/think>/gi, ' ').replace(/<(style|script)\b[\s\S]*?<\/\1>/gi, ' ').replace(/<br\s*\/?>/gi, '\n').replace(/<\/(p|div|tr|li|details|summary|h\d)>/gi, '\n').replace(/<[^>]*>/g, ' ');
    const ta = document.createElement('textarea'); ta.innerHTML = t; t = ta.value; // 只解码 &amp; 之类的实体，不会执行任何内容
    return t.replace(/[ \t ]+/g, ' ').replace(/\s*\n\s*/g, '\n').trim();
  }
  async function loadSessionDialogs(roleId, sessionId, onProgress) {
    if (dialogMemory.has(sessionId)) return dialogMemory.get(sessionId);
    const rows = []; const seen = new Set();
    for (let page = 1; page <= 1000; page++) {
      if (chatSearchState.cancel) throw new Error('已停止');
      const data = await dialogApi(dialogUrl(roleId, sessionId, page, 50));
      const list = Array.isArray(data?.data) ? data.data : (Array.isArray(data?.list) ? data.list : []);
      for (const m of list) { const key = m?.dialogsId || `${m?.createdTime}-${m?.role}`; if (seen.has(key)) continue; seen.add(key); rows.push({ role: m?.role === 'user' ? 'user' : 'assistant', text: dialogPlainText(m), time: m?.createdTime || '' }); }
      onProgress?.(page);
      const hasNext = data?.hasNext === true || (data?.hasNext == null && Number.isFinite(Number(data?.total)) && rows.length < Number(data.total) && list.length > 0);
      if (!list.length || !hasNext) break;
    }
    rows.sort((a, b) => String(a.time).localeCompare(String(b.time)));
    dialogMemory.set(sessionId, rows);
    return rows;
  }
  // ================= 4.4.0：🎴 今天聊谁（随机抽卡） =================
  function openCardDrawDialog() {
    const old = panel.querySelector('#draw-overlay'); if (old) old.remove();
    const pools = [
      ['fav-unchatted', '收藏但没聊过', r => r.isFav && !roleHasChatHistory(r)],
      ['fav', '所有收藏', r => r.isFav],
      ['chatted', '聊过的（好久没聊的优先）', r => roleHasChatHistory(r)],
      ['all', '全部角色卡', () => true],
    ];
    const live = scannedRoles.filter(r => !roleIsDeleted(r));
    const overlay = document.createElement('div'); overlay.className = 'wardrobe-detail-backdrop'; overlay.id = 'draw-overlay';
    const backSvg = `<svg width="64" height="64" viewBox="0 0 64 64" fill="none" stroke="#cfc6ec" stroke-width="1"><circle cx="32" cy="32" r="22" opacity=".45"/><circle cx="32" cy="32" r="14" opacity=".25"/><path d="M32 14 L34.6 29.4 L50 32 L34.6 34.6 L32 50 L29.4 34.6 L14 32 L29.4 29.4 Z" fill="#cfc6ec" fill-opacity=".14"/></svg>`;
    overlay.innerHTML = `<section class="wardrobe-detail" style="max-width:340px;width:100%;display:grid;gap:14px;text-align:center;padding:14px">
      ${dlgHead('今天聊谁', 'data-dr-back')}
      <select data-dr-pool style="font-size:16px;height:40px;border-radius:10px;text-align:center;text-align-last:center">${pools.map(([k, t, f]) => `<option value="${k}">${t}（${live.filter(f).length}）</option>`).join('')}</select>
      <div data-dr-stage style="perspective:900px;height:236px;display:flex;align-items:center;justify-content:center">
        <div data-dr-card style="width:164px;height:226px;position:relative;transform-style:preserve-3d;-webkit-transform-style:preserve-3d;transition:transform .8s cubic-bezier(.3,1.4,.5,1)">
          <div style="position:absolute;inset:0;backface-visibility:hidden;-webkit-backface-visibility:hidden;border-radius:14px;background:linear-gradient(160deg,#36304a,#1c1a24);box-shadow:0 10px 28px #0009;overflow:hidden">
            <div style="position:absolute;inset:8px;border:1px solid #cfc6ec40;border-radius:9px;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:12px">${backSvg}<div style="font-size:10px;letter-spacing:.4em;color:#cfc6ecaa;padding-left:.4em">TODAY · WHO</div></div>
          </div>
          <div data-dr-face style="position:absolute;inset:0;backface-visibility:hidden;-webkit-backface-visibility:hidden;transform:rotateY(180deg);border-radius:14px;background:linear-gradient(170deg,#f6f4f9,#e8e4ef);display:flex;flex-direction:column;align-items:center;justify-content:center;gap:7px;padding:14px;box-sizing:border-box;box-shadow:0 10px 28px #0009"></div>
        </div>
      </div>
      <div style="display:flex;gap:10px"><button type="button" data-dr-go style="flex:1;height:40px;border-radius:999px;font-size:14px;letter-spacing:.12em">抽一张</button><a data-dr-open target="_blank" rel="noopener" style="display:none;flex:1;height:40px;line-height:38px;box-sizing:border-box;border-radius:999px;border:1px solid #a99cf5;color:#e6e0ff;text-decoration:none;font-size:14px;letter-spacing:.12em">去聊天</a></div>
      <div data-dr-tip style="color:var(--dim);font-size:12px;letter-spacing:.04em;line-height:1.6">点「抽一张」，今天陪你的是谁？</div>
    </section>`;
    panel.appendChild(overlay);
    const q = x => overlay.querySelector(x); let flipped = false, last = '';
    overlay.querySelectorAll('[data-dr-back]').forEach(b => b.onclick = () => overlay.remove());
    q('[data-dr-go]').onclick = () => {
      const [, , f] = pools.find(p => p[0] === q('[data-dr-pool]').value) || pools[0];
      let pool = live.filter(f); if (!pool.length) { q('[data-dr-tip]').textContent = '这个范围里没有卡（先扫描一下角色卡？）'; return; }
      if (q('[data-dr-pool]').value === 'chatted') { pool = pool.slice().sort((a, b) => (Number(a.lastChatAt || a.lastCheckedAt) || 0) - (Number(b.lastChatAt || b.lastCheckedAt) || 0)).slice(0, Math.max(5, Math.ceil(pool.length / 3))); }
      if (pool.length > 1) pool = pool.filter(r => String(r.id) !== last);
      const pick = pool[Math.floor(Math.random() * pool.length)]; last = String(pick.id);
      const card = q('[data-dr-card]'), go = q('[data-dr-go]'); go.disabled = true;
      const reveal = () => {
        const tags = (Array.isArray(pick.tags) ? pick.tags : []).slice(0, 3);
        q('[data-dr-face]').innerHTML = `<div style="position:absolute;inset:8px;border:1px solid #2b235018;border-radius:9px;pointer-events:none"></div><div class="dr-sub" style="font-size:9px;letter-spacing:.4em;padding-left:.4em">TODAY</div>${pick.avatarUrl ? `<img src="${escapeHtml(pick.avatarUrl)}" style="width:64px;height:64px;border-radius:50%;object-fit:cover;border:2px solid #fff;box-shadow:0 2px 8px #0002">` : ''}<div style="font-size:17px;font-weight:600;line-height:1.35;letter-spacing:.06em;overflow-wrap:anywhere;max-height:3.2em;overflow:hidden">${escapeHtml(pick.name || '未命名')}</div>${pick.authorName ? `<div class="dr-sub" style="font-size:10px;letter-spacing:.08em">by ${escapeHtml(pick.authorName)}</div>` : ''}${tags.length ? `<div style="display:flex;flex-wrap:wrap;gap:4px;justify-content:center;margin-top:2px">${tags.map(t => `<span style="font-size:10px;padding:1px 7px;border-radius:999px;border:1px solid #2b235030;letter-spacing:.04em">${escapeHtml(typeof t === 'string' ? t : (t?.name || ''))}</span>`).join('')}</div>` : ''}`;
        card.style.transform = 'rotateY(180deg)'; flipped = true;
        const a = q('[data-dr-open]'); a.href = `/chat?roleId=${encodeURIComponent(pick.id)}`; a.style.display = 'block';
        go.textContent = '再抽一次'; go.disabled = false; q('[data-dr-tip]').textContent = roleHasChatHistory(pick) ? '你们聊过的，去续上故事吧' : '还没聊过，去打个招呼吧';
      };
      if (flipped) { card.style.transform = 'rotateY(0deg)'; setTimeout(() => { card.style.transform = 'rotateY(720deg)'; setTimeout(() => { card.style.transition = 'none'; card.style.transform = 'rotateY(0deg)'; void card.offsetWidth; card.style.transition = ''; reveal(); }, 820); }, 400); }
      else { card.style.transform = 'rotateY(540deg)'; setTimeout(() => { card.style.transition = 'none'; card.style.transform = 'rotateY(180deg)'; void card.offsetWidth; card.style.transition = ''; reveal(); }, 820); }
    };
  }

  // ================= 4.4.0：🍪 对话生成分享图 =================
  const SHARE_THEMES = {
    dream: { name: '梦幻紫', bg: ['#2a2150', '#5b3f8f'], title: '#ffffff', sub: '#d9cfff', me: '#f1ecff', meText: '#2b2350', ai: '#ffffff22', aiText: '#ffffff', name: '#e9e2ff' },
    paper: { name: '奶油纸', bg: ['#fbf6ec', '#f1e7d3'], title: '#4a3b2a', sub: '#8a7a64', me: '#e8d7b8', meText: '#3d2f20', ai: '#ffffff', aiText: '#3d2f20', name: '#7a6046' },
    night: { name: '夜色', bg: ['#0e1420', '#1c2a40'], title: '#e6eefc', sub: '#8ea2c4', me: '#3a6ea5', meText: '#ffffff', ai: '#26344d', aiText: '#e6eefc', name: '#a9c2ea' },
    sakura: { name: '樱花粉', bg: ['#fff0f4', '#ffd9e4'], title: '#7a2f4a', sub: '#b06a85', me: '#ff9fbc', meText: '#ffffff', ai: '#ffffff', aiText: '#5a2a3c', name: '#b0477a' },
  };
  async function openShareImageDialog(role) {
    const id = role?.id || currentChatRoleId(); if (!id) { showToast('先打开一张卡的聊天页，或在「角色存档」页选一张卡。', 'err'); return; }
    role = role || scannedRoles.find(r => String(r.id) === String(id)) || { id: String(id), name: (document.title || '').replace(/\s*[-|–].*$/, '') || '角色' };
    const old = panel.querySelector('#share-img-overlay'); if (old) old.remove();
    const overlay = document.createElement('div'); overlay.className = 'wardrobe-detail-backdrop'; overlay.id = 'share-img-overlay';
    overlay.innerHTML = `<section class="wardrobe-detail" style="max-width:380px;width:100%;height:min(88vh,680px);display:flex;flex-direction:column;gap:8px;overflow:hidden">
      <div class="mc-dhead"><button aria-label="返回" type="button" data-si-back><svg width="16" height="16" viewBox="0 0 16 16" style="display:block"><path d="M10 3L5 8l5 5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg></button><b class="mc-dt">🍪 分享图：${escapeHtml(role.name || '')}</b><button type="button" data-si-back>×</button></div>
      <div style="display:flex;gap:6px;align-items:center;font-size:12px"><select data-si-session style="flex:1;min-width:0;font-size:16px"><option>读取中…</option></select></div>
      <div data-si-list style="flex:1;min-height:0;overflow-y:auto;-webkit-overflow-scrolling:touch;display:grid;gap:5px;align-content:start;font-size:12px"></div>
      <div style="display:grid;gap:6px;border-top:1px solid var(--border);padding-top:8px">
        <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center;font-size:12px"><span>风格</span>${Object.entries(SHARE_THEMES).map(([k, t], i) => `<label style="display:flex;align-items:center;gap:3px"><input type="radio" name="si-theme" value="${k}" ${i === 0 ? 'checked' : ''}>${t.name}</label>`).join('')}</div>
        <div style="display:flex;gap:6px;font-size:12px;align-items:center"><label><input type="checkbox" data-si-hideme> 我的名字写成「我」</label><input data-si-myname placeholder="我的名字（可不填）" style="flex:1;min-width:0;font-size:16px"></div>
        <button type="button" data-si-make disabled style="font-weight:700">生成图片</button>
      </div></section>`;
    panel.appendChild(overlay);
    const q = x => overlay.querySelector(x);
    overlay.querySelectorAll('[data-si-back]').forEach(b => b.onclick = () => { chatSearchState.cancel = true; overlay.remove(); });
    let sessions = [], msgs = [];
    try { sessions = await roleSessions(role); } catch (e) { q('[data-si-list]').textContent = '读取失败：' + String(e?.message || e).slice(0, 60); return; }
    if (!sessions.length) { q('[data-si-list]').textContent = '这张卡没有可用的对话（没聊过，或还没扫描到当前对话）。'; q('[data-si-session]').innerHTML = ''; return; }
    q('[data-si-session]').innerHTML = sessions.map((x, i) => `<option value="${i}">${escapeHtml(x.label)}</option>`).join('');
    const picked = new Set();
    const countBtn = () => { q('[data-si-make]').disabled = !picked.size; q('[data-si-make]').textContent = picked.size ? `用选中的 ${picked.size} 条生成图片` : '先勾选几条消息（建议 2～12 条）'; };
    const load = async () => {
      picked.clear(); countBtn(); q('[data-si-list]').innerHTML = '<div style="color:var(--dim)">正在读取消息…</div>'; chatSearchState.cancel = false;
      try { msgs = await loadSessionDialogs(String(role.id), sessions[Number(q('[data-si-session]').value) || 0].sessionId); } catch (e) { q('[data-si-list]').textContent = '读取失败：' + dialogFailReason(e); return; }
      const recent = msgs.slice(-80);
      const offset = msgs.length - recent.length;
      q('[data-si-list]').innerHTML = (offset ? `<div style="color:var(--dim)">只显示最近 80 条（共 ${msgs.length} 条）</div>` : '') + recent.map((m, i) => `<label style="display:flex;gap:6px;align-items:flex-start;padding:6px;border:1px solid var(--border);border-radius:8px;${m.role === 'user' ? 'background:#ffffff08' : ''}"><input type="checkbox" data-si-m="${offset + i}" style="width:18px;height:18px;flex:none;margin-top:1px"><span style="min-width:0;overflow-wrap:anywhere"><b style="color:${m.role === 'user' ? '#9fd8ff' : '#d9cfff'}">${m.role === 'user' ? '我' : escapeHtml(role.name || '角色')}</b>：${escapeHtml(m.text.length > 120 ? m.text.slice(0, 120) + '…' : m.text)}</span></label>`).join('');
      const box = q('[data-si-list]'); box.scrollTop = box.scrollHeight;
    };
    q('[data-si-list]').addEventListener('change', e => { const c = e.target.closest('[data-si-m]'); if (!c) return; c.checked ? picked.add(Number(c.dataset.siM)) : picked.delete(Number(c.dataset.siM)); countBtn(); });
    q('[data-si-session]').onchange = load; await load();
    q('[data-si-make]').onclick = async () => {
      const list = [...picked].sort((a, b) => a - b).map(i => msgs[i]).filter(Boolean);
      const theme = SHARE_THEMES[overlay.querySelector('input[name="si-theme"]:checked')?.value] || SHARE_THEMES.dream;
      const myName = q('[data-si-hideme]').checked ? '我' : (q('[data-si-myname]').value.trim() || '我');
      let url; try { url = await renderShareImage(role, list, theme, myName); } catch (e) { showToast('生成失败：' + String(e?.message || e).slice(0, 60), 'err'); return; }
      const view = document.createElement('div'); view.className = 'wardrobe-detail-backdrop';
      view.innerHTML = `<section class="wardrobe-detail" style="max-width:380px;width:100%;max-height:90vh;display:flex;flex-direction:column;gap:8px;overflow:hidden"><div class="mc-dhead"><span></span><b class="mc-dt">预览（手机上可以长按图片保存）</b><button type="button" data-close>×</button></div><div style="flex:1;min-height:0;overflow:auto"><img src="${url}" style="width:100%;display:block;border-radius:8px"></div><button type="button" data-dl style="font-weight:700">💾 保存图片</button></section>`;
      panel.appendChild(view); view.querySelector('[data-close]').onclick = () => view.remove();
      view.querySelector('[data-dl]').onclick = async () => { const blob = await (await fetch(url)).blob(); downloadBlobFile(`MufyCard_${String(role.name || '对话').replace(/[\\/:*?"<>|]/g, '_').slice(0, 30)}.png`, blob); };
    };
  }
  async function renderShareImage(role, list, theme, myName) {
    const W0 = 750, pad = 44, bubbleMax = 520, fs = 26, lh = 40;
    const c = document.createElement('canvas'), x = c.getContext('2d');
    const font = (size, weight = 400) => `${weight} ${size}px "PingFang SC","Noto Sans CJK SC","Microsoft YaHei",sans-serif`;
    const wrap = (text, maxW) => { x.font = font(fs); const lines = []; for (const para of String(text).split('\n')) { let cur = ''; for (const ch of [...para]) { if (x.measureText(cur + ch).width > maxW && cur) { lines.push(cur); cur = ch; } else cur += ch; } lines.push(cur); } return lines; };
    const items = list.map(m => { const lines = wrap(m.text.length > 900 ? m.text.slice(0, 900) + '…' : m.text, bubbleMax - 40); x.font = font(fs); const w = Math.min(bubbleMax, Math.max(...lines.map(l => x.measureText(l).width)) + 40); return { m, lines, w, h: lines.length * lh + 28 }; });
    const headerH = 150, footerH = 90; let H = headerH + footerH; for (const it of items) H += it.h + 52;
    c.width = W0; c.height = Math.min(H, 30000);
    const g = x.createLinearGradient(0, 0, 0, c.height); g.addColorStop(0, theme.bg[0]); g.addColorStop(1, theme.bg[1]); x.fillStyle = g; x.fillRect(0, 0, W0, c.height);
    x.fillStyle = theme.title; x.font = font(38, 800); x.fillText(String(role.name || '角色').slice(0, 18), pad, 78);
    x.fillStyle = theme.sub; x.font = font(22); x.fillText(`${myName} 与 ${String(role.name || '角色').slice(0, 12)} 的对话 · ${new Date().toLocaleDateString('zh-CN')}`, pad, 118);
    let y = headerH;
    const rr = (X, Y, w, h, r) => { x.beginPath(); x.moveTo(X + r, Y); x.arcTo(X + w, Y, X + w, Y + h, r); x.arcTo(X + w, Y + h, X, Y + h, r); x.arcTo(X, Y + h, X, Y, r); x.arcTo(X, Y, X + w, Y, r); x.closePath(); };
    for (const it of items) {
      const me = it.m.role === 'user', X = me ? W0 - pad - it.w : pad;
      x.fillStyle = theme.name; x.font = font(20, 700); const label = me ? myName : String(role.name || '角色').slice(0, 14);
      x.fillText(label, me ? W0 - pad - x.measureText(label).width : pad + 4, y + 20);
      y += 32; x.fillStyle = me ? theme.me : theme.ai; rr(X, y, it.w, it.h, 22); x.fill();
      x.fillStyle = me ? theme.meText : theme.aiText; x.font = font(fs);
      it.lines.forEach((l, i) => x.fillText(l, X + 20, y + 14 + (i + 1) * lh - 10));
      y += it.h + 20;
      if (y > c.height - footerH) break;
    }
    x.fillStyle = theme.sub; x.font = font(18); const foot = '— 来自 MufyCard 找卡助手 —'; x.fillText(foot, (W0 - x.measureText(foot).width) / 2, c.height - 40);
    return c.toDataURL('image/png');
  }
  // ================= 4.3.9：导出聊天记录（当前对话 + 存档，TXT 或 Word） =================
  async function openChatExportDialog(role) {
    if (!role || !role.id) { showToast('没找到这张卡。', 'err'); return; }
    const old = panel.querySelector('#chat-export-overlay'); if (old) old.remove();
    const overlay = document.createElement('div'); overlay.className = 'wardrobe-detail-backdrop'; overlay.id = 'chat-export-overlay';
    overlay.innerHTML = `<section class="wardrobe-detail" style="max-width:360px;width:100%;max-height:min(86vh,600px);display:flex;flex-direction:column;gap:8px;overflow:hidden">
      <div class="mc-dhead"><span></span><b class="mc-dt">📥 导出聊天：${escapeHtml(role.name || '未命名角色')}</b><button type="button" data-close>×</button></div>
      <div data-ce-body style="flex:1;min-height:0;overflow-y:auto;display:grid;gap:6px;align-content:start;font-size:12px"><div style="color:var(--dim)">正在读取这张卡的对话和存档列表…</div></div>
      <div style="display:grid;gap:6px;border-top:1px solid var(--border);padding-top:8px">
        <div style="display:flex;gap:10px;font-size:12px;align-items:center"><span>格式</span><label><input type="radio" name="ce-fmt" value="txt" checked> TXT</label><label><input type="radio" name="ce-fmt" value="doc"> Word</label><label style="margin-left:auto"><input type="checkbox" data-ce-time checked> 带时间</label></div>
        <div data-ce-status style="font-size:11px;color:var(--dim)"></div>
        <button type="button" data-ce-go disabled style="font-weight:700">导出</button>
      </div></section>`;
    panel.appendChild(overlay);
    let cancelled = false; const close = () => { cancelled = true; chatSearchState.cancel = true; overlay.remove(); };
    overlay.querySelector('[data-close]').onclick = close;
    const body = overlay.querySelector('[data-ce-body]'), status = overlay.querySelector('[data-ce-status]'), go = overlay.querySelector('[data-ce-go]');
    let sessions = [];
    try { sessions = await roleSessions(role); } catch (e) { body.innerHTML = `<div style="color:#ff9aa8">读取失败：${escapeHtml(String(e?.message || e).slice(0, 80))}</div>`; return; }
    if (cancelled) return;
    if (!sessions.length) { body.innerHTML = '<div style="color:var(--dim)">这张卡没有可导出的对话（没聊过，或扫描时没读到当前对话）。</div>'; return; }
    body.innerHTML = `<div style="display:flex;gap:6px"><button type="button" data-ce-all>全选</button><button type="button" data-ce-none>全不选</button></div>` + sessions.map((x, i) => `<label style="display:flex;gap:8px;align-items:center;padding:6px;border:1px solid var(--border);border-radius:8px"><input type="checkbox" data-ce-s="${i}" checked style="width:18px;height:18px"><span style="flex:1;overflow-wrap:anywhere">${escapeHtml(x.label)}${Number.isFinite(x.total) ? `<small style="color:var(--dim)"> · 约 ${x.total} 条</small>` : ''}</span></label>`).join('');
    const checks = () => [...body.querySelectorAll('[data-ce-s]')];
    const syncBtn = () => { const n = checks().filter(c => c.checked).length; go.disabled = !n; go.textContent = n ? `导出选中的 ${n} 段对话` : '请先勾选'; };
    body.querySelector('[data-ce-all]').onclick = () => { checks().forEach(c => c.checked = true); syncBtn(); };
    body.querySelector('[data-ce-none]').onclick = () => { checks().forEach(c => c.checked = false); syncBtn(); };
    body.addEventListener('change', syncBtn); syncBtn();
    go.onclick = async () => {
      const picked = checks().filter(c => c.checked).map(c => sessions[Number(c.dataset.ceS)]);
      const fmt = overlay.querySelector('input[name="ce-fmt"]:checked')?.value || 'txt', withTime = overlay.querySelector('[data-ce-time]').checked;
      go.disabled = true; chatSearchState.cancel = false;
      const parts = []; let total = 0;
      for (let i = 0; i < picked.length; i++) {
        const sx = picked[i];
        try { const msgs = await loadSessionDialogs(String(role.id), sx.sessionId, page => { status.textContent = `正在读取「${sx.label}」第 ${page} 页（${i + 1}/${picked.length}）…`; }); parts.push({ label: sx.label, msgs }); total += msgs.length; }
        catch (e) { if (cancelled) return; parts.push({ label: sx.label, msgs: [], error: dialogFailReason(e) }); }
      }
      if (cancelled) return;
      const who = m => m.role === 'user' ? '我' : (role.name || '角色');
      const when = m => withTime && m.time ? new Date(m.time).toLocaleString('zh-CN', { hour12: false }) : '';
      const stamp = new Date().toISOString().slice(0, 10), safeName = String(role.name || '角色').replace(/[\\/:*?"<>|]/g, '_').slice(0, 40);
      if (fmt === 'txt') {
        const txt = [`${role.name || '未命名角色'} · 聊天记录（导出于 ${new Date().toLocaleString('zh-CN', { hour12: false })}）`, ''].concat(...parts.map(p => [`==================== ${p.label} ====================`, p.error ? `（读取失败：${p.error}）` : '', ...p.msgs.map(m => `【${who(m)}】${when(m) ? ' ' + when(m) : ''}\n${m.text}\n`), ''])).join('\n');
        downloadBlobFile(`MufyCard聊天_${safeName}_${stamp}.txt`, new Blob(['﻿', txt], { type: 'text/plain;charset=utf-8' }));
      } else {
        const esc = t => escapeHtml(t).replace(/\n/g, '<br>');
        const html = `<html><head><meta charset="utf-8"><title>${escapeHtml(role.name || '')}</title><style>body{font-family:"Microsoft YaHei","PingFang SC",sans-serif;font-size:11pt;line-height:1.6}h1{font-size:16pt}h2{font-size:13pt;color:#5b4bb5;border-bottom:1px solid #ccc;margin-top:18pt}.who{font-weight:bold;color:#333}.me{color:#2a6fb0}.t{color:#999;font-size:9pt;font-weight:normal}p{margin:0 0 8pt}</style></head><body><h1>${escapeHtml(role.name || '未命名角色')} · 聊天记录</h1><p class="t">导出于 ${escapeHtml(new Date().toLocaleString('zh-CN', { hour12: false }))}</p>${parts.map(p => `<h2>${escapeHtml(p.label)}</h2>${p.error ? `<p>（读取失败：${escapeHtml(p.error)}）</p>` : ''}${p.msgs.map(m => `<p><span class="who ${m.role === 'user' ? 'me' : ''}">${escapeHtml(who(m))}</span>${when(m) ? ` <span class="t">${escapeHtml(when(m))}</span>` : ''}<br>${esc(m.text)}</p>`).join('')}`).join('')}</body></html>`;
        downloadBlobFile(`MufyCard聊天_${safeName}_${stamp}.doc`, new Blob(['﻿', html], { type: 'application/msword;charset=utf-8' }));
      }
      status.textContent = `已导出 ${parts.length} 段对话，共 ${total} 条消息。${parts.some(p => p.error) ? '有的读取失败，文件里有标注。' : ''}`;
      go.disabled = false; showToast(`已导出 ${total} 条聊天记录`, 'ok');
    };
  }
  function snippetAround(text, q, radius) {
    const i = text.toLocaleLowerCase().indexOf(q); if (i < 0) return escapeHtml(text.slice(0, radius * 2));
    const start = Math.max(0, i - radius), end = Math.min(text.length, i + q.length + radius);
    return (start > 0 ? '…' : '') + escapeHtml(text.slice(start, i)) + '<mark>' + escapeHtml(text.slice(i, i + q.length)) + '</mark>' + escapeHtml(text.slice(i + q.length, end)) + (end < text.length ? '…' : '');
  }
  function shortLine(m) { if (!m) return ''; const who = m.role === 'user' ? '我' : '角色'; const t = m.text.replace(/\n/g, ' '); return `${who}：${escapeHtml(t.length > 50 ? t.slice(0, 50) + '…' : t)}`; }
  const CHAT_JUMP_KEY = 'mufycard_chat_jump_target';
  function renderChatHits(hitsBox, role, s, msgs, q, budget) {
    let added = 0;
    msgs.forEach((m, i) => {
      if (added >= budget || !m.text.toLocaleLowerCase().includes(q)) return;
      added++;
      const hit = document.createElement('div'); hit.className = 'chat-hit';
      const when = m.time ? new Date(m.time).toLocaleString('zh-CN', { hour12: false }) : '';
      const href = archiveUrl(role, s.archive || { sessionId: s.sessionId });
      hit.innerHTML = `<div class="chat-hit-where">${escapeHtml(role.name || '未命名角色')} · ${escapeHtml(s.label)}</div>${i > 0 ? `<div class="chat-hit-ctx">↑ ${shortLine(msgs[i - 1])}</div>` : ''}<div class="chat-hit-main">${m.role === 'user' ? '我' : '角色'}：${snippetAround(m.text.replace(/\n/g, ' '), q, 60)}</div>${i < msgs.length - 1 ? `<div class="chat-hit-ctx">↓ ${shortLine(msgs[i + 1])}</div>` : ''}<div style="display:flex;justify-content:space-between;gap:8px;align-items:center"><span class="chat-hit-ctx" style="font-size:11px">${escapeHtml(when)}</span><a href="${escapeHtml(href)}">打开并定位到这句 →</a></div>`;
      // 点击跳转前记下要定位的句子（关键词前后各一小段），打开聊天页后自动往上翻找到它。
      const flat = m.text.replace(/\s+/g, ' '); const at = flat.toLocaleLowerCase().indexOf(q);
      const target = { roleId: String(role.id), sessionId: s.sessionId, keyword: flat.slice(at, at + q.length), before: flat.slice(Math.max(0, at - 8), at), after: flat.slice(at + q.length, at + q.length + 8), isArchive: Boolean(s.archive), at: Date.now() };
      hit.querySelector('a').addEventListener('click', () => { try { W.sessionStorage.setItem(CHAT_JUMP_KEY, JSON.stringify(target)); } catch (_) {} });
      hitsBox.appendChild(hit);
    });
    return added;
  }
  async function runChatSearch() {
    const input = panel.querySelector('#chat-search-q'), btn = panel.querySelector('#chat-search-go');
    const raw = String(input.value || '').trim(); const q = raw.toLocaleLowerCase();
    if (!q) { showToast('请输入要搜索的关键词。', 'err'); return; }
    const roles = archiveVisibleRoles().filter(r => r.lastSessionId || roleHasChatHistory(r));
    if (!roles.length) { showToast('当前列表里没有聊过的角色卡。', 'err'); return; }
    chatSearchState.running = true; chatSearchState.cancel = false; btn.textContent = '停止';
    const box = document.createElement('section'); box.className = 'chat-results'; chatSearchState.box = box;
    box.innerHTML = `<div class="chat-results-head"><span data-progress>准备搜索…</span><button type="button" data-close>关闭结果</button></div><div data-hits style="display:grid;gap:8px"></div>`;
    box.querySelector('[data-close]').onclick = () => { chatSearchState.cancel = true; chatSearchState.box = null; box.remove(); };
    renderArchivePage(); listContainer.scrollTop = 0;
    const progress = box.querySelector('[data-progress]'), hitsBox = box.querySelector('[data-hits]');
    let hitCount = 0, roleDone = 0, failed = 0, skipped = 0; const MAX_HITS = 300;
    const reasons = new Map(), failedJobs = [];
    const noteFail = (reason, job) => { reasons.set(reason, (reasons.get(reason) || 0) + 1); if (/已跳过/.test(reason)) skipped++; else { failed++; if (job) failedJobs.push(job); } };
    try {
      for (const role of roles) {
        if (chatSearchState.cancel || hitCount >= MAX_HITS) break;
        const id = String(role.id);
        let sessions = [];
        try { sessions = await roleSessions(role); } catch (e) { if (chatSearchState.cancel) break; noteFail(dialogFailReason(e), { role }); roleDone++; continue; }
        for (const s of sessions) {
          if (chatSearchState.cancel || hitCount >= MAX_HITS) break;
          let msgs;
          try { msgs = await loadSessionDialogs(id, s.sessionId, page => { progress.textContent = `正在搜索 ${roleDone + 1}/${roles.length}：${role.name || ''} · ${s.label}（第 ${page} 页）· 已找到 ${hitCount} 处`; }); }
          catch (e) { if (chatSearchState.cancel) break; noteFail(dialogFailReason(e), { role, session: s }); continue; }
          hitCount += renderChatHits(hitsBox, role, s, msgs, q, MAX_HITS - hitCount);
        }
        roleDone++;
      }
      const finish = () => {
        const why = [...reasons.entries()].sort((x, y) => y[1] - x[1]).map(([k, n]) => `${k} × ${n}`).join('；');
        progress.textContent = `${chatSearchState.cancel ? '已停止。' : '搜索完成。'}「${raw}」在 ${roleDone}/${roles.length} 张卡中找到 ${hitCount} 处${hitCount >= MAX_HITS ? `（只显示前 ${MAX_HITS} 处，可以用更具体的词）` : ''}${failed ? `；${failed} 个会话读取失败` : ''}${skipped ? `；${skipped} 个会话已不存在（跳过）` : ''}。`;
        let failBox = box.querySelector('[data-fail]');
        if (!failBox) { failBox = document.createElement('div'); failBox.setAttribute('data-fail', ''); failBox.className = 'chat-hit-ctx'; failBox.style.cssText = 'font-size:11px;display:grid;gap:5px'; box.insertBefore(failBox, hitsBox); }
        failBox.innerHTML = why ? `<div>原因：${escapeHtml(why)}</div>${failedJobs.length ? `<button type="button" data-retry style="justify-self:start;border:1px solid #6558a5;border-radius:7px;background:#3b326c;color:#fff;padding:5px 10px;font-size:11px">重试失败的 ${failedJobs.length} 个（会慢一点）</button>` : ''}` : '';
        const retry = failBox.querySelector('[data-retry]');
        if (retry) retry.onclick = async () => {
          if (chatSearchState.running) return;
          chatSearchState.running = true; chatSearchState.cancel = false; btn.textContent = '停止'; retry.disabled = true;
          const jobs = failedJobs.splice(0); failed = 0; reasons.clear(); skipped = 0;
          try {
            for (let k = 0; k < jobs.length && !chatSearchState.cancel; k++) {
              const { role, session } = jobs[k];
              progress.textContent = `正在重试 ${k + 1}/${jobs.length}：${role.name || ''}`;
              await sleep(800);
              try {
                const list = session ? [session] : await roleSessions(role);
                for (const ss of list) {
                  try { const msgs = await loadSessionDialogs(String(role.id), ss.sessionId); hitCount += renderChatHits(hitsBox, role, ss, msgs, q, MAX_HITS - hitCount); }
                  catch (e) { noteFail(dialogFailReason(e), { role, session: ss }); }
                }
              } catch (e) { noteFail(dialogFailReason(e), { role }); }
            }
          } finally { chatSearchState.running = false; btn.textContent = '搜索'; finish(); }
        };
        lastChatSearchSummary = { at: new Date().toISOString(), queryLength: raw.length, cards: roles.length, cardsDone: roleDone, hits: hitCount, failed, skipped, reasons: Object.fromEntries(reasons) };
        if (!hitCount && !chatSearchState.cancel && !hitsBox.children.length) hitsBox.innerHTML = '<div class="chat-hit-ctx" style="font-size:12px">没有找到。</div>';
      };
      finish();
    } finally {
      chatSearchState.running = false; btn.textContent = '搜索';
    }
  }
  // ================= 4.3.0：诊断（更多 → 最下面） =================
  // 只收集数量、状态、接口返回的结构与报错，不收集聊天内容和登录凭证。
  const DIAG_EMAIL_KEY = 'mufycard_diag_email', DIAG_FORMSPREE_KEY = 'mufycard_diag_formspree', DIAG_CONTACT_KEY = 'mufycard_diag_contact';
  // 默认发送通道：诊断报告通过 Formspree 直接发到作者邮箱（「邮箱设置」里可以换成自己的链接）。
  const DIAG_DEFAULT_FORMSPREE = 'https://formspree.io/f/mqpqerqn';
  const DIAG_GROUPS = [
    { group: '角色卡', items: [['role-all', '角色总数', 'all'], ['role-fav', '已收藏', 'fav'], ['role-unfav', '未收藏', 'unfav'], ['role-deleted', '失效', 'deleted'], ['role-unknown', '待确认', 'unknown'], ['role-authors', '作者数量', 'authors'], ['role-fav-unchatted', '收藏未聊', 'fav-unchatted'], ['role-fav-chatted', '收藏已聊', 'fav-chatted'], ['role-trending', '趋势榜', 'trending']] },
    { group: '角色存档', items: [['archive-search', '搜索聊天记录'], ['archive-count', '存档数量']] },
    { group: '面具', items: [['mask-remote', '网站面具缓存'], ['mask-local', '本地面具']] },
    { group: '更多', items: [['more-wardrobe-user', 'User 衣柜'], ['more-wardrobe-char', 'Char 衣柜'], ['more-music', '音乐播放器'], ['more-command', '指令库'], ['more-sticker', '小u表情包'], ['more-avatar', '小u新头像'], ['more-notes', '备忘录'], ['more-link-import', '导入链接'], ['more-persona', '随机人物生成器'], ['more-folder', '收藏夹'], ['more-chat-assist', '聊天辅助']] }
  ];
  const diagState = { modules: new Set(), picked: [], query: '', running: false, report: '' };
  function diagLabel(key) { for (const g of DIAG_GROUPS) for (const it of g.items) if (it[0] === key) return `${g.group}·${it[1]}`; return key; }
  function diagCategoryRoles(cat) {
    const savedFilter = activeRoleFilter, box = panel.querySelector('#role-search'), savedQuery = box ? box.value : '';
    try { activeRoleFilter = cat; if (box) box.value = ''; return getFilteredRoleTargets(); }
    finally { activeRoleFilter = savedFilter; if (box) box.value = savedQuery; }
  }
  // 卡片候选：根据所选模块列出对应分类里的卡（没选角色卡/存档模块时列出全部）。
  function diagCandidateRoles() {
    const map = new Map();
    for (const key of diagState.modules) {
      const item = DIAG_GROUPS[0].items.find(x => x[0] === key);
      if (item && item[2] !== 'trending') for (const r of diagCategoryRoles(item[2])) map.set(String(r.id), r);
      if (key.startsWith('archive-')) for (const r of archiveRoleUniverse()) map.set(String(r.id), r);
    }
    return map.size ? [...map.values()] : [...scannedRoles];
  }
  const diagCut = (v, n = 60) => { const t = typeof v === 'string' ? v : JSON.stringify(v); return t && t.length > n ? t.slice(0, n) + '…' : t; };
  const diagShape = (v, depth = 0) => { if (Array.isArray(v)) return depth > 2 ? `array(${v.length})` : { array: v.length, first: v.length ? diagShape(v[0], depth + 1) : null }; if (v && typeof v === 'object') { if (depth > 2) return 'object'; const o = {}; for (const [k, x] of Object.entries(v).slice(0, 30)) o[k] = diagShape(x, depth + 1); return o; } if (typeof v === 'string') return `str(${v.length})`; return typeof v === 'number' ? 'num' : typeof v; };
  async function diagApi(path, method = 'GET', body = null) {
    const t = Date.now();
    try { const data = await apiRequest(path, method, body); return { ok: true, ms: Date.now() - t, data }; }
    catch (e) { return { ok: false, ms: Date.now() - t, error: String(e?.message || e).slice(0, 160) }; }
  }
  function diagTally(list, fn, top = 8) { const m = new Map(); for (const x of list) { const k = fn(x) || '（空）'; m.set(k, (m.get(k) || 0) + 1); } return Object.fromEntries([...m.entries()].sort((a, b) => b[1] - a[1]).slice(0, top)); }
  function diagRoleSummary(r) {
    return { id: r.id, name: diagCut(r.name, 30), linkStatus: r.linkStatus, detailScanned: Boolean(r._detailScanned), detailError: diagCut(r.detailError || '', 120), isFav: Boolean(r.isFav), hasChatHistory: Boolean(r.hasChatHistory), lastSessionId: Boolean(r.lastSessionId), authorName: diagCut(r.authorName || '', 20), authorId: Boolean(r.authorId), tags: Array.isArray(r.tags) ? r.tags.length : 0, maskName: diagCut(r.maskName || '', 20), archiveCount: r.archiveCount, lastCheckedAt: r.lastCheckedAt ? new Date(r.lastCheckedAt).toISOString() : '', fromTrend: Boolean(r._fromTrend) };
  }
  async function diagEnvironment() {
    const env = { script: (typeof GM_info !== 'undefined' && GM_info?.script?.version) || MUFYCARD_VERSION, manager: (typeof GM_info !== 'undefined' && `${GM_info?.scriptHandler || '?'} ${GM_info?.version || ''}`.trim()) || '未知', ua: navigator.userAgent, lang: navigator.language, screen: `${screen.width}x${screen.height}@${W.devicePixelRatio || 1}`, viewport: `${W.innerWidth}x${W.innerHeight}`, page: location.pathname + (currentChatRoleId() ? '?roleId=…' : ''), time: new Date().toISOString() };
    env.storage = {
      gmAsync: typeof GM !== 'undefined' && typeof GM.setValue === 'function', gmSync: typeof GM_setValue === 'function', unsafeWindow: typeof unsafeWindow !== 'undefined', jszip: typeof JSZip !== 'undefined', gmXhr: typeof GM_xmlhttpRequest === 'function' || (typeof GM !== 'undefined' && typeof GM.xmlHttpRequest === 'function')
    };
    try { W.localStorage.setItem('__mufy_diag', '1'); env.storage.localStorage = W.localStorage.getItem('__mufy_diag') === '1'; W.localStorage.removeItem('__mufy_diag'); } catch (e) { env.storage.localStorage = 'ERR ' + diagCut(e?.message || e, 40); }
    try { await new Promise((res, rej) => { const q = W.indexedDB.open('mufycard_diag_probe', 1); q.onsuccess = () => { q.result.close(); res(); }; q.onerror = () => rej(q.error); setTimeout(() => rej(new Error('超时')), 4000); }); env.storage.indexedDB = true; } catch (e) { env.storage.indexedDB = 'ERR ' + diagCut(e?.message || e, 40); }
    try { const est = await navigator.storage?.estimate?.(); if (est) env.storage.quotaMB = `${Math.round((est.usage || 0) / 1048576)}/${Math.round((est.quota || 0) / 1048576)}`; } catch (_) {}
    scanStoredAuth();
    env.login = { hasToken: Boolean(authToken), account: ACCOUNT_CACHE_ID === 'anonymous' ? 'anonymous' : '已登录', accountMatchesNow: currentAccountCacheId() === ACCOUNT_CACHE_ID, tokenExpiresInMin: jwtExpMs(authToken) ? Math.round((jwtExpMs(authToken) - Date.now()) / 60000) : '看不出', storedTokens: readStorageTokens().length, autoRefreshed: authRefreshCount };
    env.scan = { running: scanRunning, paused: scanPaused, roles: scannedRoles.length, detailDone: scannedRoles.filter(r => r._detailScanned).length };
    return env;
  }
  // 每个模块一个检查函数，返回一个对象。
  const DIAG_CHECKS = {
    async role(cat, label) {
      const list = cat === 'trending' ? [] : diagCategoryRoles(cat);
      const ui = panel.querySelector(`#count-${cat === 'all' ? 'total' : cat}`)?.textContent || '';
      const out = { localCount: cat === 'authors' ? new Set(list.map(r => r.authorName)).size : list.length, shownOnScreen: ui };
      if (cat === 'all') {
        out.totalStored = scannedRoles.length; out.byStatus = diagTally(scannedRoles, r => r.linkStatus || 'unknown');
        const a = await diagApi('/api/characters/query_session?pageNum=1&pageSize=20&isFollowed=false'); out.apiChatList = a.ok ? { total: a.data?.total, firstPage: (a.data?.list || a.data?.data || []).length, ms: a.ms } : a.error;
        const b = await diagApi('/api/characters/query_session?pageNum=1&pageSize=20&isFollowed=true'); out.apiFavList = b.ok ? { total: b.data?.total, firstPage: (b.data?.list || b.data?.data || []).length, ms: b.ms } : b.error;
      }
      if (cat === 'unknown') { out.notDetailScanned = list.filter(r => !r._detailScanned).length; out.reasons = diagTally(list, r => diagCut(r.detailError || '', 50)); }
      if (cat === 'deleted') { out.reasons = diagTally(list, r => diagCut(r.detailError || '', 50)); out.fromFolders = list.filter(r => /收藏夹|未返回角色资料/.test(r.detailError || '')).length; }
      if (cat === 'authors') { out.rolesWithAuthor = list.length; out.unknownAuthor = scannedRoles.filter(r => !r.authorName || r.authorName === '未知作者').length; out.authorIdOnly = scannedRoles.filter(r => r.authorId && (!r.authorName || r.authorName === '未知作者')).length; }
      if (cat === 'fav' || cat === 'unfav') {
        // 把网站收藏列表完整读一遍，和本地逐张比对，找出差的是哪几张。
        const favAll = scannedRoles.filter(r => r.isFav);
        out.localFavBreakdown = { all: favAll.length, active: favAll.filter(r => r.linkStatus === 'active').length, deleted: favAll.filter(r => roleIsDeleted(r)).length, pending: favAll.filter(r => !r.linkStatus || r.linkStatus === 'unknown').length };
        const ids = new Set(); let pages = 0, apiTotal = null, dupRows = 0;
        for (let page = 1; page <= 100; page++) {
          const r = await diagApi(`/api/characters/query_session?pageNum=${page}&pageSize=20&isFollowed=true`); pages++;
          if (!r.ok) { out.favListError = r.error; break; }
          apiTotal = r.data?.total; const rows = r.data?.list || r.data?.data || r.data?.rows || [];
          let fresh = 0;
          for (const row of rows) { const c = row?.character || row; const id = String(c?.id ?? c?.characterId ?? row?.characterId ?? '').trim(); if (!id) continue; if (ids.has(id)) dupRows++; else { ids.add(id); fresh++; } }
          if (!rows.length || !fresh || (Number.isFinite(Number(apiTotal)) && ids.size >= Number(apiTotal))) break;
        }
        out.siteFavList = { total: apiTotal, uniqueRead: ids.size, pages, duplicateRows: dupRows };
        const localIds = new Set(favAll.map(r => String(r.id)));
        const describe = id => { const r = scannedRoles.find(x => String(x.id) === id); return r ? { id, name: diagCut(r.name, 20), isFavLocal: Boolean(r.isFav), linkStatus: r.linkStatus || 'unknown', detailError: diagCut(r.detailError || '', 40) } : { id, notInLocalList: true }; };
        const onSiteNotLocal = [...ids].filter(id => !localIds.has(id));
        const localNotOnSite = [...localIds].filter(id => !ids.has(id));
        out.onSiteButNotFavLocally = { count: onSiteNotLocal.length, cards: onSiteNotLocal.slice(0, 15).map(describe) };
        out.favLocallyButNotOnSite = { count: localNotOnSite.length, cards: localNotOnSite.slice(0, 15).map(describe) };
        out.explain = '已收藏分类不计失效的卡；deleted 里的数量就是收藏了但已失效的卡';
      }
      if (cat === 'fav-unchatted' || cat === 'fav-chatted') { out.favTotal = scannedRoles.filter(r => r.isFav).length; out.chatFlagWithoutSession = scannedRoles.filter(r => r.hasChatHistory && !r.lastSessionId).length; out.sessionWithoutChatFlag = scannedRoles.filter(r => !r.hasChatHistory && r.lastSessionId).length; out.withArchives = list.filter(r => Array.isArray(archiveCache.get(String(r.id))) && archiveCache.get(String(r.id)).length).length; }
      if (cat === 'trending') {
        out.cached = trendCache ? { items: trendCache.items?.length, savedAt: trendCache.savedAt, total: trendCache.total } : null;
        const t = await diagApi('/api/characters/query', 'POST', { pageNum: 1, pageSize: 16, sortBy: 'trending', genderText: '全性别', tags: [], search: '', showNsfw: false });
        out.apiTrending = t.ok ? { rows: Array.isArray(t.data?.data) ? t.data.data.length : diagShape(t.data), total: t.data?.total, ms: t.ms } : t.error;
        out.alreadyInList = (trendCache?.items || []).filter(it => scannedRoles.some(r => String(r.id) === String(it.characterId))).length;
      }
      out.sample = list.slice(0, 3).map(diagRoleSummary);
      return out;
    },
    async 'archive-count'() {
      const chatted = archiveRoleUniverse();
      const withData = chatted.filter(r => Array.isArray(archiveCache.get(String(r.id))));
      const out = { chattedCards: chatted.length, fromCardScan: scannedRoles.filter(r => r.lastSessionId || roleHasChatHistory(r)).length, fromArchiveScan: archiveRoles.length, cardsWithArchiveData: withData.length, totalArchives: withData.reduce((n, r) => n + archiveCache.get(String(r.id)).length, 0), errorsInCache: [...archiveCache.values()].filter(v => v && v.error).length, learnedArchiveField };
      const probe = withData[0] || chatted[0];
      if (probe) { const a = await diagApi(`/api/sessions/query_archives?characterId=${encodeURIComponent(probe.id)}`); const rows = a.ok ? (Array.isArray(a.data) ? a.data : (a.data?.data || [])) : null; out.apiProbe = a.ok ? { card: diagCut(probe.name, 20), count: rows?.length, fields: Object.keys(rows?.[0] || {}), ms: a.ms } : a.error; }
      return out;
    },
    async 'archive-search'() {
      const out = { inMemorySessions: dialogMemory.size, learnedArchiveField, lastSearchRunning: chatSearchState.running, lastSearch: lastChatSearchSummary };
      const probe = archiveRoleUniverse().find(r => r.lastSessionId);
      if (probe) { const d = await diagApi(dialogUrl(String(probe.id), probe.lastSessionId, 1, 5)); out.apiDialogs = d.ok ? { card: diagCut(probe.name, 20), total: d.data?.total, hasNext: d.data?.hasNext, rows: (d.data?.data || []).length, fields: Object.keys(d.data?.data?.[0] || {}), contentTypes: [...new Set((d.data?.data || []).flatMap(m => (m.content || []).map(c => c.type)))], ms: d.ms } : d.error; }
      else out.apiDialogs = '没有带会话 ID 的卡（请先扫描角色卡或扫描存档）';
      return out;
    },
    async 'mask-remote'() { const m = await diagApi('/api/masks/query', 'POST', { page: 1, pageNum: 1, pageSize: 100 }); return { cached: remoteMasks.length, apiFirstPage: m.ok ? { rows: (m.data?.list || m.data?.data || m.data?.rows || []).length, shape: diagShape(m.data), ms: m.ms } : m.error, sample: remoteMasks.slice(0, 2).map(x => ({ id: x.maskId, name: diagCut(x.maskName, 20) })) }; },
    async 'mask-local'() { return { localMasks: localMasks.length, fields: Object.keys(localMasks[0] || {}), withoutName: localMasks.filter(x => !String(x.maskName || x.name || '').trim()).length }; },
    async wardrobe(type) {
      const g = wardrobeData?.[type] || { items: [], categories: [] };
      const imgs = g.items.filter(x => x.image); const bytes = imgs.reduce((n, x) => n + String(x.image).length, 0);
      const out = { items: g.items.length, categories: g.categories, uncategorized: g.items.filter(x => !(Array.isArray(x.categories) ? x.categories.length : x.category)).length, withImage: imgs.length, imageMB: +(bytes / 1048576).toFixed(2), urlImages: imgs.filter(x => /^https?:/.test(x.image)).length };
      try { const db = await withTimeoutMufy(readWardrobeDB(), 8000, 'IndexedDB 读取超时'); out.indexedDBItems = db?.[type]?.items?.length ?? null; } catch (e) { out.indexedDBItems = 'ERR ' + diagCut(e?.message || e, 50); }
      return out;
    },
    async 'more-music'() { return { tracks: musicTracks.length, categories: musicCategories.length, mode: musicMode, localFiles: musicTracks.filter(t => /^blob:|^data:|indexeddb/i.test(String(t.url || t.src || ''))).length }; },
    async 'more-command'() { return { items: commandItems.length, categories: [...new Set(commandItems.map(x => x.category || '未分类'))].length }; },
    async 'more-sticker'() { return { items: stickerData.items.length, categories: stickerData.categories, noUrl: stickerData.items.filter(x => !x.url).length }; },
    async 'more-avatar'() { return { items: avatarData.items.length, categories: avatarData.categories }; },
    async 'more-notes'() { return { items: noteItems.length, pinned: noteItems.filter(x => x.pinned).length }; },
    async 'more-persona'() { return { saved: personaSaved.length }; },
    async 'more-folder'() {
      const f = await diagApi('/api/favorites/list?pageNum=1&pageSize=20');
      const rows = f.ok ? folderRowsFromResponse({ data: f.data }) : [];
      const out = { apiFolders: f.ok ? { firstPage: rows.length, total: f.data?.total, ms: f.ms } : f.error, pageLoaded: Array.isArray(folderPageState.folders) ? folderPageState.folders.length : null };
      if (rows[0]) { const c = await diagApi(`/api/favorites/?id=${encodeURIComponent(rows[0].id)}`); out.firstFolderContent = c.ok ? diagShape(c.data) : c.error; }
      return out;
    },
    async 'more-link-import'() {
      const live = scannedRoles.filter(r => !roleIsDeleted(r));
      return { chatListCards: live.length, cardsWithKnownShareCode: live.filter(r => r.shareCode).length, lastImport: lastLinkImportDebug, linkOnly: { checked: live.filter(r => typeof r.linkOnly === 'boolean').length, linkOnly: live.filter(r => r.linkOnly === true).length, withAuthorId: live.filter(r => r.authorId).length, nsfwQueryAccepted: linkOnlyNsfwOk } };
    },
    async 'more-chat-assist'() {
      const rid = currentChatRoleId(); const sc = rid ? findChatScroller() : null;
      return { scrollButtonsOn: chatScrollButtonsOn, onChatPage: Boolean(rid), backgrounds: Object.keys(chatBackgrounds).length, currentHasBackground: Boolean(rid && chatBackgrounds[rid]), scroller: sc ? { tag: sc.tagName, cls: diagCut(String(sc.className || ''), 60), scrollH: sc.scrollHeight, clientH: sc.clientHeight } : null, backgroundApplied: Boolean(document.querySelector('.mufycard-chat-bg')) };
    }
  };
  async function diagPickedRole(role, wantArchives) {
    const id = String(role.id), out = { stored: diagRoleSummary(role) };
    const d = await diagApi(`/api/characters/get?id=${encodeURIComponent(id)}`);
    out.apiDetail = d.ok ? { ms: d.ms, shape: diagShape(d.data), status: d.data?.status ?? d.data?.state ?? null, isDeleted: d.data?.isDeleted ?? null } : { error: d.error, classified: classifyDetailError(d.error) };
    if (role.lastSessionId) { const s = await diagApi(dialogUrl(id, role.lastSessionId, 1, 1)); out.currentSession = s.ok ? { total: s.data?.total, ms: s.ms } : s.error; }
    if (wantArchives || role.lastSessionId) {
      const a = await diagApi(`/api/sessions/query_archives?characterId=${encodeURIComponent(id)}`);
      const rows = a.ok ? (Array.isArray(a.data) ? a.data : (a.data?.data || [])) : null;
      out.archives = a.ok ? { count: rows.length, cached: Array.isArray(archiveCache.get(id)) ? archiveCache.get(id).length : null, fields: Object.keys(rows[0] || {}) } : a.error;
      if (rows && rows[0]) { const sid = rows[0].sourceSessionId || rows[0].sessionId; if (sid) { const t = await diagApi(dialogUrl(id, String(sid), 1, 1)); out.archives.firstArchiveTotal = t.ok ? t.data?.total : t.error; } }
    }
    return out;
  }
  async function runDiagnosis(ui) {
    if (diagState.running) return;
    if (!diagState.modules.size) { showToast('请至少勾选一个模块。', 'err'); return; }
    diagState.running = true; ui.run.disabled = true; ui.run.textContent = '诊断中…';
    const steps = [{ label: '基础环境', fn: async report => { report.environment = await diagEnvironment(); } }];
    for (const key of diagState.modules) {
      const roleItem = DIAG_GROUPS[0].items.find(x => x[0] === key);
      steps.push({ label: diagLabel(key), fn: async report => {
        try {
          let res;
          if (roleItem) res = await DIAG_CHECKS.role(roleItem[2], roleItem[1]);
          else if (key === 'more-wardrobe-user') res = await DIAG_CHECKS.wardrobe('user');
          else if (key === 'more-wardrobe-char') res = await DIAG_CHECKS.wardrobe('char');
          else res = await DIAG_CHECKS[key]();
          report.modules[diagLabel(key)] = res;
        } catch (e) { report.modules[diagLabel(key)] = { checkError: String(e?.message || e).slice(0, 200) }; }
      } });
    }
    const wantArchives = [...diagState.modules].some(k => k.startsWith('archive-'));
    for (const role of diagState.picked) steps.push({ label: `指定卡：${role.name || role.id}`, fn: async report => { try { report.pickedCards.push(await diagPickedRole(role, wantArchives)); } catch (e) { report.pickedCards.push({ id: role.id, checkError: String(e?.message || e) }); } } });
    const report = { title: 'MufyCard 诊断报告', contact: ui.contact.value.trim(), note: ui.note.value.trim(), modulesChecked: [...diagState.modules].map(diagLabel), modules: {}, pickedCards: [] };
    try {
      for (let i = 0; i < steps.length; i++) {
        ui.bar.style.width = `${Math.round(i / steps.length * 100)}%`;
        ui.status.textContent = `正在检查 ${i + 1}/${steps.length}：${steps[i].label}`;
        await steps[i].fn(report);
      }
      ui.bar.style.width = '100%';
      ui.status.textContent = `诊断完成，共检查 ${steps.length} 项。`;
      diagState.report = JSON.stringify(report, null, 1);
      ui.result.value = diagState.report; ui.resultBox.style.display = 'flex'; ui.reopen.style.display = '';
    } finally { diagState.running = false; ui.run.disabled = false; ui.run.textContent = '重新诊断'; }
  }
  async function sendDiagnosisEmail(ui) {
    const text = diagState.report; if (!text) return;
    const note = ui.note.value.trim(), contact = ui.contact.value.trim();
    const contactIsEmail = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(contact);
    const subject = `MufyCard 诊断报告 ${new Date().toLocaleString('zh-CN', { hour12: false })}${contact ? ` · ${contact.slice(0, 30)}` : ''}${note ? ` · ${note.slice(0, 30)}` : ''}`;
    const custom = ui.formspree.value.trim(), email = ui.email.value.trim();
    try { W.localStorage.setItem(DIAG_FORMSPREE_KEY, custom); W.localStorage.setItem(DIAG_EMAIL_KEY, email); } catch (_) {}
    if (custom && !/^https:\/\/formspree\.io\/f\/[A-Za-z0-9]+$/.test(custom)) { showToast('Formspree 链接格式应为 https://formspree.io/f/xxxx', 'err'); return; }
    const endpoint = custom || DIAG_DEFAULT_FORMSPREE;
    // ① 直接发送（Formspree 代发到邮箱）。
    ui.send.disabled = true; ui.send.textContent = '发送中…';
    try {
      const resp = await fetch(endpoint, { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' }, body: JSON.stringify({ _subject: subject, ...(contactIsEmail ? { email: contact } : {}), contact: contact || '（没有填写）', note: note || '（没有填写）', message: text }) });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      showToast('诊断报告已发送。', 'ok');
      return;
    } catch (e) {
      showToast(`直接发送失败（${e?.message || e}），改为打开邮件 App；也可以用「一键复制」。`, 'err');
    } finally { ui.send.disabled = false; ui.send.textContent = '发送到邮箱'; }
    // ② 失败时：打开邮件 App（正文太长只放前面一部分，完整内容请用复制）。
    const body = (contact ? `联系方式：${contact}\n` : '') + (note ? `问题描述：${note}\n\n` : '') + (text.length > 1800 ? text.slice(0, 1800) + '\n…（内容太长已截断，完整报告请在诊断窗口点「一键复制」）' : text);
    const link = document.createElement('a');
    link.href = `mailto:${encodeURIComponent(email)}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
    link.style.display = 'none'; document.body.appendChild(link); link.click(); setTimeout(() => link.remove(), 500);
  }
  // 4.3.5：导入链接——粘贴任意文字，挑出 roleId=数字 的角色链接，逐个检查在当前账号上是否有效，
  // 有效的列成可勾选的清单，可一键勾选未收藏的、一键收藏，并可顺便加入一个收藏夹。
  // 从任意文字里挑出链接：roleId=数字 或 shareCode=分享码；链接前面那行文字当作「备注名」，不影响识别。
  function extractLinksFromText(text) {
    const src = String(text || ''); const out = []; const seen = new Set();
    const re = /(?:roleId|characterId)=(\d{3,})|shareCode=([A-Za-z0-9_-]{4,})/gi; let m, last = 0;
    while ((m = re.exec(src))) {
      const before = src.slice(last, m.index).replace(/https?:\/\/\S*$/i, '');
      const label = (before.split(/\n/).map(x => x.replace(/https?:\/\/\S+/gi, '').trim()).filter(Boolean).pop() || '').replace(/[。，,;；]+$/, '').slice(0, 80);
      last = re.lastIndex;
      const key = m[1] ? `id:${m[1]}` : `sc:${m[2]}`; if (seen.has(key)) continue; seen.add(key);
      out.push(m[1] ? { key, id: m[1], label } : { key, code: m[2], id: '', label });
    }
    return out;
  }
  let lastLinkImportDebug = null;
  // 4.3.7：仅链接的卡只有聊过的账号才能打开，所以分享码要在「你的聊天列表」里对：
  // 角色详情里带着它自己的分享码，逐张核对（核对过的会记在卡上，下次直接对上）；详情里没有分享码时，按链接前的卡名对。
  function extractShareCodeFromDetail(d, depth = 0) {
    if (!d || typeof d !== 'object' || depth > 2) return '';
    for (const [k, v] of Object.entries(d)) {
      if (typeof v === 'string' && /share/i.test(k)) {
        const m = v.match(/shareCode=([A-Za-z0-9_-]{4,})/); if (m) return m[1];
        if (/^[A-Za-z0-9_-]{6,40}$/.test(v) && !/^\d+$/.test(v)) return v;
      }
    }
    for (const v of Object.values(d)) if (v && typeof v === 'object' && !Array.isArray(v)) { const c = extractShareCodeFromDetail(v, depth + 1); if (c) return c; }
    return '';
  }
  const normCardName = t => String(t || '').replace(/[\s【】\[\]（）()「」『』<>《》·・,，\/、|｜:：!！?？~～\-_.。'"“”‘’#＃*＊]/g, '').toLowerCase();
  function labelMatchesName(label, name) {
    const n = normCardName(name); if (n.length < 2) return false;
    const full = normCardName(label); const core = normCardName(String(label || '').split(/[【\[（(「『<《]/)[0]);
    if (n === full || n === core) return true;
    return core.length >= 2 && (n.includes(core) || core.includes(n)) || (full.length >= 2 && full.includes(n) && n.length >= 4);
  }
  function linkDetailInfo(detailData) {
    const d = detailData?.data?.data || detailData?.data || detailData?.character || detailData;
    const ok = Boolean(d && typeof d === 'object' && !Array.isArray(d) && (d.id || d.characterId || d.name || d.characterName || d.authorId || d.authorName));
    const statusText = String(d?.status ?? d?.linkStatus ?? d?.state ?? '').toLowerCase();
    const dead = d?.isDeleted === true || d?.deleted === true || d?.isAvailable === false || d?.available === false || /^(deleted|removed|expired|offline|unavailable|disabled|下架|已下架|已删除|失效)$/.test(statusText);
    const pick = (...v) => v.find(x => typeof x === 'string' && x.trim());
    const fav = [d?.isFollowed, d?.isFavorite, d?.followed, d?.isFollow, d?.favorite].find(v => typeof v === 'boolean');
    return { valid: ok && !dead, why: !ok ? '角色详情接口没返回角色资料' : dead ? `网站标记为不可用（${statusText || 'isDeleted/available'}）` : '', name: pick(d?.name, d?.characterName) || '', author: pick(d?.authorName, d?.creatorName, d?.author?.nickname, d?.author?.username, d?.user?.nickname, d?.user?.username, d?.nickname) || '', fav };
  }
  function openLinkImportDialog() {
    const old = panel.querySelector('#link-import-overlay'); if (old) old.remove();
    const overlay = document.createElement('div'); overlay.className = 'wardrobe-detail-backdrop'; overlay.id = 'link-import-overlay';
    overlay.innerHTML = `<section class="wardrobe-detail" style="max-width:380px;width:100%;height:min(86vh,640px);display:flex;flex-direction:column;gap:8px;overflow:hidden">
      <div class="mc-dhead"><button aria-label="返回" type="button" data-li-back><svg width="16" height="16" viewBox="0 0 16 16" style="display:block"><path d="M10 3L5 8l5 5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg></button><b class="mc-dt">🔗 导入链接</b><button type="button" data-li-back aria-label="关闭">×</button></div>
      <div style="flex:1;min-height:0;overflow-y:auto;-webkit-overflow-scrolling:touch;display:grid;gap:8px;align-content:start">
        <p style="margin:0;font-size:12px;color:#bdbdca">把角色链接粘贴到下面，可以带着卡名、标签等文字，一行一个或一大段都行。支持分享链接（<code>shareCode=…</code>）和 <code>roleId=数字</code> 链接。分享链接会在<b>你这个账号的聊天列表</b>里核对：聊过、能打开的算有效，聊天列表里没有的算无效。需要先在「角色卡」页扫描过一次。</p>
        <textarea data-li-text rows="5" placeholder="例如：\n校园时刻【傲娇/毒舌】\nhttps://roludoc.com/chat?shareCode=…" style="width:100%;box-sizing:border-box;font-size:16px;resize:vertical"></textarea>
        <div style="display:flex;gap:6px;align-items:center"><button type="button" data-li-run style="flex:1">开始识别</button><button type="button" data-li-stop style="display:none">停止</button></div>
        <div data-li-progress style="display:none;height:6px;border-radius:4px;background:#ffffff1a;overflow:hidden"><div data-li-bar style="height:100%;width:0;background:#8b7cf6;transition:width .2s"></div></div>
        <div data-li-status style="font-size:12px;color:#d6d0f0"></div>
        <div data-li-result style="display:none;gap:6px">
          <div style="display:flex;gap:6px;flex-wrap:wrap"><button type="button" data-li-pick-unfav>勾选未收藏的</button><button type="button" data-li-pick-all>全选</button><button type="button" data-li-pick-none>全不选</button></div>
          <div data-li-list style="display:grid;gap:5px"></div>
          <details data-li-bad-wrap style="font-size:12px"><summary style="cursor:pointer;color:var(--dim)" data-li-bad-sum></summary><div data-li-bad style="display:grid;gap:3px;margin-top:5px;overflow-wrap:anywhere"></div></details>
        </div>
      </div>
      <div data-li-actions style="display:none;gap:6px;border-top:1px solid var(--border);padding-top:8px">
        <details data-li-folder-wrap style="font-size:12px"><summary style="cursor:pointer;color:#d6d0f0" data-li-folder-sum>同时加入收藏夹：不加入（点开选择）</summary><div style="display:grid;gap:5px;margin-top:6px"><input data-li-folder-q type="search" placeholder="搜索收藏夹…" autocomplete="off" style="font-size:16px"><select data-li-folder><option value="">不加入收藏夹</option></select></div></details>
        <button type="button" data-li-fav style="font-weight:700">⭐ 收藏选中的 0 个</button>
      </div>
    </section>`;
    panel.appendChild(overlay);
    const q = s => overlay.querySelector(s);
    let running = false, stopFlag = false, rows = [];
    const close = () => { if (running) { stopFlag = true; } overlay.remove(); };
    overlay.querySelectorAll('[data-li-back]').forEach(b => b.onclick = close);
    const linkOf = r => r.code ? `https://roludoc.com/chat?shareCode=${encodeURIComponent(r.code)}` : `https://chat.mufy.ai/chat?roleId=${encodeURIComponent(r.id)}`;
    const tagOf = r => escapeHtml(r.label || r.code || r.id);
    const knownFav = id => { const r = scannedRoles.find(x => String(x.id) === String(id)); return r ? Boolean(r.isFav) : undefined; };
    const countSel = () => { const n = overlay.querySelectorAll('[data-li-check]:checked').length; q('[data-li-fav]').textContent = `⭐ 收藏选中的 ${n} 个`; q('[data-li-fav]').disabled = !n || running; };
    const render = () => {
      const good = rows.filter(r => r.state === 'valid'), bad = rows.filter(r => r.state === 'invalid'), fail = rows.filter(r => r.state === 'fail');
      q('[data-li-list]').innerHTML = good.length ? good.map(r => `<label style="display:flex;align-items:center;gap:8px;padding:7px;border:1px solid #484454;border-radius:8px"><input type="checkbox" data-li-check="${escapeHtml(r.key)}" ${r.checked ? 'checked' : ''} style="width:20px;height:20px;flex:none"><span style="flex:1;min-width:0;overflow-wrap:anywhere"><b>${escapeHtml(r.name || r.label || `角色 ${r.id}`)}</b>${r.author ? `<small style="color:var(--dim)"> · ${escapeHtml(r.author)}</small>` : ''}${r.label && r.name && r.label !== r.name ? `<br><small style="color:#bdbdca">${escapeHtml(r.label)}</small>` : ''}<br><a href="${escapeHtml(linkOf(r))}" target="_blank" rel="noopener" style="font-size:11px;color:#a99cf5">打开 ↗</a></span>${r.matchBy === 'name' ? `<span style="flex:none;font-size:10px;padding:2px 6px;border-radius:999px;border:1px solid #8b7cf655;color:#c9c0ff" title="详情里没有分享码，按链接前的卡名对上的">按卡名${r.sameName > 1 ? `·同名${r.sameName}` : ''}</span>` : ''}${r.fav ? '<span style="flex:none;font-size:11px;padding:2px 7px;border-radius:999px;background:#f5c54222;color:#f5c542;border:1px solid #f5c54255">★ 已收藏</span>' : ''}</label>`).join('') : '<div style="font-size:12px;color:var(--dim)">没有有效的链接。</div>';
      overlay.querySelectorAll('[data-li-check]').forEach(c => c.onchange = () => { const r = rows.find(x => x.key === c.dataset.liCheck); if (r) r.checked = c.checked; countSel(); });
      q('[data-li-bad-wrap]').style.display = (bad.length || fail.length) ? '' : 'none';
      q('[data-li-bad-sum]').textContent = `无效 ${bad.length} 个${fail.length ? `，读取失败 ${fail.length} 个` : ''}（点开查看）`;
      q('[data-li-bad]').innerHTML = [...bad.map(r => `<div>❌ ${tagOf(r)}：${escapeHtml(r.reason || '已删除或不可见')}</div>`), ...fail.map(r => `<div>⚠️ ${tagOf(r)}：${escapeHtml(r.reason || '读取失败')}</div>`)].join('') + (fail.length && !running ? `<button type="button" data-li-retry style="margin-top:4px">重试读取失败的 ${fail.length} 个</button>` : '') + (!running && lastLinkImportDebug && lastLinkImportDebug.items ? `<button type="button" data-li-copydbg style="margin-top:4px">📋 复制识别详情（发给作者）</button>` : '');
      const rt = q('[data-li-retry]'); if (rt) rt.onclick = () => check(fail);
      const cd = q('[data-li-copydbg]'); if (cd) cd.onclick = async () => { const txt = JSON.stringify({ version: '4.3.7', ua: navigator.userAgent, detail: lastLinkImportDebug }, null, 1); try { await navigator.clipboard.writeText(txt); showToast('已复制，可以直接粘贴发给我。', 'ok'); } catch (_) { const ta = document.createElement('textarea'); ta.value = txt; ta.style.cssText = 'width:100%;height:120px;font-size:12px'; cd.after(ta); ta.select(); showToast('复制不了，已显示在下面，请长按全选复制。', 'err'); } };
      q('[data-li-result]').style.display = 'grid'; q('[data-li-actions]').style.display = good.length ? 'grid' : 'none';
      countSel();
    };
    // 把分享码对到聊天列表里的卡。
    const matchShareRows = async shareRows => {
      const dbg = lastLinkImportDebug; const pending = new Map(shareRows.map(r => [r.code, r]));
      const take = (r, role, by) => { r.id = String(role.id); r.matchBy = by; pending.delete(r.code); };
      const live = scannedRoles.filter(x => !roleIsDeleted(x));
      for (const role of live) if (role.shareCode && pending.has(role.shareCode)) take(pending.get(role.shareCode), role, 'code');
      dbg.chatList = live.length; dbg.localHits = shareRows.length - pending.size;
      const unchecked = live.filter(x => !x.shareCode);
      const nameScore = role => [...pending.values()].some(r => labelMatchesName(r.label, role.name)) ? 1 : 0;
      const queue = unchecked.slice().sort((x, y) => nameScore(y) - nameScore(x));
      let noField = false; try { noField = W.localStorage.getItem('mufycard_share_field_absent') === '1'; } catch (_) {}
      if (noField && !live.some(x => x.shareCode)) queue.length = 0; // 之前确认过详情里没有分享码：直接按卡名对，不再逐张请求
      const total = queue.length; let checked = 0, fieldSeen = live.some(x => x.shareCode), sawField = '';
      const step = () => { q('[data-li-bar]').style.width = `${total ? Math.round(checked / total * 100) : 100}%`; q('[data-li-status]').textContent = `正在你的聊天列表里核对 ${checked}/${total} 张卡…（已对上 ${shareRows.length - pending.size}/${shareRows.length}）`; };
      if (pending.size && queue.length) step();
      const worker = async () => {
        while (queue.length && pending.size && !stopFlag) {
          if (checked >= 15 && !fieldSeen) break; // 角色详情里根本没有分享码：改用卡名对
          const role = queue.shift();
          for (let attempt = 0; attempt < 4; attempt++) {
            try {
              const raw = await apiRequest(`/api/characters/get?id=${encodeURIComponent(role.id)}`);
              const d = raw?.data?.data || raw?.data || raw?.character || raw;
              const sc = extractShareCodeFromDetail(d);
              if (sc) { fieldSeen = true; role.shareCode = sc; if (!sawField) sawField = Object.keys(d || {}).filter(k => /share/i.test(k)).join(','); }
              const text = JSON.stringify(raw || '');
              for (const [code, r] of [...pending]) if (sc === code || text.includes(code)) take(r, role, 'code');
              break;
            } catch (e) {
              const kind = classifyDetailError(String(e?.message || e));
              if (kind === 'deleted') break;
              if (kind === 'auth') { authToken = ''; scanStoredAuth(); }
              if (attempt < 3) await sleep(kind === 'ratelimit' ? 3000 * (attempt + 1) : 800);
            }
          }
          checked++; step(); await sleep(120);
        }
      };
      await Promise.all([worker(), worker(), worker()]);
      dbg.checked = checked; dbg.detailHasShareCode = fieldSeen; dbg.shareField = sawField;
      try { if (!fieldSeen && checked >= 15) W.localStorage.setItem('mufycard_share_field_absent', '1'); if (fieldSeen) W.localStorage.removeItem('mufycard_share_field_absent'); } catch (_) {}
      if (fieldSeen) saveScanCacheSoon();
      // 详情里没有分享码（或没核对完）：按链接前面的卡名在聊天列表里找。
      for (const r of [...pending.values()]) {
        const hits = live.filter(role => labelMatchesName(r.label, role.name));
        if (hits.length) { take(r, hits[0], 'name'); r.sameName = hits.length; }
      }
      const finished = !stopFlag && (!queue.length || !fieldSeen);
      for (const r of pending.values()) Object.assign(r, finished ? { state: 'invalid', reason: fieldSeen ? '这个账号的聊天列表里找不到（没聊过，或卡已失效）' : '聊天列表里没有同名的卡（网站的卡资料里不带分享码，只能按链接前的卡名找；如果卡名写得和网站上不一样也会找不到）' } : { state: 'fail', reason: '还没核对完（已停止），可以点「重试」继续' });
      dbg.items = shareRows.map(r => ({ code: r.code, label: r.label, id: r.id || '', by: r.matchBy || '', state: r.state || '' }));
    };
    const check = async list => {
      if (running || !list.length) return;
      running = true; stopFlag = false; q('[data-li-run]').disabled = true; q('[data-li-stop]').style.display = ''; q('[data-li-progress]').style.display = '';
      list.forEach(r => { if (r.state === 'fail') r.state = ''; });
      const shares = list.filter(r => r.code && !r.id);
      if (shares.length) await matchShareRows(shares);
      let done = 0; const queue = list.filter(r => r.id && !r.state && !stopFlag); const total = queue.length;
      const step = () => { q('[data-li-bar]').style.width = `${total ? Math.round(done / total * 100) : 100}%`; q('[data-li-status]').textContent = `正在检查链接是否正常 ${done}/${total}…`; };
      if (total) step();
      const worker = async () => {
        while (queue.length && !stopFlag) {
          const r = queue.shift();
          for (let attempt = 0; attempt < 4; attempt++) {
            try {
              const info = linkDetailInfo(await apiRequest(`/api/characters/get?id=${encodeURIComponent(r.id)}`));
              if (info.valid) { const kf = knownFav(r.id); Object.assign(r, { state: 'valid', name: info.name, author: info.author, fav: typeof info.fav === 'boolean' ? info.fav : Boolean(kf), reason: '' }); }
              else Object.assign(r, { state: 'invalid', reason: info.why || '已删除或不可见' });
              break;
            } catch (e) {
              const msg = String(e?.message || e).slice(0, 120); const kind = classifyDetailError(msg);
              if (kind === 'deleted') { Object.assign(r, { state: 'invalid', reason: `已删除或不存在（网站返回：${msg.slice(0, 60)}）` }); break; }
              if (kind === 'auth') { authToken = ''; scanStoredAuth(); }
              Object.assign(r, { state: 'fail', reason: kind === 'ratelimit' ? '请求太频繁' : kind === 'auth' ? '登录凭证失效' : msg });
              if (attempt < 3) await sleep(kind === 'ratelimit' ? 3000 * (attempt + 1) : 800);
            }
          }
          done++; step(); await sleep(120);
        }
      };
      await Promise.all([worker(), worker(), worker()]);
      running = false; q('[data-li-run]').disabled = false; q('[data-li-stop]').style.display = 'none';
      if (!overlay.isConnected) return;
      const good = rows.filter(r => r.state === 'valid');
      q('[data-li-status]').textContent = `${stopFlag ? '已停止。' : '识别完成。'}共 ${rows.length} 个链接：有效 ${good.length} 个（其中已收藏 ${good.filter(r => r.fav).length} 个），无效 ${rows.filter(r => r.state === 'invalid').length} 个${rows.some(r => r.state === 'fail') ? `，没查完 ${rows.filter(r => r.state === 'fail').length} 个` : ''}。`;
      render();
    };
    q('[data-li-run]').onclick = () => {
      const links = extractLinksFromText(q('[data-li-text]').value);
      if (!links.length) { q('[data-li-status]').textContent = '没找到角色链接（shareCode=… 或 roleId=…），请检查粘贴的内容。'; return; }
      if (links.some(l => l.code) && !scannedRoles.some(r => !roleIsDeleted(r))) { q('[data-li-status]').textContent = '分享链接要在你的聊天列表里核对：请先到「角色卡」页扫描一次，再回来识别。'; return; }
      lastLinkImportDebug = { at: new Date().toISOString() };
      rows = links.map(l => ({ ...l, state: '', checked: false }));
      q('[data-li-result]').style.display = 'none'; q('[data-li-actions]').style.display = 'none';
      check(rows);
    };
    q('[data-li-stop]').onclick = () => { stopFlag = true; };
    const setChecks = fn => { rows.filter(r => r.state === 'valid').forEach(r => { r.checked = fn(r); }); render(); };
    q('[data-li-pick-unfav]').onclick = () => setChecks(r => !r.fav);
    q('[data-li-pick-all]').onclick = () => setChecks(() => true);
    q('[data-li-pick-none]').onclick = () => setChecks(() => false);
    // 收藏夹下拉（可搜索）
    let folders = []; const fsel = q('[data-li-folder]'), fq = q('[data-li-folder-q]');
    const fillF = () => { const k = (fq.value || '').trim().toLowerCase(); const prev = fsel.value; const list = k ? folders.filter(f => String(f.name || '').toLowerCase().includes(k)) : folders; fsel.innerHTML = '<option value="">不加入收藏夹</option>' + list.map(f => `<option value="${escapeHtml(f.id)}">${escapeHtml(f.name || `收藏夹 ${f.id}`)}</option>`).join(''); if (list.some(f => String(f.id) === prev)) fsel.value = prev; else if (k && list.length === 1) fsel.value = String(list[0].id); };
    const sumF = () => { q('[data-li-folder-sum]').textContent = `同时加入收藏夹：${fsel.value ? `「${fsel.selectedOptions[0]?.textContent || ''}」` : '不加入'}（点开选择）`; };
    fq.addEventListener('input', () => { fillF(); sumF(); }); fsel.addEventListener('change', sumF);
    requestFavoriteFolders().then(f => { folders = f || []; if (overlay.isConnected) fillF(); }).catch(() => {});
    q('[data-li-fav]').onclick = async () => {
      const picked = rows.filter(r => r.state === 'valid' && r.checked && r.id); if (!picked.length || running) return;
      const folderId = fsel.value; const folderName = fsel.selectedOptions[0]?.textContent || '';
      running = true; countSel(); q('[data-li-fav]').textContent = '正在收藏…';
      let ok = 0, failed = 0;
      for (const r of picked) {
        if (!overlay.isConnected) break;
        if (!r.fav) {
          try { await apiRequest('/api/characters/follow', 'POST', { characterId: r.id, isFavorite: true }); r.fav = true; ok++; const known = scannedRoles.find(x => String(x.id) === String(r.id)); if (known) known.isFav = true; }
          catch (e) { failed++; console.debug('[MufyCard] 导入链接收藏失败：', r.id, e); }
          await sleep(150);
        }
        q('[data-li-status]').textContent = `正在收藏 ${ok + failed}/${picked.length}…`;
      }
      let folderMsg = '';
      if (folderId) { try { await addCharactersToFavoriteFolder(folderId, picked.filter(r => r.fav).map(r => r.id)); folderMsg = `，并加入收藏夹「${folderName}」`; } catch (e) { folderMsg = `；加入收藏夹失败：${String(e?.message || e).slice(0, 60)}`; } }
      running = false; picked.forEach(r => { if (r.fav) r.checked = false; });
      if (!overlay.isConnected) return;
      q('[data-li-status]').textContent = `完成：新收藏 ${ok} 个${failed ? `，失败 ${failed} 个（还勾着，可以再点一次）` : ''}${folderMsg}。角色卡列表点「更新当前状态」后会出现新收藏的卡。`;
      render(); saveScanCacheSoon(); try { updateReport(); } catch (_) {}
      showToast(`已收藏 ${ok} 个${failed ? `，失败 ${failed} 个` : ''}${folderMsg}`, failed ? 'err' : 'ok');
    };
    setTimeout(() => { try { q('[data-li-text]').focus(); } catch (_) {} }, 50);
  }
  function openDiagnosisDialog() {
    const old = shadow.querySelector('#diag-overlay'); if (old) old.remove();
    diagState.picked = []; diagState.query = '';
    const overlay = document.createElement('div'); overlay.id = 'diag-overlay';
    overlay.style.cssText = 'position:fixed;inset:0;z-index:2147483647;display:flex;align-items:center;justify-content:center;padding:12px;background:#000a;color:var(--fg);font-size:13px;';
    const groupsHtml = DIAG_GROUPS.map(g => `<fieldset style="border:1px solid var(--border);border-radius:9px;padding:6px 8px;margin:0"><legend style="padding:0 4px;font-size:12px;color:#d2c9ff">${escapeHtml(g.group)} <button type="button" data-diag-all="${escapeHtml(g.group)}" style="padding:2px 7px;font-size:10px">全选</button></legend><div style="display:flex;flex-wrap:wrap;gap:4px 10px">${g.items.map(it => `<label style="display:inline-flex;align-items:center;gap:4px;font-size:12px;padding:3px 0"><input type="checkbox" data-diag-mod="${it[0]}" ${diagState.modules.has(it[0]) ? 'checked' : ''} style="width:16px;height:16px">${escapeHtml(it[1])}</label>`).join('')}</div></fieldset>`).join('');
    overlay.innerHTML = `<section id="diag-root" class="wardrobe-detail" style="max-width:380px;width:100%;max-height:92vh;overflow-y:auto;-webkit-overflow-scrolling:touch;display:grid;gap:9px">
      <div class="mc-dhead"><button aria-label="返回" type="button" data-diag-back><svg width="16" height="16" viewBox="0 0 16 16" style="display:block"><path d="M10 3L5 8l5 5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg></button><b class="mc-dt">🩺 诊断</b><button type="button" data-diag-close>×</button></div>
      <div style="font-size:11px;color:var(--dim);line-height:1.5">① 勾选出问题的模块 → ② 可以再挑出有问题的卡（可选，最多 3 张）→ ③ 点「开始诊断」。报告里不包含聊天内容和登录凭证。</div>
      ${groupsHtml}
      <div style="display:grid;gap:5px"><div style="font-size:12px">有问题的卡（可选）：</div><input data-diag-search type="search" autocomplete="off" placeholder="搜索所选模块里的卡名" style="font-size:16px;min-width:0"><div data-diag-picked style="display:flex;flex-wrap:wrap;gap:5px"></div><div data-diag-results style="display:grid;gap:4px;max-height:150px;overflow:auto"></div></div>
      <input data-diag-contact type="text" autocomplete="email" placeholder="联系方式（可选）：邮箱或小红书号" style="font-size:16px;min-width:0">
      <textarea data-diag-note placeholder="问题描述（可选，会一起发送）" style="width:100%;height:54px;box-sizing:border-box;font-size:16px;background:#15151b;color:var(--fg);border:1px solid var(--border);border-radius:7px;padding:6px 8px"></textarea>
      <button type="button" data-diag-run style="padding:9px;font-size:13px;background:#51458f">开始诊断</button>
      <div style="display:grid;gap:4px"><div style="height:8px;border-radius:4px;background:#ffffff14;overflow:hidden"><div data-diag-bar style="height:100%;width:0;background:#b7a1f2;transition:width .25s"></div></div><div data-diag-status style="font-size:11px;color:var(--dim)">还没开始</div></div>
      <button type="button" data-diag-reopen style="display:none">查看诊断结果</button>
      </section>
      <div data-diag-resultbox style="display:none;position:fixed;inset:0;z-index:2147483647;align-items:center;justify-content:center;padding:14px;background:#000b">
       <section id="diag-result-card" class="wardrobe-detail" style="max-width:360px;width:100%;max-height:88vh;overflow-y:auto;display:grid;gap:8px">
        <div class="mc-dhead"><button aria-label="返回" type="button" data-diag-result-back><svg width="16" height="16" viewBox="0 0 16 16" style="display:block"><path d="M10 3L5 8l5 5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg></button><b class="mc-dt">✅ 诊断完成</b><button type="button" data-diag-result-close>×</button></div>
        <div style="font-size:11px;color:var(--dim);line-height:1.5">报告不会自动发送。点「一键复制」或「发送到邮箱」才会处理。报告里没有聊天内容和登录凭证。</div>
        <textarea data-diag-result readonly style="width:100%;height:180px;box-sizing:border-box;font-size:11px;font-family:monospace;background:#15151b;color:var(--fg);border:1px solid var(--border);border-radius:7px"></textarea>
        <div style="display:flex;gap:6px"><button type="button" data-diag-copy style="flex:1;padding:9px">一键复制</button><button type="button" data-diag-send style="flex:1;padding:9px">发送到邮箱</button></div>
        <details style="font-size:11px"><summary style="cursor:pointer;color:var(--dim)">邮箱设置（一般不用改）</summary><div style="display:grid;gap:5px;margin-top:6px"><input data-diag-formspree type="url" placeholder="不填 = 默认直接发给作者；也可以换成自己的 Formspree 链接" style="font-size:16px;min-width:0"><input data-diag-email type="email" placeholder="（备用）收件邮箱：只有直接发送失败时才打开邮件 App" style="font-size:16px;min-width:0"></div></details>
       </section>
      </div>`;
    shadow.appendChild(overlay);
    const q = sel => overlay.querySelector(sel);
    const ui = { contact: q('[data-diag-contact]'), reopen: q('[data-diag-reopen]'), note: q('[data-diag-note]'), run: q('[data-diag-run]'), bar: q('[data-diag-bar]'), status: q('[data-diag-status]'), result: q('[data-diag-result]'), resultBox: q('[data-diag-resultbox]'), send: q('[data-diag-send]'), formspree: q('[data-diag-formspree]'), email: q('[data-diag-email]') };
    try { ui.formspree.value = W.localStorage.getItem(DIAG_FORMSPREE_KEY) || ''; ui.email.value = W.localStorage.getItem(DIAG_EMAIL_KEY) || ''; ui.contact.value = W.localStorage.getItem(DIAG_CONTACT_KEY) || ''; } catch (_) {}
    ui.contact.addEventListener('change', () => { try { W.localStorage.setItem(DIAG_CONTACT_KEY, ui.contact.value.trim()); } catch (_) {} });
    const close = () => { if (!diagState.running) overlay.remove(); };
    q('[data-diag-close]').onclick = close;
    q('[data-diag-back]').onclick = close;
    q('[data-diag-result-back]').onclick = () => { ui.resultBox.style.display = 'none'; };
    q('[data-diag-result-close]').onclick = () => { ui.resultBox.style.display = 'none'; close(); };
    ui.reopen.onclick = () => { ui.resultBox.style.display = 'flex'; };
    ui.resultBox.addEventListener('click', e => { if (e.target === ui.resultBox) ui.resultBox.style.display = 'none'; });
    overlay.addEventListener('click', e => { if (e.target === overlay) close(); });
    const renderPicker = () => {
      const qq = diagState.query.trim().toLocaleLowerCase();
      const pickedIds = new Set(diagState.picked.map(r => String(r.id)));
      const pool = diagCandidateRoles().filter(r => !pickedIds.has(String(r.id)) && (!qq || String(r.name || '').toLocaleLowerCase().includes(qq) || String(r.id) === qq));
      q('[data-diag-picked]').innerHTML = diagState.picked.map(r => `<button type="button" data-diag-unpick="${escapeHtml(r.id)}" style="padding:3px 8px;font-size:11px;background:#51458f">${escapeHtml(diagCut(r.name || r.id, 16))} ×</button>`).join('');
      q('[data-diag-results]').innerHTML = diagState.picked.length >= 3 ? '<div style="font-size:11px;color:var(--dim)">最多选 3 张。</div>' : (pool.slice(0, 30).map(r => `<button type="button" data-diag-pick="${escapeHtml(r.id)}" style="text-align:left;font-size:12px;padding:5px 8px;overflow-wrap:anywhere">${escapeHtml(r.name || r.id)}${r.detailError ? ` <small style="color:#ff9aa8">${escapeHtml(diagCut(r.detailError, 20))}</small>` : ''}</button>`).join('') + (pool.length > 30 ? `<div style="font-size:11px;color:var(--dim)">还有 ${pool.length - 30} 张，请输入卡名缩小范围。</div>` : '') || `<div style="font-size:11px;color:var(--dim)">${scannedRoles.length ? '没有匹配的卡' : '还没有扫描过角色卡'}</div>`);
    };
    overlay.addEventListener('change', e => { const cb = e.target.closest('[data-diag-mod]'); if (!cb) return; cb.checked ? diagState.modules.add(cb.dataset.diagMod) : diagState.modules.delete(cb.dataset.diagMod); renderPicker(); });
    overlay.addEventListener('click', e => {
      const all = e.target.closest('[data-diag-all]'); if (all) { const g = DIAG_GROUPS.find(x => x.group === all.dataset.diagAll); const on = !g.items.every(it => diagState.modules.has(it[0])); for (const it of g.items) on ? diagState.modules.add(it[0]) : diagState.modules.delete(it[0]); overlay.querySelectorAll('[data-diag-mod]').forEach(cb => { cb.checked = diagState.modules.has(cb.dataset.diagMod); }); renderPicker(); return; }
      const pick = e.target.closest('[data-diag-pick]'); if (pick) { const r = diagCandidateRoles().find(x => String(x.id) === pick.dataset.diagPick); if (r && diagState.picked.length < 3) diagState.picked.push(r); renderPicker(); return; }
      const un = e.target.closest('[data-diag-unpick]'); if (un) { diagState.picked = diagState.picked.filter(x => String(x.id) !== un.dataset.diagUnpick); renderPicker(); }
    });
    const search = q('[data-diag-search]'); let composing = false;
    search.addEventListener('compositionstart', () => { composing = true; });
    search.addEventListener('compositionend', () => { composing = false; diagState.query = search.value; renderPicker(); });
    search.addEventListener('input', () => { if (composing) return; diagState.query = search.value; renderPicker(); });
    ui.run.onclick = () => { void runDiagnosis(ui); };
    q('[data-diag-copy]').onclick = async () => { try { await copyText(diagState.report); showToast('诊断报告已复制。', 'ok'); } catch (_) { ui.result.focus(); ui.result.select(); showToast('请长按文字手动复制。', 'err'); } };
    ui.send.onclick = () => { void sendDiagnosisEmail(ui); };
    renderPicker();
  }
  function renderArchivePage() {
    if (!listContainer) return;
    listContainer.classList.add('archive-list');
    const query = String(panel.querySelector('#archive-search')?.value || '').trim().toLocaleLowerCase();
    const completedRoles = archiveRoleUniverse();
    if (!completedRoles.length) {
      listContainer.innerHTML = '<div style="text-align:center;color:#8e8e9e;padding:24px 12px;font-size:12px;">还没有聊过的角色卡。点上面的「扫描存档」读取聊天列表和存档（不需要先扫描角色卡）。</div>';
      return;
    }
    const roles = archiveVisibleRoles();
    listContainer.innerHTML = '';
    if (chatSearchState.box) listContainer.appendChild(chatSearchState.box);
    for (const role of roles) {
      const id = String(role.id);
      const cached = archiveCache.get(id);
      const loading = archiveLoadingIds.has(id);
      const expanded = expandedArchiveIds.has(id);
      const card = document.createElement('section');
      card.className = 'archive-card';
      const title = document.createElement('div');
      title.className = 'archive-role-title';
      title.textContent = role.name || '未命名角色';
      card.appendChild(title);
      const archivesKnown = archiveCache.get(id);
      if (Array.isArray(archivesKnown) || roundsJob.current === id) {
        const line = document.createElement('div'); line.className = 'rounds-line';
        line.textContent = roundsJob.current === id ? '正在读取存档…' : `存档 ${archivesKnown.length} 个`;
        card.appendChild(line);
      }
      const action = document.createElement('button');
      action.type = 'button';
      action.className = 'archive-action';
      action.disabled = loading;
      action.textContent = loading ? '正在读取…' : (expanded ? '收起存档' : '读取存档');
      action.addEventListener('click', () => {
        if (loading) return;
        if (expanded) {
          expandedArchiveIds.delete(id);
          renderArchivePage();
          return;
        }
        if (Array.isArray(archiveCache.get(id))) {
          expandedArchiveIds.add(id);
          renderArchivePage();
        } else {
          loadArchivesForRole(role);
        }
      });
      card.appendChild(action);
      { const ex = document.createElement('button'); ex.type = 'button'; ex.className = 'archive-refresh'; ex.textContent = '📥 导出聊天记录'; ex.addEventListener('click', () => void openChatExportDialog(role)); card.appendChild(ex);
        const si = document.createElement('button'); si.type = 'button'; si.className = 'archive-refresh'; si.textContent = '🍪 生成分享图'; si.addEventListener('click', () => void openShareImageDialog(role)); card.appendChild(si); }
      const refresh = document.createElement('button');
      refresh.type = 'button';
      refresh.className = 'archive-refresh';
      refresh.textContent = loading ? '正在刷新…' : '↻ 刷新该角色存档列表';
      refresh.disabled = loading;
      refresh.addEventListener('click', () => {
        if (archiveLoadingIds.has(id)) return;
        archiveCache.delete(id);
        expandedArchiveIds.add(id);
        loadArchivesForRole(role);
      });
      card.appendChild(refresh);
      if (expanded) {
        if (cached?.error) {
          const error = document.createElement('div');
          error.className = 'archive-error';
          error.textContent = '读取失败，请点击下方按钮重试。';
          card.appendChild(error);
          const retry = document.createElement('button');
          retry.type = 'button'; retry.className = 'archive-action'; retry.textContent = '重新读取';
          retry.addEventListener('click', () => { archiveCache.delete(id); loadArchivesForRole(role); });
          card.appendChild(retry);
        } else if (Array.isArray(cached)) {
          renderArchiveEntries(card, role, cached);
        }
      }
      listContainer.appendChild(card);
    }
    if (!roles.length) listContainer.innerHTML = '<div style="text-align:center;color:#8e8e9e;padding:20px;font-size:12px;">没有匹配的已扫描角色</div>';
  }

  function renderArchiveEntries(card, role, archives) {
    const old = card.querySelector('.archive-entries'); if (old) old.remove();
    const box = document.createElement('div'); box.className = 'archive-entries';
    if (!archives.length) {
      box.innerHTML = '<div class="row-meta" style="padding-top:8px;">该角色没有找到存档。</div>';
    } else {
      archives.forEach((item, index) => {
        const a = document.createElement('a'); a.className = 'archive-entry';
        a.href = archiveUrl(role, item);
        const remark = String(item?.remark || item?.name || '').trim();
        const createdAt = item?.createdAt || '';
        let createdAtText = '';
        if (createdAt) {
          const parsed = new Date(createdAt);
          createdAtText = Number.isNaN(parsed.getTime())
            ? String(createdAt)
            : parsed.toLocaleString('zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false });
        }
        a.textContent = remark || createdAtText || `存档 ${index + 1}`;
        box.appendChild(a);
      });
    }
    card.appendChild(box);
  }

  function renderRoleRow(role) {
    const row = document.createElement('div');
    row.className = 'row';
    const top = document.createElement('div');
    top.className = 'row-top';
    const titleWrap = document.createElement('div');
    titleWrap.className = 'role-title-wrap';
    const selectBox = document.createElement('input');
    selectBox.type = 'checkbox';
    selectBox.className = 'role-select';
    selectBox.checked = selectedRoleIds.has(String(role.id));
    selectBox.setAttribute('aria-label', `选择角色 ${role.name}`);
    selectBox.addEventListener('change', () => { if (selectBox.checked) selectedRoleIds.add(String(role.id)); else selectedRoleIds.delete(String(role.id)); updateChatHiButtonLabel(); updateSelectVisibleButtonLabel(); });
    const roleName = document.createElement('span');
    roleName.className = 'role-name';
    roleName.textContent = role.name || '未命名';
    titleWrap.append(selectBox, roleName);
    if ((!role.linkStatus || role.linkStatus === 'unknown') && role.detailError) { const why = document.createElement('div'); why.textContent = `待确认原因：${String(role.detailError).slice(0, 70)}`; why.style.cssText = 'font-size:10px;color:#e6b86a;line-height:1.4;margin-top:2px;overflow-wrap:anywhere'; queueMicrotask(() => { try { titleWrap.parentElement && titleWrap.parentElement.insertBefore(why, titleWrap.nextSibling); } catch (_) {} }); }
    if (role.linkOnly === true) { const lb = document.createElement('span'); lb.textContent = '仅链接'; lb.title = '没公开：作者主页和搜索里找不到'; lb.style.cssText = 'flex:none;font-size:10px;line-height:1.4;padding:1px 6px;margin-left:4px;border-radius:999px;border:1px solid #8b7cf680;color:#cfc6ff;white-space:nowrap'; titleWrap.appendChild(lb); }

    top.appendChild(titleWrap);
    const favBtn = document.createElement('button');
    favBtn.type = 'button';
    favBtn.className = `fav-btn ${role.isFav ? 'is-fav' : ''}`;
    favBtn.textContent = role.isFav ? '★' : '☆';
    updateFavoriteButton(role, favBtn);
    favBtn.addEventListener('click', event => { event.preventDefault(); event.stopPropagation(); toggleFavorite(role, favBtn); });
    top.appendChild(favBtn);
    const meta = document.createElement('div');
    meta.className = 'row-meta';
    const roleUrl = `https://chat.mufy.ai/chat?roleId=${encodeURIComponent(role.id)}`;
    const tagMarkup = Array.isArray(role.tags) && role.tags.length ? `<div class="role-tags">${role.tags.map(tag => `<span class="role-tag">${escapeHtml(tag)}</span>`).join('')}</div>` : '';
    meta.innerHTML = `<div>作者：<span class="author-fav-link" role="button" title="看看收藏了 TA 的哪些卡" style="text-decoration:underline dotted;cursor:pointer">${escapeHtml(role.authorName)}</span></div><a class="role-link" href="${escapeHtml(roleUrl)}">查看原角色卡 ↗</a><div>面具：<span class="mask-tag">${escapeHtml(role.maskName)}</span></div>${tagMarkup}`;
    { const al = meta.querySelector('.author-fav-link'); if (al) al.addEventListener('click', e => { e.preventDefault(); e.stopPropagation(); openAuthorFavCards(authorKeyOf(role), normalizedAuthor(role)); }); }
    const roleLink = meta.querySelector('.role-link');
    roleLink.setAttribute('href', `https://chat.mufy.ai/chat?roleId=${encodeURIComponent(role.id)}`);
    roleLink.addEventListener('click', event => {
      // 进入角色聊天页；当前标签页打开，不新建标签页。
      event.stopPropagation();
    });
    const state = document.createElement('span');
    const status = role.linkStatus || 'unknown';
    state.className = `role-state ${status}`;
    const staleNote = !role._detailScanned && role.detailError ? `（沿用上次结果；本次读取失败：${String(role.detailError).slice(0, 60)}）` : '';
    state.textContent = status === 'active' ? `链接正常${staleNote}` : status === 'deleted' ? `链接失效/可能已删除${staleNote}` : `状态待确认：${String(role.detailError || '尚未读取详情，点「开始扫描」补扫').slice(0, 80)}`;
    row.appendChild(top);
    row.appendChild(meta);
    row.appendChild(state);
    return row;
  }

  function roleHasChatHistory(role) {
    if (!role) return false;
    if (role.hasChatHistory === true || role.lastSessionId || role.sessionId || role.sourceSessionId || role.last_session_id || role.firstSessionId || role.first_session_id) return true;
    const id = String(role.id ?? role.roleId ?? role.characterId ?? '');
    const cached = archiveCache.get(id);
    if (Array.isArray(cached) && cached.length > 0) return true;
    if (Number(role.archiveCount) > 0 || role.hasArchives === true || role.hasArchive === true) return true;
    return false;
  }
  function roleIsDeleted(role) {
    const status = String(role?.linkStatus || '').toLowerCase();
    return status === 'deleted' || status === 'invalid' || status === 'expired';
  }

  function getFilteredRoleTargets() {
    const query = String(panel.querySelector('#role-search')?.value || '').trim().toLocaleLowerCase();
    const byCategory = role => {
      if (activeRoleFilter !== 'deleted' && roleIsDeleted(role)) return false;
      switch (activeRoleFilter) {
        case 'fav': return !!role.isFav;
        case 'unfav': return !role.isFav && roleHasChatHistory(role) && !roleIsDeleted(role);
        case 'deleted': return roleIsDeleted(role);
        case 'unknown': return !role.linkStatus || role.linkStatus === 'unknown';
        case 'fav-unchatted': return !!role.isFav && !roleIsDeleted(role) && !roleHasChatHistory(role) && (!chatGreetingFolderIds || chatGreetingFolderIds.has(String(role.id)));
        case 'fav-chatted': return !!role.isFav && roleHasChatHistory(role);
        case 'link-only': return role.linkOnly === true;
        case 'authors': return !!String(role.authorName || '').trim() && role.authorName !== '未知作者';
        default: return true;
      }
    };
    return scannedRoles.filter(role => byCategory(role) && (
      !query || String(role.name || '').toLocaleLowerCase().includes(query) || String(role.authorName || '').toLocaleLowerCase().includes(query) || (Array.isArray(role.tags) && role.tags.some(tag => String(tag).toLocaleLowerCase().includes(query)))
    ));
  }

  function syncRoleActionVisibility() {
    const chatRow = panel?.querySelector('#chat-bulk');
    if (chatRow) chatRow.hidden = !(activeTab === 'roles' && activeRoleFilter === 'fav-unchatted');
    { const lo = panel?.querySelector('#link-only-bar'); if (lo) { lo.hidden = !(activeTab === 'roles' && activeRoleFilter === 'link-only'); lo.style.display = lo.hidden ? 'none' : 'grid'; if (!lo.hidden) updateLinkOnlyStatus(); } }
    const roleActions = panel?.querySelector('.role-action-row');
    const roleSearch = panel?.querySelector('.role-search-row');
    if (roleActions) { roleActions.hidden = false; const folder=roleActions.querySelector('#btn-add-to-folder'); const author=roleActions.querySelector('#author-folder-btn'); const select=roleActions.querySelector('#btn-select-visible'); const fav=roleActions.querySelector('#btn-favorite-selected'); if(activeRoleFilter==='trending'){ roleActions.style.gridTemplateColumns='repeat(2,minmax(0,1fr))'; if(folder)folder.style.display='none'; if(author)author.style.display='none'; if(select)select.style.display=''; if(fav)fav.style.display=''; } else { roleActions.style.gridTemplateColumns=''; if(folder)folder.style.display=''; if(author)author.style.display=''; if(select)select.style.display=''; if(fav)fav.style.display=''; } }
    if (roleSearch) roleSearch.hidden = activeRoleFilter === 'trending';
    updateSelectVisibleButtonLabel();
    updateRoleBulkButtonState();
  }

  function updateSelectVisibleButtonLabel() {
    const button = panel?.querySelector('#btn-select-visible');
    if (!button) return;
    const visible = activeRoleFilter === 'trending' ? (trendCache?.items || []) : getFilteredRoleTargets();
    const selectedCount = visible.reduce((count, role) => count + ((activeRoleFilter === 'trending' ? trendSelectedIds : selectedRoleIds).has(String(role.id ?? role.characterId)) ? 1 : 0), 0);
    button.textContent = `一键勾选（${selectedCount}）`;
    button.setAttribute('aria-label', `一键勾选，当前筛选结果已选 ${selectedCount} 个`);
  }

  function updateRoleBulkButtonState() {
    const button = panel?.querySelector('#btn-favorite-selected');
    if (!button) return;
    const count = activeRoleFilter === 'trending' ? (trendCache?.items || []).filter(r => trendSelectedIds.has(String(r.characterId)) && !r.isFav).length : scannedRoles.filter(r => selectedRoleIds.has(String(r.id)) && !r.isFav && !roleIsDeleted(r)).length;
    button.textContent = `一键收藏（${count}）`;
    button.disabled = count === 0;
    const folderButton = panel?.querySelector('#btn-add-to-folder');
    if (folderButton) folderButton.disabled = activeRoleFilter === 'trending' || !scannedRoles.some(r => selectedRoleIds.has(String(r.id)) && (!roleIsDeleted(r) || r.isFav));
  }

  function selectAllVisibleRoles() {
    if (activeRoleFilter === 'trending') {
      const targets = trendCache?.items || []; if (!targets.length) { showToast('趋势榜暂无可勾选角色。', 'err'); return; }
      const allSelected = targets.every(role => trendSelectedIds.has(String(role.characterId)));
      targets.forEach(role => { const id=String(role.characterId); if(allSelected) trendSelectedIds.delete(id); else trendSelectedIds.add(id); });
      renderTrendInline(); updateSelectVisibleButtonLabel(); updateRoleBulkButtonState();
      showToast(allSelected ? '已取消趋势榜全部角色勾选。' : `已勾选趋势榜 ${targets.length} 个角色。`, 'ok'); return;
    }
    const targets = getFilteredRoleTargets();
    if (!targets.length) { showToast('当前分类或搜索结果中没有可勾选的角色。', 'err'); return; }
    const allVisibleSelected = targets.every(role => selectedRoleIds.has(String(role.id)));
    if (allVisibleSelected) {
      targets.forEach(role => selectedRoleIds.delete(String(role.id)));
      renderFilteredRoles();
      updateChatHiButtonLabel();
      updateSelectVisibleButtonLabel();
      showToast(`已取消当前筛选结果中的 ${targets.length} 个角色勾选。`, 'ok');
      return;
    }
    targets.forEach(role => selectedRoleIds.add(String(role.id)));
    renderFilteredRoles();
    updateChatHiButtonLabel();
    updateSelectVisibleButtonLabel();
    showToast(`已勾选当前筛选结果中的 ${targets.length} 个角色。再次点击可取消本次筛选结果的勾选。`, 'ok');
  }

  async function bulkFavoriteSelectedRoles() {
    if (activeRoleFilter === 'trending') {
      const targets = (trendCache?.items || []).filter(r => trendSelectedIds.has(String(r.characterId)) && !r.isFav);
      if (!targets.length) { showToast('请先勾选趋势榜中尚未收藏的角色。', 'err'); return; }
      if (!window.confirm(`确定将已勾选的 ${targets.length} 个趋势榜角色加入 Mufy 收藏夹吗？此操作会真实修改账号收藏状态。`)) return;
      const button=panel.querySelector('#btn-favorite-selected'); if(button)button.disabled=true; let succeeded=0; const failed=[];
      try {
        for(let i=0;i<targets.length;i++){
          const role=targets[i];
          try {
            await apiRequest('/api/characters/follow','POST',{characterId:role.characterId,isFavorite:true});
            role.isFav=true;
            syncTrendFavoriteToScannedRole(role, true);
            succeeded++;
          } catch(e) { failed.push(`${role.name}: ${e?.message||e}`); }
          updateStatus(`趋势榜一键收藏进度：${i+1}/${targets.length} · ${role.name}`);
          if(i<targets.length-1) await sleep(180);
        }
        await persistTrendFavoriteSync();
        renderTrendInline();
        updateSelectVisibleButtonLabel();
        updateRoleBulkButtonState();
        showToast(`趋势榜一键收藏完成：成功 ${succeeded} 个，已同步扫描列表${failed.length?`，失败 ${failed.length} 个`:''}。`,failed.length?'err':'ok');
      } finally { updateRoleBulkButtonState(); }
      return;
    }
    const targets = scannedRoles.filter(r => selectedRoleIds.has(String(r.id)) && !r.isFav && !roleIsDeleted(r));
    if (!targets.length) { showToast('请先一键勾选或手动勾选未收藏的角色。', 'err'); return; }
    if (!window.confirm(`确定将已勾选的 ${targets.length} 个未收藏角色加入 Mufy 收藏夹吗？此操作会真实修改账号收藏状态。`)) return;
    const button = panel.querySelector('#btn-favorite-selected');
    if (button) button.disabled = true;
    let succeeded = 0; const failed = [];
    try {
      for (let i = 0; i < targets.length; i++) {
        const role = targets[i];
        try {
          await apiRequest('/api/characters/follow', 'POST', { characterId: role.id, isFavorite: true });
          role.isFav = true; succeeded++;
        } catch (e) { failed.push(`${role.name}: ${e?.message || e}`); }
        updateStatus(`一键收藏进度：${i + 1}/${targets.length} · ${role.name}`);
        if (i < targets.length - 1) await sleep(180);
      }
      saveScanCache();
      renderFilteredRoles(); updateReport(); populateAuthorSelect(); updateRoleBulkButtonState();
      showToast(`一键收藏完成：成功 ${succeeded} 个${failed.length ? `，失败 ${failed.length} 个` : ''}。`, failed.length ? 'err' : 'ok');
      updateStatus(`一键收藏完成：成功 ${succeeded}，失败 ${failed.length}。`, failed.length ? 'err' : 'ok');
    } finally { updateRoleBulkButtonState(); }
  }

  // ================= 4.3.9：扫描变化记录 =================
  const SCAN_CHANGES_KEY = 'mufycard_scan_changes_v1';
  let scanChangeLogs = null;
  async function loadScanChangeLogs() { if (scanChangeLogs) return scanChangeLogs; try { scanChangeLogs = JSON.parse(await persistentReadAsync(SCAN_CHANGES_KEY, '[]') || '[]'); } catch (_) { scanChangeLogs = []; } if (!Array.isArray(scanChangeLogs)) scanChangeLogs = []; return scanChangeLogs; }
  function recordScanChanges(priorSnap, roles) {
    if (!priorSnap || !priorSnap.size) return null; // 第一次扫描没有对比对象
    const now = new Map(roles.map(r => [String(r.id), r]));
    const pick = (id, r, p) => ({ id, name: (r && r.name) || (p && p.name) || '' });
    const added = [], removed = [], died = [], revived = [], favAdded = [], favRemoved = [];
    for (const [id, r] of now) {
      const p = priorSnap.get(id);
      if (!p) { added.push(pick(id, r)); continue; }
      const deadNow = roleIsDeleted(r);
      if (deadNow && !p.dead) died.push(pick(id, r, p)); else if (!deadNow && p.dead) revived.push(pick(id, r, p));
      if (!!r.isFav !== p.fav) (r.isFav ? favAdded : favRemoved).push(pick(id, r, p));
    }
    for (const [id, p] of priorSnap) if (!now.has(id)) removed.push({ id, name: p.name });
    const parts = [added.length && `新增 ${added.length}`, removed.length && `消失 ${removed.length}`, died.length && `新失效 ${died.length}`, revived.length && `恢复 ${revived.length}`, favAdded.length && `新收藏 ${favAdded.length}`, favRemoved.length && `取消收藏 ${favRemoved.length}`].filter(Boolean);
    if (!parts.length) return null;
    const log = { at: Date.now(), summary: parts.join('，'), added, removed, died, revived, favAdded, favRemoved };
    void (async () => { const logs = await loadScanChangeLogs(); logs.unshift(log); logs.splice(15); const raw = JSON.stringify(logs); try { await persistentWrite(SCAN_CHANGES_KEY, raw); } catch (_) {} })();
    return log;
  }
  async function openScanChangesDialog() {
    const logs = await loadScanChangeLogs();
    const old = panel.querySelector('#scan-changes-overlay'); if (old) old.remove();
    const overlay = document.createElement('div'); overlay.className = 'wardrobe-detail-backdrop'; overlay.id = 'scan-changes-overlay';
    const sec = (title, list, color) => list && list.length ? `<details style="margin-top:4px"><summary style="cursor:pointer;color:${color}">${title} ${list.length}</summary><div style="display:grid;gap:3px;margin:5px 0 0 10px">${list.slice(0, 300).map(x => `<a href="/chat?roleId=${encodeURIComponent(x.id)}" target="_blank" rel="noopener" style="color:#d9d3ff;font-size:12px;overflow-wrap:anywhere">${escapeHtml(x.name || `角色 ${x.id}`)}</a>`).join('')}${list.length > 300 ? `<small style="color:var(--dim)">……还有 ${list.length - 300} 张</small>` : ''}</div></details>` : '';
    overlay.innerHTML = `<section class="wardrobe-detail" style="max-width:380px;width:100%;max-height:min(86vh,640px);display:flex;flex-direction:column;gap:8px;overflow:hidden">
      <div class="mc-dhead"><span></span><b class="mc-dt">📋 扫描变化记录</b><button type="button" data-close>×</button></div>
      <div style="flex:1;min-height:0;overflow-y:auto;-webkit-overflow-scrolling:touch;display:grid;gap:8px;align-content:start;font-size:12px">
        ${logs.length ? logs.map(l => `<div style="border:1px solid var(--border);border-radius:9px;padding:8px"><div style="font-weight:700">${new Date(l.at).toLocaleString()}</div><div style="color:var(--dim);margin:2px 0">${escapeHtml(l.summary)}</div>${sec('🆕 新增', l.added, '#8ee6a8')}${sec('👻 消失（列表里没有了）', l.removed, '#ffb3bd')}${sec('💀 新失效', l.died, '#ff9aa8')}${sec('♻️ 恢复正常', l.revived, '#9fd8ff')}${sec('⭐ 新收藏', l.favAdded, '#f5c542')}${sec('☆ 取消收藏', l.favRemoved, '#c9c0ff')}</div>`).join('') : '<div style="color:var(--dim)">还没有记录。下次扫描完成后，会把这次和上次的不同列在这里（最多保留 15 次）。</div>'}
      </div>
      ${logs.length ? '<button type="button" data-clear-logs>清空记录</button>' : ''}
    </section>`;
    panel.appendChild(overlay);
    overlay.querySelector('[data-close]').onclick = () => overlay.remove();
    overlay.addEventListener('click', e => { if (e.target === overlay) overlay.remove(); });
    const clr = overlay.querySelector('[data-clear-logs]'); if (clr) clr.onclick = async () => { if (!confirm('清空所有扫描变化记录？')) return; scanChangeLogs = []; await persistentWrite(SCAN_CHANGES_KEY, '[]'); overlay.remove(); };
  }

  // ================= 4.3.8：检测「仅链接」的卡 =================
  // 4.3.8：仅链接检测结果另外单独存一份，不跟着扫描缓存走；扫描缓存被重写、刷新页面后也不会变回「?」。
  const LINK_ONLY_KEY = () => 'mufycard_link_only_v1'; // 「仅链接」是卡本身的属性，和账号无关
  let linkOnlyMap = null;
  async function loadLinkOnlyMap() { if (linkOnlyMap) return linkOnlyMap; try { linkOnlyMap = JSON.parse(await persistentReadAsync(LINK_ONLY_KEY(), '{}') || '{}') || {}; } catch (_) { linkOnlyMap = {}; } return linkOnlyMap; }
  function saveLinkOnlyMap() { if (!linkOnlyMap) return; void persistentWrite(LINK_ONLY_KEY(), JSON.stringify(linkOnlyMap)); }
  function mergeLinkOnly(roles) { if (!linkOnlyMap) return; for (const r of roles) { const v = linkOnlyMap[String(r.id)]; if (v && typeof r.linkOnly !== 'boolean') { r.linkOnly = v[0] === 1; r.linkOnlyAt = v[1]; } } }
  void loadLinkOnlyMap().then(() => { try { mergeLinkOnly(scannedRoles); updateReport(); } catch (_) {} });
  let linkOnlyRunning = false, linkOnlyStop = false, linkOnlyNsfwOk = true; // 先连同 R18 公开卡一起读，网站不接受时改为不含 R18
  function updateLinkOnlyStatus(text) {
    const el = panel?.querySelector('#link-only-status'); if (!el) return;
    if (text) { el.textContent = text; return; }
    const live = scannedRoles.filter(r => !roleIsDeleted(r)); const checked = live.filter(r => typeof r.linkOnly === 'boolean');
    const last = Math.max(0, ...checked.map(r => Number(r.linkOnlyAt) || 0));
    el.textContent = !live.length ? '请先扫描角色卡。' : !checked.length ? '还没检测过，点「检测仅链接」开始。' : `上次检测：${new Date(last).toLocaleString()}；已检测 ${checked.length}/${live.length} 张，仅链接 ${live.filter(r => r.linkOnly === true).length} 张。新扫到的卡需要再检测一次。`;
  }
  async function fetchAuthorPublicIds(authorId, collect) {
    const ids = new Set(); let sawRows = 0, sawOwner = 0; let nsfw = linkOnlyNsfwOk;
    for (let pageNum = 1; pageNum <= 60; pageNum++) {
      let response;
      for (let attempt = 0; ; attempt++) {
        try { response = await apiRequest('/api/characters/query', 'POST', { pageNum, pageSize: 30, creatorId: String(authorId), authorId: String(authorId), sortBy: 'latest', genderText: '全性别', tags: [], search: '', showNsfw: nsfw }); break; }
        catch (e) { const kind = classifyDetailError(String(e?.message || e)); if (nsfw && kind !== 'ratelimit' && !/超时/.test(String(e?.message || ''))) { nsfw = false; linkOnlyNsfwOk = false; continue; } if (attempt >= 4) throw e; await sleep(kind === 'ratelimit' ? 3000 * (attempt + 1) : 1000); }
      }
      const rows = Array.isArray(response?.data) ? response.data : (Array.isArray(response?.data?.list) ? response.data.list : (Array.isArray(response?.list) ? response.list : []));
      if (!rows.length) break;
      for (const item of rows) { sawRows++; const owner = String(item.creatorId ?? item.authorId ?? ''); if (owner !== String(authorId)) continue; sawOwner++; const id = String(item.characterId ?? item.id ?? ''); if (id) { ids.add(id); if (collect) collect(id, item); } }
      // 网站没按作者筛选（返回的都是别人的卡）：这个方法不可靠，立刻停下，不乱标。
      if (sawRows >= 10 && !sawOwner) throw new Error('网站没有按作者返回公开卡，无法判断');
      const total = Number(response?.total || response?.data?.total || 0), hasNext = Boolean(response?.hasNext ?? response?.data?.hasNext ?? (rows.length >= 30 && (!total || ids.size < total)));
      if (!hasNext || rows.length < 30) break;
      await sleep(200);
    }
    return ids;
  }
  async function runLinkOnlyCheck() {
    if (linkOnlyRunning) return; if (scanRunning) { showToast('正在扫描，等扫描结束再检测。', 'err'); return; }
    const live = scannedRoles.filter(r => !roleIsDeleted(r));
    if (!live.length) { showToast('请先扫描角色卡。', 'err'); return; }
    await loadLinkOnlyMap();
    const byAuthor = new Map(); let noAuthor = 0;
    for (const r of live) { const a = String(r.authorId || '').trim(); if (!a) { noAuthor++; continue; } if (!byAuthor.has(a)) byAuthor.set(a, []); byAuthor.get(a).push(r); }
    const publicSeen = new Set((trendCache?.items || []).map(x => String(x.characterId ?? x.id ?? '')));
    const queue = [...byAuthor.entries()]; const total = queue.length; let done = 0, failed = 0, linkOnlyN = 0; const btn = panel.querySelector('#btn-link-only'), stop = panel.querySelector('#btn-link-only-stop');
    linkOnlyRunning = true; linkOnlyStop = false; btn.disabled = true; stop.style.display = '';
    let fatal = '';
    const worker = async () => {
      while (queue.length && !linkOnlyStop && !fatal) {
        const [authorId, roles] = queue.shift();
        try {
          const ids = await fetchAuthorPublicIds(authorId); const now = Date.now();
          for (const r of roles) { r.linkOnly = !(ids.has(String(r.id)) || publicSeen.has(String(r.id))); r.linkOnlyAt = now; if (r.linkOnly) linkOnlyN++; if (linkOnlyMap) linkOnlyMap[String(r.id)] = [r.linkOnly ? 1 : 0, now]; }
        } catch (e) { failed++; if (/没有按作者返回/.test(String(e?.message || ''))) fatal = e.message; }
        done++; updateLinkOnlyStatus(`正在检测：作者 ${done}/${total}，已发现仅链接 ${linkOnlyN} 张${failed ? `，${failed} 位作者读取失败` : ''}…`);
        if (done % 10 === 0) { saveScanCacheSoon(); updateReport(); }
        await sleep(150);
      }
    };
    try { await Promise.all([worker(), worker()]); }
    finally {
      linkOnlyRunning = false; btn.disabled = false; stop.style.display = 'none';
      saveScanCacheSoon(); saveLinkOnlyMap(); updateReport(); if (activeTab === 'roles') renderFilteredRoles();
      const msg = fatal ? `检测停止：${fatal}。请发诊断给作者。` : `${linkOnlyStop ? '已停止。' : '检测完成。'}核对了 ${done}/${total} 位作者，仅链接 ${linkOnlyN} 张${failed ? `；${failed} 位作者读取失败（可以再点一次检测）` : ''}${noAuthor ? `；${noAuthor} 张卡没有作者 ID，没法检测` : ''}。`;
      updateLinkOnlyStatus(msg); showToast(msg, fatal || failed ? 'err' : 'ok');
    }
  }
  // ================= 4.3.9：收藏作者的新卡 =================
  // 读你收藏过的卡的作者的公开卡，列出你还没收藏、也没聊过的；上次看过之后才出现的标 🆕。可勾选后一键收藏。
  const AUTHOR_SEEN_KEY = 'mufycard_author_cards_seen_v1';
  async function openAuthorNewCardsDialog() {
    const old = panel.querySelector('#author-new-overlay'); if (old) old.remove();
    const favRoles = scannedRoles.filter(r => r.isFav && !roleIsDeleted(r) && r.authorId);
    const authorIndex = buildAuthorIndex(favRoles);
    const authors = [...authorIndex.values()].filter(a => a.id).sort((a, b) => b.count - a.count);
    const overlay = document.createElement('div'); overlay.className = 'wardrobe-detail-backdrop'; overlay.id = 'author-new-overlay';
    overlay.innerHTML = `<section class="wardrobe-detail" style="max-width:380px;width:100%;height:min(86vh,640px);display:flex;flex-direction:column;gap:8px;overflow:hidden">
      <div class="mc-dhead"><button aria-label="返回" type="button" data-an-back><svg width="16" height="16" viewBox="0 0 16 16" style="display:block"><path d="M10 3L5 8l5 5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg></button><b class="mc-dt">🆕 收藏作者的新卡</b><button type="button" data-an-back>×</button></div>
      <div style="font-size:11px;color:var(--dim)">从你收藏过的 ${authors.length} 位作者的公开卡里，找出你还没收藏、也没聊过的卡。</div>
      <div style="display:flex;gap:6px;align-items:center"><button type="button" data-an-run style="flex:1">${authors.length ? '开始查找' : '没有可查的作者（请先扫描角色卡）'}</button><button type="button" data-an-stop style="display:none">停止</button></div>
      <div data-an-status style="font-size:12px;color:#d6d0f0"></div>
      <div data-an-list style="flex:1;min-height:0;overflow-y:auto;-webkit-overflow-scrolling:touch;display:grid;gap:6px;align-content:start"></div>
      <div data-an-actions style="display:none;gap:6px;border-top:1px solid var(--border);padding-top:8px"><div style="display:flex;gap:6px"><button type="button" data-an-pick-new>勾选 🆕</button><button type="button" data-an-pick-all>全选</button><button type="button" data-an-pick-none>全不选</button></div><button type="button" data-an-fav style="font-weight:700">⭐ 收藏选中的 0 张</button></div>
    </section>`;
    panel.appendChild(overlay);
    const q = x => overlay.querySelector(x);
    let stop = false, running = false; const found = new Map(); // id -> {id,name,author,authorLabel,isNew,checked}
    overlay.querySelectorAll('[data-an-back]').forEach(b => b.onclick = () => { stop = true; overlay.remove(); });
    if (!authors.length) q('[data-an-run]').disabled = true;
    const known = new Set(scannedRoles.map(r => String(r.id)));
    let seen = new Set(); try { seen = new Set(JSON.parse(await persistentReadAsync(AUTHOR_SEEN_KEY, '[]') || '[]')); } catch (_) {}
    const firstTime = !seen.size;
    const countSel = () => { const n = [...found.values()].filter(x => x.checked && !x.faved).length; q('[data-an-fav]').textContent = `⭐ 收藏选中的 ${n} 张`; q('[data-an-fav]').disabled = !n || running; };
    const render = () => {
      const list = [...found.values()].sort((a, b) => (b.isNew - a.isNew) || a.authorLabel.localeCompare(b.authorLabel, 'zh'));
      q('[data-an-list]').innerHTML = list.length ? list.map(x => `<label style="display:flex;gap:8px;align-items:center;padding:7px;border:1px solid #484454;border-radius:8px"><input type="checkbox" data-an-c="${escapeHtml(x.id)}" ${x.checked ? 'checked' : ''} ${x.faved ? 'disabled' : ''} style="width:20px;height:20px;flex:none"><span style="flex:1;min-width:0;overflow-wrap:anywhere">${x.isNew ? '🆕 ' : ''}<b>${escapeHtml(x.name || `角色 ${x.id}`)}</b><small style="color:var(--dim)"> · ${escapeHtml(x.authorLabel)}</small><br><a href="/chat?roleId=${encodeURIComponent(x.id)}" target="_blank" rel="noopener" style="font-size:11px;color:#a99cf5">打开 ↗</a></span>${x.faved ? '<span style="font-size:11px;color:#f5c542">★ 已收藏</span>' : ''}</label>`).join('') : '';
      q('[data-an-actions]').style.display = list.length ? 'grid' : 'none'; countSel();
    };
    q('[data-an-list]').addEventListener('change', e => { const c = e.target.closest('[data-an-c]'); if (!c) return; const x = found.get(c.dataset.anC); if (x) x.checked = c.checked; countSel(); });
    const setAll = fn => { for (const x of found.values()) if (!x.faved) x.checked = fn(x); render(); };
    q('[data-an-pick-new]').onclick = () => setAll(x => x.isNew); q('[data-an-pick-all]').onclick = () => setAll(() => true); q('[data-an-pick-none]').onclick = () => setAll(() => false);
    q('[data-an-stop]').onclick = () => { stop = true; };
    q('[data-an-run]').onclick = async () => {
      if (running) return; running = true; stop = false; found.clear(); q('[data-an-run]').disabled = true; q('[data-an-stop]').style.display = '';
      const queue = authors.slice(); let done = 0, failed = 0; const allPublic = new Set();
      const worker = async () => {
        while (queue.length && !stop) {
          const a = queue.shift();
          try { await fetchAuthorPublicIds(a.id, (id, item) => { allPublic.add(id); if (known.has(id) || found.has(id)) return; found.set(id, { id, name: String(item.name || item.characterName || ''), authorLabel: a.label, isNew: !firstTime && !seen.has(id), checked: false, faved: false }); }); }
          catch (e) { failed++; if (/没有按作者返回/.test(String(e?.message || ''))) { stop = true; q('[data-an-status]').textContent = '网站没有按作者返回公开卡，暂时用不了，请发诊断给作者。'; } }
          done++; if (!stop) q('[data-an-status]').textContent = `正在查找：作者 ${done}/${authors.length}，找到 ${found.size} 张没收藏也没聊过的卡…`;
          if (done % 5 === 0) render();
          await sleep(150);
        }
      };
      await Promise.all([worker(), worker()]);
      running = false; q('[data-an-run]').disabled = false; q('[data-an-run]').textContent = '重新查找'; q('[data-an-stop]').style.display = 'none';
      if (!overlay.isConnected) return;
      const newN = [...found.values()].filter(x => x.isNew).length;
      if (!/暂时用不了/.test(q('[data-an-status]').textContent)) q('[data-an-status]').textContent = `${stop ? '已停止。' : '查找完成。'}查了 ${done}/${authors.length} 位作者，有 ${found.size} 张你还没收藏也没聊过${firstTime ? '（这是第一次查找，下次起会把新出现的标 🆕）' : `，其中 🆕 ${newN} 张是上次查找之后才出现的`}${failed ? `；${failed} 位作者读取失败` : ''}。`;
      if (!stop && done === authors.length) { for (const id of allPublic) seen.add(id); const arr = [...seen].slice(-20000); try { await persistentWrite(AUTHOR_SEEN_KEY, JSON.stringify(arr)); } catch (_) {} }
      render();
    };
    q('[data-an-fav]').onclick = async () => {
      const picked = [...found.values()].filter(x => x.checked && !x.faved); if (!picked.length || running) return;
      running = true; countSel(); let ok = 0, bad = 0;
      for (const x of picked) {
        if (!overlay.isConnected) break;
        try { await apiRequest('/api/characters/follow', 'POST', { characterId: x.id, isFavorite: true }); x.faved = true; x.checked = false; ok++; } catch (_) { bad++; }
        q('[data-an-status]').textContent = `正在收藏 ${ok + bad}/${picked.length}…`; await sleep(150);
      }
      running = false; if (!overlay.isConnected) return; render();
      q('[data-an-status]').textContent = `已收藏 ${ok} 张${bad ? `，失败 ${bad} 张（还勾着，可以再点一次）` : ''}。回到角色卡页点「更新当前状态」就能看到。`;
      showToast(`已收藏 ${ok} 张${bad ? `，失败 ${bad} 张` : ''}`, bad ? 'err' : 'ok');
    };
  }
  function renderFilteredRoles() {
    if (!listContainer) return;
    if (activeRoleFilter === 'trending') { renderTrendInline(); return; }
    listContainer.classList.remove('archive-list');
    if (activeRoleFilter === 'authors') { renderAuthorsList(); return; }
    const filtered = getFilteredRoleTargets();
    const keepScroll = listContainer.scrollTop;
    listContainer.innerHTML = '';
    syncRoleActionVisibility();
    if (!scannedRoles.length) {
      listContainer.innerHTML = '<div style="text-align:center;color:#8e8e9e;padding:20px;font-size:12px;">扫描完成后，可按角色名或作者名搜索</div>';
      return;
    }
    if (!filtered.length) {
      listContainer.innerHTML = '<div style="text-align:center;color:#8e8e9e;padding:20px;font-size:12px;">没有找到匹配的角色</div>';
      return;
    }
    // 4.3.8：分批显示。卡多时一次画几百上千行会让手机卡住；先画 120 行，滑到底部再自动接着画。
    const sig = activeRoleFilter + '|' + String(panel.querySelector('#role-search')?.value || '');
    if (sig !== roleRenderSig) { roleRenderSig = sig; roleRenderLimit = ROLE_RENDER_STEP; }
    const limit = Math.min(filtered.length, Math.max(ROLE_RENDER_STEP, roleRenderLimit));
    const frag = document.createDocumentFragment();
    for (let i = 0; i < limit; i++) frag.appendChild(renderRoleRow(filtered[i]));
    listContainer.appendChild(frag);
    if (limit < filtered.length) {
      const more = document.createElement('button');
      more.type = 'button'; more.className = 'role-more-btn';
      more.style.cssText = 'display:block;width:calc(100% - 16px);margin:8px;padding:10px;border-radius:9px;border:1px dashed var(--border);background:transparent;color:var(--dim);font-size:12px';
      more.textContent = `继续显示（还有 ${filtered.length - limit} 张）`;
      const loadMore = () => {
        if (!more.isConnected) return; more.remove(); if (roleMoreObserver) { roleMoreObserver.disconnect(); roleMoreObserver = null; }
        const next = Math.min(filtered.length, limit + ROLE_RENDER_STEP); roleRenderLimit = next;
        const f2 = document.createDocumentFragment(); for (let i = limit; i < next; i++) f2.appendChild(renderRoleRow(filtered[i]));
        listContainer.appendChild(f2);
        if (next < filtered.length) renderFilteredRolesTail(filtered, next);
      };
      more.onclick = loadMore;
      listContainer.appendChild(more);
      if (roleMoreObserver) roleMoreObserver.disconnect();
      try { roleMoreObserver = new IntersectionObserver(es => { if (es.some(e => e.isIntersecting)) loadMore(); }, { root: null, rootMargin: '300px' }); roleMoreObserver.observe(more); } catch (_) { roleMoreObserver = null; }
    }
    if (keepScroll && sig === roleRenderSigPrev) listContainer.scrollTop = keepScroll;
    roleRenderSigPrev = sig;
  }
  let roleRenderSigPrev = '';
  const ROLE_RENDER_STEP = 120; let roleRenderLimit = ROLE_RENDER_STEP, roleRenderSig = '', roleMoreObserver = null;
  // 接着画下一批（不清空已画好的行，滚动位置不跳）。
  function renderFilteredRolesTail(filtered, from) {
    const limit = Math.min(filtered.length, from);
    const more = document.createElement('button');
    more.type = 'button'; more.className = 'role-more-btn';
    more.style.cssText = 'display:block;width:calc(100% - 16px);margin:8px;padding:10px;border-radius:9px;border:1px dashed var(--border);background:transparent;color:var(--dim);font-size:12px';
    more.textContent = `继续显示（还有 ${filtered.length - limit} 张）`;
    const loadMore = () => {
      if (!more.isConnected) return; more.remove(); if (roleMoreObserver) { roleMoreObserver.disconnect(); roleMoreObserver = null; }
      const next = Math.min(filtered.length, limit + ROLE_RENDER_STEP); roleRenderLimit = next;
      const f2 = document.createDocumentFragment(); for (let i = limit; i < next; i++) f2.appendChild(renderRoleRow(filtered[i]));
      listContainer.appendChild(f2);
      if (next < filtered.length) renderFilteredRolesTail(filtered, next);
    };
    more.onclick = loadMore; listContainer.appendChild(more);
    try { roleMoreObserver = new IntersectionObserver(es => { if (es.some(e => e.isIntersecting)) loadMore(); }, { root: null, rootMargin: '300px' }); roleMoreObserver.observe(more); } catch (_) { roleMoreObserver = null; }
  }

  function extractAuthorProfileHref(profile){
    const keys=['profileUrl','userUrl','homepage','url','href','shareUrl','profilePath','profileLink','userProfileUrl','personalPageUrl','creatorUrl','shareLink','webUrl'];
    const queue=[profile],seen=new Set();
    while(queue.length){const obj=queue.shift();if(!obj||typeof obj!=='object'||seen.has(obj))continue;seen.add(obj);
      for(const key of keys){const value=obj[key];if(typeof value==='string'&&value.trim()){try{const u=new URL(value.trim(),location.origin);if(/^https?:$/.test(u.protocol)&&u.origin===location.origin)return u.href;}catch(_){}}}
      for(const key of ['data','user','profile','userInfo','creator','author'])if(obj[key]&&typeof obj[key]==='object')queue.push(obj[key]);
    }
    return '';
  }
  async function openAuthorHomepage(authorId,knownHref){
    const id=String(authorId||'').trim();
    if(!id){showToast('缺少作者 userId，无法打开作者主页。','err');return;}
    // 已确认的 ChatMufy 前端路由；资料 API 返回的 data 不含主页 URL 字段。
    // 不再把数字 uid 当作 userId，也不依赖 profileUrl 等非必有字段。
    const href=new URL('/profile/role',location.origin);
    href.searchParams.set('id',id);
    location.href=href.href;
  }
  function getAuthorGroups(){
    const groups=new Map();
    for(const role of scannedRoles){
      if(roleIsDeleted(role))continue;
      const name=normalizedAuthor(role);if(!name)continue;
      const key=String(role.authorId||name);
      if(!groups.has(key))groups.set(key,{id:String(role.authorId||''),name,roles:[],url:String(role.authorUrl||'')});
      const g=groups.get(key);g.roles.push(role);if(!g.url&&role.authorUrl)g.url=String(role.authorUrl);
    }
    return [...groups.values()].sort((a,b)=>a.name.localeCompare(b.name,'zh'));
  }
  // 4.3.8 v11：网站不支持用数字 UID 查人，这里记下脚本见过的「数字 UID → 作者」，并支持用作者主页链接 / 卡片链接找作者。
  const AUTHOR_UID_KEY='mufycard_author_uid_index_v1';
  let authorUidIndex={};try{authorUidIndex=JSON.parse(W.localStorage.getItem(AUTHOR_UID_KEY)||'{}')||{};}catch(_){authorUidIndex={};}
  let authorUidSaveTimer=0;
  function rememberAuthorUid(profile,fallbackId){
    try{const p=profile&&typeof profile==='object'?profile:null;if(!p)return;const uid=String(p.uid??p.userUid??p.shortId??p.number??'').trim();const id=String(p.userId??p.user_id??p.id??fallbackId??'').trim();
      if(!/^\d+$/.test(uid)||!id)return;const name=String(p.nickname??p.nickName??p.username??p.name??'').trim();
      if(authorUidIndex[uid]&&authorUidIndex[uid].id===id&&authorUidIndex[uid].name===name)return;
      authorUidIndex[uid]={id,name};clearTimeout(authorUidSaveTimer);authorUidSaveTimer=setTimeout(()=>{try{W.localStorage.setItem(AUTHOR_UID_KEY,JSON.stringify(authorUidIndex));}catch(_){}},800);
    }catch(_){}
  }
  function findAuthorInDetail(root){
    const idKeys=['authorId','creatorId','userId','ownerId','author_id','creator_id','user_id'];const nameKeys=['authorName','creatorName','authorNickname','creatorNickname','nickname','nickName','username'];
    const q=[root],seen=new Set();let id='',name='';
    while(q.length){const o=q.shift();if(!o||typeof o!=='object'||seen.has(o))continue;seen.add(o);
      if(!id)for(const k of idKeys){const v=o[k];if((typeof v==='string'&&v.trim())||typeof v==='number'){id=String(v).trim();break;}}
      if(!name)for(const k of nameKeys){const v=o[k];if(typeof v==='string'&&v.trim()){name=v.trim();break;}}
      for(const k of ['data','character','role','author','creator','user','owner'])if(o[k]&&typeof o[k]==='object')q.push(o[k]);
      if(id&&name)break;}
    return {id,name};
  }
  function renderAuthorsList(){
    if(!listContainer)return;
    listContainer.classList.remove('archive-list');
    const q=String(panel.querySelector('#role-search')?.value||'').trim().toLowerCase();
    const groups=getAuthorGroups().filter(g=>!q||g.name.toLowerCase().includes(q));
    listContainer.innerHTML=`<div class="author-global-search" style="padding:8px 4px 10px;border-bottom:1px solid var(--border);margin-bottom:6px"><input id="author-global-search-input" type="search" placeholder="作者名 / 作者主页链接 / 卡片链接 / UID" autocomplete="off" style="width:100%;box-sizing:border-box;padding:8px 10px;border:1px solid var(--border);border-radius:7px;background:var(--input-bg,#17171d);color:var(--fg)"><div id="author-global-search-results" style="display:none;margin-top:6px"></div><small style="display:block;color:var(--dim);font-size:10px;margin-top:5px">粘贴作者主页链接或 TA 任意一张卡的链接，就能找到没扫描过的作者；名字和数字 UID 只能匹配脚本见过的作者</small></div><div id="author-scanned-list"></div>`;
    const scanned=listContainer.querySelector('#author-scanned-list');
    if(!groups.length)scanned.innerHTML='<div style="text-align:center;color:var(--dim);padding:20px;font-size:12px">没有扫描到可识别的作者</div>';
    else {const frag=document.createDocumentFragment();for(const g of groups){const row=document.createElement('div');row.className='author-scan-row';const profileUrl=g.url||'';row.innerHTML=`<span class="author-scan-name">${escapeHtml(g.name)} <small style="color:var(--dim);font-weight:400">${g.roles.length} 张已扫描角色卡</small></span>${g.id?`<button type="button" class="author-homepage-link" data-author-homepage="${escapeHtml(g.id)}" data-author-href="${escapeHtml(profileUrl)}">作者主页 ↗</button>`:'<span style="font-size:10px;color:var(--dim)">暂无主页链接</span>'}<button type="button" data-scan-author="${escapeHtml(g.id)}" data-author-name="${escapeHtml(g.name)}" ${g.id?'':'disabled'}>扫描</button>`;frag.appendChild(row);}scanned.appendChild(frag);}
    scanned.querySelectorAll('[data-scan-author]').forEach(btn=>btn.onclick=()=>scanAuthorPublicCards(btn.dataset.scanAuthor,btn.dataset.authorName));
    scanned.querySelectorAll('[data-author-homepage]').forEach(btn=>btn.onclick=()=>openAuthorHomepage(btn.dataset.authorHomepage,btn.dataset.authorHref));
    const input=listContainer.querySelector('#author-global-search-input'),results=listContainer.querySelector('#author-global-search-results');let timer=0,seq=0;
    const showAuthorResults=(items)=>{results.style.display='block';if(!items.length){results.innerHTML='<div style="padding:10px;color:var(--dim);font-size:11px">没有找到作者</div>';return;}results.innerHTML=items.slice(0,20).map(u=>{const id=String(u.userId??u.user_id??u.authorId??u.creatorId??u.id??'');const uid=String(u.uid??'');const name=String(u.nickname??u.nickName??u.username??u.name??u.displayName??u.userName??'未知作者');const url=extractAuthorProfileHref(u);return `<div class="author-scan-row"><span class="author-scan-name">${escapeHtml(name)} <small style="color:var(--dim);font-weight:400">userId: ${escapeHtml(id)}${uid?` · UID: ${escapeHtml(uid)}`:''}</small></span>${id?`<button type="button" class="author-homepage-link" data-author-homepage="${escapeHtml(id)}" data-author-href="${escapeHtml(url)}">作者主页 ↗</button>`:'<span style="font-size:10px;color:var(--dim)">资料未返回 userId</span>'}<button type="button" data-global-author-scan="${escapeHtml(id)}" data-global-author-name="${escapeHtml(name)}" ${id?'':'disabled'}>扫描</button></div>`;}).join('');results.querySelectorAll('[data-global-author-scan]').forEach(b=>b.onclick=()=>scanAuthorPublicCards(b.dataset.globalAuthorScan,b.dataset.globalAuthorName));results.querySelectorAll('[data-author-homepage]').forEach(b=>b.onclick=()=>openAuthorHomepage(b.dataset.authorHomepage,b.dataset.authorHref));};
    const unwrapProfile=(data)=>{
      let value=data;
      for(let i=0;i<4&&value&&typeof value==='object'&&!Array.isArray(value);i++){
        if(value.userId||value.user_id||value.uid||value.username||value.nickname)return value;
        value=value.data??value.user??value.profile??value.userInfo??value.result??null;
      }
      if(Array.isArray(value))return value.find(x=>x&&typeof x==='object')||null;
      return value&&typeof value==='object'?value:null;
    };
    input.addEventListener('input',()=>{clearTimeout(timer);const term=input.value.trim();const current=++seq;if(!term){results.style.display='none';results.innerHTML='';return;}timer=setTimeout(async()=>{
      results.style.display='block';results.innerHTML='<div style="padding:10px;color:var(--dim);font-size:11px">正在查询作者资料…</div>';
      try{
        let arr=[];let note='';
        const uuidRe=/[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}/i;
        const fetchProfile=async userId=>{const data=await apiRequest(`/api/users/profiles?userId=${encodeURIComponent(userId)}`);const profile=unwrapProfile(data);if(profile){rememberAuthorUid(profile,userId);if(!profile.userId&&!profile.user_id)profile.userId=userId;}return profile;};
        const roleIdMatch=term.match(/(?:roleId|characterId)=(\d{3,})/i);
        const uuidMatch=term.match(uuidRe);
        const isNumeric=/^\d+$/.test(term);
        if(uuidMatch){
          // 作者 userId，或作者主页链接（/profile/role?id=…）
          const prof=await fetchProfile(uuidMatch[0]);if(prof)arr=[prof];
        }else if(roleIdMatch||isNumeric){
          const num=roleIdMatch?roleIdMatch[1]:term;
          // 1) 脚本见过的数字 UID
          if(!roleIdMatch&&authorUidIndex[num]){const hit=authorUidIndex[num];try{const prof=await fetchProfile(hit.id);arr=[prof||{userId:hit.id,nickname:hit.name}];}catch(_){arr=[{userId:hit.id,nickname:hit.name}];}note=`UID ${num}`;}
          // 2) 当作卡片 ID：读这张卡，找到它的作者
          if(!arr.length){
            try{const detail=await apiRequest(`/api/characters/get?id=${encodeURIComponent(num)}`,'GET',null,{timeoutMs:15000});const au=findAuthorInDetail(detail);
              if(au.id){let prof=null;try{prof=await fetchProfile(au.id);}catch(_){}arr=[prof||{userId:au.id,nickname:au.name}];const cname=String(detail?.data?.name||detail?.name||'');note=`卡片「${cname||num}」的作者`;}
            }catch(_){}
          }
        }else{
          arr=getAuthorGroups().filter(g=>g.name.toLocaleLowerCase().includes(term.toLocaleLowerCase())).map(g=>({userId:g.id,nickname:g.name,name:g.name}));
        }
        if(current!==seq)return;
        showAuthorResults(arr);
        if(arr.length&&note)results.insertAdjacentHTML('afterbegin',`<div style="padding:4px 2px 6px;color:var(--dim);font-size:10px">${escapeHtml(note)}</div>`);
        if(!arr.length){
          const tip=isNumeric?'网站本身不能用数字 UID 查人，这个 UID 脚本还没见过。可以粘贴作者主页链接，或 TA 任意一张卡的链接（roleId=…）。':(uuidMatch||roleIdMatch)?'没查到这个作者。':'名字只能匹配已扫描过的作者；没扫描过的，请粘贴作者主页链接或 TA 的卡片链接。';
          results.insertAdjacentHTML('beforeend',`<div style="padding:0 10px 10px;color:var(--dim);font-size:10px;line-height:1.6">${tip}</div>`);
        }
      }catch(err){if(current!==seq)return;results.style.display='block';results.innerHTML=`<div style="padding:10px;color:var(--dim);font-size:11px">作者资料查询失败：${escapeHtml(err?.message||'接口未响应')}</div>`;}
    },350);});
  }
  async function scanAuthorPublicCards(authorId,authorName){
    if(!authorId){showToast('缺少作者 ID，暂时无法扫描该作者主页。','err');return;}
    const overlay=document.createElement('div');overlay.className='wardrobe-detail-backdrop';
    overlay.innerHTML=`<section class="wardrobe-detail author-organizer-box" style="display:flex;flex-direction:column;min-height:0;height:min(560px,86vh);max-height:90%;overflow:hidden"><div class="mc-dhead"><span></span><b class="mc-dt">${escapeHtml(authorName||'作者')} · 公开角色卡</b><button type="button" data-close>×</button></div><div class="status" data-scan-status>正在扫描作者公开角色卡…</div><div data-public-list class="author-organizer-list" style="max-height:none"></div><div class="detail-actions"><button type="button" data-select-all>全选/取消全选</button><button type="button" data-fav-selected disabled>收藏所选（0）</button></div></section>`;
    panel.appendChild(overlay);const close=()=>overlay.remove();overlay.querySelector('[data-close]').onclick=close;overlay.addEventListener('click',e=>{if(e.target===overlay)close();});
    const status=overlay.querySelector('[data-scan-status]'),list=overlay.querySelector('[data-public-list]'),favBtn=overlay.querySelector('[data-fav-selected]');
    let found=[];
    const render=()=>{
      list.innerHTML=found.map((r,i)=>{
        const roleUrl=`https://chat.mufy.ai/chat?roleId=${encodeURIComponent(r.id)}`;
        const tags=Array.isArray(r.tags)&&r.tags.length?`<div class="role-tags">${r.tags.map(tag=>`<span class="role-tag">${escapeHtml(tag)}</span>`).join('')}</div>`:'';
        const state=r.linkStatus||'unknown';
        return `<div class="row author-public-role-row"><div class="row-top"><div class="role-title-wrap"><input class="author-card-check" type="checkbox" data-author-card="${i}" checked aria-label="选择角色 ${escapeHtml(r.name||'未命名角色')}"><img class="author-public-avatar" src="${escapeHtml(r.avatarUrl||'')}" alt="" onerror="this.style.visibility='hidden'"><span class="role-name">${escapeHtml(r.name||'未命名角色')}</span></div><span class="fav-btn ${r.isFav?'is-fav':''}" aria-hidden="true">${r.isFav?'★':'☆'}</span></div><div class="row-meta"><div>作者：${escapeHtml(r.authorName||authorName||'未知作者')}</div><a class="role-link" href="${escapeHtml(roleUrl)}" target="_self">查看原角色卡 ↗</a><div>面具：<span class="mask-tag">无面具</span></div>${tags}</div><span class="role-state ${state}">${state==='active'?'链接正常':state==='deleted'?'链接失效/可能已删除':'状态待确认'}</span></div>`;
      }).join('')||'<div style="padding:18px;text-align:center;color:var(--dim)">没有找到该作者公开的角色卡</div>';
      updateCount();
    };
    const updateCount=()=>{const n=list.querySelectorAll('[data-author-card]:checked').length;favBtn.textContent=`收藏所选（${n}）`;favBtn.disabled=!n;};
    try{
      const pageSize=30,maxPages=100,seen=new Set();
      for(let pageNum=1;pageNum<=maxPages;pageNum++){
        status.textContent=`正在扫描第 ${pageNum} 页，已找到 ${found.length} 张…`;
        const response=await apiRequest('/api/characters/query','POST',{pageNum,pageSize,creatorId:String(authorId),authorId:String(authorId),sortBy:'latest',genderText:'全性别',tags:[],search:'',showNsfw:false});
        const rows=Array.isArray(response?.data)?response.data:(Array.isArray(response?.data?.list)?response.data.list:[]);
        if(!rows.length)break;
        for(const item of rows){
          const owner=String(item.creatorId??item.authorId??'');if(owner!==String(authorId))continue;
          const id=String(item.characterId??item.id??'');if(!id||seen.has(id))continue;seen.add(id);
          found.push({id,name:String(item.name||item.characterName||'未命名角色'),authorName:String(item.creatorName||authorName||'未知作者'),authorId:String(authorId),url:`https://chat.mufy.ai/chat?roleId=${encodeURIComponent(id)}`,avatarUrl:String(item.avatarUrl||item.coverUrl||item.imageUrl||''),tags:Array.isArray(item.tags)?item.tags.map(String):[],isFav:Boolean(item.isFollowed??item.isFavorite??item.isFav??false),linkStatus:'unknown'});
        }
        render();
        const total=Number(response?.total||response?.data?.total||0),hasNext=Boolean(response?.hasNext??response?.data?.hasNext??(rows.length>=pageSize&&(!total||found.length<total)));
        if(!hasNext||rows.length<pageSize)break;
        await sleep(180);
      }
      status.textContent=`扫描完成：找到 ${found.length} 张公开角色卡。`;
    }catch(error){status.textContent=`扫描失败：${error?.message||error}`;console.warn('[MufyCard] 作者公开卡扫描失败',authorId,error);}
    list.addEventListener('change',e=>{if(e.target.matches('[data-author-card]'))updateCount();});
    overlay.querySelector('[data-select-all]').onclick=()=>{const boxes=[...list.querySelectorAll('[data-author-card]')],all=boxes.length&&boxes.every(x=>x.checked);boxes.forEach(x=>x.checked=!all);updateCount();};
    favBtn.onclick=async()=>{const selected=[...list.querySelectorAll('[data-author-card]:checked')].map(x=>found[Number(x.dataset.authorCard)]).filter(Boolean);if(!selected.length)return;if(!confirm(`确定将 ${selected.length} 张「${authorName}」的公开角色卡加入网站收藏吗？`))return;favBtn.disabled=true;let ok=0,fail=0;for(let i=0;i<selected.length;i++){const r=selected[i];try{if(!r.isFav)await apiRequest('/api/characters/follow','POST',{characterId:r.id,isFavorite:true});r.isFav=true;const old=scannedRoles.find(x=>String(x.id)===r.id);if(old)old.isFav=true;else scannedRoles.push({...r,hasChatHistory:false,maskId:null,maskName:'无面具',linkStatus:'active',_detailScanned:false});ok++;}catch(e){fail++;}if(i<selected.length-1)await sleep(160);}saveScanCache();updateReport();status.textContent=`收藏完成：成功 ${ok} 张${fail?`，失败 ${fail} 张`:''}。`;showToast(`作者公开卡收藏完成：成功 ${ok} 张${fail?`，失败 ${fail} 张`:''}`,fail?'err':'ok');favBtn.disabled=false;};
  }

  function updateChatHiButtonLabel() {
    const button = panel?.querySelector('#btn-chat-hi');
    if (!button || chatHiRunning) return;
    const selectedCount = scannedRoles.filter(r => selectedRoleIds.has(String(r.id)) && r.isFav && !roleIsDeleted(r) && !roleHasChatHistory(r)).length;
    button.textContent = selectedCount ? `发送 hi（${selectedCount}）` : '发送 hi';
    updateRoleBulkButtonState();
  }

  function parseSseValue(text, type) {
    for (const line of String(text || '').split(/\r?\n/)) {
      if (!line.startsWith('data:')) continue;
      const raw = line.slice(5).trim();
      if (!raw || raw === '[DONE]') continue;
      try {
        const item = JSON.parse(raw);
        if (item?.type === type && item?.content) return String(item.content);
      } catch (_) {}
    }
    return '';
  }


  function makeUuid() {
    try { if (W.crypto?.randomUUID) return W.crypto.randomUUID(); } catch (_) {}
    try {
      const bytes = new Uint8Array(16);
      W.crypto.getRandomValues(bytes);
      bytes[6] = (bytes[6] & 0x0f) | 0x40;
      bytes[8] = (bytes[8] & 0x3f) | 0x80;
      const h = [...bytes].map(v => v.toString(16).padStart(2, '0')).join('');
      return `${h.slice(0,8)}-${h.slice(8,12)}-${h.slice(12,16)}-${h.slice(16,20)}-${h.slice(20)}`;
    } catch (_) {
      return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, c => {
        const r = Math.random() * 16 | 0;
        return (c === 'x' ? r : (r & 0x3 | 0x8)).toString(16);
      });
    }
  }

  // 4.4.1：批量打招呼可以选模型。默认 MUMU-1.5；网站里聊天用过的模型会自动记下来，也可以手动填编号。
  const HI_MODEL_KEY = 'mufycard_hi_model_v1';
  const HI_DEFAULT_MODEL = { modelId: 25, modelTemplateId: 67, name: 'MUMU-1.5' };
  let hiModelPref = null;
  try { const raw = W.localStorage.getItem(HI_MODEL_KEY); if (raw) hiModelPref = JSON.parse(raw); } catch (_) {}
  function hiModelChoice() {
    return hiModelPref && Number(hiModelPref.modelId) > 0 ? hiModelPref : HI_DEFAULT_MODEL;
  }
  function modelName(m) { if (!m) return ''; if (m.customName || m.name) return m.customName || m.name; if (Number(m.modelId) === 25 && Number(m.modelTemplateId) === 67) return 'MUMU-1.5'; const sm = mcSiteModels.find(x => x.modelId === Number(m.modelId)); const st = sm?.templates.find(t => t.id === Number(m.modelTemplateId)); return st?.name || sm?.name || `模型 ${m.modelId}/${m.modelTemplateId ?? '?'}`; }
  function hiModelLabel() { return modelName(hiModelChoice()); }
  function saveHiModelPref(v) { hiModelPref = v; try { W.localStorage.setItem(HI_MODEL_KEY, JSON.stringify(v)); } catch (_) {} void persistentWrite(HI_MODEL_KEY, JSON.stringify(v)); const mb = panel?.querySelector('#btn-chat-model'); if (mb) mb.textContent = `模型：${hiModelLabel()}`; }
  function openHiModelPicker() {
    const overlay = document.createElement('div'); overlay.className = 'wardrobe-detail-backdrop';
    const cur0 = hiModelChoice();
    let pickM = Number(cur0.modelId), pickT = cur0.modelTemplateId == null ? null : Number(cur0.modelTemplateId); let loading = false;
    const openGroups = { quick: true, official: true, other: true };
    const QUICK = [[25, 67, 'MUMU-1.5'], [23, 140, '快速二哈3.0']];
    const quickModels = () => QUICK.map(([id, tid, nm]) => { const sm = mcSiteModels.find(x => x.modelId === id); return sm ? { ...sm, defTpl: sm.templates.some(t => t.id === tid) ? tid : sm.defTpl } : { modelId: id, name: nm, tags: [], official: id === 25, status: '', templates: [{ id: tid, name: nm }], defTpl: tid }; });
    const models = () => mcSiteModels.length ? mcSiteModels : [{ modelId: 25, name: 'MUMU-1.5', tags: [], official: true, status: '', templates: [{ id: 67, name: 'MUMU-1.5' }], defTpl: 67 }];
    const statusColor = st => /流畅/.test(st) ? '#4cc38a' : /拥堵/.test(st) ? '#e0b44c' : /中断/.test(st) ? '#e06c6c' : 'var(--dim)';
    const tplLabel = (m, t) => { const n = (t?.name || '').trim(); return !n || n === m.name ? m.name : n; };
    const render = () => {
      const all = models();
      const groups = [['quick', '默认模型', quickModels()], ['other', '非官方模型', all.filter(m => !m.official)], ['official', '官方模型', all.filter(m => m.official)]];
      const card = m => {
        const on = m.modelId === pickM;
        const tplRow = on && m.templates.length > 1 ? `<div style="display:grid;gap:5px;margin-top:9px">${m.templates.map(t => `<button type="button" data-tpl="${t.id}" style="text-align:left;padding:7px 9px;border-radius:8px;font-size:12px;border:1px solid ${t.id === pickT ? 'var(--accent)' : 'var(--border)'};background:${t.id === pickT ? 'rgba(126,110,255,.18)' : 'transparent'};color:var(--fg)">${t.id === pickT ? '✓ ' : ''}${escapeHtml(tplLabel(m, t))}</button>`).join('')}</div>` : '';
        return `<div data-model="${m.modelId}" role="button" style="padding:12px 13px;border-radius:12px;border:1px solid ${on ? 'var(--accent)' : 'var(--border)'};background:${on ? 'rgba(126,110,255,.12)' : 'rgba(255,255,255,.04)'};cursor:pointer">
          <div style="display:flex;align-items:center;gap:9px">${m.avatar ? `<img src="${escapeHtml(m.avatar)}" style="width:28px;height:28px;border-radius:8px;object-fit:cover;flex:none">` : ''}<b style="flex:1;min-width:0;font-size:15px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${escapeHtml(m.name)}</b>${m.status ? `<span style="flex:none;display:flex;align-items:center;gap:4px;padding:2px 8px;border-radius:99px;background:rgba(0,0,0,.25);font-size:11px;color:${statusColor(m.status)}"><i style="width:6px;height:6px;border-radius:50%;background:${statusColor(m.status)}"></i>${escapeHtml(m.status)}</span>` : ''}</div>
          ${m.tags.length ? `<div style="display:flex;flex-wrap:wrap;gap:5px;margin-top:8px">${m.tags.map(c => `<span style="padding:2px 8px;border-radius:6px;background:rgba(255,255,255,.08);font-size:11px;color:var(--dim)">${escapeHtml(c)}</span>`).join('')}</div>` : ''}${tplRow}</div>`;
      };
      const pool = [...quickModels(), ...all];
      const curM = pool.find(m => m.modelId === pickM); const curT = curM?.templates.find(t => t.id === pickT);
      const curName = curM ? tplLabel(curM, curT) : modelName(hiModelChoice());
      overlay.innerHTML = `<section class="wardrobe-detail" style="max-width:400px;width:100%;display:flex;flex-direction:column;gap:10px;padding-bottom:0"><div class="mc-dhead"><span></span><b class="mc-dt">模型选择</b><button type="button" data-close>×</button></div>
        <div data-scroll style="overflow-y:auto;min-height:0;display:grid;gap:8px;padding-bottom:4px">
        ${groups.filter(g => g[2].length).map(([gk, gt, list]) => `<button type="button" data-group="${gk}" style="display:flex;justify-content:space-between;align-items:center;background:none;border:0;border-bottom:1px solid var(--border);border-radius:0;padding:8px 2px;color:var(--fg);font-size:14px"><span>${gt}</span><span style="color:var(--dim)">${openGroups[gk] ? '︿' : '﹀'}</span></button>${openGroups[gk] ? list.map(card).join('') : ''}`).join('')}
        ${loading ? '<div style="text-align:center;color:var(--dim);font-size:12px;padding:6px">加载中…</div>' : ''}
        </div>
        <div style="display:flex;align-items:center;gap:10px;padding:10px 0 12px;border-top:1px solid var(--border)"><div style="flex:1;min-width:0"><small style="color:var(--dim);font-size:11px">当前选择</small><div style="color:var(--accent);font-weight:700;font-size:15px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${escapeHtml(curName)}</div></div><button type="button" data-ok style="flex:1.6;padding:11px;border-radius:11px;background:var(--accent);color:#fff;font-size:15px;border:0">确定</button></div></section>`;
      const sc = overlay.__sc || 0; const box = overlay.querySelector('[data-scroll]'); box.scrollTop = sc; box.onscroll = () => { overlay.__sc = box.scrollTop; };
      overlay.querySelector('[data-close]').onclick = () => overlay.remove();
      overlay.querySelectorAll('[data-group]').forEach(b => b.onclick = () => { openGroups[b.dataset.group] = !openGroups[b.dataset.group]; render(); });
      overlay.querySelectorAll('[data-model]').forEach(b => b.onclick = e => {
        const tb = e.target.closest('[data-tpl]'); const m = pool.find(x => x.modelId === Number(b.dataset.model)); if (!m) return;
        if (tb) { pickM = m.modelId; pickT = Number(tb.dataset.tpl); render(); return; }
        if (pickM !== m.modelId) { pickM = m.modelId; pickT = m.defTpl ?? m.templates[0]?.id ?? null; render(); }
      });
      overlay.querySelector('[data-ok]').onclick = () => {
        const m = pool.find(x => x.modelId === pickM); if (!m) { overlay.remove(); return; }
        const t = m.templates.find(x => x.id === pickT) || m.templates[0];
        saveHiModelPref({ modelId: m.modelId, modelTemplateId: t.id, name: tplLabel(m, t) });
        showToast(`已选：${tplLabel(m, t)}`, 'ok'); overlay.remove();
      };
    };
    panel.appendChild(overlay); render();
    if (!mcSiteModels.length) { loading = true; render(); mcProbeDone = false; void mcProbeModelList().finally(() => { loading = false; if (overlay.isConnected) render(); }); }
  }




  async function sendHiToRole(role, message = 'hi') {
    scanStoredAuth();
    const body = {
      userInput: String(message || 'hi'),
      // 与网站原生首次发送保持一致：未聊角色使用全零 UUID；已聊角色沿用真实会话 ID。
      sessionId: String(role.lastSessionId || '00000000-0000-0000-0000-000000000000'),
      characterId: String(role.id),
      modelId: Number(hiModelChoice().modelId) || 25,
      modelTemplateId: hiModelChoice().modelTemplateId == null ? 67 : Number(hiModelChoice().modelTemplateId),
      itemText: null,
      skipRedPacket: false
    };
    const headers = { Accept: 'text/event-stream, application/json' };
    if (authToken) headers.Authorization = authToken;
    headers['Content-Type'] = 'application/json';
    let response = await originalFetch(new URL('/api/v1/chat/completions', location.origin).href, {
      method: 'POST', headers, credentials: 'include', body: JSON.stringify(body)
    });
    if (response.status === 401 && authToken) {
      authToken = '';
      response = await originalFetch(new URL('/api/v1/chat/completions', location.origin).href, {
        method: 'POST', headers: { Accept: 'text/event-stream, application/json', 'Content-Type': 'application/json' },
        credentials: 'include', body: JSON.stringify(body)
      });
    }
    const text = await response.text();
    if (!response.ok) {
      let detail = text;
      try { const parsed = JSON.parse(text); detail = parsed?.message || parsed?.reason || text; } catch (_) {}
      throw new Error(`HTTP ${response.status}${detail ? `：${String(detail).slice(0, 180)}` : ''}`);
    }
    let responseJson = null;
    try { responseJson = JSON.parse(text); } catch (_) {}
    if (responseJson && Object.prototype.hasOwnProperty.call(responseJson, 'code') && Number(responseJson.code) !== 200) throw new Error(responseJson.reason || responseJson.message || `接口返回 code=${responseJson.code}`);
    const sessionId = parseSseValue(text, 'sessionId');
    if (sessionId) role.lastSessionId = sessionId;
    // 流式响应可能很短；HTTP 成功且有 sessionId/content 事件时即可确认请求被接受。
    const content = parseSseValue(text, 'content');
    // Mufy 的 SSE 响应可能在 text() 读取后只剩心跳/非标准事件；HTTP 2xx 且无明确业务错误时，不能把已实际发送的消息误报为失败。
    role.hasChatHistory = true;
    return sessionId;
  }

  let chatGreetingFolderIds = null; // null=全部收藏夹；Set=仅所选收藏夹
  const CUSTOM_GREETING_KEY = 'mufycard_custom_greeting_v1';
  let customGreetingText = '';
  try { customGreetingText = String(W.localStorage.getItem(CUSTOM_GREETING_KEY) || ''); } catch (_) {}
  async function openCustomGreetingDialog() {
    const overlay = document.createElement('div'); overlay.className = 'wardrobe-detail-backdrop';
    overlay.innerHTML = `<section class="wardrobe-detail"><div class="mc-dhead"><span></span><b class="mc-dt">自定义打招呼内容</b><button type="button" data-close>×</button></div><label>发送文本<textarea id="custom-greeting-text" maxlength="2000" placeholder="输入要发送给已选角色的内容…">${escapeHtml(customGreetingText)}</textarea></label><div style="font-size:10px;color:var(--dim);margin:-4px 0 8px">只会发送给当前「收藏未聊」列表中已勾选的角色。</div><div class="detail-actions"><button type="button" data-send>保存并发送</button><button type="button" data-cancel>取消</button></div></section>`;
    panel.appendChild(overlay);
    const close = () => overlay.remove();
    overlay.querySelector('[data-close]').onclick = close;
    overlay.querySelector('[data-cancel]').onclick = close;
    overlay.addEventListener('click', e => { if (e.target === overlay) close(); });
    overlay.querySelector('[data-send]').onclick = async () => {
      const value = overlay.querySelector('#custom-greeting-text').value.trim();
      if (!value) { showToast('请输入自定义打招呼内容。', 'err'); return; }
      customGreetingText = value;
      try { W.localStorage.setItem(CUSTOM_GREETING_KEY, value); } catch (_) {}
      try { await persistentWrite(CUSTOM_GREETING_KEY, value); } catch (_) {}
      close();
      await runChatHiBatch(value);
    };
  }

  async function openGreetingFolderFilter(){
    const button=panel.querySelector('#btn-chat-folder-filter');button.disabled=true;button.textContent='读取中…';
    try{
      const folders=await requestFavoriteFolders();
      const memberships=new Map();
      for(const f of folders){try{memberships.set(String(f.id),await requestFavoriteFolderCharacterIds(f.id));}catch(e){console.debug('[MufyCard] 打招呼筛选读取收藏夹失败',f,e);}}
      const overlay=document.createElement('div');overlay.className='wardrobe-detail-backdrop';
      overlay.innerHTML=`<section class="wardrobe-detail author-organizer-box" style="height:min(76vh,560px);overflow:hidden">
        <div class="author-organizer-head" style="display:flex;justify-content:space-between;align-items:center;gap:8px"><strong>选择打招呼的收藏夹</strong><button data-close type="button">×</button></div>
        <p style="font-size:11px;color:var(--dim);margin:0">只会从所选收藏夹中筛选「收藏未聊」角色；可多选。</p>
        <div class="author-organizer-controls" style="display:flex;gap:6px"><button data-select-all type="button">全选</button><button data-clear-all type="button">取消全选</button></div>
        <div id="greet-folder-list" class="author-organizer-list">${folders.map(f=>`<label class="author-organizer-row"><input type="checkbox" data-greet-folder="${escapeHtml(f.id)}" ${chatGreetingFolderIds===null||chatGreetingFolderIds.has(String(f.id))?'checked':''}><span class="author-name">${escapeHtml(f.name||'未命名收藏夹')}</span><small class="author-count">${memberships.get(String(f.id))?.size||0} 张</small></label>`).join('')||'<small>没有读取到收藏夹。</small>'}</div>
        <div class="detail-actions author-organizer-footer"><button data-apply type="button">应用筛选</button><button data-cancel type="button">取消</button></div>
      </section>`;
      panel.appendChild(overlay);
      const close=()=>overlay.remove();
      overlay.querySelector('[data-close]').onclick=close;
      overlay.querySelector('[data-cancel]').onclick=close;
      overlay.addEventListener('click',e=>{if(e.target===overlay)close();});
      const checkboxes=[...overlay.querySelectorAll('[data-greet-folder]')];
      overlay.querySelector('[data-select-all]').onclick=()=>checkboxes.forEach(x=>x.checked=true);
      overlay.querySelector('[data-clear-all]').onclick=()=>checkboxes.forEach(x=>x.checked=false);
      overlay.querySelector('[data-apply]').onclick=()=>{
        const ids=new Set(checkboxes.filter(x=>x.checked).map(x=>String(x.dataset.greetFolder)));
        chatGreetingFolderIds=new Set();
        for(const id of ids)for(const roleId of memberships.get(id)||[])chatGreetingFolderIds.add(String(roleId));
        // 收藏夹筛选即同步选择：外层角色复选框、顶部“一键勾选（数量）”与发送目标共用同一份 selectedRoleIds。
        // 仅选择当前收藏未聊范围内、且属于已选收藏夹的角色；避免把已聊/未收藏角色带入发送队列。
        selectedRoleIds.clear();
        for(const role of scannedRoles){
          const roleId=String(role.id);
          if(chatGreetingFolderIds.has(roleId) && role.isFav && !roleIsDeleted(role) && !roleHasChatHistory(role)) selectedRoleIds.add(roleId);
        }
        renderFilteredRoles();
        updateChatHiButtonLabel();
        updateSelectVisibleButtonLabel();
        updateRoleBulkButtonState();
        button.textContent=`已选 ${ids.size} 个夹`;
        close();
        showToast(`已按收藏夹筛选，共匹配 ${chatGreetingFolderIds.size} 张角色卡。`);
      };
    }catch(e){showToast(`读取收藏夹失败：${e?.message||e}`,'err');}
    finally{button.disabled=false;if(button.textContent==='读取中…')button.textContent=chatGreetingFolderIds===null?'全部收藏夹':'已设置筛选';}
  }

  async function runChatHiBatch(message = 'hi') {
    if (chatHiRunning) return;
    message = String(message || 'hi').trim().slice(0, 2000);
    if (!message) { showToast('请先输入要发送的内容。', 'err'); return; }
    if (!scannedRoles.length) { showToast('请先扫描角色列表。', 'err'); return; }
    const visibleUnchatted = scannedRoles.filter(role => role.isFav && !roleIsDeleted(role) && !roleHasChatHistory(role) && (!chatGreetingFolderIds || chatGreetingFolderIds.has(String(role.id))));
    const targets = visibleUnchatted.filter(role => selectedRoleIds.has(String(role.id)));
    if (activeRoleFilter !== 'fav-unchatted') {
      showToast('请先点击统计区的「收藏未聊」，再勾选需要打招呼的角色。', 'err');
      return;
    }
    if (!targets.length) {
      showToast('请先在「收藏未聊」列表中勾选一个或多个角色。', 'err');
      return;
    }
    const previewMessage = message.length > 180 ? `${message.slice(0, 180)}…` : message;
    if (!window.confirm(`是否使用「${hiModelLabel()}」来发送消息？\n\n想换模型：点「取消」，再点「模型」按钮重新选。`)) return;
    const confirmed = window.confirm(`即将使用「${hiModelLabel()}」，仅向你在「收藏未聊」列表中勾选的 ${targets.length} 个角色逐个发送以下消息：\n\n${previewMessage}\n\n已聊过的角色不会被发送。\n\n发送消息会真实写入你的账号，是否继续？`);
    if (!confirmed) return;
    chatHiRunning = true;
    chatHiStopRequested = false;
    const button = panel.querySelector('#btn-chat-hi');
    const stopButton = panel.querySelector('#btn-chat-hi-stop');
    if (button) { button.disabled = true; button.textContent = '正在发送…'; }
    if (stopButton) stopButton.disabled = false;
    let success = 0, failed = 0;
    const errors = [];
    try {
      for (let i = 0; i < targets.length; i++) {
        if (chatHiStopRequested) break;
        const role = targets[i];
        updateStatus(`${hiModelLabel()} 批量发送：${i + 1}/${targets.length} · ${role.name}`);
        try {
          await sendHiToRole(role, message);
          success++;
          saveScanCache();
        } catch (error) {
          failed++;
          errors.push(`${role.name}: ${error?.message || error}`);
          // 若第一个目标因会话初始化参数失败，不继续对更多角色试错发送。
          if (i === 0) {
            updateStatus(`首个角色发送失败，已停止以避免重复试错：${error?.message || error}`, 'err');
            break;
          }
        }
        updateReport();
        renderActiveTab();
        if (i < targets.length - 1 && !chatHiStopRequested) await sleep(900);
      }
      const stopped = chatHiStopRequested;
      updateStatus(`${stopped ? '已停止' : '批量打招呼结束'}：成功 ${success}，失败 ${failed}，总目标 ${targets.length}。${errors.length ? `首个错误：${errors[0]}` : ''}`, failed ? 'err' : 'ok');
      showToast(`${stopped ? '已停止' : '处理完成'}：成功 ${success}，失败 ${failed}`, failed ? 'err' : 'ok');
    } finally {
      chatHiRunning = false;
      chatHiStopRequested = false;
      if (button) button.disabled = false;
      if (stopButton) stopButton.disabled = true;
      updateChatHiButtonLabel();
    }
  }

  function updateReport() {
    const roles = scannedRoles || [];
    const uniqueAuthors = new Set(roles.map(r => String(r.authorName || '').trim()).filter(n => n && n !== '未知作者'));
    const set = (id, value) => { const el = panel?.querySelector(`#${id}`); if (el) el.textContent = String(value); };
    set('count-total', roles.length);
    set('count-fav', roles.filter(r => r.isFav && !roleIsDeleted(r)).length);
    set('count-unfav', roles.filter(r => !r.isFav && !roleIsDeleted(r) && roleHasChatHistory(r)).length);
    for (const r of roles) markDelistedByName(r);
    set('count-deleted', roles.filter(roleIsDeleted).length);
    const unknownN = roles.filter(r => !roleIsDeleted(r) && (!r.linkStatus || r.linkStatus === 'unknown')).length;
    set('count-unknown', unknownN);
    { const rp = panel?.querySelector('#btn-retry-pending'); if (rp) { rp.style.display = unknownN ? '' : 'none'; set('retry-pending-n', unknownN); } }
    set('count-authors', new Set(roles.filter(r => !roleIsDeleted(r)).map(r => String(r.authorName || '').trim()).filter(n => n && n !== '未知作者')).size);
    set('count-fav-unchatted', roles.filter(r => r.isFav && !roleIsDeleted(r) && !roleHasChatHistory(r)).length);
    set('count-fav-chatted', roles.filter(r => r.isFav && !roleIsDeleted(r) && roleHasChatHistory(r)).length);
    mergeLinkOnly(roles);
    { const live = roles.filter(r => !roleIsDeleted(r)); set('count-link-only', live.some(r => typeof r.linkOnly === 'boolean') ? live.filter(r => r.linkOnly === true).length : '?'); }
    set('count-trending', Array.isArray(trendCache?.items) ? trendCache.items.length : 0);
    panel?.querySelectorAll('[data-role-filter]').forEach(node => node.classList.toggle('filter-active', node.dataset.roleFilter === activeRoleFilter));
    updateChatHiButtonLabel();
  }

  function updateStatus(text, type = '') {
    statusText.textContent = text;
    statusText.className = `status ${type}`;
  }

  function showToast(message, type = 'ok') {
    const toast = panel?.querySelector('#mufy-toast');
    if (!toast) return;
    toast.textContent = message;
    toast.style.borderColor = type === 'err' ? '#a64b5b' : '#6558a5';
    toast.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toast.classList.remove('show'), 4200);
  }

  function updateFavoriteButton(role, btn) {
    btn.classList.toggle('is-fav', !!role.isFav);
    btn.textContent = role.isFav ? '★' : '☆';
    btn.setAttribute('aria-label', role.isFav ? '取消收藏' : '收藏');
    btn.title = role.isFav ? '已收藏' : '未收藏';
  }

  async function toggleFavorite(role, btn) {
    if (btn.disabled) return;
    const targetState = !role.isFav;
    btn.disabled = true;
    try {
      await apiRequest('/api/characters/follow', 'POST', { characterId: role.id, isFavorite: targetState });
      role.isFav = targetState;
      saveScanCache();
      updateFavoriteButton(role, btn);
      populateAuthorSelect();
      updateReport();
      showToast(targetState ? `「${role.name}」已加入 Mufy 收藏夹。` : `「${role.name}」已从 Mufy 收藏夹取消。`);
      updateStatus(targetState ? `已收藏：${role.name}` : `已取消收藏：${role.name}`, 'ok');
    } catch (e) {
      showToast(`「${role.name}」收藏操作失败：${e?.message || e}`, 'err');
      updateStatus(`收藏操作失败：${e?.message || e}`, 'err');
    } finally {
      btn.disabled = false;
    }
  }

  function populateAuthorSelect() {
    const select = panel?.querySelector('#author-select');
    const button = panel?.querySelector('#bulk-fav-btn');
    if (!select || !button) return;
    const previous = select.value;
    const authors = [...new Set(scannedRoles.map(r => (r.authorName || '未知作者').trim()))].sort((a,b) => a.localeCompare(b, 'zh'));
    select.innerHTML = '<option value="">选择作者（按未收藏数量）</option>';
    for (const author of authors) {
      const count = scannedRoles.filter(r => (r.authorName || '未知作者').trim() === author && !r.isFav).length;
      const option = document.createElement('option');
      option.value = author;
      option.textContent = `${author} · ${count} 个未收藏`;
      select.appendChild(option);
    }
    if (authors.includes(previous)) select.value = previous;
    select.disabled = authors.length === 0;
    button.disabled = authors.length === 0 || !select.value;
    select.onchange = () => { button.disabled = !select.value; };
  }

  async function bulkFavoriteByAuthor() {
    const select = panel.querySelector('#author-select');
    const button = panel.querySelector('#bulk-fav-btn');
    const author = select.value;
    if (!author) { showToast('请先选择作者。', 'err'); return; }
    const targets = scannedRoles.filter(r => (r.authorName || '未知作者').trim() === author && !r.isFav);
    if (!targets.length) { showToast(`作者「${author}」没有待收藏角色。`); return; }
    if (!window.confirm(`确定将作者「${author}」的 ${targets.length} 个未收藏角色全部加入 Mufy 收藏夹吗？`)) return;
    button.disabled = true;
    select.disabled = true;
    let succeeded = 0;
    const failed = [];
    try {
      for (let i = 0; i < targets.length; i++) {
        const role = targets[i];
        try {
          await apiRequest('/api/characters/follow', 'POST', { characterId: role.id, isFavorite: true });
          role.isFav = true;
          succeeded++;
        } catch (e) { failed.push(role.name); }
        updateStatus(`正在收藏作者「${author}」的角色：${i + 1}/${targets.length}`);
        // 逐个发送，避免一次性请求过多。
        await sleep(180);
      }
      saveScanCache();
      renderFilteredRoles();
      updateReport();
      populateAuthorSelect();
      showToast(`作者「${author}」：成功收藏 ${succeeded} 个${failed.length ? `，失败 ${failed.length} 个` : ''}。`, failed.length ? 'err' : 'ok');
      updateStatus(`批量收藏完成：成功 ${succeeded}，失败 ${failed.length}；正在同步作者收藏夹…`, failed.length ? 'err' : 'ok');
      // 作者收藏夹整理改为手动选择作者后执行，避免批量收藏时擅自整理全部作者。
    } finally {
      select.disabled = false;
      button.disabled = !select.value;
    }
  }

  async function scanRoleTags() {
    const button = panel?.querySelector('#btn-scan-tags');
    if (!scannedRoles.length) { showToast('请先扫描角色卡列表。', 'err'); return; }
    if (button?.disabled) return;
    if (button) { button.disabled = true; button.textContent = '扫描中…'; }
    let updated = 0, unsupported = 0, failed = 0;
    try {
      const targets = scannedRoles.filter(role => !Array.isArray(role.tags) || !role.tags.length);
      if (!targets.length) { showToast('角色标签已经扫描完成，可以直接搜索标签。'); return; }
      for (let i = 0; i < targets.length; i++) {
        const role = targets[i];
        try {
          const body = await apiRequest(`/api/characters/get?id=${encodeURIComponent(role.id)}`);
          const detail = body?.data?.data || body?.data || body?.character || body;
          const tags = extractTagsFromAny(detail);
          if (tags.length) { role.tags = tags; updated++; } else unsupported++;
        } catch (e) { failed++; console.debug('[MufyCard] 标签读取失败：', role.id, e); }
        if (i % 5 === 0 || i === targets.length - 1) updateStatus(`扫描角色标签：${i + 1}/${targets.length}`);
        if (i < targets.length - 1) await sleep(120);
      }
      saveScanCache(); renderFilteredRoles();
      if (updated) showToast(`标签扫描完成：${updated} 个角色获取到标签${unsupported ? `，${unsupported} 个角色未返回标签字段` : ''}${failed ? `，${failed} 个读取失败` : ''}。`, failed ? 'err' : 'ok');
      else showToast(`本次未从角色详情接口读取到标签字段（${unsupported} 个未返回标签，${failed} 个读取失败）。需要检查网页接口返回内容。`, 'err');
      updateStatus(`标签扫描完成：获取到标签的角色 ${updated} 个；未返回标签 ${unsupported} 个；失败 ${failed} 个。`, failed ? 'err' : 'ok');
    } finally { if (button) { button.disabled = false; button.textContent = '扫描标签'; } }
  }

  function extractTagsFromAny(source) {
    const out = [], seen = new Set(), visited = new Set();
    const add = v => { const t = String(v ?? '').trim().replace(/^#+/, ''); if (!t || t.length > 60 || seen.has(t.toLocaleLowerCase())) return; seen.add(t.toLocaleLowerCase()); out.push(t); };
    const read = v => {
      if (Array.isArray(v)) v.forEach(x => { if (typeof x === 'string' || typeof x === 'number') add(x); else if (x && typeof x === 'object') add(x.name ?? x.tagName ?? x.label ?? x.title ?? x.value ?? x.text ?? x.tag); });
      else if (typeof v === 'string') v.split(/[，,、;；|]/).forEach(add);
      else if (v && typeof v === 'object') read(v.list ?? v.items ?? v.tags ?? v.rows ?? []);
    };
    const walk = (obj, depth=0) => {
      if (!obj || typeof obj !== 'object' || depth > 3 || visited.has(obj)) return;
      visited.add(obj);
      for (const key of ['tags','tag','tagList','tagNames','characterTags','characterTagList','labels','labelList','categoryTags','roleTags']) read(obj[key]);
      for (const key of ['character','characterInfo','characterData','role','data','result','detail']) if (obj[key] && typeof obj[key] === 'object') walk(obj[key], depth+1);
    };
    walk(source); return out;
  }

  function openAddSelectedToFolderDialog() {
    // 4.4.1：收藏了但已失效的卡也可以单独放进一个收藏夹
    const targets = scannedRoles.filter(r => selectedRoleIds.has(String(r.id)) && (!roleIsDeleted(r) || r.isFav));
    if (!targets.length) { showToast('请先勾选要加入收藏夹的角色卡。', 'err'); return; }
    const deadCount = targets.filter(r => roleIsDeleted(r)).length;
    const overlay = document.createElement('div'); overlay.className = 'wardrobe-detail-backdrop';
    overlay.innerHTML = `<section class="wardrobe-detail"><div class="mc-dhead"><span></span><b class="mc-dt">加入收藏夹</b><button type="button" data-close>×</button></div><div style="font-size:11px;color:var(--dim)">已选择 ${targets.length} 张角色卡${deadCount ? `（其中 ${deadCount} 张已失效，网站可能不收，收不进去的会告诉你）` : ''}。</div><label>选择已有收藏夹<input id="target-folder-search" type="search" placeholder="搜索收藏夹名称…" autocomplete="off" style="margin-bottom:6px"><select id="target-folder-select"><option value="">正在读取收藏夹…</option></select></label><label>或新建收藏夹（填写名称）<input id="target-folder-name" type="text" maxlength="60" placeholder="例如：喜欢的作者 / 待体验角色"></label><div class="detail-actions"><button type="button" data-submit>确认加入</button><button type="button" data-cancel>取消</button></div></section>`;
    panel.appendChild(overlay);
    const close = () => overlay.remove();
    overlay.querySelector('[data-close]').onclick = close; overlay.querySelector('[data-cancel]').onclick = close;
    overlay.addEventListener('click', e => { if (e.target === overlay) close(); });
    const select = overlay.querySelector('#target-folder-select');
    // 4.3.3：已有收藏夹可搜索；只有一个匹配时自动选中。
    let allFolders = []; const searchBox = overlay.querySelector('#target-folder-search');
    const fillFolders = () => { const q = (searchBox.value || '').trim().toLowerCase(); const prev = select.value; const list = q ? allFolders.filter(f => String(f.name || `收藏夹 ${f.id}`).toLowerCase().includes(q)) : allFolders; select.innerHTML = `<option value="">${q ? (list.length ? `找到 ${list.length} 个，请选择` : '没有匹配的收藏夹') : '请选择已有收藏夹'}</option>` + list.map(f => `<option value="${escapeHtml(f.id)}">${escapeHtml(f.name || `收藏夹 ${f.id}`)}</option>`).join(''); if (list.some(f => String(f.id) === prev)) select.value = prev; else if (q && list.length === 1) select.value = String(list[0].id); };
    searchBox.addEventListener('input', fillFolders);
    (async () => { try { const folders = await requestFavoriteFolders(); allFolders = folders; fillFolders(); } catch (e) { select.innerHTML = '<option value="">读取失败，可直接新建</option>'; showToast(`读取收藏夹失败：${e?.message || e}`, 'err'); } })();
    overlay.querySelector('[data-submit]').onclick = async () => {
      const name = overlay.querySelector('#target-folder-name').value.trim();
      const folderId = select.value;
      if (!name && !folderId) { showToast('请选择已有收藏夹，或填写新收藏夹名称。', 'err'); return; }
      const submit = overlay.querySelector('[data-submit]'); submit.disabled = true;
      try {
        let folder;
        if (name) folder = await createFavoriteFolder(name);
        else folder = { id: folderId, name: select.selectedOptions[0]?.textContent || '' };
        if (!name && !folderId) throw new Error('未选择收藏夹。');
        let favorited = 0;
        for (let i = 0; i < targets.length; i++) {
          const role = targets[i];
          if (!role.isFav && !roleIsDeleted(role)) { await apiRequest('/api/characters/follow', 'POST', { characterId: role.id, isFavorite: true }); role.isFav = true; favorited++; }
          updateStatus(`正在准备收藏夹内容：${i + 1}/${targets.length}`);
          if (i < targets.length - 1) await sleep(100);
        }
        let skippedDead = 0;
        try { await addCharactersToFavoriteFolder(folder.id, targets.map(r => r.id)); }
        catch (err) {
          // 一起加失败：如果里面有失效的卡，先把正常的加进去，失效的一张一张试
          if (!deadCount) throw err;
          const alive = targets.filter(r => !roleIsDeleted(r)); if (alive.length) await addCharactersToFavoriteFolder(folder.id, alive.map(r => r.id));
          for (const r of targets.filter(x => roleIsDeleted(x))) { try { await addCharactersToFavoriteFolder(folder.id, [r.id]); } catch (_) { skippedDead++; } await sleep(120); }
        }
        saveScanCache(); updateReport(); renderFilteredRoles();
        const okCount = targets.length - skippedDead;
        close(); showToast(`已将 ${okCount} 张角色卡加入「${folder.name || name || '收藏夹'}」。${favorited ? `其中 ${favorited} 张同步加入网站收藏。` : ''}${skippedDead ? `有 ${skippedDead} 张失效的卡网站不让加入。` : ''}`, skippedDead ? 'err' : 'ok');
        updateStatus(`收藏夹整理完成：已加入 ${targets.length} 张角色卡。`, 'ok');
      } catch (e) { submit.disabled = false; showToast(`加入收藏夹失败：${e?.message || e}`, 'err'); updateStatus(`加入收藏夹失败：${e?.message || e}`, 'err'); }
    };
  }

  async function openAuthorFolderOrganizer() {
    const authorIndex=buildAuthorIndex(scannedRoles.filter(r=>r.isFav&&!roleIsDeleted(r)));
    const authors=[...authorIndex.values()].sort((a,b)=>a.label.localeCompare(b.label,'zh'));
    const tags=[...new Set(scannedRoles.filter(r=>!roleIsDeleted(r)).flatMap(r=>Array.isArray(r.tags)?r.tags:[]).map(x=>String(x).trim()).filter(Boolean))].sort((a,b)=>a.localeCompare(b,'zh'));
    if(!authors.length&&!tags.length){showToast('请先扫描角色及其作者/标签信息。','err');return;}
    const overlay=document.createElement('div');overlay.className='wardrobe-detail-backdrop';
    overlay.innerHTML=`<section class="wardrobe-detail author-organizer-box" style="height:min(76vh,560px);overflow:hidden"><div class="mc-dhead"><span></span><b class="mc-dt">自动收藏</b><button type="button" data-close>×</button></div><div style="display:flex;gap:6px;margin:10px 0"><button type="button" data-mode="author" class="active">按作者收藏</button><button type="button" data-mode="tag">按标签收藏</button></div><div id="auto-author-pane" style="display:flex;flex-direction:column;min-height:0;flex:1 1 auto;overflow:hidden"><input id="author-folder-search" type="search" placeholder="搜索作者名称…" style="flex:0 0 auto;width:100%;box-sizing:border-box;margin:0 0 8px;padding:8px;border:1px solid var(--border);border-radius:7px;background:#15151b;color:var(--fg)"><div style="display:flex;gap:6px;margin-bottom:6px"><button type="button" data-author-all>全选/取消全选</button></div><div id="author-folder-checks" class="author-organizer-list" style="min-height:120px;flex:1 1 auto;overflow-y:auto;overflow-x:hidden;touch-action:pan-y;-webkit-overflow-scrolling:touch">${authors.map(a=>`<label class="author-organizer-row" title="${escapeHtml(a.id?`作者 ID：${a.id}${a.names.size>1?`；用过的名字：${[...a.names.keys()].join('、')}`:''}`:'这个作者没有 ID，按名字区分')}"><input type="checkbox" value="${escapeHtml(a.key)}" checked><span class="author-name">${escapeHtml(a.label)}${a.names.size>1?' <small style="color:var(--dim)">(改过名)</small>':''}${authorFolderNames[a.key]?`<small data-afn="1" style="display:block;color:var(--accent);font-size:10px">→ 收藏夹名：${escapeHtml(authorFolderNames[a.key])}</small>`:''}</span><span style="display:flex;gap:4px;align-items:center"><button type="button" class="author-count" data-author-cards="${escapeHtml(a.key)}" title="看看收藏了 TA 的哪些卡" style="padding:3px 7px;font-size:11px;border-radius:7px;text-decoration:underline dotted">${a.count} 张 ›</button><button type="button" data-author-rename="${escapeHtml(a.key)}" title="改收藏夹名字" style="padding:3px 7px;font-size:11px;border-radius:7px">✎</button></span></label>`).join('')}</div><div class="detail-actions"><button type="button" data-run-author>整理所选作者</button></div></div><div id="auto-tag-pane" style="display:none;min-height:0;flex:1 1 auto;flex-direction:column;overflow:hidden"><div id="tag-pick-step" style="display:flex;flex-direction:column;min-height:0;flex:1 1 auto;overflow:hidden"><input id="tag-folder-search" type="search" placeholder="搜索标签…" style="width:100%;margin:0 0 8px;padding:8px;border:1px solid var(--border);border-radius:7px;background:#15151b;color:var(--fg)"><div id="tag-folder-checks" class="author-organizer-list" style="min-height:120px;flex:1 1 auto;overflow-y:auto;overflow-x:hidden;touch-action:pan-y;-webkit-overflow-scrolling:touch">${tags.map(t=>`<label class="author-organizer-row"><input type="checkbox" data-tag-value="${escapeHtml(t)}"><span class="author-name">${escapeHtml(t)}</span><small class="author-count">${scannedRoles.filter(r=>!roleIsDeleted(r)&&(r.tags||[]).includes(t)).length} 张</small></label>`).join('')}</div><div class="detail-actions"><button type="button" data-confirm-tags>确定</button></div></div><div id="tag-result-step" style="display:none;flex-direction:column;min-height:0;flex:1 1 auto;overflow:hidden"><div style="display:flex;align-items:center;gap:8px;justify-content:space-between"><strong id="tag-result-title">匹配角色卡</strong><button type="button" data-back-tags>返回选择标签</button></div><div id="tag-role-results"></div><div class="detail-actions"><button type="button" data-run-tag>将所选角色加入新收藏夹</button></div></div></div><div class="detail-actions"><button type="button" data-cancel>关闭</button></div></section>`;
    panel.appendChild(overlay);const close=()=>overlay.remove();overlay.querySelector('[data-close]').onclick=close;overlay.querySelector('[data-cancel]').onclick=close;overlay.addEventListener('click',e=>{if(e.target===overlay)close();});
    const authorPane=overlay.querySelector('#auto-author-pane'),tagPane=overlay.querySelector('#auto-tag-pane');overlay.querySelectorAll('[data-mode]').forEach(b=>b.onclick=()=>{const isTag=b.dataset.mode==='tag';authorPane.style.display=isTag?'none':'block';tagPane.style.display=isTag?'flex':'none';overlay.querySelectorAll('[data-mode]').forEach(x=>x.classList.toggle('active',x===b));});
    const authorList=overlay.querySelector('#author-folder-checks');overlay.querySelector('#author-folder-search').oninput=e=>{const q=e.target.value.toLowerCase();authorList.querySelectorAll('.author-organizer-row').forEach(r=>r.style.display=r.querySelector('.author-name').textContent.toLowerCase().includes(q)?'grid':'none');};overlay.querySelector('[data-author-all]').onclick=()=>{const rows=[...authorList.querySelectorAll('.author-organizer-row')].filter(r=>r.style.display!=='none'),all=rows.every(r=>r.querySelector('input').checked);rows.forEach(r=>r.querySelector('input').checked=!all);};
    authorList.querySelectorAll('[data-author-cards]').forEach(b=>b.onclick=e=>{e.preventDefault();e.stopPropagation();const a=authorIndex.get(b.dataset.authorCards);openAuthorFavCards(b.dataset.authorCards,a?.label||'');});
    authorList.querySelectorAll('[data-author-rename]').forEach(b=>b.onclick=e=>{e.preventDefault();e.stopPropagation();const k=b.dataset.authorRename,a=authorIndex.get(k);const cur=authorFolderNames[k]||a?.label||'';const v=prompt(`整理「${a?.label||''}」时用的收藏夹名字（清空 = 用作者名）：`,cur);if(v===null)return;const nv=v.trim().slice(0,40);if(!nv||nv===a?.label)delete authorFolderNames[k];else authorFolderNames[k]=nv;saveAuthorFolderNames();const nm=b.closest('.author-organizer-row').querySelector('.author-name');let tip=nm.querySelector('[data-afn]');if(!tip){tip=document.createElement('small');tip.dataset.afn='1';tip.style.cssText='display:block;color:var(--accent);font-size:10px';nm.appendChild(tip);}tip.textContent=authorFolderNames[k]?`→ 收藏夹名：${authorFolderNames[k]}`:'';});
    overlay.querySelector('[data-run-author]').onclick=async()=>{const selected=[...authorList.querySelectorAll('input:checked')].map(x=>x.value);if(!selected.length){showToast('请至少选择一个作者。','err');return;}close();await organizeAuthorFolders(selected);};
    const tagList=overlay.querySelector('#tag-folder-checks'),results=overlay.querySelector('#tag-role-results');let matched=[];
    const renderTagResults=()=>{
      const chosen=[...tagList.querySelectorAll('[data-tag-value]:checked')].map(x=>x.dataset.tagValue);
      matched=scannedRoles.filter(r=>!roleIsDeleted(r)&&chosen.some(t=>(r.tags||[]).map(String).includes(t)));
      results.innerHTML=matched.map(r=>`<label class="tag-role-result-row"><input type="checkbox" data-tag-role="${escapeHtml(r.id)}" checked><span class="tag-role-name">${escapeHtml(r.name||'未命名角色')}</span><span class="tag-role-tags">${escapeHtml((r.tags||[]).filter(t=>chosen.includes(String(t))).join('、'))}</span></label>`).join('')||'<small style="color:var(--dim);padding:12px;display:block">没有找到匹配的角色卡。</small>';
      overlay.querySelector('#tag-result-title').textContent=`匹配角色卡（${matched.length}）`;
    };
    overlay.querySelector('#tag-folder-search').oninput=e=>{const q=e.target.value.toLowerCase();tagList.querySelectorAll('.author-organizer-row').forEach(r=>r.style.display=r.querySelector('.author-name').textContent.toLowerCase().includes(q)?'grid':'none');};
    overlay.querySelector('[data-confirm-tags]').onclick=()=>{
      const chosen=[...tagList.querySelectorAll('[data-tag-value]:checked')];if(!chosen.length){showToast('请先选择至少一个标签。','err');return;}
      renderTagResults();overlay.querySelector('#tag-pick-step').style.display='none';overlay.querySelector('#tag-result-step').style.display='flex';
    };
    overlay.querySelector('[data-back-tags]').onclick=()=>{overlay.querySelector('#tag-result-step').style.display='none';overlay.querySelector('#tag-pick-step').style.display='flex';};
    overlay.querySelector('[data-run-tag]').onclick=async()=>{const ids=[...results.querySelectorAll('[data-tag-role]:checked')].map(x=>String(x.dataset.tagRole));if(!ids.length){showToast('请先勾选要收藏的角色卡。','err');return;}const name=prompt(`为选中的 ${ids.length} 张角色卡创建收藏夹：`);if(!name||!name.trim())return;const btn=overlay.querySelector('[data-run-tag]');btn.disabled=true;try{const folder=await createFavoriteFolder(name.trim());let favorited=0;for(let i=0;i<ids.length;i++){const role=scannedRoles.find(r=>String(r.id)===ids[i]);if(role&&!role.isFav){await apiRequest('/api/characters/follow','POST',{characterId:role.id,isFavorite:true});role.isFav=true;favorited++;}if(i<ids.length-1)await sleep(100);}await addCharactersToFavoriteFolder(folder.id,ids);saveScanCache();updateReport();showToast(`已创建「${name.trim()}」，加入 ${ids.length} 张角色卡${favorited?`，其中 ${favorited} 张同步加入网站收藏`:''}。`,'ok');close();}catch(e){showToast(`标签收藏失败：${e?.message||e}`,'err');btn.disabled=false;}};
  }

  // ================= 作者收藏夹：只复用能确认属于单一作者的旧收藏夹 =================
  function folderRowsFromResponse(body) {
    const data = body?.data;
    for (const rows of [data?.data, data?.items, data?.list, data?.rows, body?.data, body?.items, body?.list, body?.rows]) {
      if (Array.isArray(rows)) return rows;
    }
    return [];
  }

  // ================= 4.2.7：收藏夹页面（搜索名字/卡片、删除） =================
  // 删除接口（抓包确认）：DELETE /api/favorites/ ，请求内容 {"id": 收藏夹数字ID}，成功返回 {"success": true}。
  let folderPageState = { folders: null, members: new Map(), loading: false, error: '', query: '', expanded: new Set(), multi: false, picked: new Set(), deleting: false };
  async function requestFavoriteFolderCharacters(folderId) {
    const body = await apiRequest(`/api/favorites/?id=${encodeURIComponent(folderId)}`);
    const data = body?.data ?? body;
    const rows = [data?.characters, data?.data, data?.items, data?.list, data?.rows, body?.characters, body?.items, body?.list, body?.rows].find(Array.isArray) || [];
    const known = new Map(scannedRoles.map(r => [String(r.id), r]));
    const out = [], seen = new Set();
    for (const item of rows) {
      const id = String(item?.characterId ?? item?.characterID ?? item?.roleId ?? item?.id ?? item?.character?.id ?? item?.character?.characterId ?? '').trim();
      if (!id || seen.has(id)) continue; seen.add(id);
      const name = [item?.character?.name, item?.characterName, item?.name, item?.roleName, known.get(id)?.name].find(v => typeof v === 'string' && v.trim());
      out.push({ id, name: name ? name.trim() : `角色 ${id}`, deleted: known.has(id) && roleIsDeleted(known.get(id)) });
    }
    return out;
  }
  function openFolderPage() { folderPageState.query = ''; folderPageState.expanded.clear(); const pg = panel.querySelector('#wardrobe-page'); if (pg) pg.innerHTML = ''; renderFolderPage(); void loadFolderCache().then(() => { renderFolderList(); const st = folderPageState; if (!st.loading && (!st.folders || st.folders.some(f => !Array.isArray(st.members.get(String(f.id)))))) void loadFolderPageData(st.folders ? 'continue' : 'refresh'); }); return; if (!folderPageState.folders && !folderPageState.loading) void loadFolderPageData(); }
  // 4.4.0：收藏夹读取可暂停/继续，读过的内容存在本机（刷新网页也不用从头读）；一次只读一个、放慢速度，减少触发人机验证。
  const FOLDER_CACHE_KEY = 'mufycard_folder_members_v1';
  let folderCacheLoaded = false;
  async function loadFolderCache() {
    if (folderCacheLoaded) return; folderCacheLoaded = true;
    try {
      const rec = await readListRecord(`${FOLDER_CACHE_KEY}:${ACCOUNT_CACHE_ID}`); const c = rec?.items;
      if (c && Array.isArray(c.folders)) { folderPageState.folders = c.folders; folderPageState.members = new Map(Object.entries(c.members || {}).filter(([, v]) => Array.isArray(v))); folderPageState.savedAt = c.savedAt || 0; }
    } catch (_) {}
  }
  let folderCacheTimer = 0;
  function saveFolderCacheSoon() {
    clearTimeout(folderCacheTimer);
    folderCacheTimer = setTimeout(() => { const st = folderPageState; if (!st.folders) return; const members = {}; for (const [k, v] of st.members) if (Array.isArray(v)) members[k] = v; st.savedAt = Date.now(); void writeListRecord(`${FOLDER_CACHE_KEY}:${ACCOUNT_CACHE_ID}`, { folders: st.folders, members, savedAt: st.savedAt }).catch(() => {}); }, 400);
  }
  const folderCountOf = f => { const n = Number(f?.characterCount ?? f?.count ?? f?.total ?? f?.characterNum ?? f?.num); return Number.isFinite(n) ? n : null; };
  async function loadFolderPageData(mode = 'refresh') {
    const st = folderPageState; if (st.loading) return;
    await loadFolderCache();
    st.loading = true; st.paused = false; st.error = ''; st.pauseReason = ''; renderFolderList();
    try {
      if (mode === 'all') st.members = new Map();
      if (mode !== 'continue' || !st.folders) {
        const folders = await requestFavoriteFolders();
        const keep = new Map();
        for (const f of folders) { const old = st.members.get(String(f.id)); const n = folderCountOf(f); if (Array.isArray(old) && (n === null || n === old.length)) keep.set(String(f.id), old); }
        st.folders = folders; st.members = keep; saveFolderCacheSoon();
      }
      renderFolderList();
      const todo = st.folders.filter(f => !Array.isArray(st.members.get(String(f.id))));
      let streak = 0;
      for (const f of todo) {
        if (st.paused) break;
        st.current = f.name || f.id; renderFolderList();
        let ok = false;
        for (let attempt = 0; attempt < 3 && !ok && !st.paused; attempt++) {
          try { st.members.set(String(f.id), await requestFavoriteFolderCharacters(f.id)); ok = true; streak = 0; saveFolderCacheSoon(); }
          catch (e) {
            const msg = String(e?.message || e), kind = classifyDetailError(msg);
            // 被限流或网站要求验证：自动暂停，不再继续请求，已读的都保留。
            if (kind === 'ratelimit' || /HTTP 403|captcha|验证|<html|Unexpected token/i.test(msg)) { st.paused = true; st.pauseReason = kind === 'ratelimit' ? '网站提示请求太频繁' : '网站可能要求人机验证'; break; }
            if (attempt === 2) { st.members.set(String(f.id), { error: msg }); streak++; }
            else await sleep(1500 * (attempt + 1));
          }
        }
        if (streak >= 3) { st.paused = true; st.pauseReason = '连续几个收藏夹读取失败'; }
        renderFolderList();
        await sleep(600); // 放慢一点，避免触发人机验证
      }
    } catch (e) { st.error = e?.message || String(e); }
    finally { st.loading = false; st.current = ''; renderFolderList(); saveFolderCacheSoon(); }
  }
  async function deleteFavoriteFolder(folder) {
    const members = folderPageState.members.get(String(folder.id));
    const count = Array.isArray(members) ? members.length : null;
    const label = folder.name || `收藏夹 ${folder.id}`;
    if (!confirm(`确定删除收藏夹「${label}」吗？${count !== null ? `\n里面有 ${count} 张角色卡。` : ''}\n\n只删除这个收藏夹本身，角色卡仍保留在你的 Mufy 收藏里。此操作会真实修改网站数据，无法撤销。`)) return;
    if (!confirm(`再次确认：删除收藏夹「${label}」？`)) return;
    try {
      const numericId = Number(folder.id);
      const result = await apiRequest('/api/favorites/', 'DELETE', { id: Number.isFinite(numericId) ? numericId : folder.id });
      if (result && typeof result === 'object' && result.success === false) throw new Error('网站返回删除未成功');
      folderPageState.folders = (folderPageState.folders || []).filter(f => String(f.id) !== String(folder.id)); saveFolderCacheSoon();
      folderPageState.members.delete(String(folder.id));
      renderFolderList();
      showToast(`已删除收藏夹「${label}」。`, 'ok');
    } catch (e) {
      showToast(`删除失败：${e?.message || e}`, 'err');
    }
  }
  function btn2Retry() { return `<button type="button" data-folder-ctl="continue" style="margin-left:6px;padding:2px 8px;font-size:11px">重试</button>`; }
  async function deletePickedFolders() {
    const st = folderPageState; if (st.deleting) return;
    const targets = (st.folders || []).filter(f => st.picked.has(String(f.id)));
    if (!targets.length) { showToast('请先勾选要删除的收藏夹。', 'err'); return; }
    const names = targets.slice(0, 8).map(f => `「${f.name || `收藏夹 ${f.id}`}」`).join('、') + (targets.length > 8 ? ` 等 ${targets.length} 个` : '');
    if (!confirm(`确定删除这 ${targets.length} 个收藏夹吗？\n${names}\n\n只删除收藏夹本身，角色卡仍保留在你的 Mufy 收藏里。此操作会真实修改网站数据，无法撤销。`)) return;
    if (!confirm(`再次确认：删除 ${targets.length} 个收藏夹？`)) return;
    st.deleting = true; let ok = 0; const failed = [];
    const status = panel.querySelector('#folder-status');
    for (const f of targets) {
      if (status) status.textContent = `正在删除 ${ok + failed.length + 1}/${targets.length}：${f.name || f.id}…`;
      let done = false;
      for (let attempt = 0; attempt < 3 && !done; attempt++) {
        try {
          const n = Number(f.id); const result = await apiRequest('/api/favorites/', 'DELETE', { id: Number.isFinite(n) ? n : f.id });
          if (result && typeof result === 'object' && result.success === false) throw new Error('网站返回删除未成功');
          done = true;
        } catch (e) { const kind = classifyDetailError(String(e?.message || e)); if (attempt === 2 || kind !== 'ratelimit') { failed.push(`${f.name || f.id}：${String(e?.message || e).slice(0, 60)}`); break; } await sleep(3000 * (attempt + 1)); }
      }
      if (done) { ok++; saveFolderCacheSoon(); st.folders = (st.folders || []).filter(x => String(x.id) !== String(f.id)); st.members.delete(String(f.id)); st.picked.delete(String(f.id)); }
      await sleep(250);
    }
    st.deleting = false; if (!st.picked.size) st.multi = false;
    renderFolderList();
    showToast(`已删除 ${ok} 个收藏夹${failed.length ? `，失败 ${failed.length} 个（还勾着，可以再试）` : ''}。`, failed.length ? 'err' : 'ok');
    if (failed.length && status) status.innerHTML = `<span style="color:#ff9aa8">删除失败：${escapeHtml(failed.slice(0, 3).join('；'))}</span>`;
  }
  function renderFolderPage() {
    const page = panel.querySelector('#wardrobe-page');
    ['roles-toolbar', 'archive-toolbar', 'mask-toolbar', 'list-container'].forEach(id => { const el = panel.querySelector('#' + id); if (el) el.style.display = 'none'; });
    panel.querySelector('#more-page').classList.remove('active'); page.classList.add('active');
    panel.querySelectorAll('.tab-btn').forEach(b => b.classList.toggle('active', b.id === 'tab-more'));
    const st = folderPageState;
    // 搜索框只建一次；之后只刷新列表，iOS/安卓输入时键盘不会被收起。
    if (!page.querySelector('#folder-page-root')) {
      page.innerHTML = `<div id="folder-page-root" style="display:contents"><div class="wardrobe-head"><button id="folder-back" type="button">← 返回</button><strong>📁 收藏夹</strong><button id="folder-refresh" type="button">刷新</button></div>
        <div class="wardrobe-tools"><input id="folder-search" type="search" enterkeyhint="search" autocomplete="off" placeholder="搜索收藏夹名字或角色卡名字" style="flex:1;min-width:0;font-size:16px"><button id="folder-multi" type="button" style="flex:0 0 auto">多选</button></div>
        <div id="folder-multibar" style="display:none;gap:6px;align-items:center;padding:0 8px 6px;flex-wrap:wrap"><button id="folder-pick-all" type="button">全选当前列表</button><button id="folder-pick-none" type="button">全不选</button><button id="folder-del-picked" type="button" style="margin-left:auto;border-color:#ff9aa880;color:#ffb3bd">删除所选 0 个</button></div>
        <div style="flex:1;min-height:0;overflow-y:auto;-webkit-overflow-scrolling:touch"><div id="folder-status" style="padding:2px 10px 6px;font-size:11px;color:var(--dim)"></div><div id="folder-list" style="display:grid;gap:7px;padding:0 8px 12px"></div></div></div>`;
      page.querySelector('#folder-back').onclick = showMorePage;
      page.querySelector('#folder-refresh').onclick = () => { if (!st.loading) void loadFolderPageData('refresh'); };
      page.querySelector('#folder-status').addEventListener('click', e => {
        const b = e.target.closest('[data-folder-ctl]'); if (!b) return;
        const act = b.dataset.folderCtl;
        if (act === 'pause') { st.paused = true; renderFolderList(); }
        else if (act === 'continue') void loadFolderPageData('continue');
        else if (act === 'all') { if (confirm('清空已读的内容，重新读取全部收藏夹？收藏夹多的话会比较久。')) void loadFolderPageData('all'); }
      });
      const search = page.querySelector('#folder-search');
      search.value = st.query;
      let composing = false; // 中文拼音输入中不刷新
      search.addEventListener('compositionstart', () => { composing = true; });
      search.addEventListener('compositionend', () => { composing = false; st.query = search.value; renderFolderList(); });
      search.addEventListener('input', () => { if (composing) return; st.query = search.value; renderFolderList(); });
      const list = page.querySelector('#folder-list');
      // 4.3.8：批量删除收藏夹
      page.querySelector('#folder-multi').onclick = () => { if (st.deleting) return; st.multi = !st.multi; st.picked.clear(); renderFolderList(); };
      page.querySelector('#folder-pick-all').onclick = () => { list.querySelectorAll('[data-folder-pick]').forEach(c => st.picked.add(c.dataset.folderPick)); renderFolderList(); };
      page.querySelector('#folder-pick-none').onclick = () => { st.picked.clear(); renderFolderList(); };
      page.querySelector('#folder-del-picked').onclick = () => void deletePickedFolders();
      list.addEventListener('change', e => { const c = e.target.closest('[data-folder-pick]'); if (!c) return; c.checked ? st.picked.add(c.dataset.folderPick) : st.picked.delete(c.dataset.folderPick); renderFolderList(); });
      list.addEventListener('click', e => {
        const t = e.target.closest('[data-folder-toggle],[data-folder-delete]'); if (!t) return;
        if (t.dataset.folderToggle) { const id = t.dataset.folderToggle; st.expanded.has(id) ? st.expanded.delete(id) : st.expanded.add(id); renderFolderList(); }
        else { const f = (st.folders || []).find(x => String(x.id) === t.dataset.folderDelete); if (f) void deleteFavoriteFolder(f); }
      });
    }
    renderFolderList();
  }
  function renderFolderList() {
    const page = panel.querySelector('#wardrobe-page');
    const list = page.querySelector('#folder-list'), status = page.querySelector('#folder-status'), refresh = page.querySelector('#folder-refresh');
    if (!list) return;
    const st = folderPageState, q = st.query.trim().toLocaleLowerCase();
    const folders = st.folders || [];
    const rows = [];
    for (const f of folders) {
      const members = st.members.get(String(f.id));
      const all = Array.isArray(members) ? members : [];
      const nameHit = !q || String(f.name || '').toLocaleLowerCase().includes(q);
      const cardHits = q ? all.filter(m => m.name.toLocaleLowerCase().includes(q) || m.id === q) : [];
      if (!nameHit && !cardHits.length) continue;
      rows.push({ f, members, all, nameHit, cardHits });
    }
    const pending = folders.filter(f => !st.members.has(String(f.id))).length;
    const hl = text => { text = String(text); if (!q) return escapeHtml(text); const i = text.toLocaleLowerCase().indexOf(q); if (i < 0) return escapeHtml(text); return escapeHtml(text.slice(0, i)) + '<mark>' + escapeHtml(text.slice(i, i + q.length)) + '</mark>' + escapeHtml(text.slice(i + q.length)); };
    refresh.disabled = st.loading; refresh.textContent = st.loading ? '读取中…' : '刷新';
    { const mb = page.querySelector('#folder-multibar'), mbtn = page.querySelector('#folder-multi'), del = page.querySelector('#folder-del-picked');
      if (mb) mb.style.display = st.multi ? 'flex' : 'none'; if (mbtn) { mbtn.textContent = st.multi ? '取消多选' : '多选'; mbtn.disabled = st.deleting; }
      if (del) { del.textContent = st.deleting ? '正在删除…' : `删除所选 ${st.picked.size} 个`; del.disabled = st.deleting || !st.picked.size; } }
    { const done = folders.length - pending; const btn = (act, t) => `<button type="button" data-folder-ctl="${act}" style="margin-left:6px;padding:2px 8px;font-size:11px">${t}</button>`;
      const ctl = st.loading && !st.paused ? btn('pause', '⏸ 暂停') : pending ? btn('continue', '▶ 继续读取') : (st.folders ? btn('all', '全部重读') : '');
      const saved = st.savedAt ? `（本机已存 ${done} 个，${(d => `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`)(new Date(st.savedAt))} 更新）` : '';
      st._ctl = st.folders ? `<div style="margin-top:3px">${st.loading && !st.paused ? `正在读取第 ${done + 1}/${folders.length} 个${st.current ? `「${escapeHtml(String(st.current).slice(0, 14))}」` : ''}…` : pending ? `已读 ${done}/${folders.length} 个${st.pauseReason ? `，<span style="color:#e6b86a">${escapeHtml(st.pauseReason)}，已自动暂停；过一会儿再点继续</span>` : '，已暂停'}` : `全部 ${folders.length} 个已读完${saved}`}${ctl}</div>` : ''; }
    status.innerHTML = st.error ? `<span style="color:#ff9aa8">读取失败：${escapeHtml(st.error)}</span>${btn2Retry()}` : st.folders ? `共 ${folders.length} 个收藏夹${pending ? `，还有 ${pending} 个没读内容（读完才能搜到里面的卡）` : ''}${q ? `；匹配 ${rows.length} 个` : ''}${st._ctl}` : '正在读取收藏夹…';
    list.innerHTML = rows.map(({ f, members, all, nameHit, cardHits }) => {
      const id = String(f.id); const open = st.expanded.has(id) || (q && cardHits.length > 0);
      const shown = q && !nameHit ? cardHits : all;
      const countText = Array.isArray(members) ? `${all.length} 张` : members?.error ? '读取失败' : (st.loading && !st.paused ? '读取中…' : '未读取');
      return `<section style="border:1px solid var(--border);border-radius:9px;background:#ffffff06;overflow:hidden">
        <div style="display:flex;align-items:center;gap:6px;padding:8px">
          ${st.multi ? `<input type="checkbox" data-folder-pick="${escapeHtml(id)}" ${st.picked.has(id) ? 'checked' : ''} ${st.deleting ? 'disabled' : ''} style="width:20px;height:20px;flex:0 0 20px;margin:0">` : ''}
          <button type="button" data-folder-toggle="${escapeHtml(id)}" style="flex:1;min-width:0;text-align:left;background:transparent;border:0;color:var(--fg);padding:4px 0;font-size:13px;overflow-wrap:anywhere">${open ? '▾' : '▸'} ${hl(f.name || `收藏夹 ${id}`)} <small style="color:var(--dim)">(${countText}${q && cardHits.length ? `，匹配 ${cardHits.length}` : ''})</small></button>
          ${st.multi ? '' : `<button type="button" data-folder-delete="${escapeHtml(id)}" style="flex:0 0 auto">删除</button>`}
        </div>
        ${open ? `<div style="border-top:1px solid var(--border);padding:4px 8px 8px;display:grid;gap:3px">${shown.length ? shown.map(m => `<a href="${escapeHtml(new URL(`/chat?roleId=${encodeURIComponent(m.id)}`, location.origin).href)}" style="color:${m.deleted ? '#ff9aa8' : 'var(--fg)'};font-size:12px;text-decoration:none;padding:5px 2px;overflow-wrap:anywhere">${hl(m.name)}${m.deleted ? '（已失效）' : ''}</a>`).join('') : `<div style="font-size:12px;color:var(--dim)">${members?.error ? escapeHtml(members.error) : Array.isArray(members) ? '这个收藏夹是空的' : '正在读取…'}</div>`}</div>` : ''}
      </section>`;
    }).join('') || (st.folders ? `<div style="text-align:center;color:var(--dim);padding:24px;font-size:12px">${q ? '没有匹配的收藏夹或角色卡' : '还没有收藏夹'}</div>` : '');
  }
  async function requestFavoriteFolders() {
    const folders = [];
    const pageSize = 20;
    const seen = new Set();
    for (let page = 1; page <= 500; page++) {
      const data = await apiRequest(`/api/favorites/list?pageNum=${page}&pageSize=${pageSize}`);
      const rows = folderRowsFromResponse({ data });
      const signature = rows.map(f => `${f?.id ?? ''}:${f?.name ?? ''}`).join('|');
      if (signature && seen.has(signature)) break;
      if (signature) seen.add(signature);
      folders.push(...rows.filter(f => f?.id != null));
      const total = Number(data?.total);
      const hasNext = data?.hasNext === true || data?.hasMore === true ||
        (data?.hasNext == null && data?.hasMore == null && Number.isFinite(total) && page * pageSize < total) ||
        (data?.hasNext == null && data?.hasMore == null && !Number.isFinite(total) && rows.length >= pageSize);
      if (!rows.length || !hasNext) break;
      await sleep(120);
    }
    return folders;
  }

  async function createFavoriteFolder(name) {
    const folder = await apiRequest('/api/favorites/', 'POST', { name: String(name) });
    if (!folder?.id) throw new Error(`创建收藏夹「${name}」后，接口未返回 ID。`);
    return folder;
  }

  async function requestFavoriteFolderCharacterIds(folderId) {
    const body = await apiRequest(`/api/favorites/?id=${encodeURIComponent(folderId)}`);
    const data = body?.data ?? body;
    const candidates = [data?.characters, data?.data, data?.items, data?.list, data?.rows, body?.characters, body?.items, body?.list, body?.rows];
    const rows = candidates.find(Array.isArray) || [];
    return new Set(rows.map(item => String(item?.characterId ?? item?.characterID ?? item?.roleId ?? item?.id ?? item?.character?.id ?? item?.character?.characterId ?? '').trim()).filter(Boolean));
  }

  async function discoverDeletedCardsFromFolders(existingRoles, knownRoles = new Map()) {
    // 只从网站仍保留的自建收藏夹成员关系中寻找缺失角色；逐个确认详情接口，避免把普通缺失项误判为删除。
    const existingIds = new Set(existingRoles.map(role => String(role.id)));
    const candidates = new Map();
    try {
      const folders = await requestFavoriteFolders();
      for (const folder of folders) {
        let body;
        try { body = await apiRequest(`/api/favorites/?id=${encodeURIComponent(folder.id)}`); }
        catch (e) { console.debug('[MufyCard] 读取收藏夹成员失败：', folder?.name, e); continue; }
        const data = body?.data ?? body;
        const arrays = [data?.characters, data?.data, data?.items, data?.list, data?.rows, body?.characters, body?.items, body?.list, body?.rows];
        const rows = arrays.find(Array.isArray) || [];
        for (const item of rows) {
          const id = String(item?.characterId ?? item?.characterID ?? item?.roleId ?? item?.character?.id ?? item?.character?.characterId ?? item?.id ?? '').trim();
          if (!id || existingIds.has(id)) continue;
          const char = item?.character || item;
          if (!candidates.has(id)) candidates.set(id, { id, name: String(char?.name || char?.characterName || item?.name || '').trim(), isFav: true, authorName: String(char?.authorName || char?.creatorName || '未知作者'), authorId: String(char?.authorId || char?.creatorId || ''), url: '', lastSessionId: '', hasChatHistory: false, maskId: null, maskName: '无面具', linkStatus: 'unknown' });
        }
        await sleep(80);
      }
    } catch (e) {
      console.debug('[MufyCard] 通过收藏夹补充删除角色失败：', e);
      return [];
    }
    const deleted = [];
    for (const candidate of candidates.values()) {
      // 上次已确认删除的卡不再重复请求详情（以前每次扫描都会重查一遍，浪费时间）。
      const known = knownRoles.get(candidate.id);
      if (known && known.linkStatus === 'deleted') { deleted.push({ ...known, _detailScanned: true }); continue; }
      try {
        const detail = await apiRequest(`/api/characters/get?id=${encodeURIComponent(candidate.id)}`);
        const looksLikeCharacter = Boolean(detail && typeof detail === 'object' && !Array.isArray(detail) &&
          (detail.id || detail.characterId || detail.name || detail.characterName || detail.authorId || detail.authorName));
        if (looksLikeCharacter) continue;
        const msg = '角色详情接口未返回角色资料';
        candidate.name = candidate.name || `已删除角色（${candidate.id.slice(0, 8)}）`;
        candidate.linkStatus = 'deleted';
        candidate._detailScanned = true;
        candidate.detailError = msg;
        deleted.push(candidate);
      } catch (e) {
        const msg = String(e?.message || e);
        if (!/HTTP 404|HTTP 410|HTTP 500|code=404|code=410|code=500|not found|不存在|已删除|deleted|角色详情不存在/i.test(msg)) continue;
        candidate.name = candidate.name || `已删除角色（${candidate.id.slice(0, 8)}）`;
        candidate.linkStatus = 'deleted';
        candidate._detailScanned = true;
        candidate.detailError = msg.slice(0, 220);
        deleted.push(candidate);
      }
      await sleep(100);
    }
    return deleted;
  }

  async function addCharactersToFavoriteFolder(folderId, characterIds) {
    try { folderPageState.members.delete(String(folderId)); saveFolderCacheSoon(); } catch (_) {} // 收藏夹内容变了，下次重读这一个
    const ids = [...new Set((characterIds || []).map(String).filter(Boolean))];
    if (!ids.length) return;
    await apiRequest('/api/favorites/characters', 'PUT', { folderId: Number(folderId) || folderId, addCharacterIds: ids });
  }

  function normalizedAuthor(role) {
    const name = String(role?.authorName || '').trim().replace(/\s+/g, ' ');
    return name && name !== '未知作者' && name !== role?.name ? name : '';
  }
  // 4.3.8：按作者整理时用作者 ID 区分（同名不同人不会混到一起；作者改名也还是同一个人）。没有 ID 时才退回用名字。
  function authorKeyOf(role) { const id = String(role?.authorId || '').trim(); if (id) return `id:${id}`; const n = normalizedAuthor(role); return n ? `name:${n}` : ''; }
  // 4.4.1：按作者整理时，每个作者的收藏夹名字可以自己改（记住，下次整理还用这个名字）
  const AUTHOR_FOLDER_NAMES_KEY = 'mufycard_author_folder_names_v1';
  let authorFolderNames = {};
  try { const raw = W.localStorage.getItem(AUTHOR_FOLDER_NAMES_KEY); if (raw) authorFolderNames = JSON.parse(raw) || {}; } catch (_) {}
  (async () => { try { if (Object.keys(authorFolderNames).length) return; const raw = await persistentReadAsync(AUTHOR_FOLDER_NAMES_KEY); const v = raw ? (typeof raw === 'string' ? JSON.parse(raw) : raw) : null; if (v && typeof v === 'object') authorFolderNames = v; } catch (_) {} })();
  function saveAuthorFolderNames() { const raw = JSON.stringify(authorFolderNames); try { W.localStorage.setItem(AUTHOR_FOLDER_NAMES_KEY, raw); } catch (_) {} void persistentWrite(AUTHOR_FOLDER_NAMES_KEY, raw); }
  // 4.4.1：点作者，看收藏了 TA 的哪些卡
  function openAuthorFavCards(key, label) {
    if (!key) { showToast('这张卡没有作者信息。', 'err'); return; }
    const roles = scannedRoles.filter(r => r.isFav && authorKeyOf(r) === key).sort((a, b) => (roleIsDeleted(a) - roleIsDeleted(b)) || String(a.name || '').localeCompare(String(b.name || ''), 'zh'));
    const name = label || normalizedAuthor(roles[0]) || '作者';
    const overlay = document.createElement('div'); overlay.className = 'wardrobe-detail-backdrop';
    overlay.innerHTML = `<section class="wardrobe-detail" style="max-width:380px;width:100%;display:flex;flex-direction:column;gap:8px"><div class="mc-dhead"><span></span><b class="mc-dt">${escapeHtml(name)} · 收藏了 ${roles.length} 张</b><button type="button" data-close>×</button></div>
      ${roles.length ? `<div style="display:grid;gap:5px;overflow-y:auto;min-height:0">${roles.map(r => `<a href="${escapeHtml(new URL(`/chat?roleId=${encodeURIComponent(r.id)}`, location.origin).href)}" style="display:flex;align-items:center;gap:8px;padding:7px 9px;border:1px solid var(--border);border-radius:9px;color:var(--fg);text-decoration:none">${r.avatarUrl ? `<img src="${escapeHtml(r.avatarUrl)}" style="width:30px;height:30px;border-radius:50%;object-fit:cover;flex:none">` : ''}<span style="flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:13px">${escapeHtml(r.name || '未命名')}</span>${roleIsDeleted(r) ? '<small style="color:#e6869f;flex:none">已失效</small>' : (roleHasChatHistory(r) ? '<small style="color:var(--dim);flex:none">聊过</small>' : '<small style="color:var(--dim);flex:none">未聊</small>')}</a>`).join('')}</div>` : '<div style="text-align:center;color:var(--dim);padding:20px;font-size:12px">扫描结果里没有收藏 TA 的卡。</div>'}
      <small style="color:var(--dim);font-size:10px;text-align:center">按最近一次扫描结果。点卡片进入聊天。</small></section>`;
    panel.appendChild(overlay);
    overlay.querySelector('[data-close]').onclick = () => overlay.remove();
    overlay.addEventListener('click', e => { if (e.target === overlay) overlay.remove(); });
  }
  function buildAuthorIndex(roles) {
    const byKey = new Map();
    for (const r of roles) { const k = authorKeyOf(r); if (!k) continue; const n = normalizedAuthor(r) || '未知作者'; if (!byKey.has(k)) byKey.set(k, { key: k, id: String(r.authorId || ''), names: new Map(), count: 0 }); const g = byKey.get(k); g.count++; g.names.set(n, (g.names.get(n) || 0) + 1); }
    for (const g of byKey.values()) g.name = [...g.names.entries()].sort((a, b) => b[1] - a[1])[0][0];
    const nameUse = new Map(); for (const g of byKey.values()) nameUse.set(g.name, (nameUse.get(g.name) || 0) + 1);
    for (const g of byKey.values()) g.label = nameUse.get(g.name) > 1 && g.id ? `${g.name}·${g.id.slice(-4)}` : g.name;
    return byKey;
  }

  async function organizeAuthorFolders(selectedAuthors = []) {
    const button = panel?.querySelector('#author-folder-btn');
    if (!scannedRoles.length) { showToast('请先扫描角色列表，再整理作者收藏夹。', 'err'); return; }
    if (button?.disabled) return;
    const selected = new Set((Array.isArray(selectedAuthors) ? selectedAuthors : [selectedAuthors]).map(String));
    if (!selected.size) { showToast('请至少选择一个作者。', 'err'); return; }
    if (button) { button.disabled = true; button.textContent = '整理中…'; }
    try {
      const eligibleRoles = scannedRoles.filter(r => r.isFav && !roleIsDeleted(r));
      const rolesById = new Map(eligibleRoles.filter(r => r?.id != null).map(r => [String(r.id), r]));
      const authorIndex = buildAuthorIndex(eligibleRoles);
      const groups = new Map();
      for (const role of eligibleRoles) {
        const key = authorKeyOf(role);
        if (!key || !selected.has(key)) continue;
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push(String(role.id));
      }
      if (!groups.size) { showToast('没有可识别作者名的角色。', 'err'); return; }

      updateStatus('正在读取已有收藏夹…');
      const folders = await requestFavoriteFolders();
      const details = new Map();
      for (let i = 0; i < folders.length; i++) {
        const folder = folders[i];
        updateStatus(`正在检查已有收藏夹 ${i + 1}/${folders.length}：${folder.name || folder.id}`);
        try {
          const ids = await requestFavoriteFolderCharacterIds(folder.id);
          const authors = new Set();
          let unknownIds = 0;
          for (const id of ids) {
            const role = rolesById.get(id);
            const author = role && authorKeyOf(role);
            if (author) authors.add(author); else unknownIds++;
          }
          details.set(String(folder.id), { folder, ids, authors, unknownIds, mixed: authors.size > 1 });
        } catch (e) {
          details.set(String(folder.id), { folder, ids: new Set(), authors: new Set(), unknownIds: Infinity, mixed: true, error: e });
        }
        await sleep(100);
      }

      let created = 0, reused = 0, added = 0, skippedMixed = 0, failed = [];
      for (const [authorKey, roleIds] of groups) {
        const author = authorFolderNames[authorKey] || authorIndex.get(authorKey)?.label || authorKey.replace(/^(id|name):/, '');
        const candidateDetails = [...details.values()].filter(d => {
          if (d.mixed || d.error || d.unknownIds > 0) return false;
          // 空收藏夹只有在名称与作者完全一致时才复用；非空收藏夹必须能确认所有角色都属于同一作者。
          if (d.ids.size === 0) return String(d.folder?.name || '').trim() === author;
          return d.authors.size === 1 && d.authors.has(authorKey);
        });
        const mixedName = folders.some(f => String(f?.name || '').trim() === author && details.get(String(f.id))?.mixed);
        skippedMixed += mixedName ? 1 : 0;
        let folder = candidateDetails.find(d => String(d.folder?.name || '').trim() === author)?.folder || candidateDetails[0]?.folder || null;
        try {
          if (!folder) {
            folder = await createFavoriteFolder(author);
            folders.push(folder);
            details.set(String(folder.id), { folder, ids: new Set(), authors: new Set([authorKey]), unknownIds: 0, mixed: false });
            created++;
          } else reused++;
          const detail = details.get(String(folder.id));
          const missing = roleIds.filter(id => !detail.ids.has(String(id)));
          if (missing.length) {
            await addCharactersToFavoriteFolder(folder.id, missing);
            missing.forEach(id => detail.ids.add(String(id)));
            added += missing.length;
          }
          detail.authors.add(authorKey);
        } catch (e) {
          failed.push(`${author}：${e?.message || e}`);
        }
        updateStatus(`作者收藏夹整理进度：${created + reused}/${groups.size}，已加入 ${added} 个角色`);
        await sleep(180);
      }
      showToast(`作者收藏夹整理完成：新建 ${created} 个、复用 ${reused} 个、加入 ${added} 个角色${skippedMixed ? `；检测到 ${skippedMixed} 个同名混合夹，已跳过` : ''}${failed.length ? `；失败 ${failed.length} 项` : ''}`, failed.length ? 'err' : 'ok');
      updateStatus(failed.length ? `整理完成但有失败：${failed.slice(0, 2).join('；')}` : `作者收藏夹整理完成：新建 ${created}，复用 ${reused}，加入 ${added} 个角色。`, failed.length ? 'err' : 'ok');
    } catch (e) {
      showToast(`作者收藏夹整理失败：${e?.message || e}`, 'err');
      updateStatus(`作者收藏夹整理失败：${e?.message || e}`, 'err');
    } finally {
      if (button) { button.disabled = false; button.textContent = '自动收藏'; }
    }
  }

  function renderRoleList() {
    renderFilteredRoles();
  }

  async function boot() {
    if (!document.body) return setTimeout(boot, 300);
    await loadScanCache();
    await loadArchiveCache();
    let bootChanged = false;
    for (const role of scannedRoles) { const cached = archiveCache.get(String(role.id)); if (Array.isArray(cached) && cached.length && (role.hasChatHistory !== true || role.archiveCount !== cached.length)) { role.hasChatHistory = true; role.archiveCount = cached.length; bootChanged = true; } }
    if (scannedRoles.length && bootChanged) await saveScanCache();
    // 只有确认最新扫描快照已写入 GM 独立存储后，才清理网页 localStorage 中重复的大体积旧快照；绝不删除唯一副本。
    try {
      let gmSnapshot=null;
      if(typeof GM!=='undefined'&&typeof GM.getValue==='function')gmSnapshot=await GM.getValue(SCAN_CACHE_STABLE_KEY,null);
      if(!gmSnapshot&&typeof GM_getValue==='function')gmSnapshot=await GM_getValue(SCAN_CACHE_STABLE_KEY,null);
      const verified=typeof gmSnapshot==='string'?JSON.parse(gmSnapshot):gmSnapshot;
      if(verified&&Array.isArray(verified.roles)&&verified.roles.length===scannedRoles.length){
        const remove=[];for(let i=0;i<W.localStorage.length;i++){const key=W.localStorage.key(i);if(key&&key.startsWith('mufycard_scan_cache_'))remove.push(key);}remove.forEach(key=>{try{W.localStorage.removeItem(key);}catch(_){}});
      }
    }catch(e){console.debug('[MufyCard] 旧扫描快照清理跳过（不影响数据）',e);}
    await loadMaskCaches();
    const persistentKeys=['mufycard_command_library_v1','mufycard_stickers_v1','mufycard_notes_v1','mufycard_music_tracks_v1','mufycard_music_state_v1'];
    await Promise.all(persistentKeys.map(restorePageKeyFromScriptStorage));
    // 恢复到 localStorage 后同步刷新内存态，避免页面初始化早于数据恢复而显示空列表。
    try{const raw=W.localStorage.getItem('mufycard_stickers_v1');const value=raw?JSON.parse(raw):null;if(value&&Array.isArray(value.categories)&&Array.isArray(value.items))stickerData=value;}catch(_){}
    try{noteItems=await readNotesPersistent();if(noteItems.length){writeListRecord(NOTES_KEY,noteItems).catch(e=>console.warn('[MufyCard] 备忘录 IndexedDB 回写失败',e));const raw=JSON.stringify(noteItems);try{W.localStorage.setItem(NOTES_KEY,raw);}catch(_){}try{if(typeof GM!=='undefined'&&typeof GM.setValue==='function')await GM.setValue(NOTES_KEY,raw);else if(typeof GM_setValue==='function')await GM_setValue(NOTES_KEY,raw);}catch(e){console.debug('[MufyCard] 备忘录恢复回写失败',e);}}}catch(e){console.warn('[MufyCard] 备忘录恢复失败',e);}
    await Promise.all(persistentKeys.map(migratePageKeyToScriptStorage));
    await loadCommandItemsPersistent();
    await initUI();
    initChatTools();
    try { if (W.sessionStorage.getItem(AUTO_FULL_SCAN_KEY) === '1') { W.sessionStorage.removeItem(AUTO_FULL_SCAN_KEY); setTimeout(() => { if (!scanRunning) runScan(true); }, 1500); } } catch (_) {}
    updateReport();
    if (scannedRoles.length) {
      renderFilteredRoles();
      updateReport();
      populateAuthorSelect();
      updateStatus(`已恢复上次扫描结果（${scannedRoles.length} 个角色）`);
      setPhase('上次扫描结果 · 已恢复', 100);

    }
    const resume = await loadResumeState();
    if (resume) {
      // 页面刷新或跳转时绝不自动续扫，也不弹窗。用户需要时可手动点击「继续扫描」。
      updateStatus('检测到上次未完成的扫描进度；如需继续，请手动点击「继续扫描」。');
      const scanButton = panel.querySelector('#btn-scan'); if (scanButton && !scanRunning) scanButton.textContent = '继续扫描';
    }
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();

})();
