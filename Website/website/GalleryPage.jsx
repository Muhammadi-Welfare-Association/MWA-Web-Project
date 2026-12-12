import React, { useEffect, useMemo, useRef, useState } from 'react';
import { auth } from '@calendar/firebase/firebase.js';
import { useAuth } from '@calendar/contexts/AuthContext.jsx';
import AdminBackButton from '@calendar/components/AdminBackButton.jsx';
import {
  ChevronLeft,
  ChevronRight,
  Search,
  Upload,
  Download,
  Trash2,
  EyeOff,
  Pencil,
  Images,
  ArrowUp,
  ArrowDown,
  Star
} from 'lucide-react';
import './gallery-page.css';

const categories = [
  'Art Event',
  'Event',
  'Artwork',
  'Community',
  'School & Youth',
  'Kemps Creek',
  'Other'
];
const blank = {
  title: '',
  caption: '',
  event: '',
  category: 'Event',
  tags: '',
  date: '',
  visibility: 'public'
};
const batchBlank = { ...blank, category: '', visibility: '' };
async function api(path, options = {}) {
  const user = auth.currentUser,
    headers = new Headers(options.headers || {});
  if (user) headers.set('Authorization', 'Bearer ' + (await user.getIdToken()));
  if (options.body) headers.set('Content-Type', 'application/json');
  const res = await fetch('/api/gallery' + path, { ...options, headers, cache: 'no-store' });
  if (auth.currentUser?.uid !== user?.uid)
    throw Error('Your session changed. Refresh the gallery.');
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw Error(data.error || 'Gallery request failed.');
  }
  return res.headers.get('Content-Type')?.includes('application/json') ? res.json() : res.blob();
}
async function allPhotos(admin) {
  let after = '',
    rows = [];
  do {
    const page = await api(
      (admin ? '/admin' : '') + (after ? '?after=' + encodeURIComponent(after) : '')
    );
    rows.push(...page.items);
    after = page.next;
    if (rows.length > 2000)
      throw Error('Gallery is too large to load at once. Narrow the library.');
  } while (after);
  return rows;
}
const dateParts = (date) =>
  date ? { year: date.slice(0, 4), month: date.slice(5, 7) } : { year: '', month: '' };
const humanDate = (date) =>
  date
    ? new Date(date + 'T12:00:00').toLocaleDateString('en-AU', {
        year: 'numeric',
        month: 'long',
        day: 'numeric'
      })
    : '';
const displayTitle = (photo) =>
  /^(?:MWA community photograph .+|.+ photograph \d+)$/i.test(photo.title || '') && !photo.date
    ? ''
    : photo.title?.trim() || '';
function GalleryImage({ photo, variant }) {
  const [source, setSource] = useState(
    photo.visibility === 'hidden' ? '' : variant === 'thumb' ? photo.thumb : photo.src
  );
  useEffect(() => {
    if (photo.visibility !== 'hidden') {
      setSource(variant === 'thumb' ? photo.thumb : photo.src);
      return;
    }
    let live = true,
      url;
    api('/image/' + photo.id + '/' + variant)
      .then((blob) => {
        url = URL.createObjectURL(blob);
        if (live) setSource(url);
      })
      .catch(() => {});
    return () => {
      live = false;
      if (url) URL.revokeObjectURL(url);
    };
  }, [photo.id, photo.visibility, variant]);
  return source ? (
    <img src={source} alt={photo.title} loading={variant === 'thumb' ? 'lazy' : 'eager'} />
  ) : (
    <span role="img" aria-label={photo.title}>
      Photograph unavailable
    </span>
  );
}
function Field({ label, value, onChange, type = 'text', maxLength = 160, children }) {
  return (
    <label>
      {label}
      {children ? (
        <select value={value} onChange={(e) => onChange(e.target.value)}>
          {children}
        </select>
      ) : (
        <input
          type={type}
          value={value ?? ''}
          onChange={(e) => onChange(e.target.value)}
          maxLength={maxLength}
        />
      )}
    </label>
  );
}
function EditForm({ photo, onCancel, onSaved }) {
  const [draft, setDraft] = useState({ ...blank, ...photo, date: photo.date || '' }),
    [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  const field = (key, value) => setDraft((d) => ({ ...d, [key]: value }));
  async function save(e) {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      await api('/admin/' + photo.id, {
        method: 'PATCH',
        body: JSON.stringify({ ...draft, date: draft.date || null, revision: photo.revision })
      });
      onSaved();
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }
  async function remove() {
    if (!confirm('Delete this photograph and its original permanently?')) return;
    setBusy(true);
    try {
      await api('/admin/' + photo.id, {
        method: 'PATCH',
        body: JSON.stringify({ action: 'delete', revision: photo.revision })
      });
      onSaved();
    } catch (e) {
      setError(e.message);
      setBusy(false);
    }
  }
  return (
    <form className="mwa-gallery-editor" onSubmit={save}>
      <h3>Edit photograph</h3>
      <div className="mwa-gallery-fields">
        <Field label="Title" value={draft.title} onChange={(v) => field('title', v)} />
        <Field label="Event" value={draft.event} onChange={(v) => field('event', v)} />
        <Field label="Category" value={draft.category} onChange={(v) => field('category', v)}>
          <option value="">Choose category</option>
          {categories.map((c) => (
            <option key={c}>{c}</option>
          ))}
        </Field>
        <Field
          label="Event date"
          type="date"
          value={draft.date}
          onChange={(v) => field('date', v)}
        />
        <Field
          label="Tags (comma separated)"
          value={draft.tags}
          onChange={(v) => field('tags', v)}
          maxLength={400}
        />
        <Field label="Visibility" value={draft.visibility} onChange={(v) => field('visibility', v)}>
          <option value="public">Public</option>
          <option value="hidden">Hidden</option>
        </Field>
        <Field
          label="Caption"
          value={draft.caption}
          onChange={(v) => field('caption', v)}
          maxLength={1000}
        />
      </div>
      {error && <p role="alert">{error}</p>}
      <div className="mwa-gallery-actions">
        <button
          type="button"
          className="btn alt"
          onClick={() => setDraft({ ...blank, ...photo, date: photo.date || '' })}
        >
          Clear changes
        </button>
        <button type="button" className="btn alt" onClick={onCancel}>
          Cancel
        </button>
        <button type="submit" className="btn" disabled={busy}>
          Save
        </button>
        <button type="button" className="btn alt" onClick={remove} disabled={busy}>
          <Trash2 size={16} />
          Delete
        </button>
      </div>
    </form>
  );
}
export function UploadPanel({ onSaved }) {
  const [drafts, setDrafts] = useState([]),
    [batch, setBatch] = useState({ ...batchBlank }),
    [busy, setBusy] = useState(false),
    [progress, setProgress] = useState(''),
    [error, setError] = useState('');
  const input = useRef(null),
    files = useRef([]);
  useEffect(
    () => () => {
      files.current.forEach((x) => URL.revokeObjectURL(x.url));
    },
    []
  );
  function add(selected) {
    const next = [...selected].filter(
      (f) => ['image/jpeg', 'image/png', 'image/webp'].includes(f.type) && f.size <= 5 * 1024 * 1024
    );
    const bad = selected.length - next.length;
    if (bad) setError(`${bad} file(s) skipped. Use JPEG, PNG or WebP up to 5 MB each.`);
    const rows = next.map((file) => ({
      file,
      url: URL.createObjectURL(file),
      id: crypto.randomUUID(),
      ...blank,
      title: file.name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ')
    }));
    files.current.push(...rows);
    setDrafts((d) => [...d, ...rows]);
  }
  const set = (id, key, value) =>
    setDrafts((rows) => rows.map((r) => (r.id === id ? { ...r, [key]: value } : r)));
  function clear() {
    files.current.forEach((x) => URL.revokeObjectURL(x.url));
    files.current = [];
    setDrafts([]);
    if (input.current) input.current.value = '';
    setBatch({ ...batchBlank });
    setError('');
  }
  const apply = () =>
    setDrafts((rows) =>
      rows.map((r) =>
        Object.fromEntries(
          Object.entries({
            ...r,
            ...Object.fromEntries(
              Object.entries(batch).filter(([k, v]) => v !== '' && k !== 'title')
            )
          })
        )
      )
    );
  async function publish() {
    const total = drafts.length;
    setBusy(true);
    setError('');
    let done = 0;
    try {
      for (const row of drafts) {
        setProgress(`Publishing ${done + 1} of ${total}…`);
        const data = await new Promise((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(String(reader.result).split(',')[1]);
          reader.onerror = () => reject(Error('Could not read ' + row.file.name));
          reader.readAsDataURL(row.file);
        });
        await api('/admin/upload', {
          method: 'POST',
          body: JSON.stringify({
            title: row.title,
            caption: row.caption,
            event: row.event,
            category: row.category,
            tags: row.tags,
            date: row.date || null,
            visibility: row.visibility,
            image: { type: row.file.type, data }
          })
        });
        done++;
        URL.revokeObjectURL(row.url);
        files.current = files.current.filter((x) => x.id !== row.id);
        setDrafts((rows) => rows.filter((x) => x.id !== row.id));
      }
      clear();
      setProgress(`${done} photograph(s) published.`);
      onSaved();
    } catch (e) {
      setError(`${e.message} ${done} published; ${total - done} remain ready to retry.`);
      if (done) onSaved();
    } finally {
      setBusy(false);
    }
  }
  return (
    <section
      className="mwa-gallery-upload"
      onDragOver={(e) => e.preventDefault()}
      onDrop={(e) => {
        e.preventDefault();
        add(e.dataTransfer.files);
      }}
    >
      <h2>Upload photographs</h2>
      <p>
        Choose or drop multiple images, apply shared details, then adjust individual photographs
        before publishing.
      </p>
      <input
        ref={input}
        type="file"
        multiple
        accept="image/jpeg,image/png,image/webp"
        hidden
        onChange={(e) => add(e.target.files)}
      />
      <button className="btn" onClick={() => input.current?.click()}>
        <Upload size={17} />
        Choose photographs
      </button>
      {drafts.length > 0 && (
        <>
          <div className="mwa-gallery-fields">
            <Field
              label="Event"
              value={batch.event}
              onChange={(v) => setBatch((d) => ({ ...d, event: v }))}
            />
            <Field
              label="Category"
              value={batch.category}
              onChange={(v) => setBatch((d) => ({ ...d, category: v }))}
            >
              <option value="">Keep individual category</option>
              {categories.map((c) => (
                <option key={c}>{c}</option>
              ))}
            </Field>
            <Field
              label="Event date"
              type="date"
              value={batch.date}
              onChange={(v) => setBatch((d) => ({ ...d, date: v }))}
            />
            <Field
              label="Tags"
              value={batch.tags}
              onChange={(v) => setBatch((d) => ({ ...d, tags: v }))}
            />
            <Field
              label="Visibility"
              value={batch.visibility}
              onChange={(v) => setBatch((d) => ({ ...d, visibility: v }))}
            >
              <option value="">Keep individual visibility</option>
              <option value="public">Public</option>
              <option value="hidden">Hidden</option>
            </Field>
            <Field
              label="Caption"
              value={batch.caption}
              onChange={(v) => setBatch((d) => ({ ...d, caption: v }))}
            />
          </div>
          <button className="btn alt" onClick={apply}>
            Apply details to all
          </button>
          <div className="mwa-gallery-drafts">
            {drafts.map((row) => (
              <div key={row.id} className="mwa-gallery-draft">
                <img src={row.url} alt="" />
                <div className="mwa-gallery-fields">
                  {['title', 'event', 'tags', 'caption'].map((key) => (
                    <Field
                      key={key}
                      label={key}
                      value={row[key]}
                      onChange={(v) => set(row.id, key, v)}
                      maxLength={key === 'caption' ? 1000 : 400}
                    />
                  ))}
                  <Field
                    label="Category"
                    value={row.category}
                    onChange={(v) => set(row.id, 'category', v)}
                  >
                    {categories.map((c) => (
                      <option key={c}>{c}</option>
                    ))}
                  </Field>
                  <Field
                    label="Date"
                    type="date"
                    value={row.date}
                    onChange={(v) => set(row.id, 'date', v)}
                  />
                  <Field
                    label="Visibility"
                    value={row.visibility}
                    onChange={(v) => set(row.id, 'visibility', v)}
                  >
                    <option value="public">Public</option>
                    <option value="hidden">Hidden</option>
                  </Field>
                </div>
                <button
                  className="btn alt"
                  onClick={() => {
                    URL.revokeObjectURL(row.url);
                    files.current = files.current.filter((x) => x.id !== row.id);
                    setDrafts((d) => d.filter((x) => x.id !== row.id));
                  }}
                >
                  Remove
                </button>
              </div>
            ))}
          </div>
          <div className="mwa-gallery-actions">
            <button className="btn alt" onClick={clear} disabled={busy}>
              Clear
            </button>
            <button className="btn alt" onClick={clear} disabled={busy}>
              Cancel
            </button>
            <button className="btn" onClick={publish} disabled={busy || !drafts.length}>
              Publish {drafts.length}
            </button>
          </div>
        </>
      )}
      {progress && <p role="status">{progress}</p>}
      {error && <p role="alert">{error}</p>}
    </section>
  );
}
function FeaturedPanel({ photos }) {
  const [saved, setSaved] = useState(null),
    [draft, setDraft] = useState(null),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [message, setMessage] = useState('');
  useEffect(() => {
    let alive = true;
    api('/admin/featured')
      .then((value) => {
        if (alive) {
          setSaved(value);
          setDraft(value);
        }
      })
      .catch((e) => alive && setError(e.message));
    return () => {
      alive = false;
    };
  }, []);
  const available = photos.filter((p) => p.visibility === 'public'),
    byId = new Map(available.map((p) => [p.id, p]));
  const cats = [...new Set(available.map((p) => p.category).filter(Boolean))].sort();
  const updateHero = (ids) => setDraft((d) => ({ ...d, heroIds: ids }));
  const updateCategory = (category, ids) =>
    setDraft((d) => ({ ...d, categoryIds: { ...d.categoryIds, [category]: ids } }));
  const move = (ids, index, delta, update) => {
    const copy = [...ids],
      other = index + delta;
    if (other < 0 || other >= copy.length) return;
    [copy[index], copy[other]] = [copy[other], copy[index]];
    update(copy);
  };
  async function save(e) {
    e.preventDefault();
    setBusy(true);
    setError('');
    setMessage('');
    try {
      const result = await api('/admin/featured', { method: 'PUT', body: JSON.stringify(draft) }),
        next = { ...draft, revision: result.revision };
      setSaved(next);
      setDraft(next);
      setMessage('Featured photographs saved. The Media Hub will use these selections.');
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }
  if (!draft)
    return (
      <section className="mwa-gallery-upload">
        <h2>Featured photographs</h2>
        <p>{error || 'Loading selections…'}</p>
      </section>
    );
  const chooser = (ids, options, update, max) => (
    <select
      aria-label="Add a featured photograph"
      value=""
      disabled={ids.length >= max}
      onChange={(e) => {
        if (e.target.value) update([...ids, e.target.value]);
      }}
    >
      <option value="">
        {ids.length >= max ? `Maximum ${max} selected` : 'Choose a public photograph'}
      </option>
      {options
        .filter((p) => !ids.includes(p.id))
        .map((p) => (
          <option key={p.id} value={p.id}>
            {p.title}
          </option>
        ))}
    </select>
  );
  const list = (ids, update) =>
    ids.length ? (
      <div className="mwa-featured-list">
        {ids.map((id, index) => {
          const photo = byId.get(id);
          return (
            <div className="mwa-featured-item" key={id}>
              <span>{photo ? <GalleryImage photo={photo} variant="thumb" /> : 'Unavailable'}</span>
              <strong>{photo?.title || 'Photograph no longer public'}</strong>
              <div>
                <button
                  type="button"
                  className="btn alt"
                  onClick={() => move(ids, index, -1, update)}
                  disabled={index === 0}
                  aria-label="Move photograph up"
                >
                  <ArrowUp size={16} />
                </button>
                <button
                  type="button"
                  className="btn alt"
                  onClick={() => move(ids, index, 1, update)}
                  disabled={index === ids.length - 1}
                  aria-label="Move photograph down"
                >
                  <ArrowDown size={16} />
                </button>
                <button
                  type="button"
                  className="btn alt"
                  onClick={() => update(ids.filter((x) => x !== id))}
                  aria-label="Remove photograph"
                >
                  Remove
                </button>
              </div>
            </div>
          );
        })}
      </div>
    ) : (
      <p>
        No photographs selected. The Media Hub will use public photos until you choose featured
        images.
      </p>
    );
  return (
    <form className="mwa-gallery-featured" onSubmit={save}>
      <div className="mwa-gallery-heading">
        <div className="eyebrow">MEDIA HUB · CURATION</div>
        <h2>Featured photographs</h2>
        <p>
          Choose from uploaded public photographs. Order determines the slideshow order; category
          thumbnails only accept photos in that category.
        </p>
      </div>
      <section className="mwa-gallery-upload">
        <h3>
          <Star size={20} />
          Hero slideshow
        </h3>
        {list(draft.heroIds, updateHero)}
        {chooser(draft.heroIds, available, updateHero, 8)}
      </section>
      <div className="mwa-featured-categories">
        {cats.map((category) => {
          const ids = draft.categoryIds[category] || [],
            options = available.filter((p) => p.category === category);
          return (
            <section className="mwa-gallery-upload" key={category}>
              <h3>{category} thumbnail slideshow</h3>
              {list(ids, (value) => updateCategory(category, value))}
              {chooser(ids, options, (value) => updateCategory(category, value), 6)}
            </section>
          );
        })}
      </div>
      {error && <p role="alert">{error}</p>}
      {message && <p role="status">{message}</p>}
      <div className="mwa-gallery-actions">
        <button
          type="button"
          className="btn alt"
          onClick={() => setDraft({ ...draft, heroIds: [], categoryIds: {} })}
        >
          Clear
        </button>
        <button
          type="button"
          className="btn alt"
          onClick={() => {
            setDraft(saved);
            setError('');
            setMessage('');
          }}
        >
          Cancel
        </button>
        <button type="submit" className="btn" disabled={busy}>
          Save featured photos
        </button>
      </div>
    </form>
  );
}
export default function GalleryPage({ admin = false }) {
  const session = useAuth(),
    allowed = admin && session.isAdmin && session.canAccess('gallery');
  const [photos, setPhotos] = useState([]),
    [loading, setLoading] = useState(true),
    [error, setError] = useState(''),
    [query, setQuery] = useState(''),
    [event, setEvent] = useState(''),
    [year, setYear] = useState(''),
    [month, setMonth] = useState(''),
    [category, setCategory] = useState(''),
    [sort, setSort] = useState('new'),
    [group, setGroup] = useState('category'),
    [selected, setSelected] = useState(null),
    [tab, setTab] = useState('library'),
    [editing, setEditing] = useState(null),
    [busy, setBusy] = useState(false),
    [bulk, setBulk] = useState({ ...batchBlank }),
    [bulkOpen, setBulkOpen] = useState(false);
  const lightbox = useRef(null),
    previousFocus = useRef(null);
  const refresh = async () => {
    setLoading(true);
    setError('');
    try {
      setPhotos(await allPhotos(admin));
    } catch (e) {
      setError(e.message);
    } finally {
      setLoading(false);
      window.mwaPageReady?.();
    }
  };
  useEffect(() => {
    if (admin && session.loading) return;
    if (admin && !allowed) {
      setLoading(false);
      window.mwaPageReady?.();
      return;
    }
    refresh();
  }, [admin, allowed, session.loading, session.user?.uid]);
  const visible = useMemo(() => {
    const q = query.toLocaleLowerCase();
    return photos
      .filter((p) => !event || p.event === event)
      .filter((p) => !year || dateParts(p.date).year === year)
      .filter((p) => !month || dateParts(p.date).month === month)
      .filter((p) => !category || p.category === category)
      .filter(
        (p) =>
          !q ||
          [p.title, p.caption, p.event, p.category, p.tags, p.date, dateParts(p.date).year]
            .join(' ')
            .toLocaleLowerCase()
            .includes(q)
      )
      .sort((a, b) =>
        sort === 'title'
          ? a.title.localeCompare(b.title)
          : sort === 'old'
            ? (a.date || '').localeCompare(b.date || '')
            : (b.date || '').localeCompare(a.date || '')
      );
  }, [photos, query, event, year, month, category, sort]);
  const groups = useMemo(
    () =>
      Object.groupBy(visible, (p) =>
        group === 'event'
          ? p.event || 'Other moments'
          : group === 'category'
            ? p.category || 'Community'
            : group === 'year'
              ? dateParts(p.date).year || 'Date unknown'
              : group === 'month'
                ? p.date?.slice(0, 7) || 'Date unknown'
                : 'All photographs'
      ),
    [visible, group]
  );
  const open = (p) => {
    previousFocus.current = document.activeElement;
    setSelected(p.id);
  };
  const close = () => {
    setSelected(null);
    setTimeout(() => previousFocus.current?.focus(), 0);
  };
  const current = visible.find((p) => p.id === selected);
  const step = (delta) => {
    const index = visible.findIndex((p) => p.id === selected);
    setSelected(visible[(index + delta + visible.length) % visible.length]?.id || null);
  };
  useEffect(() => {
    if (!selected) return;
    const key = (e) => {
      if (e.key === 'Escape') close();
      if (e.key === 'ArrowLeft') step(-1);
      if (e.key === 'ArrowRight') step(1);
      if (e.key === 'Tab') {
        const controls = lightbox.current?.querySelectorAll('button');
        if (controls?.length) {
          e.preventDefault();
          const i = [...controls].indexOf(document.activeElement);
          controls[(i + (e.shiftKey ? -1 : 1) + controls.length) % controls.length].focus();
        }
      }
    };
    document.addEventListener('keydown', key);
    lightbox.current?.querySelector('button')?.focus();
    return () => document.removeEventListener('keydown', key);
  }, [selected, visible]);
  async function download(p) {
    try {
      const blob = await api('/image/' + p.id + '/original'),
        url = URL.createObjectURL(blob),
        a = document.createElement('a');
      a.href = url;
      a.download =
        'mwa-' +
        p.id.slice(0, 12) +
        (blob.type === 'image/png' ? '.png' : blob.type === 'image/webp' ? '.webp' : '.jpg');
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 60000);
    } catch (e) {
      setError(e.message);
    }
  }
  async function bulkVisibility(value) {
    if (!photos.some((p) => p.chosen)) return;
    setBusy(true);
    try {
      for (const p of photos.filter((p) => p.chosen)) {
        await api('/admin/' + p.id, {
          method: 'PATCH',
          body: JSON.stringify({
            title: p.title,
            caption: p.caption,
            event: p.event,
            category: p.category,
            tags: p.tags,
            date: p.date,
            visibility: value,
            revision: p.revision
          })
        });
      }
      refresh();
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }
  async function bulkEdit() {
    const chosen = photos.filter((p) => p.chosen);
    if (!chosen.length) return;
    setBusy(true);
    setError('');
    let saved = 0;
    try {
      for (const p of chosen) {
        const updates = Object.fromEntries(
          Object.entries(bulk).filter(([, value]) => value !== '')
        );
        await api('/admin/' + p.id, {
          method: 'PATCH',
          body: JSON.stringify({
            title: p.title || '',
            caption: p.caption || '',
            event: p.event || '',
            category: p.category || 'Other',
            tags: p.tags || '',
            date: p.date || null,
            visibility: p.visibility,
            revision: p.revision,
            ...updates
          })
        });
        saved++;
      }
      setBulk({ ...batchBlank });
      setBulkOpen(false);
      await refresh();
    } catch (e) {
      await refresh();
      setError(`${saved} of ${chosen.length} photographs updated. ${e.message}`);
    } finally {
      setBusy(false);
    }
  }
  async function bulkDelete() {
    const chosen = photos.filter((p) => p.chosen);
    if (
      !chosen.length ||
      !confirm(`Permanently delete ${chosen.length} selected photograph(s) and their originals?`)
    )
      return;
    setBusy(true);
    try {
      for (const p of chosen)
        await api('/admin/' + p.id, {
          method: 'PATCH',
          body: JSON.stringify({ action: 'delete', revision: p.revision })
        });
      refresh();
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }
  async function bulkDownload() {
    const chosen = photos.filter((p) => p.chosen);
    if (!chosen.length) return;
    setBusy(true);
    try {
      const JSZip = (await import('jszip')).default,
        zip = new JSZip();
      for (const [index, p] of chosen.entries()) {
        const blob = await api('/image/' + p.id + '/original');
        zip.file(
          `${String(index + 1).padStart(3, '0')}-${p.id.slice(0, 12)}${blob.type === 'image/png' ? '.png' : blob.type === 'image/webp' ? '.webp' : '.jpg'}`,
          blob
        );
      }
      const result = await zip.generateAsync({ type: 'blob' }),
        url = URL.createObjectURL(result),
        link = document.createElement('a');
      link.href = url;
      link.download = 'mwa-gallery-originals.zip';
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 60000);
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }
  if (admin && session.loading)
    return (
      <div className="mwa-gallery-page">
        <p>Checking access…</p>
      </div>
    );
  if (admin && !allowed)
    return (
      <section className="mwa-gallery-page">
        <AdminBackButton />
        <h1>Photo Gallery</h1>
        <p>Your account does not have access to Gallery Administration.</p>
      </section>
    );
  const years = [...new Set(photos.map((p) => dateParts(p.date).year).filter(Boolean))]
      .sort()
      .reverse(),
    events = [...new Set(photos.map((p) => p.event).filter(Boolean))].sort(),
    cats = [...new Set(photos.map((p) => p.category).filter(Boolean))].sort();
  return (
    <div className="mwa-gallery-page">
      <div className="mwa-gallery-heading">
        {admin && <AdminBackButton />}
        <div className="eyebrow">MWA · OUR COMMUNITY</div>
        <h1>{admin ? 'Media Hub Administration' : 'Our community, in pictures'}</h1>
        <p>
          {admin
            ? 'Upload, organise and feature community photographs.'
            : 'Browse MWA events, artwork and community moments.'}
        </p>
        {admin && (
          <div className="mwa-gallery-actions">
            <button className="btn alt" onClick={() => setTab('library')}>
              Library
            </button>
            <button className="btn alt" onClick={() => setTab('upload')}>
              Upload
            </button>
            <button className="btn alt" onClick={() => setTab('featured')}>
              Featured photos
            </button>
          </div>
        )}
      </div>
      {admin && tab === 'upload' ? (
        <UploadPanel onSaved={refresh} />
      ) : admin && tab === 'featured' ? (
        <FeaturedPanel photos={photos} />
      ) : (
        <>
          <div className="mwa-gallery-tools">
            <label>
              <Search size={17} />
              Search
              <input
                type="search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Photographs, events, tags"
              />
            </label>
            <label>
              Event
              <select value={event} onChange={(e) => setEvent(e.target.value)}>
                <option value="">All events</option>
                {events.map((x) => (
                  <option key={x}>{x}</option>
                ))}
              </select>
            </label>
            <label>
              Year
              <select value={year} onChange={(e) => setYear(e.target.value)}>
                <option value="">All years</option>
                {years.map((x) => (
                  <option key={x}>{x}</option>
                ))}
              </select>
            </label>
            <label>
              Month
              <select value={month} onChange={(e) => setMonth(e.target.value)}>
                <option value="">All months</option>
                {Array.from({ length: 12 }, (_, i) => String(i + 1).padStart(2, '0')).map((x) => (
                  <option key={x} value={x}>
                    {new Date(2020, Number(x) - 1, 1).toLocaleString('en-AU', { month: 'long' })}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Sort
              <select value={sort} onChange={(e) => setSort(e.target.value)}>
                <option value="new">Newest first</option>
                <option value="old">Oldest first</option>
                <option value="title">Title A–Z</option>
              </select>
            </label>
            <label>
              Group by
              <select value={group} onChange={(e) => setGroup(e.target.value)}>
                <option value="category">Category</option>
                <option value="event">Event</option>
                <option value="year">Year</option>
                <option value="month">Month</option>
                <option value="none">None</option>
              </select>
            </label>
          </div>
          <div className="mwa-gallery-chips">
            {['', ...cats].map((c) => (
              <button
                key={c}
                className={category === c ? 'active' : ''}
                onClick={() => setCategory(c)}
              >
                {c || 'All'}
              </button>
            ))}
          </div>
          {admin && (
            <div className="mwa-gallery-actions">
              <button
                className="btn alt"
                onClick={() =>
                  setPhotos((rows) =>
                    rows.map((p) =>
                      visible.some((x) => x.id === p.id) ? { ...p, chosen: true } : p
                    )
                  )
                }
              >
                Select all shown
              </button>
              <button className="btn alt" onClick={() => bulkVisibility('hidden')} disabled={busy}>
                <EyeOff size={16} />
                Hide selected
              </button>
              <button className="btn alt" onClick={() => bulkVisibility('public')} disabled={busy}>
                Publish selected
              </button>
              <button className="btn alt" onClick={bulkDownload} disabled={busy}>
                <Download size={16} />
                Download ZIP
              </button>
              <button className="btn alt" onClick={bulkDelete} disabled={busy}>
                <Trash2 size={16} />
                Delete selected
              </button>
              <button className="btn alt" onClick={() => setBulkOpen((v) => !v)} disabled={busy}>
                <Pencil size={16} />
                Edit selected details
              </button>
            </div>
          )}
          {admin && bulkOpen && (
            <section className="mwa-gallery-upload">
              <h3>Edit selected photographs</h3>
              <p>Only filled fields change. Empty fields leave each photograph as it is.</p>
              <div className="mwa-gallery-fields">
                <Field
                  label="Title"
                  value={bulk.title}
                  onChange={(v) => setBulk((d) => ({ ...d, title: v }))}
                />
                <Field
                  label="Event"
                  value={bulk.event}
                  onChange={(v) => setBulk((d) => ({ ...d, event: v }))}
                />
                <Field
                  label="Category"
                  value={bulk.category}
                  onChange={(v) => setBulk((d) => ({ ...d, category: v }))}
                >
                  <option value="">Keep category</option>
                  {categories.map((c) => (
                    <option key={c}>{c}</option>
                  ))}
                </Field>
                <Field
                  label="Event date"
                  type="date"
                  value={bulk.date}
                  onChange={(v) => setBulk((d) => ({ ...d, date: v }))}
                />
                <Field
                  label="Tags"
                  value={bulk.tags}
                  onChange={(v) => setBulk((d) => ({ ...d, tags: v }))}
                />
                <Field
                  label="Visibility"
                  value={bulk.visibility}
                  onChange={(v) => setBulk((d) => ({ ...d, visibility: v }))}
                >
                  <option value="">Keep visibility</option>
                  <option value="public">Public</option>
                  <option value="hidden">Hidden</option>
                </Field>
                <Field
                  label="Caption"
                  value={bulk.caption}
                  onChange={(v) => setBulk((d) => ({ ...d, caption: v }))}
                />
              </div>
              <div className="mwa-gallery-actions">
                <button className="btn alt" onClick={() => setBulk({ ...batchBlank })}>
                  Clear
                </button>
                <button className="btn alt" onClick={() => setBulkOpen(false)}>
                  Cancel
                </button>
                <button className="btn" onClick={bulkEdit} disabled={busy}>
                  Save selected
                </button>
              </div>
            </section>
          )}
          {loading ? (
            <p role="status">Loading photographs…</p>
          ) : error ? (
            <p role="alert">{error}</p>
          ) : !visible.length ? (
            <p className="mwa-gallery-empty">No photographs match these filters.</p>
          ) : (
            Object.entries(groups).map(([name, items]) => (
              <section className="mwa-gallery-group" key={name}>
                <h2>
                  {name} <small>{items.length}</small>
                </h2>
                <div className="mwa-gallery-grid">
                  {items.map((p) => (
                    <article className="mwa-gallery-card" key={p.id}>
                      {admin && (
                        <input
                          type="checkbox"
                          aria-label={'Select ' + p.title}
                          checked={!!p.chosen}
                          onChange={(e) =>
                            setPhotos((rows) =>
                              rows.map((x) =>
                                x.id === p.id ? { ...x, chosen: e.target.checked } : x
                              )
                            )
                          }
                        />
                      )}
                      <button
                        className="mwa-gallery-photo"
                        onClick={() => open(p)}
                        aria-label={'View ' + p.title}
                      >
                        <GalleryImage photo={p} variant="thumb" />
                      </button>
                      <div className="mwa-gallery-caption">
                        <strong>{displayTitle(p) || (!p.date ? p.category : 'Photograph')}</strong>
                        {p.date && <span>{humanDate(p.date)}</span>}
                        {admin && p.visibility === 'hidden' && <span>Hidden</span>}
                        {admin && (
                          <div className="mwa-gallery-actions">
                            <button onClick={() => setEditing(p)} aria-label={'Edit ' + p.title}>
                              <Pencil size={16} />
                              Edit
                            </button>
                            <button
                              onClick={() => download(p)}
                              aria-label={'Download original ' + p.title}
                            >
                              <Download size={16} />
                              Original
                            </button>
                          </div>
                        )}
                      </div>
                    </article>
                  ))}
                </div>
              </section>
            ))
          )}
        </>
      )}
      {editing && (
        <div className="mwa-gallery-overlay" onClick={() => setEditing(null)}>
          <div className="mwa-gallery-dialog" onClick={(e) => e.stopPropagation()}>
            <EditForm
              photo={editing}
              onCancel={() => setEditing(null)}
              onSaved={() => {
                setEditing(null);
                refresh();
              }}
            />
          </div>
        </div>
      )}
      {current && (
        <div
          className="mwa-gallery-overlay"
          role="dialog"
          aria-modal="true"
          aria-label={current.title}
          ref={lightbox}
          onClick={close}
        >
          <div className="mwa-gallery-lightbox" onClick={(e) => e.stopPropagation()}>
            <button onClick={close} aria-label="Close photograph">
              ×
            </button>
            <GalleryImage photo={current} variant="preview" />
            <div>
              <button onClick={() => step(-1)} aria-label="Previous photograph">
                <ChevronLeft />
              </button>
              <span>
                <strong>
                  {displayTitle(current) || (!current.date ? current.category : 'Photograph')}
                </strong>
                {(current.caption || current.date) && (
                  <>
                    <br />
                    {current.caption || humanDate(current.date)}
                  </>
                )}
              </span>
              <button onClick={() => step(1)} aria-label="Next photograph">
                <ChevronRight />
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
export function AdminGallery() {
  return <GalleryPage admin />;
}
