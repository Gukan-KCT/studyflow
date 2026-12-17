export function formatBytes(bytes) {
  if (bytes == null) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function formatDate(iso) {
  if (!iso) return '';
  return new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
}

export const DOC_TYPE_META = {
  pdf: { label: 'PDF', color: 'text-rose-500' },
  docx: { label: 'DOCX', color: 'text-blue-500' },
  pptx: { label: 'PPTX', color: 'text-orange-500' },
  txt: { label: 'TXT', color: 'text-slate-500' },
  md: { label: 'MD', color: 'text-slate-500' },
  png: { label: 'PNG', color: 'text-violet-500' },
  jpg: { label: 'JPG', color: 'text-violet-500' },
  jpeg: { label: 'JPG', color: 'text-violet-500' },
  webp: { label: 'WebP', color: 'text-violet-500' },
};

export const isImageType = (fileExt) => ['png', 'jpg', 'jpeg', 'webp'].includes(fileExt);

/** Short human label for units stored in pageCount (pages vs slides). */
export function unitLabel(fileExt) {
  return fileExt === 'pptx' ? 'slide' : 'page';
}
//
