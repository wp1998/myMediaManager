import { useEffect, useState } from 'react';
import { tr } from './i18n';
import { apiGet, apiPost } from './api';

export function FavoriteButton({
  type,
  id,
  authed,
}: {
  type: 'movie' | 'tv';
  id: string;
  authed: boolean;
}) {
  const [favorite, setFavorite] = useState(false);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!authed || !id) {
      setFavorite(false);
      setLoading(false);
      setError('');
      return;
    }
    let alive = true;
    setLoading(true);
    setError('');
    apiGet<{ ok: boolean; favorite: boolean }>('favorite.php', { action: 'status', type, id })
      .then((r) => {
        if (alive && r.ok) setFavorite(!!r.favorite);
      })
      .catch((err) => {
        if (alive) setError(err instanceof Error ? err.message : String(err));
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [authed, type, id]);

  if (!authed) return null;

  async function toggle() {
    if (busy || loading) return;
    setBusy(true);
    setError('');
    const next = !favorite;
    try {
      const r = await apiPost<{ ok: boolean; favorite: boolean }>('favorite.php', { type, id, liked: next });
      setFavorite(!!r.favorite);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  const label = favorite ? tr("取消喜欢") : tr("标记为喜欢");
  return (
    <div className="detail-favorite-wrap">
      {error ? <span className="detail-favorite-error">{error}</span> : null}
      <button
        type="button"
        className={'detail-favorite-btn' + (favorite ? ' active' : '')}
        onClick={() => void toggle()}
        disabled={loading || busy}
        title={error || label}
        aria-label={label}
        aria-pressed={favorite}
      >
        <span className="favorite-heart" aria-hidden="true">{favorite ? '♥' : '♡'}</span>
        <span>{busy ? tr("保存中...") : favorite ? tr("已喜欢") : tr("喜欢")}</span>
      </button>
    </div>
  );
}
