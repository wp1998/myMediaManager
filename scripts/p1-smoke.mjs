#!/usr/bin/env node
/** P1 冒烟测试：登录 → 触发扫描 → 轮询 → 调新接口。用法：node scripts/p1-smoke.mjs [--no-scan] */
const BASE = (process.env.VERIFY_BASE || 'http://192.168.1.37/mediamanager/').replace(/\/+$/, '/');
const PASSWORD = process.env.MM_ADMIN_PASSWORD || 'mediamanager';
const API = BASE + 'api/';
const noScan = process.argv.includes('--no-scan');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  const lr = await fetch(API + 'auth.php?action=login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ password: PASSWORD }),
  });
  const lj = await lr.json();
  if (!lj.ok) throw new Error('login failed: ' + JSON.stringify(lj));
  const cookies = typeof lr.headers.getSetCookie === 'function' ? lr.headers.getSetCookie() : [];
  const cookie = cookies.map((c) => c.split(';')[0]).join('; ');
  const csrf = lj.csrf;
  const H = { Cookie: cookie, 'X-CSRF-Token': csrf, 'Content-Type': 'application/json' };
  const get = async (file, params) => {
    const sp = new URLSearchParams();
    for (const [k, v] of Object.entries(params || {})) if (v !== undefined && v !== null && v !== '') sp.set(k, String(v));
    const r = await fetch(API + file + (sp.toString() ? '?' + sp.toString() : ''), { headers: { Cookie: cookie } });
    const text = await r.text();
    try { return { status: r.status, json: JSON.parse(text) }; } catch { return { status: r.status, text: text.slice(0, 500) }; }
  };

  if (!noScan) {
    const sr = await fetch(API + 'scan.php?action=start', { method: 'POST', headers: H, body: '{}' });
    const sj = await sr.json();
    console.log('SCAN_START ' + JSON.stringify(sj));
    const jobId = sj.jobId || (sj.job && sj.job.id);
    if (!jobId) throw new Error('no jobId');
    const t0 = Date.now();
    for (;;) {
      await sleep(1000);
      const st = await get('scan.php', { action: 'status', id: jobId });
      const job = st.json && st.json.job;
      if (!job) {
        if (Date.now() - t0 > 30000) console.log('waiting... no job row yet');
        if (Date.now() - t0 > 300000) throw new Error('job not found');
        continue;
      }
      if (job.status === 'done' || job.status === 'failed') {
        console.log('SCAN_FINISHED in ' + ((Date.now() - t0) / 1000).toFixed(1) + 's ' + JSON.stringify(job));
        break;
      }
      if (Math.round((Date.now() - t0) / 1000) % 3 === 0) console.log('  ' + job.phase + ' ' + job.progress + '/' + job.total);
      if (Date.now() - t0 > 600000) throw new Error('scan timeout');
    }
  }

  const stats = await get('library.php', { action: 'stats' });
  console.log('STATS ' + JSON.stringify(stats.json).slice(0, 1500));
  const movies = await get('library.php', { action: 'movies', page: 1, pageSize: 3, sort: 'title', order: 'asc' });
  console.log('MOVIES total=' + movies.json.total + ' first=' + JSON.stringify((movies.json.items || []).map((x) => [x.id, x.title, x.year, x.state, x.genres, !!x.poster_path])));
  const tv = await get('library.php', { action: 'tv', page: 1, pageSize: 3, sort: 'title', order: 'asc' });
  console.log('TV total=' + tv.json.total + ' first=' + JSON.stringify((tv.json.items || []).map((x) => [x.id, x.title, x.year, x.episode_count, x.state])));
  const facets = await get('library.php', { action: 'facets', type: 'movie' });
  console.log('FACETS movie genres=' + (facets.json.genres || []).length + ' years=' + (facets.json.years || []).length + ' states=' + JSON.stringify(facets.json.states));
  const pend = await get('library.php', { action: 'pending' });
  console.log('PENDING summary=' + JSON.stringify(pend.json.summary) + ' total=' + pend.json.total);
  console.log('PENDING_ITEMS ' + JSON.stringify((pend.json.items || []).slice(0, 12).map((x) => [x.status, x.guessed_type, x.title, x.year, x.season, x.episode, x.reason, x.source_path])));
  if (tv.json.items && tv.json.items.length) {
    const tvId = tv.json.items[0].id;
    const item = await get('library.php', { action: 'item', id: tvId });
    console.log('TV_DETAIL ' + JSON.stringify({ title: item.json.item.title, seasons: item.json.item.season_count, episodes: item.json.episodes.length, extra_keys: Object.keys(item.json.item.extra || {}), warnings: item.json.item.extra.warnings }));
  }
  if (movies.json.items && movies.json.items.length) {
    const mvId = movies.json.items[0].id;
    const item = await get('library.php', { action: 'item', id: mvId });
    console.log('MOVIE_DETAIL ' + JSON.stringify({ title: item.json.item.title, path: item.json.item.video_path, poster: item.json.item.poster_path, cast: (item.json.item.extra.cast || []).length, files: (item.json.item.extra.files || []).length }));
    if (item.json.item.poster_path) {
      const ir = await fetch(API + 'image.php?path=' + encodeURIComponent(item.json.item.poster_path), { headers: { Cookie: cookie } });
      const buf = await ir.arrayBuffer();
      console.log('IMAGE poster status=' + ir.status + ' type=' + ir.headers.get('content-type') + ' bytes=' + buf.byteLength);
    }
  }
  for (const q of ['时空陪审团', '007', '绝命毒师', 'Breaking', '爱情']) {
    const srch = await get('search.php', { q, limit: 10 });
    console.log('SEARCH "' + q + '" status=' + srch.status + ' total=' + (srch.json && srch.json.total) + ' match=' + JSON.stringify(srch.json && srch.json.match) + ' items=' + JSON.stringify(((srch.json && srch.json.items) || []).slice(0, 4).map((x) => x.title)) + ' eps=' + (((srch.json && srch.json.episodes) || []).length));
  }
  // 路径越界应 404
  const bad = await fetch(API + 'image.php?path=' + encodeURIComponent('/etc/passwd'), { headers: { Cookie: cookie } });
  console.log('IMAGE out-of-root status=' + bad.status);
  const unauth = await fetch(API + 'library.php?action=stats');
  console.log('UNAUTH library status=' + unauth.status);
}

main().catch((e) => {
  console.error('FAILED: ' + (e && e.stack ? e.stack : e));
  process.exitCode = 1;
});
