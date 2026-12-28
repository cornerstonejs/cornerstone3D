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

/** Points the way the hint goes: forward to the later version, or back. */
function Arrow({ back }) {
  return (
    <svg
      className={styles.arrow}
      viewBox="0 0 16 16"
      aria-hidden="true"
      focusable="false"
    >
      <path d={back ? 'M13 8H3.5M7.5 4 3.5 8l4 4' : 'M3 8h9.5M8.5 4l4 4-4 4'} />
    </svg>
  );
}

/**
 * A figure that compares two versions, one picture at a time, chosen by the
 * reader. Two tabs on top of the picture name the versions; the selected tab
 * takes the picture's own colours, so it also labels the picture. A button
 * under the caption leads to the other version. It opens on the before state
 * and never changes on its own: no autoplay, no timers.
 *
 * Pass the two states as `<BeforeAfter.Before>` and `<BeforeAfter.After>`
 * children (Markdown works inside them), or as the `before` and `after` props.
 *
 * Pass `aspectRatio`, the width / height of the two pictures as their SVG
 * gives it (for example `"680 / 340"`). Markdown pictures load lazily and
 * have no size until then, so without it the figure grows when they load and
 * the page jumps. A loaded picture keeps its own ratio.
 */
export default function BeforeAfter({
  title,
  aspectRatio,
  beforeLabel = 'before',
  afterLabel = 'after',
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
  const tabs = useRef({});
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
  const other = active === 'before' ? 'after' : 'before';

  const titleId = `${id}-title`;
  const tabId = (state) => `${id}-tab-${state}`;
  const panelId = (state) => `${id}-panel-${state}`;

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
    tabs.current[state]?.focus();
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
      {title && (
        <div id={titleId} className={styles.title}>
          {title}
        </div>
      )}

      <div className={styles.stage}>
        <div
          role="tablist"
          aria-label={`Compare ${beforeTag} and ${afterTag}`}
          className={styles.tabs}
          onKeyDown={onKeyDown}
        >
          {STATES.map((state) => (
            <button
              key={state}
              ref={(node) => {
                tabs.current[state] = node;
              }}
              id={tabId(state)}
              type="button"
              role="tab"
              className={cx(styles.tab, styles[state])}
              aria-selected={active === state}
              aria-controls={panelId(state)}
              tabIndex={active === state ? 0 : -1}
              onClick={() => select(state)}
            >
              <span className={styles.version}>{tags[state]}</span>
              <span className={styles.role}>{labels[state]}</span>
            </button>
          ))}
        </div>

        <div
          className={styles.panels}
          style={
            aspectRatio ? { '--ba-picture-ratio': aspectRatio } : undefined
          }
        >
          {STATES.map((state) => (
            <div
              key={state}
              id={panelId(state)}
              role="tabpanel"
              aria-labelledby={tabId(state)}
              aria-hidden={active !== state}
              tabIndex={active === state ? 0 : undefined}
              className={cx(styles.panel, active === state && styles.active)}
            >
              {content[state]}
            </div>
          ))}
        </div>
      </div>

      <figcaption className={styles.caption}>
        {hasCaption && (
          <span
            className={styles.captionStack}
            aria-live="polite"
            aria-atomic="true"
          >
            {/* Hidden copies of both captions keep the height of the longer
                one, so the page never moves on a switch. */}
            {STATES.map((state) => (
              <span
                key={`size-${state}`}
                className={cx(styles.captionRow, styles.sizer)}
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
          </span>
        )}
        <span className={styles.hintRow}>
          <button
            type="button"
            className={cx(styles.hint, styles[other])}
            aria-controls={panelId(other)}
            onClick={() => select(other)}
          >
            {/* Both labels share one cell, so the button keeps its size. */}
            <span
              className={cx(
                styles.hintLabel,
                active !== 'before' && styles.sizer
              )}
            >
              See {afterTag}
              <Arrow />
            </span>
            <span
              className={cx(
                styles.hintLabel,
                active !== 'after' && styles.sizer
              )}
            >
              <Arrow back />
              Back to {beforeTag}
            </span>
          </button>
        </span>
      </figcaption>
    </figure>
  );
}

BeforeAfter.Before = Before;
BeforeAfter.After = After;

export { Before, After };
