import { useEffect, useRef, useState } from 'react';
import { tr } from './i18n';
import type { ReactNode } from 'react';
import { apiGet, apiPost, avatarUrl, themeUrl, useFetch } from './api';
import { ErrorBox, Loading, formatSize } from './components';
import type { DirTreeDir, DirTreeFile, ItemExtra, ManageResult, NfoData, PersonCredit, TreeData } from './types';

export function DetailModal({
  title,
  subtitle,
  onClose,
  children,
  wide,
}: {
  title: string;
  subtitle?: string;
  onClose: () => void;
  children: ReactNode;
  wide?: boolean;
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <div
      className="modal-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className={'modal' + (wide ? ' wide' : '')} role="dialog" aria-modal="true" aria-label={title}>
        <div className="modal-head">
          <div className="modal-head-text">
            <h2>{title}</h2>
            {subtitle ? <div className="modal-sub">{subtitle}</div> : null}
          </div>
          <button className="btn ghost modal-close" onClick={onClose} aria-label={tr("关闭")}>✕</button>
        </div>
        <div className="modal-body">{children}</div>
      </div>
    </div>
  );
}

export function fileSizeText(n?: number | null): string {
  if (n == null) return '';
  return n === 0 ? '0 B' : formatSize(n);
}

type FileIconKind = 'video' | 'subtitle' | 'nfo' | 'image' | 'audio' | 'other';

const FILE_ICON_EXTS: Record<string, FileIconKind> = {
  mkv: 'video', mp4: 'video', avi: 'video', ts: 'video', m2ts: 'video', mov: 'video', wmv: 'video',
  flv: 'video', webm: 'video', rmvb: 'video', rm: 'video', m4v: 'video', mpg: 'video', mpeg: 'video', vob: 'video',
  srt: 'subtitle', ass: 'subtitle', ssa: 'subtitle', sub: 'subtitle', idx: 'subtitle', sup: 'subtitle',
  vtt: 'subtitle', scc: 'subtitle', smi: 'subtitle',
  nfo: 'nfo', xml: 'nfo',
  jpg: 'image', jpeg: 'image', png: 'image', webp: 'image', gif: 'image', bmp: 'image', tbn: 'image', svg: 'image', heic: 'image', avif: 'image',
  mp3: 'audio', flac: 'audio', aac: 'audio', m4a: 'audio', ogg: 'audio', wav: 'audio', wma: 'audio', ape: 'audio', opus: 'audio', mka: 'audio',
};

const FILE_ICON_LABELS: Record<FileIconKind, string> = {
  video: "视频文件",
  subtitle: "字幕文件",
  nfo: "NFO 文件",
  image: "图片文件",
  audio: "音频文件",
  other: "文件",
};

function fileIconKind(name: string): FileIconKind {
  const idx = name.lastIndexOf('.');
  if (idx < 0) return 'other';
  return FILE_ICON_EXTS[name.slice(idx + 1).toLowerCase()] || 'other';
}

export function FileTypeIcon({ name }: { name: string }) {
  const kind = fileIconKind(name);
  let path: ReactNode;
  if (kind === 'video') {
    path = (
      <>
        <rect x="3" y="5" width="18" height="14" rx="2.2" />
        <path d="M10 9.1v5.8l5-2.9z" fill="currentColor" stroke="none" />
      </>
    );
  } else if (kind === 'subtitle') {
    path = (
      <>
        <rect x="3" y="5" width="18" height="14" rx="2.2" />
        <path d="M6.5 15h4.2M13.2 15h4.3M6.5 11.5h2.8M11.8 11.5h5.7" />
      </>
    );
  } else if (kind === 'image') {
    path = (
      <>
        <rect x="3" y="5" width="18" height="14" rx="2.2" />
        <circle cx="8.5" cy="10" r="1.5" fill="currentColor" stroke="none" />
        <path d="M4.5 17l4.8-4 3.1 2.2 3-3 4.1 4.3" />
      </>
    );
  } else if (kind === 'audio') {
    path = (
      <>
        <path d="M9 18V6.5l10-2v11" />
        <circle cx="6.5" cy="18" r="2.5" />
        <circle cx="16.5" cy="15.5" r="2.5" />
      </>
    );
  } else if (kind === 'nfo') {
    path = (
      <>
        <path d="M6 3h8l4 4v14H6z" />
        <path d="M14 3v4h4" />
        <path d="M9 12h6M9 16h6" />
      </>
    );
  } else {
    path = (
      <>
        <path d="M6 3h8l4 4v14H6z" />
        <path d="M14 3v4h4" />
      </>
    );
  }
  return (
    <span className={'dir-tree-icon dir-tree-icon-' + kind} aria-hidden="true" title={tr(FILE_ICON_LABELS[kind])}>
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
        {path}
      </svg>
    </span>
  );
}

export function FolderTypeIcon({ open }: { open: boolean }) {
  return (
    <span className="dir-tree-icon dir-tree-icon-dir" aria-hidden="true" title={open ? tr("展开的目录") : tr("收起的目录")}>
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
        {open ? (
          <>
            <path d="M3 7a2 2 0 0 1 2-2h4l2 2h7a2 2 0 0 1 2 2v1H3z" />
            <path d="M3 10h18l-1.6 7.1a1.8 1.8 0 0 1-1.76 1.4H6.36A1.8 1.8 0 0 1 4.6 17.1z" />
          </>
        ) : (
          <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
        )}
      </svg>
    </span>
  );
}

const TREE_PROTECTED_EXTS = new Set([
  '.mkv', '.mp4', '.avi', '.ts', '.m2ts', '.mov', '.wmv', '.flv', '.webm', '.rmvb', '.rm',
  '.jpg', '.jpeg', '.png', '.webp', '.gif', '.bmp',
  '.srt', '.ass', '.ssa', '.sub', '.vtt',
  '.nfo', '.xml',
]);
const TREE_SKIP_NAMES = new Set(['@eaDir', '#recycle', '$RECYCLE.BIN', 'System Volume Information', '__mm_p0_test__']);

/** 与 engine/manage.ts 的 isSkippedName 保持一致 */
function isTreeSkippedName(name: string): boolean {
  return name.startsWith('.') || TREE_SKIP_NAMES.has(name);
}

/** 与 engine/manage.ts 的 isWhitelistedFile 保持一致（后端仍会再次校验） */
function isTreeProtectedFile(name: string): boolean {
  const lower = name.toLowerCase();
  const i = lower.lastIndexOf('.');
  const ext = i > 0 ? lower.slice(i) : '';
  if (TREE_PROTECTED_EXTS.has(ext)) return true;
  return /^theme\.(mp3|flac|m4a|aac|ogg|opus|wav)$/.test(lower);
}

function treeHasDeletableFile(node: DirTreeDir | DirTreeFile, skip = false): boolean {
  if (node.type === 'file') {
    return !skip && !isTreeSkippedName(node.name) && !isTreeProtectedFile(node.name);
  }
  const childSkip = skip || isTreeSkippedName(node.name);
  return (node.children || []).some((c) => treeHasDeletableFile(c, childSkip));
}

type TreeDeleteControls = {
  deletes: Set<string>;
  busy: boolean;
  onToggleDelete: (rel: string) => void;
};

export function DirTreeNodeView({
  node,
  depth,
  root,
  relBase = '',
  skipDelete = false,
  controls,
}: {
  node: DirTreeDir | DirTreeFile;
  depth: number;
  root?: boolean;
  relBase?: string;
  skipDelete?: boolean;
  controls?: TreeDeleteControls;
}) {
  const [open, setOpen] = useState(true);
  if (node.type === 'file') {
    const rel = relBase ? relBase + '/' + node.name : node.name;
    const marked = !!controls && controls.deletes.has(rel);
    const deletable =
      !!controls && !skipDelete && !isTreeSkippedName(node.name) && !isTreeProtectedFile(node.name);
    return (
      <div className={'dir-tree-row dir-tree-file' + (marked ? ' deleting' : '')} style={{ paddingLeft: depth * 18 + 6 }}>
        <FileTypeIcon name={node.name} />
        <span className="dir-tree-name">{node.name}</span>
        {marked ? <span className="dir-tree-delete-tag">{tr("将永久删除")}</span> : null}
        <span className="dir-tree-size">{fileSizeText(node.size)}</span>
        {deletable && controls ? (
          <button
            type="button"
            className={'btn small ' + (marked ? 'ghost' : 'danger-outline')}
            disabled={controls.busy}
            onClick={() => controls.onToggleDelete(rel)}
            title={marked ? tr("取消删除") : tr("删除该白名单之外的文件")}
          >
            {marked ? tr("取消删除") : tr("删除")}
          </button>
        ) : null}
      </div>
    );
  }
  const children = node.children || [];
  if (root) {
    return (
      <>
        {children.map((ch, i) => (
          <DirTreeNodeView
            key={(ch.type === 'dir' ? 'd:' : 'f:') + ch.name + ':' + i}
            node={ch}
            depth={depth}
            relBase={relBase}
            skipDelete={skipDelete}
            controls={controls}
          />
        ))}
      </>
    );
  }
  const rel = relBase ? relBase + '/' + node.name : node.name;
  const childSkip = skipDelete || isTreeSkippedName(node.name);
  return (
    <>
      <button
        type="button"
        className="dir-tree-row dir-tree-dir"
        style={{ paddingLeft: depth * 18 + 4 }}
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
      >
        <FolderTypeIcon open={open} />
        <span className="dir-tree-name">{node.name}</span>
        <span className="dir-tree-size">{fileSizeText(node.size)}</span>
        <span className="dir-tree-count">{node.files}{tr(" 文件")}{node.dirs ? ' · ' + node.dirs + tr(" 目录") : ''}</span>
      </button>
      {open
        ? children.map((ch, i) => (
            <DirTreeNodeView
              key={(ch.type === 'dir' ? 'd:' : 'f:') + ch.name + ':' + i}
              node={ch}
              depth={depth + 1}
              relBase={rel}
              skipDelete={childSkip}
              controls={controls}
            />
          ))
        : null}
    </>
  );
}

/** 目录文件树模态框：打开时只读请求 library.php?action=tree；登录管理员可删除白名单之外的文件 */
export function DirectoryTreeModal({
  id,
  folderPath,
  dir,
  onClose,
  onDone,
}: {
  id: string;
  folderPath: string;
  dir?: string;
  onClose: () => void;
  onDone?: (message: string) => void;
}) {
  const tree = useFetch(
    () => apiGet<TreeData>('library.php', { action: 'tree', id, dir: dir || undefined }),
    [id, dir],
  );
  const treeData = tree.data;
  const [deletes, setDeletes] = useState<Set<string>>(() => new Set());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    setDeletes(new Set());
    setBusy(false);
    setError('');
  }, [id, dir]);

  function toggleDelete(rel: string): void {
    if (busy) return;
    setError('');
    setDeletes((prev) => {
      const next = new Set(prev);
      if (next.has(rel)) next.delete(rel);
      else next.add(rel);
      return next;
    });
  }

  async function applyDeletes(): Promise<void> {
    if (busy || deletes.size === 0) return;
    const list = Array.from(deletes);
    const ok = window.confirm(
      tr("将永久删除以下 ") + list.length + tr(" 个白名单之外的文件（不可恢复，操作会记录到系统日志）：\n") +
        list.join('\n') +
        tr("\n\n确认继续？"),
    );
    if (!ok) return;
    setBusy(true);
    setError('');
    try {
      const body: Record<string, unknown> = { action: 'item_delete_files', itemId: id, deletes: list };
      if (dir) body.dir = dir;
      const r = await apiPost<ManageResult>('manage.php', body);
      const deletedCount = (r.deleted || []).length || list.length;
      const message = tr("已删除 ") + deletedCount + tr(" 个白名单外文件");
      setDeletes(new Set());
      setBusy(false);
      if (onDone) {
        onDone(message);
      } else {
        tree.reload();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setBusy(false);
    }
  }

  const hasDeletable = treeData ? (treeData.tree.children || []).some((c) => treeHasDeletableFile(c, false)) : false;

  return (
    <DetailModal title={tr("目录内文件")} subtitle={treeData?.folder_path || folderPath} onClose={onClose} wide>
      {tree.loading && !treeData ? (
        <Loading text={tr("加载目录...")} />
      ) : tree.error && !treeData ? (
        <ErrorBox message={tree.error} onRetry={tree.reload} />
      ) : treeData ? (
        hasDeletable ? (
          <form
            className="manage-form"
            onSubmit={(e) => {
              e.preventDefault();
              void applyDeletes();
            }}
          >
            <div className="dir-tree-summary">{tr("共")}{treeData.tree.files}{tr(" 个文件、")}{treeData.tree.dirs}{tr(" 个目录 · 总大小 ")}{fileSizeText(treeData.tree.size)}
            </div>
            <div className="dir-tree-scroll">
              <DirTreeNodeView
                node={treeData.tree}
                depth={0}
                root
                controls={{ deletes, busy, onToggleDelete: toggleDelete }}
              />
            </div>
            {error ? (
              <div className="error-box">
                <span>{error}</span>
              </div>
            ) : null}
            <div className="modal-foot">
              <span className="hint">
                {deletes.size > 0
                  ? tr("共 ") + deletes.size + tr(" 项改动 · 将永久删除 ") + deletes.size + tr(" 个白名单外文件（不可恢复）")
                  : tr("仅白名单之外的文件可删除")}
              </span>
              <div className="modal-buttons">
                <button type="button" className="btn" onClick={onClose} disabled={busy}>{tr("取消")}</button>
                <button type="submit" className="btn primary" disabled={busy || deletes.size === 0}>
                  {busy ? tr("处理中...") : tr("删除所选文件")}
                </button>
              </div>
            </div>
          </form>
        ) : (
          <>
            <div className="dir-tree-summary">{tr("共")}{treeData.tree.files}{tr(" 个文件、")}{treeData.tree.dirs}{tr(" 个目录 · 总大小 ")}{fileSizeText(treeData.tree.size)}
            </div>
            <div className="dir-tree-scroll">
              <DirTreeNodeView node={treeData.tree} depth={0} root />
            </div>
          </>
        )
      ) : null}
    </DetailModal>
  );
}

/** NFO 只读查看模态框：打开时请求 library.php?action=nfo */
export function NfoModal({ id, nfoPath, onClose }: { id: string; nfoPath: string; onClose: () => void }) {
  const [data, setData] = useState<NfoData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let alive = true;
    setLoading(true);
    setError('');
    setData(null);
    apiGet<NfoData>('library.php', { action: 'nfo', id })
      .then((d) => {
        if (alive) setData(d);
      })
      .catch((e) => {
        if (alive) setError(e instanceof Error ? e.message : String(e));
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [id, attempt]);
  return (
    <DetailModal title={tr("NFO 文件内容")} subtitle={data ? data.path : nfoPath} onClose={onClose} wide>
      {loading ? (
        <Loading text={tr("读取 NFO...")} />
      ) : error ? (
        <ErrorBox message={error} onRetry={() => setAttempt((a) => a + 1)} />
      ) : data ? (
        <>
          <div className="dir-tree-summary">{tr("文件大小 ")}{fileSizeText(data.size)}{tr(" · 只读查看")}</div>
          <pre className="nfo-view">{data.content}</pre>
        </>
      ) : null}
    </DetailModal>
  );
}

/** 背景音乐行（dt + dd，仅电视剧，主题曲 theme.*）：播放/停止由行尾图标按钮控制；暂无时管理员可手动刮削下载 */
export function ThemeRow({
  id,
  themePath,
  authed,
  onDownload,
}: {
  id: string;
  themePath?: string | null;
  authed?: boolean;
  onDownload?: () => void;
}) {
  const [playing, setPlaying] = useState(false);
  const [error, setError] = useState('');
  const audioRef = useRef<HTMLAudioElement | null>(null);

  useEffect(() => {
    return () => {
      const a = audioRef.current;
      if (a) a.pause();
    };
  }, []);

  function toggle(): void {
    const a = audioRef.current;
    if (!a) return;
    if (playing) {
      a.pause();
      try {
        a.currentTime = 0;
      } catch {
        // ignore
      }
      setPlaying(false);
      return;
    }
    setError('');
    try {
      a.currentTime = 0;
    } catch {
      // ignore
    }
    setPlaying(true);
    const p = a.play();
    if (p && typeof p.catch === 'function') {
      p.catch(() => {
        setPlaying(false);
        setError(tr("无法播放背景音乐，请检查文件或浏览器权限"));
      });
    }
  }

  return (
    <>
      <dt>{tr("背景音乐")}</dt>
      <dd className="kv-action">
        {themePath ? (
          <>
            <code>{themePath}</code>
            <button
              type="button"
              className="btn small theme-toggle"
              onClick={toggle}
              aria-pressed={playing}
              aria-label={playing ? tr("停止背景音乐") : tr("播放背景音乐")}
              title={error || (playing ? tr("停止背景音乐") : tr("播放背景音乐"))}
            >
              {playing ? '■' : '▶'}
            </button>
            <audio
              ref={audioRef}
              preload="metadata"
              src={themeUrl(id)}
              hidden
              onPlay={() => setPlaying(true)}
              onPause={() => setPlaying(false)}
              onEnded={() => setPlaying(false)}
              onError={() => {
                setPlaying(false);
                setError(tr("背景音乐加载失败"));
              }}
            />
          </>
        ) : (
          <>
            <span className="kv-empty">{tr("暂无")}</span>
            {authed && onDownload ? (
              <button
                type="button"
                className="btn small theme-download-btn"
                onClick={onDownload}
                title={tr("手动输入音频链接或上传本地音频文件作为背景音乐")}
              >{tr("下载")}</button>
            ) : null}
          </>
        )}
      </dd>
    </>
  );
}

function PersonLinks({ role, credits, fallback }: { role: string; credits?: PersonCredit[]; fallback?: string[] }) {
  const list = (credits || []).filter((c) => c.role === role);
  if (list.length > 0) {
    return (
      <>
        {list.map((c, i) => (
          <span key={c.person_id + ':' + i}>
            {i > 0 ? ' / ' : null}
            <a className="person-link" href={'#/person/' + encodeURIComponent(c.person_id)}>{c.name}</a>
          </span>
        ))}
      </>
    );
  }
  if (fallback && fallback.length > 0) return <>{fallback.join(' / ')}</>;
  return null;
}

export function ProductionInfoPanel({
  extra,
  credits,
  mediaType = 'movie',
  productionCompanies,
  networks,
}: {
  extra: ItemExtra;
  credits?: PersonCredit[];
  mediaType?: 'movie' | 'tv';
  productionCompanies?: string[];
  networks?: string[];
}) {
  const directors = (credits || []).filter((c) => c.role === 'director');
  const writers = (credits || []).filter((c) => c.role === 'writer');
  const hasDirectors = directors.length > 0 || !!extra.directors?.length;
  const hasWriters = writers.length > 0 || !!extra.writers?.length;
  const companies = productionCompanies ?? extra.studios ?? [];
  const platforms = mediaType === 'tv' ? networks ?? [] : [];
  const hasAny = !!(
    hasDirectors ||
    hasWriters ||
    extra.countries?.length ||
    companies.length > 0 ||
    platforms.length > 0 ||
    extra.set_name ||
    extra.tags?.length
  );
  return (
    <section className="panel">
      <div className="panel-head"><h2>{tr("制作信息")}</h2></div>
      <dl className="kv">
        {hasDirectors ? (
          <>
            <dt>{tr("导演")}</dt>
            <dd><PersonLinks role="director" credits={credits} fallback={extra.directors} /></dd>
          </>
        ) : null}
        {hasWriters ? (
          <>
            <dt>{tr("编剧")}</dt>
            <dd><PersonLinks role="writer" credits={credits} fallback={extra.writers} /></dd>
          </>
        ) : null}
        {extra.countries && extra.countries.length > 0 ? (
          <>
            <dt>{tr("国家/地区")}</dt>
            <dd>{extra.countries.join(' / ')}</dd>
          </>
        ) : null}
        {companies.length > 0 ? (
          <>
            <dt>{tr("制作公司")}</dt>
            <dd>{companies.join(' / ')}</dd>
          </>
        ) : null}
        {platforms.length > 0 ? (
          <>
            <dt>{tr("播放平台")}</dt>
            <dd>{platforms.join(' / ')}</dd>
          </>
        ) : null}
        {extra.set_name ? (
          <>
            <dt>{tr("合集")}</dt>
            <dd>{extra.set_name}</dd>
          </>
        ) : null}
        {extra.tags && extra.tags.length > 0 ? (
          <>
            <dt>{tr("标签")}</dt>
            <dd>{extra.tags.join(' / ')}</dd>
          </>
        ) : null}
        {!hasAny ? <div className="hint">{tr("NFO 中没有制作信息。")}</div> : null}
      </dl>
    </section>
  );
}

function CastAvatar({ personId, name, photoUrl }: { personId?: string; name: string; photoUrl?: string | null }) {
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    setFailed(false);
  }, [personId, photoUrl]);
  const showImg = !!(personId && photoUrl && !failed);
  return (
    <span className="cast-avatar-wrap">
      <span className="cast-avatar cast-avatar-fallback" aria-hidden="true">{(name || '?').slice(0, 1)}</span>
      {showImg ? (
        <img
          className="cast-avatar cast-avatar-img"
          src={avatarUrl(personId as string)}
          alt={name}
          loading="lazy"
          decoding="async"
          onError={() => setFailed(true)}
        />
      ) : null}
    </span>
  );
}

export function CastPanel({ credits, fallbackCast }: { credits?: PersonCredit[]; fallbackCast?: ItemExtra['cast'] }) {
  const actors = (credits || []).filter((c) => c.role === 'actor');
  const list = actors.length > 0
    ? actors.map((c) => ({
        key: c.person_id,
        name: c.name,
        role: c.character || '',
        personId: c.person_id,
        photoUrl: c.photo_url || null,
      }))
    : (fallbackCast || []).map((c, i) => ({ key: 'fallback-' + i, name: c.name, role: c.role || '', personId: '', photoUrl: null }));
  if (list.length === 0) return null;
  return (
    <section className="panel">
      <div className="panel-head"><h2>{tr("演职人员（")}{list.length}）</h2></div>
      <div className="cast-grid">
        {list.map((c) => (
          <div className="cast-item" key={c.key}>
            <CastAvatar personId={c.personId} name={c.name} photoUrl={c.photoUrl} />
            <div className="cast-text">
              {c.personId ? (
                <a className="cast-name person-link" href={'#/person/' + encodeURIComponent(c.personId)} title={c.name}>{c.name}</a>
              ) : (
                <span className="cast-name">{c.name}</span>
              )}
              {c.role ? <span className="cast-role">{c.role}</span> : null}
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}
