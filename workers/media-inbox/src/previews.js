/**
 * The copies made of each photo the team sends in, to look at and to download: a small one, a large one and a
 * full-size JPEG, kept next to the original in SOARD's private bucket. Cloudflare's Images binding makes them, which
 * only a Worker has (Cloudflare Pages doesn't offer it), so this Worker makes them when the website asks through its
 * service binding (MEDIA_WORKER). One definition for both: the website reads the copies by these keys
 * (functions/api/_media-inbox.js, media-thumb.js, media-download.js, _media-describe.js).
 *
 * Images writes a JPEG with none of the original's camera data but its copyright: nothing of where it was taken.
 */

export const previewKey = (id, size) => `previews/${id}/${size}.jpg`;

/** [size, how it's made, JPEG quality]: never larger than the original (scale-down) */
export const PREVIEW_SIZES = [
  ['600', { width: 600, height: 600, fit: 'scale-down' }, 82],
  ['2000', { width: 2000, height: 2000, fit: 'scale-down' }, 82],
  ['full', { width: 12000, height: 12000, fit: 'scale-down' }, 95],
];

/** The three copies of the original at `key` (originals/…), as previews/<id>/<size>.jpg */
export async function makePreviews(env, key, id) {
  for (const [size, opts, quality] of PREVIEW_SIZES) {
    const original = await env.MEDIA_FILES.get(key);
    if (!original) throw new Error(`the bucket has no ${key}`);
    const img = await env.IMAGES.input(original.body).transform(opts).output({ format: 'image/jpeg', quality });
    await env.MEDIA_FILES.put(previewKey(id, size), img.response().body, { httpMetadata: { contentType: 'image/jpeg' } });
  }
}

/** The website's ask, checked: an original in the bucket and the id its copies go under */
export function previewAsk(body) {
  const key = String(body?.key || '');
  const id = String(body?.id || '');
  if (!/^originals\/\d{4}\/\d{2}\/[a-z0-9]+\/[^/]+$/.test(key) || !/^[a-z0-9]{4,40}$/.test(id) || !key.includes(`/${id}/`)) return null;
  return { key, id };
}
