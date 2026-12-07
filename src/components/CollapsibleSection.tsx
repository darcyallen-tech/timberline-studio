import { useState, type ReactNode } from 'react';

const KEY = 'rs.sections.v1';

function readAll(): Record<string, boolean> {
  try {
    const raw = localStorage.getItem(KEY);
    const v = raw ? (JSON.parse(raw) as unknown) : null;
    return v && typeof v === 'object' ? (v as Record<string, boolean>) : {};
  } catch {
    return {};
  }
}

/**
 * Collapsible controls section: same <details>/<summary> chevron header as the Mapping section.
 * Open/closed state is remembered per id in localStorage.
 */
export default function CollapsibleSection({
  id,
  title,
  defaultOpen = false,
  children,
}: {
  id: string;
  title: ReactNode;
  defaultOpen?: boolean;
  children: ReactNode;
}) {
  const [open, setOpen] = useState<boolean>(() => {
    const v = readAll()[id];
    return typeof v === 'boolean' ? v : defaultOpen;
  });
  return (
    <details
      className="tp-section ctl-section"
      open={open}
      onToggle={(e) => {
        const now = (e.currentTarget as HTMLDetailsElement).open;
        if (now === open) return;
        setOpen(now);
        try {
          localStorage.setItem(KEY, JSON.stringify({ ...readAll(), [id]: now }));
        } catch {
          /* storage unavailable: state just isn't remembered */
        }
      }}
    >
      <summary className="section-title">{title}</summary>
      <div className="ctl-section-body">{children}</div>
    </details>
  );
}
