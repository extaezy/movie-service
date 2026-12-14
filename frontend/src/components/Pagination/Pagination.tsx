import { useState } from 'react';
import type { FormEvent } from 'react';
import styles from './Pagination.module.css';

export function Pagination({ page, totalPages, onChange }: {
  page: number;
  totalPages: number;
  onChange: (page: number) => void;
}) {
  const [pageInput, setPageInput] = useState('');
  if (totalPages < 1) return null;
  const start = Math.max(1, Math.min(page - 4, totalPages - 9));
  const pages = Array.from({ length: Math.min(10, totalPages) }, (_, index) => start + index);
  const targetPage = Number(pageInput.trim());
  const canJump = /^\d+$/.test(pageInput.trim()) && targetPage >= 1 && targetPage <= totalPages;

  const jumpToPage = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!canJump) return;
    setPageInput('');
    if (targetPage !== page) onChange(targetPage);
  };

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
      {totalPages > 1 && (
        <form className={styles.jumpForm} onSubmit={jumpToPage} autoComplete="off">
          <input
            type="text"
            inputMode="numeric"
            autoComplete="off"
            aria-label="Номер страницы"
            placeholder="№ страницы"
            value={pageInput}
            onChange={(event) => setPageInput(event.target.value)}
          />
          <button type="submit" disabled={!canJump}>Перейти</button>
        </form>
      )}
    </nav>
  );
}
