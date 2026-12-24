/** A window over the graphics area that leaves the app usable (Measure, Mass Properties):
 * dragged by its title bar, kept inside the graphics area. */
import { useRef, useState, type HTMLAttributes, type ReactNode } from "react";
import { Icon } from "./icons";

export function FloatingPanel({ title, icon, className, tools, onClose, children, ...rest }: { title: ReactNode; icon: string; className: string; tools?: ReactNode; onClose: () => void } & Omit<HTMLAttributes<HTMLDivElement>, "title">) {
  const box = useRef<HTMLDivElement>(null);
  const [at, setAt] = useState<{ x: number; y: number } | null>(null);
  const grab = useRef<{ dx: number; dy: number } | null>(null);
  return (
    <div {...rest} ref={box} className={`floating ${className}`} style={at ? { left: at.x, top: at.y, right: "auto" } : undefined}>
      <div
        className="floating-head"
        onPointerDown={(e) => {
          if (e.button !== 0 || (e.target as HTMLElement).closest("button")) return;
          const r = box.current!.getBoundingClientRect();
          grab.current = { dx: e.clientX - r.left, dy: e.clientY - r.top };
          e.currentTarget.setPointerCapture(e.pointerId);
        }}
        onPointerMove={(e) => {
          const g = grab.current;
          const host = box.current?.offsetParent?.getBoundingClientRect();
          if (!g || !host) return;
          const x = Math.min(Math.max(0, e.clientX - g.dx - host.left), Math.max(0, host.width - 60));
          const y = Math.min(Math.max(0, e.clientY - g.dy - host.top), Math.max(0, host.height - 26));
          setAt({ x, y });
        }}
        onPointerUp={() => (grab.current = null)}
      >
        <Icon name={icon} size={16} /> <span className="floating-title">{title}</span>
        {tools}
        <button title="Close" onClick={onClose}>
          ✕
        </button>
      </div>
      {children}
    </div>
  );
}
