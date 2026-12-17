/** Saves a PDF the server sent as base64, using the browser's normal download. */
export function savePdf({ pdf, filename }) {
  const bytes = Uint8Array.from(atob(pdf), (c) => c.charCodeAt(0)),
    url = URL.createObjectURL(new Blob([bytes], { type: 'application/pdf' })),
    link = document.createElement('a');
  link.href = url;
  link.download = filename || 'MWA-receipt.pdf';
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}
