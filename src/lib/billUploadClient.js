/**
 * Compress camera/gallery images in-browser cleanly before uploading to /api/raw-materials/bill
 * so mobile factory uploads succeed quickly and fit well under Vercel payload limits.
 */
export async function compressBillFileIfImage(file) {
  if (!file) throw new Error('No file selected');
  const mime = String(file.type || '').toLowerCase();
  if (mime === 'application/pdf') {
    if (file.size > 4 * 1024 * 1024) {
      throw new Error('PDF file exceeds 4 MB limit.');
    }
    return file;
  }

  if (!mime.startsWith('image/')) {
    throw new Error('Please choose a JPG, PNG, WEBP image or PDF bill.');
  }

  // Small images (< 280 KB) don't need re-encoding
  if (file.size <= 280 * 1024) {
    return file;
  }

  return new Promise((resolve) => {
    const img = new Image();
    const objectUrl = URL.createObjectURL(file);
    img.onload = () => {
      try {
        const maxDim = 1500;
        let { width, height } = img;
        if (width > maxDim || height > maxDim) {
          const ratio = Math.min(maxDim / width, maxDim / height);
          width = Math.max(1, Math.round(width * ratio));
          height = Math.max(1, Math.round(height * ratio));
        }

        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          URL.revokeObjectURL(objectUrl);
          resolve(file);
          return;
        }
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, width, height);
        ctx.drawImage(img, 0, 0, width, height);

        canvas.toBlob(
          (blob) => {
            URL.revokeObjectURL(objectUrl);
            if (!blob || blob.size >= file.size) {
              resolve(file);
              return;
            }
            const baseName = (file.name || 'bill').replace(/\.[^.]+$/, '');
            resolve(new File([blob], `${baseName}.jpg`, { type: 'image/jpeg' }));
          },
          'image/jpeg',
          0.78
        );
      } catch {
        URL.revokeObjectURL(objectUrl);
        resolve(file);
      }
    };
    img.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      resolve(file);
    };
    img.src = objectUrl;
  });
}

export async function uploadMaterialBillFile(file, plant) {
  const prepared = await compressBillFileIfImage(file);
  const fd = new FormData();
  fd.append('file', prepared);
  if (plant) fd.append('plant', plant);

  const res = await fetch('/api/raw-materials/bill', {
    method: 'POST',
    body: fd,
  });
  const data = await res.json();
  if (!res.ok || !data.success) {
    throw new Error(data.error || 'Failed to upload bill image');
  }
  return data;
}
