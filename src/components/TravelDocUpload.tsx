"use client";

import { useId, useRef, useState } from "react";
import {
  TRAVEL_DOC_ACCEPT,
  TRAVEL_DOC_IMAGE_MAX_EDGE,
  TRAVEL_DOC_MAX_BYTES,
  formatBytes,
  type TravelDocKind,
} from "@/lib/travelDocs/rules";

export type UploadedDoc = {
  id: string;
  kind: TravelDocKind;
  fileName: string;
  sizeBytes: number;
  contentType: string;
};

/**
 * Phone photos are often 4–12 MB. Re-encode large images as a JPEG no wider
 * than TRAVEL_DOC_IMAGE_MAX_EDGE — still sharp enough to read a passport —
 * so they fit the upload limit. PDFs and small images go up untouched.
 */
async function prepareFile(file: File): Promise<File> {
  const isImage = /^image\/(jpeg|png|webp)$/.test(file.type);
  if (!isImage || file.size <= 1_500_000) return file;
  try {
    const bitmap = await createImageBitmap(file);
    const scale = Math.min(1, TRAVEL_DOC_IMAGE_MAX_EDGE / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(bitmap.width * scale);
    canvas.height = Math.round(bitmap.height * scale);
    canvas.getContext("2d")?.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    bitmap.close();
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.86));
    if (!blob) return file;
    return new File([blob], file.name.replace(/\.\w+$/, "") + ".jpg", { type: "image/jpeg" });
  } catch {
    return file;
  }
}

function upload(
  fields: Record<string, string>,
  file: File,
  onProgress: (pct: number) => void,
): Promise<UploadedDoc> {
  return new Promise((resolve, reject) => {
    const body = new FormData();
    for (const [k, v] of Object.entries(fields)) body.set(k, v);
    body.set("file", file);
    const xhr = new XMLHttpRequest();
    xhr.open("POST", "/api/travel-documents");
    xhr.responseType = "json";
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) onProgress(Math.round((e.loaded / e.total) * 100));
    };
    xhr.onload = () => {
      const res = xhr.response as { ok?: boolean; doc?: UploadedDoc; error?: string } | null;
      if (xhr.status >= 200 && xhr.status < 300 && res?.ok && res.doc) resolve(res.doc);
      else reject(new Error(res?.error || "The upload failed — please try again"));
    };
    xhr.onerror = () => reject(new Error("The upload failed — check your connection and try again"));
    xhr.send(body);
  });
}

function FileIcon({ pdf }: { pdf: boolean }) {
  return (
    <span aria-hidden className="grid size-10 shrink-0 place-items-center rounded-lg bg-accent/10 text-xs font-bold text-accent-deep">
      {pdf ? "PDF" : "IMG"}
    </span>
  );
}

/**
 * One document slot (passport or visa) for one passenger. Uploads as soon as
 * a file is chosen; the server checks the file and who is uploading.
 */
export function TravelDocUpload({
  label,
  kind,
  fields,
  value,
  onChange,
  deleteQuery = "",
  error,
  fieldKey,
  hint,
  viewHref,
}: {
  label: string;
  kind: TravelDocKind;
  /** Extra form fields for the upload endpoint (scope, quoteId, travellerKey…). */
  fields: Record<string, string>;
  value: UploadedDoc | null;
  onChange: (doc: UploadedDoc | null) => void;
  /** e.g. "?quoteId=…" so a customer can remove their own upload. */
  deleteQuery?: string;
  error?: string;
  /** For scroll-to-error (data-field-key). */
  fieldKey: string;
  hint?: string;
  /** Staff only: open the stored copy (the route checks access and logs it). */
  viewHref?: string;
}) {
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState(0);
  const [problem, setProblem] = useState<string | null>(null);
  const shown = problem ?? error;

  async function choose(file: File | undefined) {
    if (!file) return;
    setProblem(null);
    if (!/\.(jpe?g|png|webp|pdf)$/i.test(file.name) && !/^(image\/(jpeg|png|webp)|application\/pdf)$/.test(file.type)) {
      setProblem("Please choose a photo (JPEG, PNG or WebP) or a PDF");
      return;
    }
    setBusy(true);
    setProgress(0);
    try {
      const prepared = await prepareFile(file);
      if (prepared.size > TRAVEL_DOC_MAX_BYTES) {
        throw new Error("That file is too large — please use a file under 4 MB");
      }
      const doc = await upload({ ...fields, kind }, prepared, setProgress);
      onChange(doc);
    } catch (e) {
      setProblem(e instanceof Error ? e.message : "The upload failed — please try again");
    } finally {
      setBusy(false);
      if (input.current) input.current.value = "";
    }
  }

  async function remove() {
    if (!value) return;
    setBusy(true);
    setProblem(null);
    try {
      const res = await fetch(`/api/travel-documents/${encodeURIComponent(value.id)}${deleteQuery}`, { method: "DELETE" });
      if (!res.ok) throw new Error("Could not remove that file — please try again");
      onChange(null);
    } catch (e) {
      setProblem(e instanceof Error ? e.message : "Could not remove that file");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div data-field-key={fieldKey} className="min-w-0">
      <p className="text-sm font-medium text-foreground">
        {label}
        <span className="text-accent-red"> *</span>
      </p>
      {hint ? <p className="mt-0.5 text-xs text-muted">{hint}</p> : null}

      <input
        ref={input}
        id={id}
        type="file"
        accept={TRAVEL_DOC_ACCEPT}
        className="sr-only"
        aria-describedby={shown ? `${id}-err` : undefined}
        aria-invalid={shown ? true : undefined}
        disabled={busy}
        onChange={(e) => void choose(e.target.files?.[0])}
      />

      {value ? (
        // Wraps: in narrow columns (staff edit window, phones) the buttons
        // drop below the file name instead of overflowing the card.
        <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-2 rounded-xl border border-[color:var(--success)]/40 bg-[color:var(--success)]/5 px-3 py-2.5">
          <div className="flex min-w-[9rem] flex-1 items-center gap-3">
            <FileIcon pdf={value.contentType === "application/pdf"} />
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-medium text-foreground" title={value.fileName}>{value.fileName}</p>
              <p className="whitespace-nowrap text-xs text-muted">
                <span className="font-medium [color:var(--success)]">✓ Uploaded</span> · {formatBytes(value.sizeBytes)}
              </p>
            </div>
          </div>
          <div className="ml-auto flex shrink-0 items-center gap-2">
            {viewHref ? (
              <a
                href={viewHref}
                target="_blank"
                rel="noopener noreferrer"
                className="rounded-lg border border-line bg-white px-3 py-2 text-xs font-semibold text-accent transition hover:border-accent"
              >
                View
              </a>
            ) : null}
            <label
              htmlFor={id}
              className="cursor-pointer rounded-lg border border-line bg-white px-3 py-2 text-xs font-semibold text-accent transition hover:border-accent"
            >
              Replace
            </label>
            <button
              type="button"
              onClick={() => void remove()}
              disabled={busy}
              className="rounded-lg px-2 py-2 text-xs font-semibold text-muted transition hover:text-red-700 disabled:opacity-50"
              aria-label={`Remove ${label.toLowerCase()} ${value.fileName}`}
            >
              Remove
            </button>
          </div>
        </div>
      ) : (
        <label
          htmlFor={id}
          className={`mt-2 flex cursor-pointer flex-col items-center justify-center gap-1 rounded-xl border-2 border-dashed px-4 py-5 text-center transition ${
            shown ? "border-red-300 bg-red-50/50" : "border-line bg-white hover:border-accent/60 hover:bg-accent/5"
          } ${busy ? "pointer-events-none opacity-70" : ""}`}
        >
          <span className="text-sm font-semibold text-accent">{busy ? "Uploading…" : `Upload ${label.toLowerCase()}`}</span>
          <span className="text-xs text-muted">Photo or PDF, up to 4 MB · on a phone you can take a photo</span>
        </label>
      )}

      {busy ? (
        <div className="mt-2" role="status" aria-live="polite">
          <span className="sr-only">Uploading, {progress}%</span>
          <span aria-hidden className="block h-1.5 overflow-hidden rounded-full bg-line">
            <span className="block h-full rounded-full [background-image:var(--grad-card-accent)] transition-[width]" style={{ width: `${Math.max(8, progress)}%` }} />
          </span>
        </div>
      ) : null}

      {shown ? (
        <p id={`${id}-err`} role="alert" className="mt-1.5 text-sm font-medium text-red-700">
          {shown}
        </p>
      ) : null}
    </div>
  );
}
