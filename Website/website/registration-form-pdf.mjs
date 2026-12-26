import { createFormWriter, plain, PT } from '../functions/registration-form-writer.mjs';
/** Draws one word of any script in the browser. Returned sizes are in millimetres. */
export function browserText(value, size, bold, color) {
  const scale = 4,
    canvas = document.createElement('canvas'),
    font = `${bold ? 700 : 400} ${size * scale}px 'Segoe UI',Tahoma,Arial,sans-serif`;
  let ctx = canvas.getContext('2d');
  ctx.font = font;
  const width = ctx.measureText(value).width;
  if (!color) return { width: (width / scale) * PT };
  canvas.width = Math.ceil(width) + scale;
  canvas.height = Math.ceil(size * scale * 1.9);
  ctx = canvas.getContext('2d');
  ctx.font = font;
  ctx.fillStyle = color;
  ctx.textBaseline = 'alphabetic';
  ctx.textAlign = 'left';
  ctx.fillText(value, 0, size * scale * 1.25);
  return {
    data: canvas.toDataURL('image/png'),
    width: (canvas.width / scale) * PT,
    height: (canvas.height / scale) * PT,
    baseline: size * 1.25 * PT
  };
}
/** `rows` in the order they are shown. Returns a PDF file with one form for each. */
export async function responseFormsPdf(
  form,
  rows,
  { cancelled = () => false, progress = () => {}, logo, textImage = browserText } = {}
) {
  if (!rows.length) throw Error('There are no responses to put in the PDF.');
  const { jsPDF } = await import('jspdf');
  const pdf = new jsPDF({ unit: 'mm', format: 'a4', compress: true }),
    writer = createFormWriter(pdf, { logo, textImage });
  for (let i = 0; i < rows.length; i++) {
    if (cancelled()) throw Error('Export cancelled.');
    writer.form(form.title, rows[i], i === 0);
    if (i % 20 === 19) {
      progress(i + 1);
      await new Promise((resolve) => setTimeout(resolve));
    }
  }
  pdf.setProperties({ title: plain(form.title), author: 'Muhammadi Welfare Association' });
  return pdf.output('blob');
}
/** The MWA logo at a size that suits print, as the picture data the PDF needs. */
export async function formLogo() {
  const { pdfLogo } = await import('@calendar/services/pdfBranding.js'),
    image = await pdfLogo({}),
    ratio = Math.min(1, 320 / Math.max(image.width, image.height)),
    canvas = document.createElement('canvas');
  canvas.width = Math.round(image.width * ratio);
  canvas.height = Math.round(image.height * ratio);
  canvas.getContext('2d').drawImage(image, 0, 0, canvas.width, canvas.height);
  return { data: canvas.toDataURL('image/png'), width: canvas.width, height: canvas.height };
}
