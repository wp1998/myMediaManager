#!/usr/bin/env node
/**
 * 部署后自检：页面、health、登录、探测结果、data 目录保护。
 * 用法：npm run verify（可用 VERIFY_BASE / MM_ADMIN_PASSWORD 覆盖）
 */
const BASE = (process.env.VERIFY_BASE || 'http://192.168.1.37/mediamanager/').replace(/\/+$/, '/');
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
    body: JSON.stringify({ password: PASSWORD }),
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
