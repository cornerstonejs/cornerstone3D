import React from 'react';
import Link from '@docusaurus/Link';
import styles from './styles.module.css';

const icons = {
  humans: (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <circle cx="12" cy="8" r="4" />
      <path d="M4 21c0-4.4 3.6-7 8-7s8 2.6 8 7" />
    </svg>
  ),
  agents: (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <rect x="3" y="4" width="18" height="16" rx="2" />
      <path d="m7 10 3 2-3 2M13 15h4" />
    </svg>
  ),
};

/** Large cards that each open one guide. */
export default function GuideCards({ children }) {
  return <div className={styles.cards}>{children}</div>;
}

export function GuideCard({ to, icon, title, description, action }) {
  return (
    <Link className={styles.card} to={to}>
      <span className={styles.icon}>{icons[icon]}</span>
      <span className={styles.title}>{title}</span>
      <span className={styles.description}>{description}</span>
      <span className={styles.action}>{action} →</span>
    </Link>
  );
}
