import type { ComponentChildren } from 'preact';

/**
 * Chrome for the editors: no title or menu bar, just a small rail that floats over the top of the page.
 * It takes no room of its own, so the document uses the whole pane. The editors render this in place of
 * their own toolbar; the wrapper ignores the pointer except on the rail itself.
 */
export function Floating({
  children,
  align = 'center',
  bottom = false,
  plain = false
}: {
  children: ComponentChildren;
  align?: 'center' | 'end';
  bottom?: boolean | number;
  plain?: boolean;
}) {
  const barePadding = bottom ? '7px 4px 3px' : '2px 4px';

  return (
    <div
      style={{
        position: 'absolute',
        ...(bottom ? { bottom: bottom === true ? 14 : bottom } : { top: 10 }),
        left: 0,
        right: 0,
        zIndex: 30,
        display: 'flex',
        justifyContent: align === 'end' ? 'flex-end' : 'center',
        padding: align === 'end' ? '0 16px' : 0,
        pointerEvents: 'none'
      }}
    >
      {!plain && (
        <style>{`.pengy-float div { background: transparent !important; box-shadow: none !important; border: 0 !important; border-radius: 0 !important; }`}</style>
      )}
      <div
        class="pengy-float"
        style={{
          pointerEvents: 'auto',
          maxWidth: 'calc(100% - 24px)',
          background: 'var(--card)',
          border: '1px solid var(--float-border)',
          borderRadius: 10,
          boxShadow: 'var(--float-shadow)',
          padding: plain ? 2 : barePadding
        }}
      >
        {children}
      </div>
    </div>
  );
}
