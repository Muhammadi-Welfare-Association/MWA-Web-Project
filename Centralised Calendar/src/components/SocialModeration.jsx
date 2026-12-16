import { useEffect, useState } from 'react';
import { Eye, EyeOff, RefreshCw, ExternalLink } from 'lucide-react';
import { auth } from '../firebase/firebase.js';

export function safeHttpsUrl(value) {
  if (typeof value !== 'string') return '';
  const trimmed = value.trim();
  if (!trimmed) return '';
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'https:' ? parsed.href : '';
  } catch {
    return '';
  }
}

export default function SocialModeration() {
  const [data, setData] = useState(null),
    [error, setError] = useState(''),
    [busy, setBusy] = useState('');
  async function request(method = 'GET', body) {
    const token = await auth.currentUser?.getIdToken();
    const response = await fetch('/api/social-moderation', {
      method,
      headers: {
        Authorization: 'Bearer ' + token,
        ...(body ? { 'Content-Type': 'application/json' } : {})
      },
      ...(body ? { body: JSON.stringify(body) } : {})
    });
    const result = await response.json();
    if (!response.ok) throw Error(result.error || 'Social post settings could not be loaded.');
    return result;
  }
  async function load() {
    setBusy('load');
    setError('');
    try {
      setData(await request());
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy('');
    }
  }
  useEffect(() => {
    load();
  }, []);
  async function toggle(post) {
    setBusy(post.id);
    setError('');
    try {
      await request('PUT', { id: post.id, hidden: !post.hidden });
      setData(await request());
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy('');
    }
  }
  return (
    <section className="social-moderation">
      <div className="module-title-line">
        <h2>Social post visibility</h2>
        <button className="lb lb-outline lb-sm" disabled={!!busy} onClick={load}>
          <RefreshCw size={15} /> Refresh
        </button>
      </div>
      <p className="social-help">
        Choose which posts appear in “From our community”. Hiding a post affects this website only.
        It stays on the original social account, and the change is recorded in the audit log.
      </p>
      {error && <p role="alert">{error}</p>}
      {!data && !error && <p>Loading social posts…</p>}
      {data && (
        <>
          <div className="social-connections">
            {data.sources.map((source) => {
              const sourceHref = safeHttpsUrl(source.url);
              return (
                <div key={source.name}>
                  <strong>{source.name}</strong>
                  <small>{source.status}</small>
                  {sourceHref && (
                    <a href={sourceHref} target="_blank" rel="noopener noreferrer">
                      View account <ExternalLink size={13} />
                    </a>
                  )}
                </div>
              );
            })}
          </div>
          <h3>Website posts</h3>
          <p className="social-help">
            These are the selected posts currently available to the website. Automatic feeds will
            appear here once their account connections are completed.
          </p>
          <div className="social-moderation-list">
            {data.posts.map((post) => {
              const postHref = safeHttpsUrl(post.url);
              return (
                <article key={post.id}>
                  <div>
                    <small>
                      {post.source} · {post.hidden ? 'Hidden from website' : 'Visible on website'}
                    </small>
                    <h4>{post.title}</h4>
                    {postHref && (
                      <a href={postHref} target="_blank" rel="noopener noreferrer">
                        View original post ↗
                      </a>
                    )}
                  </div>
                  <button className="lb lb-outline" disabled={!!busy} onClick={() => toggle(post)}>
                    {post.hidden ? <Eye size={16} /> : <EyeOff size={16} />}{' '}
                    {busy === post.id
                      ? 'Saving…'
                      : post.hidden
                        ? 'Show on website'
                        : 'Hide from website'}
                  </button>
                </article>
              );
            })}
            {!data.posts.length && <p>No posts are available yet.</p>}
          </div>
        </>
      )}
    </section>
  );
}
