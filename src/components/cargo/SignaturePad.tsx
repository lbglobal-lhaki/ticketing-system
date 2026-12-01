"use client";

import { useCallback, useEffect, useId, useRef, useState } from "react";

const WIDTH = 560;
const HEIGHT = 170;
const INK = "#0f172a";

/**
 * Signature capture for the customs declaration.
 *
 * "Draw" works with a finger, pen or mouse; "Type" renders the typed name in a
 * handwriting-style font, so the declaration can also be signed with only a
 * keyboard. Either way the result is a PNG data URL in a hidden input
 * (`name`), which the server checks before storing.
 */
export function SignaturePad({
  name,
  error,
  defaultTypedName = "",
}: {
  name: string;
  error?: string;
  defaultTypedName?: string;
}) {
  const id = useId();
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const drawing = useRef(false);
  const last = useRef<{ x: number; y: number } | null>(null);
  const [mode, setMode] = useState<"draw" | "type">("draw");
  const [dataUrl, setDataUrl] = useState("");
  const [hasInk, setHasInk] = useState(false);
  const [typed, setTyped] = useState(defaultTypedName);

  const ctx = useCallback(() => {
    const canvas = canvasRef.current;
    const c = canvas?.getContext("2d");
    return canvas && c ? { canvas, c } : null;
  }, []);

  /** Crisp lines on high-density screens: size the bitmap by devicePixelRatio. */
  const prepareCanvas = useCallback(() => {
    const got = ctx();
    if (!got) return;
    const ratio = Math.min(3, Math.max(1, window.devicePixelRatio || 1));
    got.canvas.width = WIDTH * ratio;
    got.canvas.height = HEIGHT * ratio;
    got.c.setTransform(ratio, 0, 0, ratio, 0, 0);
    got.c.clearRect(0, 0, WIDTH, HEIGHT);
    got.c.lineCap = "round";
    got.c.lineJoin = "round";
    got.c.strokeStyle = INK;
    got.c.fillStyle = INK;
    got.c.lineWidth = 2.4;
  }, [ctx]);

  useEffect(() => {
    prepareCanvas();
  }, [prepareCanvas]);

  function clearAll() {
    prepareCanvas();
    setHasInk(false);
    setDataUrl("");
  }

  /** Typed signature: the name in a handwriting-style font. */
  function renderTyped(text: string) {
    prepareCanvas();
    const got = ctx();
    const name = text.trim();
    if (!got || !name) {
      setHasInk(false);
      setDataUrl("");
      return;
    }
    const { canvas, c } = got;
    let size = 46;
    do {
      c.font = `italic ${size}px "Segoe Script", "Brush Script MT", "Lucida Handwriting", cursive`;
      size -= 2;
    } while (c.measureText(name).width > WIDTH - 40 && size > 16);
    c.textBaseline = "middle";
    c.fillText(name, 20, HEIGHT / 2);
    setHasInk(true);
    setDataUrl(canvas.toDataURL("image/png"));
  }

  function point(e: React.PointerEvent<HTMLCanvasElement>) {
    const rect = e.currentTarget.getBoundingClientRect();
    return {
      x: ((e.clientX - rect.left) / rect.width) * WIDTH,
      y: ((e.clientY - rect.top) / rect.height) * HEIGHT,
    };
  }

  function onDown(e: React.PointerEvent<HTMLCanvasElement>) {
    if (mode !== "draw") return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    drawing.current = true;
    const p = point(e);
    last.current = p;
    const got = ctx();
    if (got) {
      // A tap leaves a dot.
      got.c.beginPath();
      got.c.arc(p.x, p.y, 1.2, 0, Math.PI * 2);
      got.c.fill();
    }
  }
  function onMove(e: React.PointerEvent<HTMLCanvasElement>) {
    if (!drawing.current || mode !== "draw") return;
    const got = ctx();
    const from = last.current;
    if (!got || !from) return;
    const p = point(e);
    got.c.beginPath();
    got.c.moveTo(from.x, from.y);
    got.c.lineTo(p.x, p.y);
    got.c.stroke();
    last.current = p;
    if (!hasInk) setHasInk(true);
  }
  function onUp() {
    if (!drawing.current) return;
    drawing.current = false;
    last.current = null;
    const got = ctx();
    if (got) {
      setHasInk(true);
      setDataUrl(got.canvas.toDataURL("image/png"));
    }
  }

  function switchTo(next: "draw" | "type") {
    if (next === mode) return;
    setMode(next);
    if (next === "type") renderTyped(typed);
    else clearAll();
  }

  const hintId = `${id}-hint`;
  const errorId = `${id}-error`;

  return (
    <div data-field-key="signatureDataUrl">
      <div role="group" aria-label="How to sign" className="inline-flex gap-1 rounded-full border border-line bg-white p-1">
        {(["draw", "type"] as const).map((m) => (
          <button
            key={m}
            type="button"
            aria-pressed={mode === m}
            onClick={() => switchTo(m)}
            className={`rounded-full px-4 py-1.5 text-sm font-medium transition ${
              mode === m ? "bg-accent-deep text-white" : "text-muted hover:text-foreground"
            }`}
          >
            {m === "draw" ? "Draw signature" : "Type signature"}
          </button>
        ))}
      </div>

      {mode === "type" ? (
        <label className="mt-3 block text-sm">
          <span className="font-medium text-foreground">Type your full name to sign</span>
          <input
            value={typed}
            onChange={(e) => {
              setTyped(e.target.value);
              renderTyped(e.target.value);
            }}
            maxLength={80}
            autoComplete="name"
            aria-describedby={hintId}
            className="mt-1.5 w-full rounded-lg border border-line bg-white px-3.5 py-3 text-sm outline-none focus-visible:border-accent focus-visible:ring-2 focus-visible:ring-accent/35"
          />
        </label>
      ) : null}

      <div
        className={`relative mt-3 overflow-hidden rounded-xl border-2 bg-white ${
          error ? "border-red-400" : hasInk ? "border-accent/50" : "border-dashed border-line"
        }`}
      >
        <canvas
          ref={canvasRef}
          role="img"
          aria-label={hasInk ? "Your signature" : "Signature box — draw your signature here"}
          aria-describedby={`${hintId}${error ? ` ${errorId}` : ""}`}
          onPointerDown={onDown}
          onPointerMove={onMove}
          onPointerUp={onUp}
          onPointerCancel={onUp}
          onPointerLeave={onUp}
          className={`block h-auto w-full ${mode === "draw" ? "cursor-crosshair touch-none" : ""}`}
          style={{ aspectRatio: `${WIDTH} / ${HEIGHT}` }}
        />
        <div aria-hidden className="pointer-events-none absolute inset-x-5 bottom-8 border-b border-line" />
        {!hasInk ? (
          <p aria-hidden className="pointer-events-none absolute inset-0 flex items-center justify-center text-sm text-muted">
            {mode === "draw" ? "Sign here with your finger, pen or mouse" : "Your typed name appears here"}
          </p>
        ) : null}
      </div>

      <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
        <p id={hintId} className="text-xs text-muted">
          {mode === "draw"
            ? "Keyboard users can choose “Type signature” instead."
            : "Your typed name is used as your signature on the declaration."}
        </p>
        <button
          type="button"
          onClick={() => {
            clearAll();
            setTyped("");
          }}
          disabled={!hasInk}
          className="text-sm font-semibold text-accent underline-offset-2 hover:underline disabled:cursor-not-allowed disabled:opacity-40"
        >
          Clear signature
        </button>
      </div>
      <input type="hidden" name={name} value={dataUrl} />
      {error ? (
        <p id={errorId} role="alert" className="mt-1.5 text-sm font-medium text-red-700">
          {error}
        </p>
      ) : null}
    </div>
  );
}
