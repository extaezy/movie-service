import { useNavigate } from 'react-router-dom';
import type { ListType } from '../../api/lists';
import styles from './Lists.module.css';

const VALID_TYPES: ListType[] = ['watchlist', 'watched', 'favorite'];

const TAB_LABELS: Record<ListType, string> = {
  watchlist: 'Планирую посмотреть',
  watched: 'Просмотрено',
  favorite: 'Любимое',
};

export const ListTabs = ({ currentType }: { currentType: ListType }) => {
  const navigate = useNavigate();
  return (
    <div className={styles.tabsBar}>
      {VALID_TYPES.map((tabType) => (
        <button
          type="button"
          key={tabType}
          className={`${styles.tabBtn} ${currentType === tabType ? styles.activeTab : ''}`}
          onClick={() => navigate(`/lists/${tabType}`)}
        >
          {TAB_LABELS[tabType]}
        </button>
      ))}
    </div>
  );
};
