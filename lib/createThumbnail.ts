/**
 * Create a smaller JPEG thumbnail from an image File in the browser.
 * maxWidth default 800px, quality ~0.72 — good for feeds, saves egress.
 */
export async function createImageThumbnail(
  file: File,
  maxWidth = 800,
  quality = 0.72
): Promise<File> {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, maxWidth / bitmap.width);
  const w = Math.max(1, Math.round(bitmap.width * scale));
  const h = Math.max(1, Math.round(bitmap.height * scale));

  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    bitmap.close();
    throw new Error('Could not create thumbnail');
  }
  ctx.drawImage(bitmap, 0, 0, w, h);
  bitmap.close();

  const blob: Blob = await new Promise((resolve, reject) => {
    canvas.toBlob(
      (b) => (b ? resolve(b) : reject(new Error('Thumbnail encode failed'))),
      'image/jpeg',
      quality
    );
  });

  const base = file.name.replace(/\.[^.]+$/, '') || 'photo';
  return new File([blob], `${base}-thumb.jpg`, { type: 'image/jpeg' });
}


/**
 * Capture the opening frame of a video as a JPEG poster for feed previews.
 */
export async function createVideoThumbnail(
  file: File,
  maxWidth = 800,
  quality = 0.82
): Promise<File> {
  const url = URL.createObjectURL(file);
  const video = document.createElement('video');
  video.muted = true;
  video.playsInline = true;
  video.preload = 'auto';
  video.src = url;

  try {
    await new Promise<void>((resolve, reject) => {
      video.onloadeddata = () => resolve();
      video.onerror = () => reject(new Error('Could not read video frame'));
    });

    const sourceWidth = video.videoWidth;
    const sourceHeight = video.videoHeight;
    if (!sourceWidth || !sourceHeight) throw new Error('Video has no readable frame');

    const scale = Math.min(1, maxWidth / sourceWidth);
    const width = Math.max(1, Math.round(sourceWidth * scale));
    const height = Math.max(1, Math.round(sourceHeight * scale));
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext('2d');
    if (!context) throw new Error('Could not create video thumbnail');
    context.drawImage(video, 0, 0, width, height);

    const blob = await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob(
        (result) => result ? resolve(result) : reject(new Error('Video thumbnail encode failed')),
        'image/jpeg',
        quality
      );
    });

    const base = file.name.replace(/\\.[^.]+$/, '') || 'video';
    return new File([blob], `${base}-thumb.jpg`, { type: 'image/jpeg' });
  } finally {
    video.removeAttribute('src');
    video.load();
    URL.revokeObjectURL(url);
  }
}
