import React, {
  Children,
  isValidElement,
  useId,
  useRef,
  useState,
} from 'react';
import styles from './styles.module.css';

const STATES = ['before', 'after'];

const KEY_TO_STATE = {
  ArrowLeft: 'before',
  Home: 'before',
  ArrowRight: 'after',
  End: 'after',
};

const cx = (...names) => names.filter(Boolean).join(' ');

/** What the figure shows for the earlier version. */
function Before({ children }) {
  return <>{children}</>;
}
Before.beforeAfterSlot = 'before';

/** What the figure shows for the later version. */
function After({ children }) {
  return <>{children}</>;
}
After.beforeAfterSlot = 'after';

function getSlots(children) {
  const slots = {};
  Children.forEach(children, (child) => {
    const slot = isValidElement(child) && child.type?.beforeAfterSlot;
    if (slot) {
      slots[slot] = child.props.children;
    }
  });
  return slots;
}

/**
 * A figure that shows one of two states, chosen by the reader. It opens on
 * the before state and never changes on its own: no autoplay, no timers.
 *
 * Pass the two states as `<BeforeAfter.Before>` and `<BeforeAfter.After>`
 * children (Markdown works inside them), or as the `before` and `after` props.
 */
export default function BeforeAfter({
  title,
  beforeLabel = 'Before (5.x)',
  afterLabel = 'After (6.0)',
  beforeTag = '5.x',
  afterTag = '6.0',
  beforeCaption,
  afterCaption,
  before,
  after,
  children,
}) {
  const [active, setActive] = useState('before');
  const [changed, setChanged] = useState(false);
  const buttons = useRef({});
  const id = useId();

  const slots = getSlots(children);
  const content = {
    before: slots.before ?? before,
    after: slots.after ?? after,
  };
  const labels = { before: beforeLabel, after: afterLabel };
  const tags = { before: beforeTag, after: afterTag };
  const captions = { before: beforeCaption, after: afterCaption };
  const hasCaption = beforeCaption != null || afterCaption != null;

  const titleId = `${id}-title`;
  const panelId = (state) => `${id}-${state}`;
  const groupLabel =
    typeof title === 'string' && title
      ? `${title}: version comparison`
      : `Compare ${beforeTag} and ${afterTag}`;

  function select(state) {
    if (state !== active) {
      setActive(state);
      setChanged(true);
    }
  }

  function onKeyDown(event) {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) {
      return;
    }
    const state = KEY_TO_STATE[event.key];
    if (!state) {
      return;
    }
    event.preventDefault();
    buttons.current[state]?.focus();
    select(state);
  }

  const renderCaption = (state) => (
    <>
      <span className={cx(styles.pill, styles[state])}>{tags[state]}</span>
      <span className={styles.captionText}>{captions[state]}</span>
    </>
  );

  return (
    <figure
      className={styles.figure}
      aria-labelledby={title ? titleId : undefined}
    >
      <div className={styles.header}>
        {title && (
          <div id={titleId} className={styles.title}>
            {title}
          </div>
        )}
        <div
          role="group"
          aria-label={groupLabel}
          className={styles.toggle}
          onKeyDown={onKeyDown}
        >
          {STATES.map((state) => (
            <button
              key={state}
              ref={(node) => {
                buttons.current[state] = node;
              }}
              type="button"
              className={cx(styles.button, styles[state])}
              aria-pressed={active === state}
              aria-controls={panelId(state)}
              onClick={() => select(state)}
            >
              <span className={styles.dot} aria-hidden="true" />
              {labels[state]}
            </button>
          ))}
        </div>
      </div>

      <div className={styles.stage}>
        {STATES.map((state) => (
          <div
            key={state}
            id={panelId(state)}
            className={cx(styles.panel, active === state && styles.active)}
            aria-hidden={active !== state}
          >
            {content[state]}
          </div>
        ))}
      </div>

      {hasCaption && (
        <figcaption
          className={styles.caption}
          aria-live="polite"
          aria-atomic="true"
        >
          {/* Both captions sit hidden in the same grid cell, so the caption
              keeps the height of the longer one and the page never moves. */}
          {STATES.map((state) => (
            <span
              key={`size-${state}`}
              className={cx(styles.captionRow, styles.captionSizer)}
              aria-hidden="true"
            >
              {renderCaption(state)}
            </span>
          ))}
          <span
            key={active}
            className={cx(styles.captionRow, changed && styles.captionEnter)}
          >
            {renderCaption(active)}
          </span>
        </figcaption>
      )}
    </figure>
  );
}

BeforeAfter.Before = Before;
BeforeAfter.After = After;

export { Before, After };
