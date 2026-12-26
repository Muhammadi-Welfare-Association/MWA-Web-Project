// Reciters (#455): the coordinator's Excel sheet and the PDF list for an event.
import { STATUS_LABELS, eventWhen, mobileText, recitationText } from './reciters-model.mjs';
/** Everything shown on screen, with mobiles. For the coordinator only. */
export const excelRows = (events, eois) =>
  events.flatMap((event) =>
    eois
      .filter((eoi) => eoi.eventId === event.id)
      .map((eoi) => ({
        Event: event.title,
        'Date and time (Sydney)': eventWhen(event.startAt),
        Venue: event.venueName || '',
        Reciter: eoi.name,
        Mobile: mobileText(eoi.mobile),
        Offered: recitationText(eoi.offered, eoi.other),
        Approved: recitationText(eoi.approved, eoi.other),
        Status: STATUS_LABELS[eoi.status]
      }))
  );
/**
 * The PDF may be shared, so it holds only selected reciters: no mobiles, and no word about
 * anyone pending, rejected or not going.
 */
export function pdfEvents(events, eois) {
  return events
    .map((event) => {
      const listed = event.listed || [];
      if (event.finalisedAt && !event.stale)
        return {
          event,
          note: 'Final list',
          names: listed.map((item) => [item.name, item.role].filter(Boolean).join(': '))
        };
      const own = eois
        .filter((eoi) => eoi.eventId === event.id && ['going', 'approved'].includes(eoi.status))
        .sort((a, b) => b.status.localeCompare(a.status) || a.name.localeCompare(b.name))
        .map(
          (eoi) =>
            eoi.name +
            ': ' +
            recitationText(eoi.approved, eoi.other) +
            (eoi.status === 'going' ? '' : ' (to be confirmed)')
        );
      return {
        event,
        note: 'Not final yet',
        names: [
          ...own,
          ...listed
            .filter((item) => !String(item.id).startsWith('eoi_'))
            .map((item) => [item.name, item.role].filter(Boolean).join(': '))
        ]
      };
    })
    .filter((row) => row.event.active && row.names.length);
}
/** Splits the list into pages, keeping an event's heading with its first reciter. */
export function paginate(blocks, top, bottom) {
  const pages = [[]];
  let y = top;
  for (const block of blocks) {
    const keep = block.keep || 0;
    if (y + block.height + keep > bottom && pages.at(-1).length) {
      pages.push([]);
      y = top;
    }
    pages.at(-1).push({ ...block, y });
    y += block.height;
  }
  return pages;
}
export async function pdfList(events, eois, now = new Date()) {
  const [{ jsPDF }, brand] = await Promise.all([
      import('jspdf'),
      import('@calendar/services/pdfBranding.js')
    ]),
    { W, MARGIN, BODY_BOTTOM, font, wrap } = brand;
  await brand.ensureFonts();
  const logo = await brand.pdfLogo(),
    theme = brand.resolvePdfTheme(),
    { ctx: measure } = brand.makeCanvas(),
    width = W - 2 * MARGIN,
    rows = pdfEvents(events, eois),
    text = (value, size, weight, colour, x, gap = 0) => {
      font(measure, size, weight);
      return wrap(measure, value, width - x).map((line, i, all) => ({
        line,
        size,
        weight,
        colour,
        x,
        height: size * 1.5 + (i === all.length - 1 ? gap : 0)
      }));
    },
    blocks = rows.flatMap(({ event, note, names }) => {
      const lines = [
        ...text(event.title, 16, 600, theme.ink, 0),
        ...text(
          [eventWhen(event.startAt), event.venueName, note].filter(Boolean).join(' · '),
          11,
          400,
          theme.muted,
          0,
          6
        ),
        ...names.flatMap((name, i) =>
          text(`${i + 1}. ${name}`, 13, 400, theme.ink, 14, i === names.length - 1 ? 24 : 4)
        )
      ];
      lines[0].keep = 80;
      return lines;
    }),
    pages = paginate(blocks, 232, BODY_BOTTOM),
    pdf = new jsPDF({ unit: 'mm', format: 'a4', orientation: 'portrait', compress: true });
  pages.forEach((page, i) => {
    const { canvas, ctx } = brand.makeCanvas();
    brand.startPage(ctx, theme);
    brand.drawHeader(ctx, logo, theme, {
      kicker: 'MWA programmes',
      title: 'Reciters',
      subtitle: rows.length + (rows.length === 1 ? ' programme' : ' programmes'),
      detail: ''
    });
    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
    for (const item of page) {
      font(ctx, item.size, item.weight);
      ctx.fillStyle = item.colour;
      ctx.fillText(item.line, MARGIN + item.x, item.y + item.size);
    }
    brand.drawFooter(ctx, theme, i + 1, pages.length, now);
    if (i) pdf.addPage();
    pdf.addImage(canvas.toDataURL('image/jpeg', 0.9), 'JPEG', 0, 0, 210, 297);
  });
  pdf.setProperties({ title: 'MWA Reciters', author: 'Muhammadi Welfare Association' });
  return pdf.output('blob');
}
