import { useState } from 'react';
import styles from './Avatar.module.css';

export function Avatar({ src, name, size = 36, className = '' }: {
  src?: string | null;
  name: string;
  size?: number;
  className?: string;
}) {
  const [failedSource, setFailedSource] = useState<string>();
  const imageUrl = src?.startsWith('/users/avatars/') ? `/api${src}` : src;
  return (
    <span className={`${styles.avatar} ${className}`} style={{ width: size, height: size }} role="img" aria-label={`Аватар ${name}`}>
      {imageUrl && failedSource !== imageUrl
        ? <img src={imageUrl} alt="" onError={() => setFailedSource(imageUrl)} />
        : <span>{name.slice(0, 2).toUpperCase()}</span>}
    </span>
  );
}
