// #449: the filled-in PDF of each response, for the email to the form's addresses.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createFormWriter, plain, PT } from './registration-form-writer.mjs';
const SIZE = 48, // pixels; each word is drawn once at this size and placed at the size needed
  LARGER = 1.15; // Naskh letters look smaller than English ones of the same size
// The server has no fonts of its own. This must be set before the first text is drawn.
process.env.FONTCONFIG_FILE ||= fileURLToPath(
  new URL('./assets/fonts/fonts.conf', import.meta.url)
);
const escape = (value) =>
  value.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
async function drawWord(sharp, value, bold, color) {
  const width = Math.ceil(value.length * SIZE * 1.3) + 4 * SIZE,
    svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${SIZE * 3}"><text x="${width / 2}" y="${SIZE * 1.8}" text-anchor="middle" font-family="Noto Naskh Arabic" font-size="${SIZE}" font-weight="${bold ? 700 : 400}" fill="${color}">${escape(value)}</text></svg>`;
  try {
    const { data, info } = await sharp(Buffer.from(svg))
      .trim({ background: { r: 0, g: 0, b: 0, alpha: 0 }, threshold: 1 })
      .png()
      .toBuffer({ resolveWithObject: true });
    return {
      data: 'data:image/png;base64,' + data.toString('base64'),
      width: info.width,
      height: info.height,
      baseline: SIZE * 1.8 + (info.trimOffsetTop || 0)
    };
  } catch {
    return null; // nothing to draw, such as an unsupported symbol
  }
}
/** Words are drawn in the background, so a form is written again once its pictures are ready. */
function pictures(sharp) {
  const ready = new Map(),
    waiting = new Map();
  return {
    textImage(value, size, bold, color = '#000000') {
      const key = [value, !!bold, color].join('\n'),
        scale = (size / SIZE) * PT * LARGER,
        image = ready.get(key);
      if (!ready.has(key)) waiting.set(key, [value, !!bold, color]);
      if (image)
        return {
          data: image.data,
          width: image.width * scale,
          height: image.height * scale,
          baseline: image.baseline * scale
        };
      return color === '#000000' ? { width: 0 } : null;
    },
    async load() {
      const list = [...waiting];
      waiting.clear();
      for (let i = 0; i < list.length; i += 8)
        await Promise.all(
          list.slice(i, i + 8).map(async ([key, args]) => {
            ready.set(key, await drawWord(sharp, ...args));
          })
        );
      return list.length > 0;
    }
  };
}
export const wordPicture = async (word) =>
  drawWord((await import('sharp')).default, word, false, '#000000');
async function smallLogo(sharp) {
  const { data, info } = await sharp(
    readFileSync(new URL('./assets/mwa-logo.png', import.meta.url))
  )
    .resize({ width: 300, height: 300, fit: 'inside' })
    .png()
    .toBuffer({ resolveWithObject: true });
  return {
    data: 'data:image/png;base64,' + data.toString('base64'),
    width: info.width,
    height: info.height
  };
}
/** One attachment for each response, named by its reference and never by the person's name. */
export async function responseAttachments(title, responses) {
  const [{ jsPDF }, { default: sharp }] = await Promise.all([import('jspdf'), import('sharp')]),
    logo = await smallLogo(sharp),
    files = [];
  for (const response of responses) {
    const text = pictures(sharp);
    let pdf,
      complete = false;
    // Usually once, or three times with Urdu: measure the words, draw them, then place them.
    for (let pass = 0; pass < 20 && !complete; pass++) {
      pdf = new jsPDF({ unit: 'mm', format: 'a4', compress: true });
      createFormWriter(pdf, { logo, textImage: text.textImage }).form(title, response, true);
      complete = !(await text.load());
    }
    if (!complete) throw Error('The PDF text could not be prepared.');
    pdf.setProperties({ title: plain(title), author: 'Muhammadi Welfare Association' });
    files.push({
      name: 'MWA-Response-' + String(response.reference).replace(/[^A-Za-z0-9-]/g, '') + '.pdf',
      type: 'application/pdf',
      data: Buffer.from(pdf.output('arraybuffer'))
    });
  }
  return files;
}
