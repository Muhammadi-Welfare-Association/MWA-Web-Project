import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  Pause,
  Play,
  Search,
  X,
  ExternalLink,
  Images
} from 'lucide-react';
import './media-hub.css';

const channels = [
  ['photos', 'Photo Gallery'],
  ['facebook', 'Facebook'],
  ['instagram', 'Instagram'],
  ['tiktok', 'TikTok'],
  ['youtube', 'YouTube']
];
const socialLinks = {
  facebook: 'https://www.facebook.com/MWA51214/',
  instagram: 'https://www.instagram.com/muhammadiwelfareassociation/',
  tiktok: 'https://www.tiktok.com/@muhammadiwelfare',
  youtube: 'https://www.youtube.com/@mwa51214'
};
const displayTitle = (photo) =>
  /^(?:MWA community photograph .+|.+ photograph \d+)$/i.test(photo.title || '') && !photo.date
    ? ''
    : photo.title?.trim() || '';
const route = () => {
  const parts = location.pathname.replace(/\/+$/, '').split('/');
  return parts[2] || 'home';
};
async function publicPhotos() {
  let after = '',
    items = [];
  do {
    const response = await fetch(
      '/api/gallery' + (after ? '?after=' + encodeURIComponent(after) : ''),
      { cache: 'no-store' }
    );
    if (!response.ok) throw Error('Photographs are temporarily unavailable.');
    const page = await response.json();
    items.push(...page.items);
    after = page.next;
    if (items.length > 2000) break;
  } while (after);
  return items;
}
async function featured() {
  const response = await fetch('/api/gallery/featured', { cache: 'no-store' });
  if (!response.ok) throw Error('Featured photographs are temporarily unavailable.');
  return response.json();
}
function MediaNav({ current }) {
  return (
    <nav className="mwa-media-nav" aria-label="Media Hub pages">
      {channels.map(([id, name]) => (
        <a key={id} href={'/media/' + id + '/'} aria-current={current === id ? 'page' : undefined}>
          {name}
        </a>
      ))}
    </nav>
  );
}
function SlideImage({ images, className = '', interval = 6500, paused = false }) {
  const [index, setIndex] = useState(0);
  useEffect(() => setIndex(0), [images.map((p) => p.id).join(',')]);
  useEffect(() => {
    if (paused || matchMedia('(prefers-reduced-motion: reduce)').matches || images.length < 2)
      return;
    const timer = setInterval(() => setIndex((i) => (i + 1) % images.length), interval);
    return () => clearInterval(timer);
  }, [images.map((p) => p.id).join(','), interval, paused]);
  const photo = images[index % images.length];
  return photo ? (
    <img
      key={photo.id}
      className={className + ' mwa-media-fade'}
      src={photo.src || photo.thumb}
      alt=""
    />
  ) : (
    <div className="mwa-media-no-photo" aria-hidden="true" />
  );
}
function MediaHero({
  images,
  title = 'One community. Many stories.',
  subtitle = 'Photography, programmes and moments shared across MWA.'
}) {
  const [index, setIndex] = useState(0),
    [paused, setPaused] = useState(() => matchMedia('(prefers-reduced-motion: reduce)').matches);
  useEffect(() => setIndex(0), [images.map((p) => p.id).join(',')]);
  useEffect(() => {
    if (paused || images.length < 2) return;
    const timer = setInterval(() => setIndex((i) => (i + 1) % images.length), 6500);
    return () => clearInterval(timer);
  }, [images.map((p) => p.id).join(','), paused]);
  const photo = images[index % images.length];
  const step = (delta) => setIndex((i) => (i + delta + images.length) % images.length);
  return (
    <section className="mwa-media-hero">
      <div className="mwa-media-hero-photo">
        {photo ? (
          <img key={photo.id} className="mwa-media-fade" src={photo.src} alt="" />
        ) : (
          <span />
        )}
      </div>
      <div className="mwa-media-hero-copy">
        <div className="eyebrow">MWA · MEDIA HUB</div>
        <h1>{title}</h1>
        <p>{subtitle}</p>
        <a className="btn" href="#mwa-media-content">
          Explore media
        </a>
      </div>
      {images.length > 1 && (
        <div className="mwa-media-hero-controls">
          <button type="button" onClick={() => step(-1)} aria-label="Previous featured photograph">
            <ChevronLeft />
          </button>
          <span>
            {index + 1} / {images.length}
          </span>
          <button type="button" onClick={() => step(1)} aria-label="Next featured photograph">
            <ChevronRight />
          </button>
          <button
            type="button"
            onClick={() => setPaused((v) => !v)}
            aria-label={paused ? 'Play featured slideshow' : 'Pause featured slideshow'}
          >
            {paused ? <Play /> : <Pause />}
          </button>
        </div>
      )}
    </section>
  );
}
function CategoryCard({ category, images, index, count }) {
  return (
    <a
      className={'mwa-media-category mwa-media-category-' + (index % 7)}
      href={'/media/photos/?category=' + encodeURIComponent(category)}
    >
      <SlideImage images={images} interval={4400 + index * 600} />
      <span>
        <small>
          Collection {String(index + 1).padStart(2, '0')} / {count} photographs
        </small>
        <strong>{category}</strong>
        <em>
          Enter the collection <span aria-hidden="true">↗</span>
        </em>
      </span>
    </a>
  );
}
function ChannelCards() {
  return (
    <div className="mwa-media-channel-grid">
      {channels.map(([id, name]) => (
        <a
          key={id}
          href={'/media/' + id + '/'}
          className={'mwa-media-channel mwa-media-channel-' + id}
        >
          <span className="mwa-media-channel-icon" aria-hidden="true">
            {id === 'photos' ? (
              <Images size={30} strokeWidth={1.8} />
            ) : (
              <span className={'mwa-social-brand mwa-social-brand-' + id} />
            )}
          </span>
          <small>{id === 'photos' ? 'Community archive' : 'Social channel'}</small>
          <strong>{name}</strong>
          <span>
            {id === 'youtube'
              ? 'Recent MWA recordings'
              : id === 'photos'
                ? 'Explore the photo collections'
                : 'Coming soon'}
          </span>
        </a>
      ))}
    </div>
  );
}
function PhotoCategories({ photos, selection }) {
  const byId = new Map(photos.map((p) => [p.id, p]));
  const cats = [...new Set(photos.map((p) => p.category).filter(Boolean))].sort();
  return (
    <section className="mwa-media-section" id="mwa-media-content">
      <div className="mwa-media-section-head">
        <div className="eyebrow">Photo Gallery</div>
        <h2>Stories worth seeing.</h2>
        <p>
          Living photo collections from across MWA. Select one to explore every published
          photograph.
        </p>
        <a className="mwa-media-all-photos" href="/media/photos/?view=all">
          Browse all photographs ↗
        </a>
      </div>
      <div className="mwa-media-categories">
        {cats.map((category, index) => {
          const all = photos.filter((p) => p.category === category),
            selected =
              selection.categoryIds?.[category]
                ?.map((id) => byId.get(id))
                .filter((p) => p?.category === category) || [];
          return (
            <CategoryCard
              key={category}
              category={category}
              images={selected.length ? selected : all.slice(0, 4)}
              index={index}
              count={all.length}
            />
          );
        })}
      </div>
    </section>
  );
}
function MediaHome({ photos, selection }) {
  const byId = new Map(photos.map((p) => [p.id, p]));
  const hero = selection.heroIds?.map((id) => byId.get(id)).filter(Boolean) || [];
  const heroPhotos = hero.length
    ? hero
    : [
        ...photos.filter((p) => p.category === 'Kemps Creek').slice(0, 2),
        ...photos.filter((p) => p.category === 'School & Youth').slice(0, 2),
        ...photos.slice(0, 2)
      ].filter((p, i, a) => a.findIndex((x) => x.id === p.id) === i);
  return (
    <>
      <MediaHero images={heroPhotos} />
      <PhotoCategories photos={photos} selection={selection} />
      <section className="mwa-media-section mwa-media-channel-section">
        <div className="mwa-media-section-head">
          <div className="eyebrow">The Media Hub</div>
          <h2>Five ways to connect.</h2>
          <p>Photo Gallery and MWA’s social media channels each have their own space.</p>
        </div>
        <ChannelCards />
      </section>
    </>
  );
}
function CategoryPresentation({ category, photos, onOpen }) {
  const [index, setIndex] = useState(0),
    [paused, setPaused] = useState(() => matchMedia('(prefers-reduced-motion: reduce)').matches);
  useEffect(() => setIndex(0), [category]);
  useEffect(() => {
    if (paused || photos.length < 2) return;
    const timer = setInterval(() => setIndex((i) => (i + 1) % photos.length), 5800);
    return () => clearInterval(timer);
  }, [category, photos.length, paused]);
  useEffect(() => {
    const onKey = (e) => {
      if (document.querySelector('.mwa-media-lightbox')) return;
      if (e.key === 'ArrowLeft') setIndex((i) => (i - 1 + photos.length) % photos.length);
      if (e.key === 'ArrowRight') setIndex((i) => (i + 1) % photos.length);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [photos.length]);
  if (!photos.length) return null;
  const photo = photos[index % photos.length],
    step = (delta) => setIndex((i) => (i + delta + photos.length) % photos.length);
  return (
    <section className="mwa-media-presentation" aria-label={category + ' photo presentation'}>
      <div className="mwa-media-presentation-stage">
        <img
          key={photo.id}
          className="mwa-media-fade"
          src={photo.src || photo.thumb}
          alt={photo.title}
        />
        <div className="mwa-media-presentation-shade" />
        <div className="mwa-media-presentation-copy">
          <a href="/media/">← All collections</a>
          <div className="eyebrow">
            Photo collection · {String(photos.length).padStart(2, '0')} photographs
          </div>
          <h1>{category}</h1>
          {(photo.caption || displayTitle(photo)) && <p>{photo.caption || displayTitle(photo)}</p>}
          <a href="#mwa-media-content">Browse the full collection ↓</a>
        </div>
        <div className="mwa-media-presentation-controls">
          <button type="button" onClick={() => step(-1)} aria-label="Previous photograph">
            <ChevronLeft />
          </button>
          <span aria-live="polite">
            {String(index + 1).padStart(2, '0')} / {String(photos.length).padStart(2, '0')}
          </span>
          <button type="button" onClick={() => step(1)} aria-label="Next photograph">
            <ChevronRight />
          </button>
          <button
            type="button"
            onClick={() => setPaused((v) => !v)}
            aria-label={paused ? 'Play collection slideshow' : 'Pause collection slideshow'}
          >
            {paused ? <Play /> : <Pause />}
          </button>
          <button
            type="button"
            onClick={() => onOpen(photo.id)}
            aria-label={'View ' + photo.title + ' full screen'}
          >
            View
          </button>
        </div>
      </div>
      <div className="mwa-media-presentation-rail" aria-label="Choose a photograph">
        {photos.map((item, i) => (
          <button
            type="button"
            key={item.id}
            className={i === index ? 'active' : ''}
            onClick={() => setIndex(i)}
            aria-label={'Show photograph ' + (i + 1) + ': ' + item.title}
            aria-current={i === index ? 'true' : undefined}
          >
            <img src={item.thumb || item.src} alt="" loading={i < 6 ? 'eager' : 'lazy'} />
          </button>
        ))}
      </div>
    </section>
  );
}
function PhotoCollection({ photos, selection }) {
  const categoryFromUrl = new URLSearchParams(location.search).get('category') || '';
  const [category, setCategory] = useState(categoryFromUrl),
    [query, setQuery] = useState(''),
    [sort, setSort] = useState('new'),
    [selected, setSelected] = useState(null);
  const cats = [...new Set(photos.map((p) => p.category).filter(Boolean))].sort();
  const filtered = useMemo(
    () =>
      photos
        .filter((p) => !category || p.category === category)
        .filter(
          (p) =>
            !query ||
            [p.title, p.caption, p.event, p.category, p.tags]
              .join(' ')
              .toLowerCase()
              .includes(query.toLowerCase())
        )
        .sort((a, b) =>
          sort === 'title'
            ? a.title.localeCompare(b.title)
            : sort === 'old'
              ? (a.date || '').localeCompare(b.date || '')
              : (b.date || '').localeCompare(a.date || '')
        ),
    [photos, category, query, sort]
  );
  const current = filtered.findIndex((p) => p.id === selected),
    dialog = useRef(null);
  useEffect(() => {
    if (current < 0) return;
    const onKey = (e) => {
      if (e.key === 'Escape') setSelected(null);
      if (e.key === 'ArrowLeft')
        setSelected(filtered[(current - 1 + filtered.length) % filtered.length]?.id);
      if (e.key === 'ArrowRight') setSelected(filtered[(current + 1) % filtered.length]?.id);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [current, filtered]);
  const chosen = filtered[current],
    heroIds = selection.heroIds || [],
    hero = heroIds.map((id) => photos.find((p) => p.id === id)).filter(Boolean),
    presentationPhotos = photos.filter((p) => p.category === category);
  return (
    <>
      {category ? (
        <CategoryPresentation
          category={category}
          photos={presentationPhotos}
          onOpen={(id) => {
            setQuery('');
            setSelected(id);
          }}
        />
      ) : (
        <MediaHero
          images={hero.length ? hero : photos.slice(0, 5)}
          title="Life, together."
          subtitle="A living archive of MWA people, places, creativity and community."
        />
      )}
      <section className="mwa-media-section" id="mwa-media-content">
        <div className="mwa-media-section-head">
          <div className="eyebrow">Photo Gallery</div>
          <h2>{category || 'Look a little closer.'}</h2>
          <p>Every published photograph is here to explore.</p>
        </div>
        <div className="mwa-media-tools">
          <label>
            <Search size={17} />
            Search
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search photographs"
            />
          </label>
          <select
            aria-label="Sort photographs"
            value={sort}
            onChange={(e) => setSort(e.target.value)}
          >
            <option value="new">Newest first</option>
            <option value="old">Oldest first</option>
            <option value="title">Title A–Z</option>
          </select>
        </div>
        <div className="mwa-media-filters">
          <button className={!category ? 'active' : ''} onClick={() => setCategory('')}>
            All photos
          </button>
          {cats.map((cat) => (
            <button
              key={cat}
              className={category === cat ? 'active' : ''}
              onClick={() => setCategory(cat)}
            >
              {cat}
            </button>
          ))}
        </div>
        {filtered.length ? (
          <div className="mwa-media-photo-grid">
            {filtered.map((p, index) => (
              <button
                type="button"
                key={p.id}
                className={'mwa-media-tile' + (index % 9 === 0 ? ' wide' : '')}
                onClick={() => setSelected(p.id)}
                aria-label={'View ' + (p.title || p.category)}
              >
                <img src={p.thumb} alt="" loading="lazy" />
                <span>
                  <small>{p.category}</small>
                  {(displayTitle(p) || p.date) && (
                    <strong>
                      {displayTitle(p) ||
                        new Date(p.date + 'T12:00:00').toLocaleDateString('en-AU')}
                    </strong>
                  )}
                </span>
              </button>
            ))}
          </div>
        ) : (
          <p role="status">No public photographs match these filters.</p>
        )}
      </section>
      {chosen && (
        <div
          className="mwa-media-lightbox"
          role="dialog"
          aria-modal="true"
          aria-label={chosen.title || chosen.category}
          ref={dialog}
        >
          <div className="mwa-media-lightbox-top">
            <span>{chosen.category}</span>
            <button onClick={() => setSelected(null)} aria-label="Close photograph">
              <X />
            </button>
          </div>
          <div className="mwa-media-lightbox-body">
            <button
              onClick={() =>
                setSelected(filtered[(current - 1 + filtered.length) % filtered.length].id)
              }
              aria-label="Previous photograph"
            >
              <ChevronLeft />
            </button>
            <img src={chosen.src} alt={chosen.title || chosen.category} />
            <button
              onClick={() => setSelected(filtered[(current + 1) % filtered.length].id)}
              aria-label="Next photograph"
            >
              <ChevronRight />
            </button>
          </div>
          <div className="mwa-media-lightbox-caption">
            <strong>{displayTitle(chosen) || chosen.category}</strong>
            <span>
              {current + 1} / {filtered.length}
            </span>
          </div>
        </div>
      )}
    </>
  );
}
function ComingSoon({ name }) {
  return (
    <section className="mwa-media-soon" id="mwa-media-content">
      <div className="eyebrow">MWA · {name.toUpperCase()}</div>
      <h1>{name} is coming soon.</h1>
      <p>We’ll share MWA’s {name} updates here once this channel is connected.</p>
      <a
        className="btn alt"
        href={socialLinks[name.toLowerCase()]}
        target="_blank"
        rel="noopener noreferrer"
      >
        Visit MWA on {name} <ExternalLink size={16} />
      </a>
    </section>
  );
}
function YouTubePage() {
  const [items, setItems] = useState([]),
    [loading, setLoading] = useState(true),
    [error, setError] = useState(''),
    [video, setVideo] = useState(null);
  useEffect(() => {
    let active = true;
    fetch('/api/youtube-feed', { cache: 'no-store' })
      .then(async (r) => {
        if (!r.ok) throw Error('Recordings are temporarily unavailable.');
        return r.json();
      })
      .then((data) => {
        if (active)
          setItems((data.items || []).filter((x) => /^[\w-]{11}$/.test(x.id)).slice(0, 5));
      })
      .catch((e) => active && setError(e.message))
      .finally(() => {
        if (active) {
          setLoading(false);
          window.mwaPageReady?.();
        }
      });
    return () => {
      active = false;
    };
  }, []);
  return (
    <section className="mwa-media-section mwa-media-youtube" id="mwa-media-content">
      <div className="mwa-media-section-head">
        <div className="eyebrow">MWA · YOUTUBE</div>
        <h1>Watch it unfold.</h1>
        <p>
          Recent MWA recorded programmes. Select a recording to watch it here or open it on YouTube.
        </p>
      </div>
      {loading ? (
        <p role="status">Loading recordings…</p>
      ) : error ? (
        <p role="alert">{error}</p>
      ) : items.length ? (
        <div className="mwa-media-videos">
          {items.map((item) => (
            <button key={item.id} onClick={() => setVideo(item)}>
              <img src={item.thumbnail} alt="" />
              <span>
                <small>
                  {new Intl.DateTimeFormat('en-AU', {
                    dateStyle: 'medium',
                    timeZone: 'Australia/Sydney'
                  }).format(new Date(item.endedAt))}
                </small>
                <strong>{item.title}</strong>
                <em>Watch recording</em>
              </span>
            </button>
          ))}
        </div>
      ) : (
        <p role="status">No recordings are available yet.</p>
      )}
      {video && (
        <div
          className="mwa-media-video-overlay"
          role="dialog"
          aria-modal="true"
          aria-label={video.title}
        >
          <div>
            <button
              className="mwa-media-video-close"
              onClick={() => setVideo(null)}
              aria-label="Close video"
            >
              <X />
            </button>
            <h2>{video.title}</h2>
            {video.embeddable ? (
              <iframe
                title={video.title}
                src={
                  'https://www.youtube-nocookie.com/embed/' +
                  video.id +
                  '?playsinline=1&fs=1&controls=1&autoplay=1'
                }
                allow="autoplay; encrypted-media; picture-in-picture; fullscreen"
                allowFullScreen
              />
            ) : (
              <p>This recording opens on YouTube.</p>
            )}
            <a
              className="btn alt"
              href={'https://www.youtube.com/watch?v=' + video.id}
              target="_blank"
              rel="noopener noreferrer"
            >
              Watch on YouTube <ExternalLink size={16} />
            </a>
          </div>
        </div>
      )}
    </section>
  );
}
export default function MediaHubPage() {
  const current = route(),
    needsPhotos = ['home', 'photos'].includes(current),
    [photos, setPhotos] = useState([]),
    [selection, setSelection] = useState({ heroIds: [], categoryIds: {} }),
    [loading, setLoading] = useState(needsPhotos),
    [error, setError] = useState('');
  useEffect(() => {
    if (!needsPhotos) {
      window.mwaPageReady?.();
      return;
    }
    let active = true;
    Promise.all([publicPhotos(), featured()])
      .then(([rows, settings]) => {
        if (active) {
          setPhotos(rows);
          setSelection(settings);
        }
      })
      .catch((e) => active && setError(e.message))
      .finally(() => {
        if (active) {
          setLoading(false);
          window.mwaPageReady?.();
        }
      });
    return () => {
      active = false;
    };
  }, [needsPhotos]);
  const archive = new URLSearchParams(location.search);
  return (
    <main className="mwa-media-page" id="media-main">
      <MediaNav current={current} />
      {loading ? (
        <p className="mwa-media-loading" role="status">
          Loading Media Hub…
        </p>
      ) : error ? (
        <p className="mwa-media-loading" role="alert">
          {error}
        </p>
      ) : current === 'home' ? (
        <MediaHome photos={photos} selection={selection} />
      ) : current === 'photos' ? (
        archive.has('category') || archive.get('view') === 'all' ? (
          <PhotoCollection photos={photos} selection={selection} />
        ) : (
          <PhotoCategories photos={photos} selection={selection} />
        )
      ) : current === 'youtube' ? (
        <YouTubePage />
      ) : current === 'facebook' ? (
        <ComingSoon name="Facebook" />
      ) : current === 'instagram' ? (
        <ComingSoon name="Instagram" />
      ) : current === 'tiktok' ? (
        <ComingSoon name="TikTok" />
      ) : (
        <p>Media page not found.</p>
      )}
    </main>
  );
}
