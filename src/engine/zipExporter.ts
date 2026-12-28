import JSZip from 'jszip';

export interface ZipEntry {
  fileName: string;
  blob: Blob;
}

export async function downloadAsZip(entries: ZipEntry[], zipBaseName = 'FormatFactory-Audio') {
  if (entries.length === 0) return;

  const zip = new JSZip();
  const usedNames = new Map<string, number>();

  for (const entry of entries) {
    let name = entry.fileName;
    const lower = name.toLowerCase();
    const count = usedNames.get(lower) ?? 0;
    if (count > 0) {
      const dot = name.lastIndexOf('.');
      if (dot > 0) {
        name = `${name.slice(0, dot)} (${count + 1})${name.slice(dot)}`;
      } else {
        name = `${name} (${count + 1})`;
      }
    }
    usedNames.set(lower, count + 1);
    zip.file(name, entry.blob);
  }

  const content = await zip.generateAsync({ type: 'blob' });
  const url = URL.createObjectURL(content);
  const a = document.createElement('a');
  const dateStamp = new Date().toISOString().slice(0, 10);
  a.href = url;
  a.download = `${zipBaseName}-${dateStamp}.zip`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  window.setTimeout(() => URL.revokeObjectURL(url), 5000);
}

export function triggerSingleDownload(url: string, fileName: string) {
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
}
