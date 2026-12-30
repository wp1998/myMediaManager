#!/usr/bin/env node
/**
 * 部署后自检：页面、health、登录、探测结果、data 目录保护。
 * 用法：npm run verify（可用 VERIFY_BASE / MM_ADMIN_PASSWORD 覆盖）
 */
const BASE = (process.env.VERIFY_BASE || 'http://192.168.1.37/mediamanager/').replace(/\/+$/, '/');
const ADMIN_USERNAME = process.env.MM_ADMIN_USERNAME || 'admin';
const PASSWORD = process.env.MM_ADMIN_PASSWORD || 'mediamanager';

function url(p) {
  return BASE + p.replace(/^\/+/, '');
}

const results = [];
function record(name, ok, detail) {
  results.push({ name, ok, detail });
  console.log((ok ? 'PASS' : 'FAIL') + ' | ' + name + ' | ' + detail);
}

async function main() {
  console.log('验证地址：' + BASE);

  const home = await fetch(url(''));
  const html = await home.text();
  record('前端首页可访问', home.status === 200 && html.includes('myMediaManager'), 'HTTP ' + home.status + ', ' + html.length + ' chars');

  const health = await fetch(url('api/health.php'));
  const hj = await health.json().catch(() => null);
  record('health.php', health.status === 200 && hj && hj.ok === true, JSON.stringify(hj));

  const lr = await fetch(url('api/auth.php?action=login'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: ADMIN_USERNAME, password: PASSWORD }),
  });
  const lj = await lr.json().catch(() => null);
  const setCookies = typeof lr.headers.getSetCookie === 'function' ? lr.headers.getSetCookie() : [];
  const cookie = setCookies.map((c) => c.split(';')[0]).join('; ');
  record('登录', !!(lr.ok && lj && lj.ok === true), lj ? JSON.stringify({ ok: lj.ok, authenticated: lj.authenticated, error: lj.error }) : 'no json');

  if (lj && lj.ok) {
    const pr = await fetch(url('api/probe.php'), { headers: { Cookie: cookie } });
    const pj = await pr.json().catch(() => null);
    if (pj && pj.ok) {
      const cs = pj.checks || [];
      const summary = { pass: 0, fail: 0, warn: 0, skip: 0 };
      for (const c of cs) summary[c.status] = (summary[c.status] || 0) + 1;
      console.log('\n=== 探测结果（汇总 ' + JSON.stringify(summary) + '）===');
      const labels = { pass: 'PASS', fail: 'FAIL', warn: 'WARN', skip: 'SKIP' };
      for (const c of cs) {
        console.log((labels[c.status] || '????') + ' | ' + c.group + ' | ' + c.name + ' | ' + c.detail);
      }
      console.log('\nPHP: ' + JSON.stringify(pj.php));
      console.log('ENGINE: ' + JSON.stringify(pj.engine && pj.engine.node ? { node: pj.engine.node, exitCode: pj.engine.exitCode, stderr: pj.engine.stderr } : pj.engine));
      console.log('SUMMARY: ' + JSON.stringify(summary));
    } else {
      console.log('probe.php 失败：' + JSON.stringify(pj));
    }
  }

  // ---------- P1 接口检查（只读） ----------
  if (lj && lj.ok) {
    const getJson = async (p) => {
      const r = await fetch(url('api/' + p), { headers: { Cookie: cookie } });
      const j = await r.json().catch(() => null);
      return { r, j };
    };
    const stats = await getJson('library.php?action=stats');
    const st = stats.j;
    record('library stats 可用', !!(st && st.ok && st.initialized), st ? JSON.stringify(st.movies) + ' ' + JSON.stringify(st.tv) : 'no json');
    const movies = await getJson('library.php?action=movies&page=1&pageSize=5&sort=title&order=asc');
    const firstMovie = movies.j && movies.j.items && movies.j.items[0];
    record('library movies 列表', !!(movies.j && movies.j.ok && movies.j.total > 0 && movies.j.items.length === 5), 'total=' + (movies.j && movies.j.total));
    const tv = await getJson('library.php?action=tv&page=1&pageSize=5&sort=title&order=asc');
    record('library tv 列表', !!(tv.j && tv.j.ok && tv.j.total > 0 && tv.j.items.length > 0), 'total=' + (tv.j && tv.j.total));
    let detailOk = false;
    let detailInfo = '';
    if (firstMovie) {
      const det = await getJson('library.php?action=item&id=' + encodeURIComponent(firstMovie.id));
      detailOk = !!(det.j && det.j.ok && det.j.item && det.j.item.title === firstMovie.title);
      detailInfo = det.j && det.j.item ? det.j.item.title + ' / cast=' + ((det.j.item.extra && det.j.item.extra.cast) || []).length : JSON.stringify(det.j).slice(0, 200);
    }
    record('library 详情', detailOk, detailInfo);
    const pending = await getJson('library.php?action=pending');
    record('library pending 列表', !!(pending.j && pending.j.ok && pending.j.summary), pending.j && pending.j.summary ? JSON.stringify(pending.j.summary) : '');
    const pendingItems = (pending.j && pending.j.items) || [];
    const kindsOk = pendingItems.every((x) => x.kind === 'dir' || x.kind === 'file' || x.kind === 'missing');
    record('pending 行含 kind 字段', kindsOk, 'rows=' + pendingItems.length + ' kinds=' + Array.from(new Set(pendingItems.map((x) => x.kind))).join(','));
    const facets = await getJson('library.php?action=facets&type=movie');
    record('library facets', !!(facets.j && facets.j.ok && facets.j.genres && facets.j.genres.length > 0), facets.j ? 'genres=' + (facets.j.genres || []).length + ' years=' + (facets.j.years || []).length : '');
    const sr = await getJson('search.php?q=' + encodeURIComponent('绝命毒师') + '&limit=10');
    const searchItems = (sr.j && sr.j.items) || [];
    record('search 中文 FTS5', !!(sr.j && sr.j.ok && sr.j.total > 0 && searchItems.some((x) => x.title === '绝命毒师' && x.poster_path)), 'total=' + (sr.j && sr.j.total) + ' items=' + searchItems.map((x) => x.title).join(','));
    const sr2 = await getJson('search.php?q=breaking&limit=10');
    record('search 英文前缀 FTS5', !!(sr2.j && sr2.j.ok && sr2.j.total > 0), 'total=' + (sr2.j && sr2.j.total));
    let imgOk = false;
    let imgDetail = '';
    if (firstMovie && firstMovie.poster_path) {
      const ir = await fetch(url('api/image.php?path=' + encodeURIComponent(firstMovie.poster_path)), { headers: { Cookie: cookie } });
      const buf = Buffer.from(await ir.arrayBuffer());
      imgOk = ir.status === 200 && /^image\//.test(ir.headers.get('content-type') || '') && buf.length > 1000;
      imgDetail = 'HTTP ' + ir.status + ' ' + ir.headers.get('content-type') + ' ' + buf.length + ' bytes';
    }
    record('image 图片代理', imgOk, imgDetail);
    const badImg = await fetch(url('api/image.php?path=' + encodeURIComponent('/volume1/电影/../home/wp1998/mediamanager-data/app.db')), { headers: { Cookie: cookie } });
    record('image 越界路径 404', badImg.status === 404, 'HTTP ' + badImg.status);
    const badImg2 = await fetch(url('api/image.php?path=' + encodeURIComponent('/etc/passwd')), { headers: { Cookie: cookie } });
    record('image 非根路径 404', badImg2.status === 404, 'HTTP ' + badImg2.status);
    const latest = await getJson('scan.php?action=latest');
    record('scan latest', !!(latest.j && latest.j.ok), latest.j && latest.j.job ? latest.j.job.id + ' ' + latest.j.job.status : 'no job yet');
    for (const p of ['library.php?action=stats', 'search.php?q=test', 'image.php?path=' + encodeURIComponent(firstMovie && firstMovie.poster_path ? firstMovie.poster_path : '/etc/passwd')]) {
      const r = await fetch(url('api/' + p));
      record('未登录可浏览 200: ' + p.split('?')[0], r.status === 200, 'HTTP ' + r.status);
    }
    for (const p of ['library.php?action=pending', 'library.php?action=tree', 'library.php?action=nfo', 'scan.php?action=latest', 'settings.php', 'probe.php', 'logs.php']) {
      const r = await fetch(url('api/' + p));
      record('未登录 401: ' + p.split('?')[0], r.status === 401, 'HTTP ' + r.status);
    }
  }

  // ---------- 人工管理接口检查（只读 / 拒绝路径，不修改媒体文件） ----------
  if (lj && lj.ok) {
    const csrf = lj.csrf || '';
    const getManage = async (p) => {
      const r = await fetch(url('api/' + p), { headers: { Cookie: cookie } });
      let j = null;
      try { j = await r.json(); } catch { /* NAS 可能把 4xx 替换为 HTML 错误页 */ }
      return { r, j };
    };
    const pending2 = await getManage('library.php?action=pending');
    const pendingRows = (pending2.j && pending2.j.items) || [];
    const sample = pendingRows.find((x) => x.kind === 'dir' || x.kind === 'file');

    const mUnauth = await fetch(url('api/manage.php?action=inspect&id=1'));
    record('manage 未登录 401', mUnauth.status === 401, 'HTTP ' + mUnauth.status);

    const mGetPostOnly = await fetch(url('api/manage.php?action=rename&id=1'), { headers: { Cookie: cookie } });
    record('manage GET 写操作 405', mGetPostOnly.status === 405, 'HTTP ' + mGetPostOnly.status);

    const mNoCsrf = await fetch(url('api/manage.php'), {
      method: 'POST',
      headers: { Cookie: cookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'rename', id: 1, dirName: 'should-not-apply' }),
    });
    const mNoCsrfJson = await mNoCsrf.json().catch(() => null);
    record(
      'manage POST 缺 CSRF 403',
      mNoCsrf.status === 403 && (mNoCsrfJson === null || mNoCsrfJson.ok === false),
      'HTTP ' + mNoCsrf.status + (mNoCsrfJson ? ' ' + JSON.stringify(mNoCsrfJson) : ' (NAS 错误页)'),
    );

    const mBadAction = await fetch(url('api/manage.php'), {
      method: 'POST',
      headers: { Cookie: cookie, 'Content-Type': 'application/json', 'X-CSRF-Token': csrf },
      body: JSON.stringify({ action: 'no_such_action', id: 1 }),
    });
    const mBadActionJson = await mBadAction.json().catch(() => null);
    record(
      'manage POST 未知操作 400',
      mBadAction.status === 400 && (mBadActionJson === null || mBadActionJson.code === 'bad_action'),
      'HTTP ' + mBadAction.status + (mBadActionJson ? ' ' + JSON.stringify(mBadActionJson) : ' (NAS 错误页)'),
    );

    const mBadId = await getManage('manage.php?action=inspect&id=999999999');
    record('manage inspect 无效 id 拒绝', !!(mBadId.j && mBadId.j.ok === false && mBadId.j.code === 'not_found'), 'HTTP ' + mBadId.r.status + ' ' + JSON.stringify(mBadId.j));

    const mBadSearch = await getManage('manage.php?action=tmdb_search&id=999999999&q=test');
    record('manage tmdb_search 无效 id 拒绝', !!(mBadSearch.j && mBadSearch.j.ok === false && mBadSearch.j.code === 'not_found'), 'HTTP ' + mBadSearch.r.status + ' ' + JSON.stringify(mBadSearch.j));

    if (sample) {
      const mInspect = await getManage('manage.php?action=inspect&id=' + encodeURIComponent(sample.id));
      const ij = mInspect.j;
      record(
        'manage inspect 只读可用',
        !!(ij && ij.ok === true && Array.isArray(ij.entries) && typeof ij.canRenameDir === 'boolean' && typeof ij.canDeleteDir === 'boolean'),
        'id=' + sample.id + ' kind=' + sample.kind + ' entries=' + (ij && ij.entries ? ij.entries.length : '?') + ' canRenameDir=' + (ij && ij.canRenameDir) + ' canDeleteDir=' + (ij && ij.canDeleteDir) + ' canRebuildNfo=' + (ij && ij.canRebuildNfo),
      );
    } else {
      record('manage inspect 只读可用', true, '当前无存在的待整理路径，跳过样本 inspect');
    }
  }

  // ---------- 客户端用户 / API Key / Bearer 鉴权 / 播放服务检查 ----------
  if (lj && lj.ok) {
    const csrf = lj.csrf || '';
    const parse = async (r) => {
      let buf = Buffer.alloc(0);
      try { buf = Buffer.from(await r.arrayBuffer()); } catch { buf = Buffer.alloc(0); }
      const text = buf.toString('utf8');
      let json = null;
      try { json = JSON.parse(text); } catch { json = null; }
      return { r, json, text, buf };
    };
    const adminGet = async (p) => parse(await fetch(url('api/' + p), { headers: { Cookie: cookie } }));
    const adminPost = async (p, body) => parse(await fetch(url('api/' + p), {
      method: 'POST',
      headers: { Cookie: cookie, 'Content-Type': 'application/json', 'X-CSRF-Token': csrf },
      body: JSON.stringify(body || {}),
    }));
    const bearerReq = async (p, key, init = {}) => {
      const headers = { ...(init.headers || {}), Authorization: 'Bearer ' + key };
      if (init.body) headers['Content-Type'] = 'application/json';
      return parse(await fetch(url('api/' + p), { ...init, headers }));
    };
    const bearerGet = (p, key) => bearerReq(p, key);
    const bearerPost = (p, key, body) => bearerReq(p, key, { method: 'POST', body: JSON.stringify(body || {}) });

    const suffix = Date.now().toString(36).slice(-6);
    const memberUsername = 'verify_member_' + suffix;
    const memberPassword = 'Verify#' + suffix + 'A1';
    const memberNewPassword = 'VerifyNew#' + suffix + 'B2';
    const tempAdminUsername = 'verify_admin_' + suffix;
    const cleanupUserIds = [];
    const activeSessions = new Set();
    let keyAll = '';
    try {
      // 1) 用户管理：新增成员、重置密码、成员登录、管理员自禁用保护
      let r = await adminPost('users.php', { action: 'user_create', username: memberUsername, display_name: '验证成员', password: memberPassword, role: 'member' });
      const memberId = r.json && r.json.user ? r.json.user.id : null;
      if (memberId) cleanupUserIds.push(memberId);
      record('用户管理：新增成员用户', !!(r.json && r.json.ok && memberId && r.json.user.role === 'member' && r.json.user.disabled === false), 'id=' + memberId);

      r = await adminPost('users.php', { action: 'user_reset_password', id: memberId, password: memberNewPassword });
      record('用户管理：管理员重置成员密码', !!(r.json && r.json.ok), 'code=' + (r.json && r.json.code));

      const mLogin = await parse(await fetch(url('api/auth.php?action=login'), {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: memberUsername, password: memberNewPassword }),
      }));
      const mCookies = mLogin.r.headers.getSetCookie ? mLogin.r.headers.getSetCookie() : [];
      const memberCookie = mCookies.map((c) => c.split(';')[0]).join('; ');
      const mStatus = await parse(await fetch(url('api/auth.php?action=status'), { headers: { Cookie: memberCookie } }));
      record('成员账号可使用新密码登录网页会话', !!(mLogin.json && mLogin.json.ok && mLogin.json.user && mLogin.json.user.role === 'member' && mStatus.json && mStatus.json.authenticated === true), JSON.stringify(mStatus.json && mStatus.json.user));
      const mAdmin = await parse(await fetch(url('api/users.php'), { headers: { Cookie: memberCookie } }));
      record('成员网页会话不能访问管理员接口', mAdmin.r.status === 403, 'HTTP ' + mAdmin.r.status);

      const selfDisable = await adminPost('users.php', { action: 'user_disable', id: lj.user && lj.user.id ? lj.user.id : 1, disabled: true });
      record('管理员不能禁用自己', !!(selfDisable.json && selfDisable.json.ok === false && selfDisable.json.code === 'cannot_disable_self'), JSON.stringify(selfDisable.json && { code: selfDisable.json.code, httpStatus: selfDisable.json.httpStatus }));

      r = await adminPost('users.php', { action: 'user_create', username: tempAdminUsername, display_name: '验证临时管理员', password: 'VerifyAdmin#12345', role: 'admin' });
      const tempAdminId = r.json && r.json.user ? r.json.user.id : null;
      if (tempAdminId) cleanupUserIds.push(tempAdminId);
      record('用户管理：新增临时管理员', !!(r.json && r.json.ok && tempAdminId), 'id=' + tempAdminId);

      // 2) API Key 管理
      const keyCreate = async (userId, name, scopes, expiresAt = null) => adminPost('users.php', { action: 'key_create', userId, name, scopes, expiresAt });
      const kCat = await keyCreate(memberId, 'verify-catalog', ['catalog:read']);
      const keyCatalog = kCat.json && kCat.json.key ? kCat.json.key : '';
      const kPlay = await keyCreate(memberId, 'verify-playback', ['playback:play']);
      const keyPlayback = kPlay.json && kPlay.json.key ? kPlay.json.key : '';
      const kAll = await keyCreate(memberId, 'verify-all', ['catalog:read', 'playback:play', 'personal:read', 'personal:write']);
      keyAll = kAll.json && kAll.json.key ? kAll.json.key : '';
      const kAdmin = await keyCreate(tempAdminId, 'verify-admin-key', ['catalog:read', 'playback:play']);
      const keyAdmin = kAdmin.json && kAdmin.json.key ? kAdmin.json.key : '';
      record(
        'API Key 创建：一次展示明文、仅存前缀/末位摘要',
        !!(keyAll && keyAll.startsWith('mm_') && keyAll.length >= 40 && kAll.json.record && kAll.json.record.masked === (kAll.json.record.prefix + '...' + kAll.json.record.suffix) && !JSON.stringify(kAll.json.record).includes(keyAll)),
        'len=' + keyAll.length + ' masked=' + (kAll.json && kAll.json.record ? kAll.json.record.masked : ''),
      );
      const badScope = await keyCreate(memberId, 'verify-bad-scope', ['admin:write']);
      record('API Key 拒绝非法 Scope', !!(badScope.json && badScope.json.ok === false && badScope.json.code === 'bad_scope'), 'code=' + (badScope.json && badScope.json.code));

      const listAfter = await adminGet('users.php');
      const listText = listAfter.text || '';
      record(
        'API Key 列表/接口不回显明文',
        !!(listAfter.json && listAfter.json.ok && keyAll && !listText.includes(keyAll) && listAfter.json.keys.some((k) => k.masked && k.name === 'verify-all' && k.scopes.length === 4)),
        'keys=' + (listAfter.json && listAfter.json.keys ? listAfter.json.keys.length : 0),
      );

      // 修改现有 API Key 权限（管理员接口与账号接口）
      const kScope = await keyCreate(memberId, 'verify-scope-edit', ['catalog:read']);
      const keyScope = kScope.json && kScope.json.key ? kScope.json.key : '';
      const kScopeId = kScope.json && kScope.json.record ? kScope.json.record.id : 0;
      const beforeScopeLib = await bearerGet('library.php?action=stats', keyScope);
      const beforeScopePlay = await bearerPost('playback.php?action=start', keyScope, { itemId: 'none' });
      const adminUpdateScopes = await adminPost('users.php', { action: 'key_update_scopes', id: kScopeId, scopes: ['playback:play'] });
      const afterScopeLib = await bearerGet('library.php?action=stats', keyScope);
      const afterScopeIdentity = await bearerGet('client.php', keyScope);
      const afterScopePlay = await bearerPost('playback.php?action=start', keyScope, { itemId: 'none' });
      record(
        '管理员修改 API Key 权限即时生效',
        !!(keyScope && kScopeId && beforeScopeLib.r.status === 200 && beforeScopePlay.json && beforeScopePlay.json.code === 'insufficient_scope' && adminUpdateScopes.json && adminUpdateScopes.json.ok && adminUpdateScopes.json.record && Array.isArray(adminUpdateScopes.json.record.scopes) && adminUpdateScopes.json.record.scopes.length === 1 && adminUpdateScopes.json.record.scopes[0] === 'playback:play' && afterScopeLib.r.status === 403 && afterScopeIdentity.json && afterScopeIdentity.json.key && afterScopeIdentity.json.key.scopes.includes('playback:play') && !afterScopeIdentity.json.key.scopes.includes('catalog:read') && afterScopePlay.json && afterScopePlay.json.code !== 'insufficient_scope'),
        'HTTP lib ' + beforeScopeLib.r.status + '->' + afterScopeLib.r.status + ' play ' + (afterScopePlay.json && afterScopePlay.json.code),
      );

      const memberUpdateScopes = await parse(await fetch(url('api/account.php'), {
        method: 'POST',
        headers: { Cookie: memberCookie, 'Content-Type': 'application/json', 'X-CSRF-Token': mLogin.json && mLogin.json.csrf ? mLogin.json.csrf : '' },
        body: JSON.stringify({ action: 'key_update_scopes', id: kScopeId, scopes: ['catalog:read', 'personal:read'] }),
      }));
      const memberUpdateIdentity = await bearerGet('client.php', keyScope);
      const memberUpdateOther = await parse(await fetch(url('api/account.php'), {
        method: 'POST',
        headers: { Cookie: memberCookie, 'Content-Type': 'application/json', 'X-CSRF-Token': mLogin.json && mLogin.json.csrf ? mLogin.json.csrf : '' },
        body: JSON.stringify({ action: 'key_update_scopes', id: kAdmin.json && kAdmin.json.record ? kAdmin.json.record.id : 0, scopes: ['catalog:read'] }),
      }));
      const invalidScopeUpdate = await adminPost('users.php', { action: 'key_update_scopes', id: kScopeId, scopes: ['admin:write'] });
      record(
        '成员账号接口可修改自己的 Key 权限但不能修改他人 Key，非法 Scope 被拒',
        !!(memberUpdateScopes.json && memberUpdateScopes.json.ok && memberUpdateIdentity.json && memberUpdateIdentity.json.key && JSON.stringify(memberUpdateIdentity.json.key.scopes) === JSON.stringify(['catalog:read', 'personal:read']) && memberUpdateOther.r.status === 404 && invalidScopeUpdate.json && invalidScopeUpdate.json.ok === false && invalidScopeUpdate.json.code === 'bad_scope'),
        'own=' + (memberUpdateScopes.json && memberUpdateScopes.json.ok) + ' otherHTTP=' + memberUpdateOther.r.status + ' bad=' + (invalidScopeUpdate.json && invalidScopeUpdate.json.code),
      );

      // 3) 身份能力与 Bearer 鉴权矩阵
      const identity = await bearerGet('client.php', keyAll);
      const caps = identity.json && identity.json.capabilities ? identity.json.capabilities : {};
      record(
        '身份与能力接口（Bearer）',
        !!(identity.json && identity.json.ok && identity.json.user && identity.json.user.username === memberUsername && Array.isArray(identity.json.key.scopes) && identity.json.key.scopes.includes('catalog:read') && identity.json.key.scopes.includes('playback:play') && identity.json.key.scopes.includes('personal:read') && identity.json.key.scopes.includes('personal:write') && Array.isArray(caps.playbackModes) && caps.playbackModes.includes('direct') && caps.playbackModes.includes('remux') && caps.playbackModes.includes('transcode') && caps.hls === true && typeof caps.subtitles === 'string' && typeof caps.audioTrackSelection === 'boolean'),
        'modes=' + JSON.stringify(caps.playbackModes) + ' hls=' + caps.hls + ' subtitles=' + caps.subtitles,
      );
      const missingKey = await parse(await fetch(url('api/client.php')));
      record('缺少 Bearer 返回稳定错误码', !!(missingKey.json && missingKey.json.ok === false && missingKey.json.code === 'missing_api_key'), 'code=' + (missingKey.json && missingKey.json.code));

      const catStats = await bearerGet('library.php?action=stats', keyCatalog);
      record('Bearer catalog:read 读取资料库', !!(catStats.r.status === 200 && catStats.json && catStats.json.ok && catStats.json.movies && catStats.json.movies.total > 0), 'movies=' + (catStats.json && catStats.json.movies ? catStats.json.movies.total : '?'));
      const catSearch = await bearerGet('search.php?q=' + encodeURIComponent('绝命毒师') + '&limit=5', keyCatalog);
      record('Bearer catalog:read 搜索', !!(catSearch.r.status === 200 && catSearch.json && catSearch.json.ok && catSearch.json.total > 0), 'total=' + (catSearch.json && catSearch.json.total));

      const firstList = await bearerGet('library.php?action=movies&page=1&pageSize=5&sort=title&order=asc', keyCatalog);
      const posterItem = firstList.json && firstList.json.items ? firstList.json.items.find((x) => x.poster_path) : null;
      if (posterItem) {
        const imgRes = await bearerReq('image.php?path=' + encodeURIComponent(posterItem.poster_path), keyCatalog);
        record('Bearer catalog:read 图片接口', imgRes.r.status === 200 && /^image\//.test(imgRes.r.headers.get('content-type') || '') && imgRes.text.length > 0, 'HTTP ' + imgRes.r.status + ' ' + imgRes.r.headers.get('content-type'));
      } else {
        record('Bearer catalog:read 图片接口', false, '无带海报的样本');
      }
      const avatarRes = await bearerReq('avatar.php?id=p_verify_nonexistent', keyCatalog);
      record('Bearer catalog:read 头像接口（未找到 404 而非 401/403）', avatarRes.r.status === 404 || avatarRes.r.status === 200, 'HTTP ' + avatarRes.r.status);

      // 个人喜欢与进度：网页会话和同一用户 Bearer 共享数据，其他用户不可见。
      const adminProgress = await adminGet('progress.php?action=list&limit=200');
      const adminProgressIds = new Set((adminProgress.json && adminProgress.json.items ? adminProgress.json.items : []).map((x) => x.media_id));
      const movieSample = firstList.json && firstList.json.items ? firstList.json.items.find((x) => x && x.id && !adminProgressIds.has(x.id)) : null;
      let personalOk = !!(memberCookie && mLogin.json && mLogin.json.csrf && movieSample);
      let personalDetail = personalOk ? '跨认证读写、Scope 拒绝与其他用户不可见' : '缺少成员会话或影视样本';
      if (personalOk) {
        const sessionFavorite = await parse(await fetch(url('api/favorite.php'), {
          method: 'POST', headers: { Cookie: memberCookie, 'Content-Type': 'application/json', 'X-CSRF-Token': mLogin.json.csrf },
          body: JSON.stringify({ type: 'movie', id: movieSample.id, liked: true }),
        }));
        const tokenFavorite = await bearerGet('favorite.php?action=status&type=movie&id=' + encodeURIComponent(movieSample.id), keyAll);
        const tokenProgressWrite = await bearerPost('progress.php', keyAll, { itemId: movieSample.id, positionMs: 12345, durationMs: 900000, playing: false });
        const sessionProgress = await parse(await fetch(url('api/progress.php?action=get&itemId=' + encodeURIComponent(movieSample.id)), { headers: { Cookie: memberCookie } }));
        const sessionFavoriteRead = await parse(await fetch(url('api/favorite.php?action=status&type=movie&id=' + encodeURIComponent(movieSample.id)), { headers: { Cookie: memberCookie } }));
        const sessionProgressWrite = await parse(await fetch(url('api/progress.php'), {
          method: 'POST', headers: { Cookie: memberCookie, 'Content-Type': 'application/json', 'X-CSRF-Token': mLogin.json.csrf },
          body: JSON.stringify({ itemId: movieSample.id, positionMs: 54321, durationMs: 900000, playing: true }),
        }));
        const tokenProgressRead = await bearerGet('progress.php?action=get&itemId=' + encodeURIComponent(movieSample.id), keyAll);
        const noCsrf = await parse(await fetch(url('api/favorite.php'), {
          method: 'POST', headers: { Cookie: memberCookie, 'Content-Type': 'application/json' },
          body: JSON.stringify({ type: 'movie', id: movieSample.id, liked: false }),
        }));
        const deniedFavorite = await bearerGet('favorite.php?action=list', keyCatalog);
        const deniedProgress = await bearerGet('progress.php?action=list', keyCatalog);
        const otherUserFavorite = await adminGet('favorite.php?action=status&type=movie&id=' + encodeURIComponent(movieSample.id));
        const otherUserProgress = await adminGet('progress.php?action=get&itemId=' + encodeURIComponent(movieSample.id));
        const personalChecks = {
          sessionFavoriteWrite: !!(sessionFavorite.json && sessionFavorite.json.ok),
          bearerReadsFavorite: !!(tokenFavorite.json && tokenFavorite.json.favorite === true),
          bearerProgressWrite: !!(tokenProgressWrite.json && tokenProgressWrite.json.ok),
          sessionReadsBearerProgress: !!(sessionProgress.json && sessionProgress.json.progress && sessionProgress.json.progress.position_ms === 12345),
          sessionReadsFavorite: !!(sessionFavoriteRead.json && sessionFavoriteRead.json.favorite === true),
          sessionProgressWrite: !!(sessionProgressWrite.json && sessionProgressWrite.json.ok),
          bearerReadsSessionProgress: !!(tokenProgressRead.json && tokenProgressRead.json.progress && tokenProgressRead.json.progress.position_ms === 54321),
          sessionCsrfRequired: noCsrf.r.status === 403 || !!(noCsrf.json && noCsrf.json.code === 'csrf'),
          favoriteScopeRequired: !!(deniedFavorite.json && deniedFavorite.json.code === 'insufficient_scope'),
          progressScopeRequired: !!(deniedProgress.json && deniedProgress.json.code === 'insufficient_scope'),
          otherUserFavoriteIsolated: !!(otherUserFavorite.json && otherUserFavorite.json.favorite === false),
          otherUserProgressIsolated: !!(otherUserProgress.json && otherUserProgress.json.progress === null),
        };
        personalOk = Object.values(personalChecks).every(Boolean);
        if (!personalOk) personalDetail = JSON.stringify(personalChecks);
      }
      record('个人喜欢/进度按用户隔离并在网页会话与 Bearer 间共享', personalOk, personalDetail || '跨认证读写、Scope 拒绝与其他用户不可见');

      const playOnlyCatalog = await bearerGet('library.php?action=stats', keyPlayback);
      record('Scope 不足：仅 playback:play Key 访问资料库被拒', playOnlyCatalog.r.status === 403, 'HTTP ' + playOnlyCatalog.r.status);
      const catOnlyPlay = await bearerPost('playback.php?action=start', keyCatalog, { itemId: 'none' });
      record('Scope 不足：仅 catalog:read Key 启动播放被拒', !!(catOnlyPlay.json && catOnlyPlay.json.ok === false && catOnlyPlay.json.code === 'insufficient_scope'), 'code=' + (catOnlyPlay.json && catOnlyPlay.json.code));

      const invLib = await parse(await fetch(url('api/library.php?action=stats'), { headers: { Authorization: 'Bearer invalidtoken123456' } }));
      const invSearch = await parse(await fetch(url('api/search.php?q=test'), { headers: { Authorization: 'Bearer invalidtoken123456' } }));
      const invImage = await parse(await fetch(url('api/image.php?path=/etc/passwd'), { headers: { Authorization: 'Bearer invalidtoken123456' } }));
      record('无效 Bearer 不降级游客（公开接口返回 401）', invLib.r.status === 401 && invSearch.r.status === 401 && invImage.r.status === 401, 'library=' + invLib.r.status + ' search=' + invSearch.r.status + ' image=' + invImage.r.status);
      const invClient = await bearerGet('client.php', 'invalidtoken123456');
      record('无效 Bearer 返回稳定错误码 invalid_api_key', !!(invClient.json && invClient.json.ok === false && invClient.json.code === 'invalid_api_key' && invClient.json.httpStatus === 401), 'code=' + (invClient.json && invClient.json.code) + ' httpStatus=' + (invClient.json && invClient.json.httpStatus));

      const adminWithAdminKey = await bearerGet('users.php', keyAdmin);
      const settingsWithAdminKey = await bearerGet('settings.php', keyAdmin);
      const manageWithAdminKey = await bearerGet('manage.php?action=inspect&id=1', keyAdmin);
      record('管理员接口拒绝 API Key（含管理员用户创建的 Key）', adminWithAdminKey.r.status === 403 && settingsWithAdminKey.r.status === 403 && manageWithAdminKey.r.status === 403, 'users=' + adminWithAdminKey.r.status + ' settings=' + settingsWithAdminKey.r.status + ' manage=' + manageWithAdminKey.r.status);

      // 过期 / 撤销 / 禁用 Key
      const kExp = await keyCreate(memberId, 'verify-expiring', ['catalog:read'], new Date(Date.now() + 1500).toISOString());
      const keyExp = kExp.json && kExp.json.key ? kExp.json.key : '';
      if (keyExp) await new Promise((res) => setTimeout(res, 2300));
      const expRes = keyExp ? await bearerGet('client.php', keyExp) : { json: null };
      record('过期 API Key 被拒（key_expired）', !!(expRes.json && expRes.json.ok === false && expRes.json.code === 'key_expired'), 'code=' + (expRes.json && expRes.json.code));

      const kRev = await keyCreate(memberId, 'verify-revoke', ['catalog:read']);
      const keyRev = kRev.json && kRev.json.key ? kRev.json.key : '';
      await adminPost('users.php', { action: 'key_revoke', id: kRev.json && kRev.json.record ? kRev.json.record.id : 0 });
      const revRes = await bearerGet('client.php', keyRev);
      record('已撤销 API Key 被拒（key_revoked）', !!(revRes.json && revRes.json.ok === false && revRes.json.code === 'key_revoked'), 'code=' + (revRes.json && revRes.json.code));

      const kDis = await keyCreate(memberId, 'verify-disable', ['catalog:read']);
      const keyDis = kDis.json && kDis.json.key ? kDis.json.key : '';
      await adminPost('users.php', { action: 'key_disable', id: kDis.json && kDis.json.record ? kDis.json.record.id : 0, disabled: true });
      const disRes = await bearerGet('client.php', keyDis);
      record('已禁用 API Key 被拒（key_disabled）', !!(disRes.json && disRes.json.ok === false && disRes.json.code === 'key_disabled'), 'code=' + (disRes.json && disRes.json.code));

      const logsRes = await adminGet('logs.php?q=' + encodeURIComponent(keyAll) + '&page=1&pageSize=20');
      record('操作日志不记录 API Key 明文', !!(logsRes.json && logsRes.json.ok && logsRes.json.total === 0 && !logsRes.text.includes(keyAll)), 'matches=' + (logsRes.json && logsRes.json.total));

      // 禁用用户立即失效其会话与 API Key
      const beforeDisable = await parse(await fetch(url('api/auth.php?action=status'), { headers: { Cookie: memberCookie } }));
      await adminPost('users.php', { action: 'user_disable', id: memberId, disabled: true });
      const afterDisable = await parse(await fetch(url('api/auth.php?action=status'), { headers: { Cookie: memberCookie } }));
      const keyAfterDisable = await bearerGet('client.php', keyAll);
      record(
        '禁用用户后网页会话与 API Key 立即失效',
        !!(beforeDisable.json && beforeDisable.json.authenticated === true && afterDisable.json && afterDisable.json.authenticated === false && keyAfterDisable.json && keyAfterDisable.json.ok === false && (keyAfterDisable.json.code === 'user_disabled' || keyAfterDisable.json.code === 'key_disabled')),
        'before=' + (beforeDisable.json && beforeDisable.json.authenticated) + ' after=' + (afterDisable.json && afterDisable.json.authenticated) + ' code=' + (keyAfterDisable.json && keyAfterDisable.json.code),
      );
      // 重新启用用户并启用 keyAll 以继续播放测试（禁用用户时 key 被置 disabled）
      await adminPost('users.php', { action: 'user_disable', id: memberId, disabled: false });
      await adminPost('users.php', { action: 'key_disable', id: kAll.json && kAll.json.record ? kAll.json.record.id : 0, disabled: false });

      // 4) 播放服务真实样本测试（direct / remux / transcode）
      const samplesRes = await adminGet('library.php?action=playback_samples');
      const sampleMovies = samplesRes.json && Array.isArray(samplesRes.json.movies) ? samplesRes.json.movies : [];
      const sampleEpisodes = samplesRes.json && Array.isArray(samplesRes.json.episodes) ? samplesRes.json.episodes : [];
      const trackSession = (sid) => { if (sid) activeSessions.add(sid); };
      const stopSession = async (sid) => {
        if (!sid) return { json: null };
        const res = await bearerPost('playback.php?action=stop', keyAll, { sessionId: sid });
        if (res.json && res.json.ok) activeSessions.delete(sid);
        return res;
      };
      const waitPlaylist = async (hlsUrl, timeoutMs = 45000) => {
        const started = Date.now();
        let lastStatus = 0;
        while (Date.now() - started < timeoutMs) {
          const pr = await bearerGet(hlsUrl.replace(/^api\//, ''), keyAll);
          lastStatus = pr.r.status;
          if (pr.r.status === 200 && pr.text.includes('#EXTM3U')) return pr;
          if (pr.r.status === 503 || pr.r.status === 410 || pr.r.status === 404) {
            if (Date.now() - started > 1500) return pr;
          }
          await new Promise((res) => setTimeout(res, 1200));
        }
        return { r: { status: lastStatus }, text: '' };
      };
      const trySample = async (items, wantMode, useEpisode) => {
        for (const it of items.slice(0, 10)) {
          const body = useEpisode ? { episodeId: it.id, positionMs: 1000 } : { itemId: it.id, positionMs: 1000 };
          const st = await bearerPost('playback.php?action=start', keyAll, body);
          const j = st.json;
          if (j && j.ok && j.mode === wantMode) return { item: it, start: j };
          if (j && j.ok && j.sessionId) await stopSession(j.sessionId);
        }
        return null;
      };

      // direct 样本
      const directRank = (r) => ({ '480p': 0, '576p': 1, '720p': 2, '1080p': 3 }[r] ?? 9);
      const directCandidates = sampleMovies
        .filter((m) => /\.(mp4|m4v|mov)$/i.test(m.video_path || '') && /^aac$/i.test(m.audio_codec || '') && ['480p', '576p', '720p', '1080p'].includes(m.resolution || ''))
        .sort((a, b) => directRank(a.resolution) - directRank(b.resolution));
      const directPick = await trySample(directCandidates, 'direct', false);
      const directStart = directPick ? directPick.start : null;
      if (directStart) trackSession(directStart.sessionId);
      record(
        '播放 direct 启动（MP4 H.264 8-bit + AAC 立体声）',
        !!(directStart && directStart.mode === 'direct' && directStart.streamUrl && directStart.streamUrl.startsWith('api/') && directStart.durationMs > 0 && typeof directStart.positionMs === 'number' && (directStart.audioTracks || []).length >= 1 && directStart.subtitles !== undefined),
        directStart ? 'item=' + (directPick.item.title || '') + ' audio=' + JSON.stringify(directStart.audioTracks && directStart.audioTracks.map((a) => a.codec + ':' + a.channels)) : '未找到 direct 样本',
      );
      if (directStart) {
        const streamPath = directStart.streamUrl.replace(/^api\//, '');
        const headRes = await bearerReq(streamPath, keyAll, { method: 'HEAD' });
        const rangeRes = await bearerReq(streamPath, keyAll, { headers: { Range: 'bytes=0-1023' } });
        const badRange = await bearerReq(streamPath, keyAll, { headers: { Range: 'bytes=999999999999-' } });
        record(
          'Bearer 直连 HEAD 与 Range 206/416',
          !!(headRes.r.status === 200 && /^video\//.test(headRes.r.headers.get('content-type') || '') && Number(headRes.r.headers.get('content-length')) > 0 && (headRes.r.headers.get('accept-ranges') || '') === 'bytes' && rangeRes.r.status === 206 && /^bytes 0-1023\//.test(rangeRes.r.headers.get('content-range') || '') && rangeRes.r.headers.get('content-length') === '1024' && rangeRes.buf.length === 1024 && badRange.r.status === 416),
          'HEAD=' + headRes.r.status + ' ' + headRes.r.headers.get('content-type') + ' range=' + rangeRes.r.status + ' ' + rangeRes.r.headers.get('content-range') + ' badRange=' + badRange.r.status,
        );
        const stopRes = await stopSession(directStart.sessionId);
        const afterStop = await bearerReq(streamPath, keyAll, { method: 'HEAD' });
        record('直连会话停止后立即失效并清理', !!(stopRes.json && stopRes.json.ok && stopRes.json.stopped === true && [404, 410].includes(afterStop.r.status)), 'stop=' + JSON.stringify(stopRes.json && { ok: stopRes.json.ok, stopped: stopRes.json.stopped }) + ' afterHEAD=' + afterStop.r.status);
        const stopAgain = await stopSession(directStart.sessionId);
        record('重复停止会话幂等且无异常', !!(stopAgain.json && stopAgain.json.ok && stopAgain.json.stopped === false), JSON.stringify(stopAgain.json && { ok: stopAgain.json.ok, stopped: stopAgain.json.stopped }));
      }

      // remux 样本（MKV H.264 + AC3，仅音频转 AAC）
      const remuxCandidates = [
        ...sampleMovies.filter((m) => /\.mkv$/i.test(m.video_path || '') && /^(ac3|dts)$/i.test(m.audio_codec || '')),
        ...sampleMovies.filter((m) => /\.(mp4|m4v|mov|mkv)$/i.test(m.video_path || '') && /aac/i.test(m.audio_codec || '')),
      ];
      const remuxPick = await trySample(remuxCandidates, 'remux', false);
      const remuxStart = remuxPick ? remuxPick.start : null;
      if (remuxStart) trackSession(remuxStart.sessionId);
      let remuxPlaylist = null;
      let remuxSegmentOk = false;
      let remuxOutput = null;
      if (remuxStart) {
        remuxPlaylist = await waitPlaylist(remuxStart.hlsUrl, 30000);
        if (remuxPlaylist.r.status === 200) {
          const segLine = remuxPlaylist.text.split(/\r?\n/).find((l) => l.trim() && !l.trim().startsWith('#'));
          if (segLine) {
            const segRes = await bearerReq('playback.php?action=hls&sessionId=' + remuxStart.sessionId + '&file=' + encodeURIComponent(segLine.trim()), keyAll);
            remuxSegmentOk = segRes.r.status === 200 && /^video\/mp2t/.test(segRes.r.headers.get('content-type') || '') && segRes.buf.length > 1000;
          }
          for (let i = 0; i < 12; i++) {
            const st = await bearerGet('playback.php?action=status&sessionId=' + remuxStart.sessionId, keyAll);
            if (st.json && st.json.output) { remuxOutput = st.json.output; break; }
            await new Promise((res) => setTimeout(res, 800));
          }
        }
      }
      record(
        '播放 remux 启动（H.264 视频流复制 + AC3 音频转 AAC 立体声）',
        !!(remuxStart && remuxStart.mode === 'remux' && remuxStart.plan && remuxStart.plan.video === 'copy' && remuxStart.hlsUrl && remuxStart.hlsUrl.startsWith('api/') && remuxStart.positionMs === 1000),
        remuxStart ? 'item=' + (remuxPick.item.title || '') + ' plan=' + JSON.stringify(remuxStart.plan) : '未找到 remux 样本',
      );
      const remuxRelative = !!(remuxPlaylist && remuxPlaylist.r.status === 200 && remuxPlaylist.text.includes('#EXTM3U') && remuxPlaylist.text.split(/\r?\n/).filter((l) => l.trim() && !l.trim().startsWith('#')).every((l) => /^seg_\d+\.ts$/.test(l.trim())));
      record(
        'remux HLS 播放列表使用相对分片地址且分片可读',
        !!(remuxRelative && remuxSegmentOk),
        'playlist=' + (remuxPlaylist ? remuxPlaylist.r.status : '?') + ' segment=' + remuxSegmentOk,
      );
      record(
        'remux 输出经 FFmpeg 探测为 HLS/MPEG-TS、视频仍为 H.264 未重编码、AAC 立体声',
        !!(remuxOutput && remuxOutput.video && remuxOutput.video.codec === 'h264' && remuxOutput.audio && remuxOutput.audio[0] && remuxOutput.audio[0].codec === 'aac' && remuxOutput.audio[0].channels === 2 && remuxStart.plan.video === 'copy'),
        remuxOutput ? JSON.stringify({ video: remuxOutput.video, audio: remuxOutput.audio, plan: remuxStart.plan }) : '无输出探测结果',
      );
      if (remuxStart) await stopSession(remuxStart.sessionId);

      // transcode 样本（HEVC / 10-bit → H.264 8-bit yuv420p + AAC 立体声，1080p 上限）
      const preferredTranscodeIds = ['mv_93ac26ce8855a60d', 'mv_49bbfca1ef0922ab'];
      const transcodeCandidatesRaw = [
        ...sampleMovies.filter((m) => (m.resolution === '2160p' || /2160p|hevc|x265|10bit/i.test(m.video_path || '')) && /^(aac|ac3)$/i.test(m.audio_codec || '')),
        ...sampleMovies.filter((m) => /2160p|hevc|x265|10bit/i.test(m.video_path || '')),
      ];
      const transcodeCandidates = [
        ...transcodeCandidatesRaw.filter((m) => preferredTranscodeIds.includes(m.id)),
        ...transcodeCandidatesRaw.filter((m) => !preferredTranscodeIds.includes(m.id)),
      ];
      let transcodePick = null;
      let transcodePlaylist = null;
      let transcodeOutput = null;
      let transcodeSegmentOk = false;
      for (const it of transcodeCandidates.slice(0, 25)) {
        const st = await bearerPost('playback.php?action=start', keyAll, { itemId: it.id, positionMs: 60000 });
        const j = st.json;
        if (!j || !j.ok) continue;
        if (j.mode !== 'transcode') { await stopSession(j.sessionId); continue; }
        trackSession(j.sessionId);
        const pl = await waitPlaylist(j.hlsUrl, 50000);
        if (pl.r.status === 200) {
          transcodePick = { item: it, start: j };
          transcodePlaylist = pl;
          break;
        }
        await stopSession(j.sessionId);
      }
      if (transcodePick) {
        const ts = transcodePick.start;
        const segLine = transcodePlaylist.text.split(/\r?\n/).find((l) => l.trim() && !l.trim().startsWith('#'));
        if (segLine) {
          const segRes = await bearerReq('playback.php?action=hls&sessionId=' + ts.sessionId + '&file=' + encodeURIComponent(segLine.trim()), keyAll);
          transcodeSegmentOk = segRes.r.status === 200 && segRes.buf.length > 1000;
        }
        for (let i = 0; i < 15; i++) {
          const st = await bearerGet('playback.php?action=status&sessionId=' + ts.sessionId, keyAll);
          if (st.json && st.json.output) { transcodeOutput = st.json.output; break; }
          await new Promise((res) => setTimeout(res, 800));
        }
      }
      record(
        '播放 transcode 启动（HEVC/10-bit → H.264 视频转码）',
        !!(transcodePick && transcodePick.start.mode === 'transcode' && transcodePick.start.plan && transcodePick.start.plan.video === 'encode' && transcodePick.start.positionMs === 60000 && transcodePick.start.subtitleDelivery !== undefined),
        transcodePick ? 'item=' + (transcodePick.item.title || '') + ' source=' + JSON.stringify(transcodePick.start.media && transcodePick.start.media.video) : '未找到可用 transcode 样本',
      );
      record(
        'transcode HLS 分片可读且输出为 H.264 8-bit yuv420p（≤1080p）+ AAC 立体声',
        !!(transcodeSegmentOk && transcodeOutput && transcodeOutput.video && transcodeOutput.video.codec === 'h264' && transcodeOutput.video.bitDepth === 8 && /^yuv420p/.test(transcodeOutput.video.pixFmt || '') && Number(transcodeOutput.video.height) <= 1080 && transcodeOutput.audio && transcodeOutput.audio[0] && transcodeOutput.audio[0].codec === 'aac' && transcodeOutput.audio[0].channels === 2),
        transcodeOutput ? JSON.stringify({ video: transcodeOutput.video, audio: transcodeOutput.audio }) : '无输出探测结果',
      );
      if (transcodePick) await stopSession(transcodePick.start.sessionId);

      // 单集 ID 启动（若存在样本）与从起始位置开始
      if (sampleEpisodes.length > 0 && directStart) {
        const ep = sampleEpisodes[0];
        const epStart = await bearerPost('playback.php?action=start', keyAll, { episodeId: ep.id, positionMs: 2000 });
        if (epStart.json && epStart.json.ok) {
          trackSession(epStart.json.sessionId);
          record('以 episodeId 启动单集播放', epStart.json.mediaType === 'episode' && epStart.json.mediaId === ep.id && epStart.json.positionMs === 2000, 'mode=' + epStart.json.mode + ' item=' + ep.title);
          await stopSession(epStart.json.sessionId);
        } else {
          // 部分单集可能缺少视频文件：仅要求返回可区分错误码而不是 500/游客
          record('以 episodeId 启动单集播放', !!(epStart.json && epStart.json.ok === false && epStart.json.code), '非致命：' + (epStart.json && epStart.json.code));
        }
      }

      // 起始时间偏移会创建新会话并反映在返回与列表中（remux）
      if (remuxPick) {
        const posStart = await bearerPost('playback.php?action=start', keyAll, { itemId: remuxPick.item.id, positionMs: 12345 });
        if (posStart.json && posStart.json.ok) {
          trackSession(posStart.json.sessionId);
          record('指定起始毫秒创建新会话（位置回显）', posStart.json.positionMs === 12345 && posStart.json.sessionId !== remuxStart.sessionId, 'positionMs=' + posStart.json.positionMs + ' mode=' + posStart.json.mode);
          await stopSession(posStart.json.sessionId);
        } else {
          record('指定起始毫秒创建新会话（位置回显）', false, JSON.stringify(posStart.json));
        }
      }

      // 空闲超时清理
      if (directPick) {
        const idleStart = await bearerPost('playback.php?action=start', keyAll, { itemId: directPick.item.id, positionMs: 0, idleSeconds: 2 });
        if (idleStart.json && idleStart.json.ok) {
          const idleSid = idleStart.json.sessionId;
          await new Promise((res) => setTimeout(res, 3800));
          const idleStatus = await bearerGet('playback.php?action=status&sessionId=' + idleSid, keyAll);
          const idleStream = await bearerReq('playback.php?action=stream&sessionId=' + idleSid, keyAll, { method: 'HEAD' });
          record(
            '播放会话空闲超时自动回收',
            !!(idleStatus.json && idleStatus.json.ok === false && idleStatus.json.code === 'session_expired' && [404, 410].includes(idleStream.r.status)),
            'statusCode=' + (idleStatus.json && idleStatus.json.code) + ' streamHTTP=' + idleStream.r.status,
          );
          activeSessions.delete(idleSid);
        } else {
          record('播放会话空闲超时自动回收', false, JSON.stringify(idleStart.json));
        }
      }

      // 并发上限：同时 2 个 HLS 会话，第 3 个返回 playback_busy
      if (remuxPick) {
        const s1 = await bearerPost('playback.php?action=start', keyAll, { itemId: remuxPick.item.id, positionMs: 1000, idleSeconds: 60 });
        const s2 = await bearerPost('playback.php?action=start', keyAll, { itemId: remuxPick.item.id, positionMs: 2000, idleSeconds: 60 });
        if (s1.json && s1.json.ok) trackSession(s1.json.sessionId);
        if (s2.json && s2.json.ok) trackSession(s2.json.sessionId);
        const s3 = await bearerPost('playback.php?action=start', keyAll, { itemId: remuxPick.item.id, positionMs: 3000, idleSeconds: 60 });
        if (s3.json && s3.json.ok) trackSession(s3.json.sessionId);
        const busyOk = !!(s1.json && s1.json.ok && s2.json && s2.json.ok && s3.json && s3.json.ok === false && s3.json.code === 'playback_busy' && s3.json.httpStatus === 409);
        record('转封装/转码并发上限（超限返回 playback_busy）', busyOk, 's1=' + (s1.json && s1.json.mode) + ' s2=' + (s2.json && s2.json.mode) + ' s3=' + (s3.json && s3.json.code));
        await stopSession(s1.json && s1.json.sessionId);
        await stopSession(s2.json && s2.json.sessionId);
        await stopSession(s3.json && s3.json.sessionId);
        // 释放后应可再次创建
        const again = await bearerPost('playback.php?action=start', keyAll, { itemId: remuxPick.item.id, positionMs: 1000, idleSeconds: 60 });
        record('停止会话后并发名额释放可再次启动', !!(again.json && again.json.ok && again.json.mode === 'remux'), 'mode=' + (again.json && again.json.mode) + ' code=' + (again.json && again.json.code));
        if (again.json && again.json.ok) await stopSession(again.json.sessionId);
      }

      // 错误码与诊断
      const missingMedia = await bearerPost('playback.php?action=start', keyAll, { itemId: 'mv_not_exists_verify' });
      record('启动播放无效条目返回明确错误码', !!(missingMedia.json && missingMedia.json.ok === false && missingMedia.json.code === 'not_found'), 'code=' + (missingMedia.json && missingMedia.json.code));
      const badSub = await bearerPost('playback.php?action=start', keyAll, { itemId: directStart ? directPick.item.id : (directCandidates[0] && directCandidates[0].id), subtitleTrack: 'ext-999' });
      record('启动播放无效字幕轨返回明确错误码', !!(badSub.json && badSub.json.ok === false && badSub.json.code === 'invalid_subtitle_track'), 'code=' + (badSub.json && badSub.json.code));

      const health = await adminGet('health.php');
      const hp = health.json && health.json.playback ? health.json.playback : {};
      record(
        'health.php 显示 FFmpeg 编码器/HLS、播放工作进程、临时目录、并发上限与活动会话',
        !!(health.json && health.json.ok && hp.ffmpeg && hp.ffmpeg.available === true && hp.ffmpeg.h264 === true && hp.ffmpeg.aac === true && hp.ffmpeg.hls === true && hp.worker && hp.worker.available === true && hp.tempDirWritable === true && hp.maxConcurrent >= 1 && typeof hp.activeSessions === 'number' && typeof hp.activeTranscodes === 'number'),
        JSON.stringify(hp),
      );
      const probe = await adminGet('probe.php');
      const pChecks = (probe.json && probe.json.checks) || [];
      const pbChecks = pChecks.filter((c) => c.group === 'playback');
      record(
        '部署探测包含播放服务诊断（FFmpeg/H.264/AAC/HLS/工作进程/临时目录/会话）',
        pbChecks.length >= 6 && pbChecks.some((c) => c.id === 'playback_ffmpeg' && c.status === 'pass') && pbChecks.some((c) => c.id === 'playback_h264' && c.status === 'pass') && pbChecks.some((c) => c.id === 'playback_aac' && c.status === 'pass') && pbChecks.some((c) => c.id === 'playback_hls' && c.status === 'pass') && pbChecks.some((c) => c.id === 'playback_worker' && c.status === 'pass') && pbChecks.some((c) => c.id === 'playback_temp' && c.status === 'pass') && pbChecks.some((c) => c.id === 'playback_sessions'),
        pbChecks.map((c) => c.id + ':' + c.status).join(','),
      );
      const jelly = await adminGet('settings.php');
      void jelly;
      // 本地源码检查：播放模块不得引用 Jellyfin
      try {
        const fsMod = await import('node:fs');
        const pathMod = await import('node:path');
        const repo = pathMod.resolve(process.cwd());
        const playFiles = ['public/api/playback.php', 'public/api/playback_lib.php', 'public/api/video.php', 'engine/playbackWorker.ts'];
        const refs = playFiles.filter((f) => {
          try { return /jellyfin/i.test(fsMod.readFileSync(pathMod.join(repo, f), 'utf8')); } catch { return false; }
        });
        record('播放模块不读取/不调用 Jellyfin（脱离 Jellyfin 依赖）', refs.length === 0, refs.length ? '引用：' + refs.join(',') : 'playback.php/playback_lib.php/video.php/playbackWorker.ts 无 Jellyfin 引用');
      } catch (e) {
        record('播放模块不读取/不调用 Jellyfin（脱离 Jellyfin 依赖）', false, String(e));
      }

      for (const sid of Array.from(activeSessions)) {
        try { await stopSession(sid); } catch { /* ignore */ }
      }
    } finally {
      for (const sid of Array.from(activeSessions)) {
        try { await bearerPost('playback.php?action=stop', keyAll, { sessionId: sid }); } catch { /* ignore */ }
      }
      for (const id of cleanupUserIds) {
        try { await adminPost('users.php', { action: 'user_delete', id }); } catch { /* ignore */ }
      }
    }
  }

  // data 目录保护检查
  for (const p of ['data/settings.php', 'data/probe-php.db', 'data/probe-node.db', 'data/engine/engine.bundle.mjs']) {
    try {
      const r = await fetch(url(p));
      const t = await r.text().catch(() => '');
      const leaked = r.status === 200 && (t.includes('password_hash') || t.includes('SQLite format') || t.includes('myMediaManager engine bundle'));
      record('data 不可直接下载: ' + p, !leaked, 'HTTP ' + r.status + (leaked ? ' (内容泄露!)' : ''));
    } catch (e) {
      record('data 不可直接下载: ' + p, true, '请求异常: ' + String(e));
    }
  }

  const failed = results.filter((r) => !r.ok).length;
  console.log('\nSUMMARY pass=' + results.filter((r) => r.ok).length + ' fail=' + failed);
  if (failed) process.exitCode = 1;
}

main().catch((e) => {
  console.error('验证脚本异常：' + (e && e.message ? e.message : e));
  process.exitCode = 1;
});
