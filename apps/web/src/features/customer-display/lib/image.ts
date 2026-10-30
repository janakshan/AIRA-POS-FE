/**
 * Downscale an image to fit the customer screen and encode it as a data URL (JPEG, or PNG for
 * QR codes, which must stay sharp). Slides live in localStorage, so they have to stay small.
 */
export async function imageToDataUrl(
  file: File,
  { maxSide, format }: { maxSide: number; format: 'jpeg' | 'png' },
): Promise<string> {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('canvas unavailable');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.imageSmoothingEnabled = format === 'jpeg';
  ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  return format === 'png' ? canvas.toDataURL('image/png') : canvas.toDataURL('image/jpeg', 0.8);
}
