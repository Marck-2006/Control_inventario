export interface CompressImageOptions {
  /** Dimensión máxima (ancho o alto) en píxeles. Por defecto 500px. */
  maxDimension?: number;
  /** Calidad de compresión entre 0 y 1. Por defecto 0.78. */
  quality?: number;
}

function supportsWebP(): boolean {
  const canvas = document.createElement('canvas');
  if (!canvas.getContext) return false;
  return canvas.toDataURL('image/webp').startsWith('data:image/webp');
}

function loadImage(file: Blob): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const objectUrl = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(objectUrl);
      resolve(img);
    };
    img.onerror = (err) => {
      URL.revokeObjectURL(objectUrl);
      reject(err);
    };
    img.src = objectUrl;
  });
}

/**
 * Comprime una imagen en el cliente usando Canvas API.
 * Redimensiona manteniendo proporción (máx 500px) y exporta a WebP (fallback JPEG).
 */
export async function compressImageToBase64(
  file: File | Blob,
  options: CompressImageOptions = {}
): Promise<string> {
  const { maxDimension = 500, quality = 0.78 } = options;
  const img = await loadImage(file);

  let { width, height } = img;
  if (width > maxDimension || height > maxDimension) {
    if (width >= height) {
      height = Math.round((height * maxDimension) / width);
      width = maxDimension;
    } else {
      width = Math.round((width * maxDimension) / height);
      height = maxDimension;
    }
  }

  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, width);
  canvas.height = Math.max(1, height);

  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('No se pudo inicializar el contexto Canvas 2D.');
  }

  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);

  const mimeType = supportsWebP() ? 'image/webp' : 'image/jpeg';
  return canvas.toDataURL(mimeType, quality);
}

/**
 * Comprime múltiples imágenes en paralelo.
 */
export async function compressImagesToBase64(
  files: FileList | File[],
  options: CompressImageOptions = {}
): Promise<string[]> {
  const list = Array.from(files).filter((f) => f.type.startsWith('image/'));
  return Promise.all(list.map((file) => compressImageToBase64(file, options)));
}
