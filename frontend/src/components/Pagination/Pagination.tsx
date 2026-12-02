import { useState } from 'react';
import styles from './Pagination.module.css';

export function Pagination({ page, totalPages, onChange }: {
  page: number;
  totalPages: number;
  onChange: (page: number) => void;
}) {
  const [target, setTarget] = useState('');
  const [error, setError] = useState('');
  if (totalPages < 1) return null;
  const start = Math.max(1, Math.min(page - 4, totalPages - 9));
  const pages = Array.from({ length: Math.min(10, totalPages) }, (_, index) => start + index);
  return (
    <nav className={styles.pagination} aria-label="Страницы каталога">
      <div className={styles.buttons}>
        <button type="button" disabled={page <= 1} onClick={() => onChange(page - 1)}>Назад</button>
        {pages.map((number) => (
          <button type="button" key={number} aria-label={`Страница ${number}`} aria-current={number === page ? 'page' : undefined}
            onClick={() => onChange(number)}>{number}</button>
        ))}
        <button type="button" disabled={page >= totalPages} onClick={() => onChange(page + 1)}>Вперёд</button>
      </div>
      <span>Страница {page} из {totalPages}</span>
      <form className={styles.jump} onSubmit={(event) => {
        event.preventDefault();
        const number = Number(target);
        if (!/^\d+$/.test(target) || !Number.isSafeInteger(number) || number < 1 || number > totalPages) {
          setError(`Введите целый номер от 1 до ${totalPages}`);
          return;
        }
        setError('');
        onChange(number);
      }}>
        <label htmlFor="catalog-page-number">Перейти на страницу</label>
        <input id="catalog-page-number" inputMode="numeric" value={target} onChange={(event) => { setTarget(event.target.value); setError(''); }} />
        <button type="submit">Перейти</button>
      </form>
      {error && <span className={styles.error} role="alert">{error}</span>}
    </nav>
  );
}
