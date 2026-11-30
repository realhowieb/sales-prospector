"use client";

import { useEffect, useRef, useState } from "react";

/**
 * Sign with a finger, stylus or mouse. Calls onChange with a PNG data URL (or "" when cleared).
 * Ink is always dark on white, so the signature looks the same in light and dark mode and when printed.
 */
export default function SignaturePad({ onChange, label = "Sign here" }: { onChange: (png: string) => void; label?: string }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const drawing = useRef(false);
  const last = useRef<{ x: number; y: number } | null>(null);
  const [empty, setEmpty] = useState(true);

  useEffect(() => {
    const c = canvas.current!;
    let width = 0;
    const fit = () => {
      const r = c.getBoundingClientRect();
      // Phones fire "resize" when the address bar hides on scroll: only start over if the pad really changed size.
      if (Math.round(r.width) === width) return;
      width = Math.round(r.width);
      const ratio = Math.min(window.devicePixelRatio || 1, 2);
      c.width = Math.round(r.width * ratio);
      c.height = Math.round(r.height * ratio);
      const ctx = c.getContext("2d")!;
      ctx.scale(ratio, ratio);
      ctx.lineCap = "round";
      ctx.lineJoin = "round";
      ctx.strokeStyle = "#111827";
      ctx.lineWidth = 2.4;
      setEmpty(true);
      onChange("");
    };
    fit();
    window.addEventListener("resize", fit);
    return () => window.removeEventListener("resize", fit);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const point = (e: React.PointerEvent) => {
    const r = canvas.current!.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };
  const down = (e: React.PointerEvent) => {
    e.preventDefault();
    canvas.current!.setPointerCapture(e.pointerId);
    drawing.current = true;
    last.current = point(e);
    const ctx = canvas.current!.getContext("2d")!;
    ctx.beginPath();
    ctx.arc(last.current.x, last.current.y, 1.2, 0, Math.PI * 2);
    ctx.fillStyle = "#111827";
    ctx.fill();
  };
  const move = (e: React.PointerEvent) => {
    if (!drawing.current || !last.current) return;
    const p = point(e);
    const ctx = canvas.current!.getContext("2d")!;
    ctx.beginPath();
    ctx.moveTo(last.current.x, last.current.y);
    ctx.lineTo(p.x, p.y);
    ctx.stroke();
    last.current = p;
  };
  const up = () => {
    if (!drawing.current) return;
    drawing.current = false;
    last.current = null;
    setEmpty(false);
    onChange(exportPng(canvas.current!));
  };
  const clear = () => {
    const c = canvas.current!;
    c.getContext("2d")!.clearRect(0, 0, c.width, c.height);
    setEmpty(true);
    onChange("");
  };

  return (
    <div style={{ display: "grid", gap: 6 }}>
      <div className="sig-pad">
        <canvas ref={canvas} role="img" aria-label={label} data-testid="signature-pad"
          onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up} onPointerLeave={up} />
        <div className="sig-line" />
        {empty && <span className="sig-hint">✍️ {label}</span>}
      </div>
      <div><button type="button" className="small ghost" onClick={clear} disabled={empty}>Clear</button></div>
    </div>
  );
}

/** A white-backed PNG, scaled down so it stays small. */
function exportPng(src: HTMLCanvasElement): string {
  const w = Math.min(src.width, 600);
  const h = Math.round(src.height * (w / src.width));
  const out = document.createElement("canvas");
  out.width = w;
  out.height = h;
  const ctx = out.getContext("2d")!;
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, w, h);
  ctx.drawImage(src, 0, 0, w, h);
  return out.toDataURL("image/png");
}
