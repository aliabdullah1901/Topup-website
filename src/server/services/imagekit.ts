import { getImageKitConfig } from '../config/env.ts';

const ALLOWED_DATA_URL_RX = /^data:(image\/(?:png|jpeg|jpg|webp|gif));base64,([A-Za-z0-9+/=\s]+)$/i;
const MAX_IMAGE_BYTES = 2_500_000;

export interface ImageUploadResult {
  configured: boolean;
  uploaded: boolean;
  url: string | null;
  fileId: string | null;
  provider: 'imagekit' | 'none';
  error?: string;
}

export function validateImageDataUrl(dataUrl: string): { ok: true; mime: string; ext: string; byteLength: number } | { ok: false; error: string } {
  const trimmed = dataUrl.trim();
  const match = ALLOWED_DATA_URL_RX.exec(trimmed);
  if (!match) {
    return { ok: false, error: 'Only PNG, JPG, WebP, or GIF images are allowed.' };
  }
  const mime = match[1].toLowerCase();
  const b64Clean = match[2].replace(/\s+/g, '');
  const approxBytes = Math.floor((b64Clean.length * 3) / 4);
  if (approxBytes <= 0 || approxBytes > MAX_IMAGE_BYTES) {
    return { ok: false, error: 'Image must be smaller than 2.5 MB.' };
  }
  const ext = mime.includes('png') ? 'png' : mime.includes('webp') ? 'webp' : mime.includes('gif') ? 'gif' : 'jpg';
  return { ok: true, mime, ext, byteLength: approxBytes };
}

export function isImageKitConfigured(): boolean {
  return Boolean(getImageKitConfig().privateKey);
}

export async function uploadImageToImageKit(
  dataUrl: string,
  fileNameBase: string,
  folder: string
): Promise<ImageUploadResult> {
  const validation = validateImageDataUrl(dataUrl);
  if (!validation.ok) {
    return { configured: isImageKitConfigured(), uploaded: false, url: null, fileId: null, provider: 'none', error: validation.error };
  }

  const cfg = getImageKitConfig();
  if (!cfg.privateKey) {
    return {
      configured: false,
      uploaded: false,
      url: null,
      fileId: null,
      provider: 'none',
      error: 'IMAGEKIT_PRIVATE_KEY is not set on the server.',
    };
  }

  const safeBase = fileNameBase.toLowerCase().replace(/[^a-z0-9_-]+/g, '-').slice(0, 40) || 'image';
  const fileName = `${safeBase}-${Date.now()}.${validation.ext}`;
  const safeFolder = folder.startsWith('/') ? folder : `/${folder}`;

  const form = new FormData();
  form.append('file', dataUrl.trim());
  form.append('fileName', fileName);
  form.append('folder', safeFolder);
  form.append('useUniqueFileName', 'true');

  const authHeader = `Basic ${Buffer.from(`${cfg.privateKey}:`).toString('base64')}`;

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 20000);
    try {
      const res = await fetch('https://upload.imagekit.io/api/v1/files/upload', {
        method: 'POST',
        headers: { Authorization: authHeader },
        body: form,
        signal: controller.signal,
      });
      const text = await res.text();
      let data: any = null;
      try {
        data = text ? JSON.parse(text) : null;
      } catch {
        data = null;
      }
      if (!res.ok || !data?.url) {
        return {
          configured: true,
          uploaded: false,
          url: null,
          fileId: null,
          provider: 'imagekit',
          error: data?.message || `Image upload failed (HTTP ${res.status}).`,
        };
      }
      return {
        configured: true,
        uploaded: true,
        url: String(data.url),
        fileId: data.fileId ? String(data.fileId) : null,
        provider: 'imagekit',
      };
    } finally {
      clearTimeout(timer);
    }
  } catch (err: any) {
    return {
      configured: true,
      uploaded: false,
      url: null,
      fileId: null,
      provider: 'imagekit',
      error: err?.message || 'ImageKit upload request failed.',
    };
  }
}
