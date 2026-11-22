import Image from "next/image";

/**
 * Customer-facing loading scene: an aircraft in Drukair colours cruising over
 * Himalayan peaks, clouds drifting past. Pure SVG + CSS keyframes (see
 * globals.css, `.fl-*`), so it also works in server-rendered loading.tsx
 * fallbacks. Motion stops for visitors who ask for reduced motion.
 */

const MOUNTAIN_TILE_FAR =
  "M0 60 L0 38 L30 24 L52 34 L80 12 L104 30 L130 20 L160 36 L190 16 L214 28 L240 10 L268 30 L300 22 L330 36 L360 18 L384 30 L400 38 L400 60 Z";
const MOUNTAIN_TILE_NEAR =
  "M0 60 L0 46 L24 40 L50 48 L78 32 L102 44 L136 36 L160 50 L196 30 L226 46 L252 38 L280 50 L312 34 L344 46 L372 40 L400 46 L400 60 Z";
/** Snow on the three tallest far peaks (repeated in each tile). */
const SNOW = ["M80 12 L72 20 L77 19 L80 22 L84 18 L88 20 Z", "M190 16 L183 23 L188 22 L191 25 L194 21 L197 23 Z", "M240 10 L231 19 L237 18 L240 21 L244 17 L249 19 Z"];

function Mountains({ layer }: { layer: "far" | "near" }) {
  const d = layer === "far" ? MOUNTAIN_TILE_FAR : MOUNTAIN_TILE_NEAR;
  return (
    <svg
      className={`fl-mountains fl-mountains-${layer}`}
      viewBox="0 0 800 60"
      preserveAspectRatio="none"
      aria-hidden
    >
      {[0, 400].map((x) => (
        <g key={x} transform={`translate(${x} 0)`}>
          <path d={d} />
          {layer === "far" ? SNOW.map((s) => <path key={s} d={s} className="fl-snow" />) : null}
        </g>
      ))}
    </svg>
  );
}

function Cloud({ className }: { className: string }) {
  return (
    <svg className={`fl-cloud ${className}`} viewBox="0 0 64 24" aria-hidden>
      <path d="M10 22 C2 22 2 13 10 13 C11 6 21 4 25 10 C28 3 41 3 43 11 C50 9 56 14 54 19 C60 19 60 22 56 22 Z" />
    </svg>
  );
}

/** Side view of a narrow-body jet, nose to the right. */
function Aircraft() {
  return (
    <svg className="fl-plane" viewBox="0 0 120 40" aria-hidden>
      {/* contrail */}
      <path className="fl-trail" d="M-60 21 L4 21" />
      {/* tail fin and stabiliser */}
      <path d="M14 16 L5 2 L15 2 L29 16 Z" fill="#E8590C" />
      <path d="M8 4 L12 4 L20 13 L16 13 Z" fill="#FACD17" opacity="0.9" />
      <path d="M11 22 L2 27 L16 26 Z" fill="#1A3781" />
      {/* fuselage */}
      <path
        d="M6 22 C6 18 10 16 16 16 L96 16 C106 16 114 19 118 22 C114 25 106 27 96 27 L16 27 C10 27 6 25 6 22 Z"
        fill="#ffffff"
        stroke="#1A3781"
        strokeWidth="1.1"
      />
      {/* belly and cheatline in the brand colours */}
      <path d="M16 24.6 L104 24.6 C100 26.3 98 26.6 96 26.6 L16 26.6 C12 26.6 9 25.6 8 24.6 Z" fill="#1A3781" opacity="0.92" />
      <path d="M12 23.2 L108 23.2" stroke="#E8590C" strokeWidth="1" />
      {/* windows */}
      {Array.from({ length: 14 }, (_, i) => (
        <circle key={i} cx={30 + i * 4.8} cy={20} r={0.95} fill="#1A3781" />
      ))}
      <path d="M103 18.2 L110 20.6 L103 20.8 Z" fill="#1A3781" />
      {/* wing and engine */}
      <path d="M48 23 L70 23 L47 36 L39 36 Z" fill="#C9D3EA" stroke="#1A3781" strokeWidth="0.8" />
      <ellipse cx="57" cy="29.5" rx="6.5" ry="2.6" fill="#1A3781" />
    </svg>
  );
}

export function FlightScene() {
  return (
    <div className="fl-scene" aria-hidden>
      <span className="fl-sun" />
      <Cloud className="fl-cloud-1" />
      <Cloud className="fl-cloud-2" />
      <Cloud className="fl-cloud-3" />
      <Mountains layer="far" />
      <Mountains layer="near" />
      <div className="fl-plane-wrap">
        <Aircraft />
      </div>
    </div>
  );
}

/** Scene + brand marks + message, used by the overlay and loading pages. */
export function FlightLoader({ label, hint }: { label: string; hint?: string }) {
  return (
    <div className="w-full max-w-sm overflow-hidden rounded-[1.25rem] border border-line bg-white shadow-[0_24px_60px_rgba(15,23,42,0.18)]">
      <FlightScene />
      <div className="px-6 pb-6 pt-4 text-center">
        <div className="mb-3 flex items-center justify-center gap-3" aria-hidden>
          <Image src="/loogo.png" alt="" width={30} height={30} className="size-[30px]" />
          <span className="h-5 w-px bg-line" />
          <Image src="/drukair_logo.png" alt="" width={68} height={31} className="h-[31px] w-auto" />
        </div>
        <p className="font-[family-name:var(--font-syne)] text-lg font-semibold tracking-tight text-accent-deep">
          {label}
        </p>
        <p className="mt-1 text-sm text-muted">{hint ?? "This usually takes just a few seconds."}</p>
      </div>
    </div>
  );
}
