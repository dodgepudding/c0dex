import { useEffect, useState } from 'react';
import { ImageOff } from 'lucide-react';
import { safeImageUrl, safeInlineImageData } from '../shared/image-preview';

export default function ChatImage({ path, src, mimeType, alt, className, onZoom, unavailableLabel }: {
  path?: string; src?: string; mimeType?: string; alt?: string; className?: string;
  onZoom: (src: string, alt: string) => void; unavailableLabel: string;
}) {
  const [loaded, setLoaded] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let active = true;
    setLoaded(null); setFailed(false);
    if (path) {
      void window.c0dex.imagePreview(path).then(value => { if (active) { setLoaded(value); setFailed(!value); } }).catch(() => { if (active) setFailed(true); });
    } else {
      const value = src?.startsWith('data:') ? safeInlineImageData(src.slice(src.indexOf(',') + 1), src.slice(5, src.indexOf(';'))) : mimeType && src ? safeInlineImageData(src, mimeType) : safeImageUrl(src);
      if (value) setLoaded(value); else setFailed(true);
    }
    return () => { active = false; };
  }, [path, src, mimeType]);
  const altText = alt?.trim() || 'Image';
  if (failed) return <span className={`chat-image-placeholder ${className ?? ''}`} role="img" aria-label={unavailableLabel}><ImageOff size={18}/><span>{altText}: {unavailableLabel}</span></span>;
  if (!loaded) return <span className={`chat-image-placeholder ${className ?? ''}`} role="status"><span className="image-loading-mark"/><span>{altText}</span></span>;
  return <button type="button" className={`chat-image-button ${className ?? ''}`} title={altText} aria-label={altText} onClick={() => onZoom(loaded, altText)}><img src={loaded} alt={altText} loading="lazy" decoding="async" onError={() => setFailed(true)}/></button>;
}
