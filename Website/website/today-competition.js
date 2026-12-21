import './today-competition.css';

function openWindow(item) {
  if (item.status === 'submission-open') return [item.submissionOpen, item.submissionClose];
  if (item.status === 'registration-open') return [item.registrationOpen, item.registrationClose];
  return [];
}

const card = document.getElementById('today-competition-feature');
const registrations = location.pathname.replace(/\/$/, '') === '/registrations';
const isFormLink = new URLSearchParams(location.search).has('form');

async function showCompetitionLinks() {
  const response = await fetch('/api/competitions/public', { cache: 'no-store' });
  if (!response.ok) return;
  const { items } = await response.json();
  if (!Array.isArray(items)) return;
  const published = items.filter(
    (item) => typeof item.name === 'string' && /^[a-z0-9-]{1,100}$/.test(item.slug)
  );
  if (!published.length) return;

  if (registrations && !isFormLink) {
    const container = document.getElementById('registrations-main');
    if (container) {
      const link = document.createElement('a');
      link.href = '/competitions/';
      link.className = 'today-all-competitions text-link';
      link.textContent = 'Browse MWA competitions →';
      container.before(link);
    }
  }
  if (!card || registrations) return;
  const now = Date.now();
  const open = published
    .map((item) => {
      const [start, end] = openWindow(item);
      return { item, start: Date.parse(start), end: Date.parse(end) };
    })
    .filter((window) => window.start <= now && now < window.end)
    .sort((a, b) => a.end - b.end);
  const featured = open[0];
  if (!featured) return;
  const link = document.createElement('a');
  link.href = '/competitions/' + featured.item.slug;
  link.className = 'today-competition-link';
  const status = document.createElement('span');
  status.className = 'today-competition-status';
  status.textContent =
    featured.item.status === 'registration-open' ? 'Registration open' : 'Entries open';
  const name = document.createElement('strong');
  name.textContent = featured.item.name;
  const closing = document.createElement('span');
  const format = new Intl.DateTimeFormat('en-AU', {
    dateStyle: 'medium',
    timeStyle: 'short',
    timeZone: 'Australia/Sydney'
  });
  closing.textContent = 'Closes ' + format.format(featured.end) + ' Sydney time';
  const action = document.createElement('span');
  action.className = 'today-competition-action';
  action.textContent = 'View competition →';
  link.append(status, name, closing, action);
  card.replaceChildren(link);
}

if (card || (registrations && !isFormLink)) void showCompetitionLinks().catch(() => {});
