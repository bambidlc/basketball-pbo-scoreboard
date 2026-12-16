import { useEffect, useRef, useState, type DragEvent } from "react";
import { Camera, CloudUpload, Eye, FileCheck2, RotateCw, Trash2, TriangleAlert, Upload, X } from "lucide-react";
import { api } from "../api";
import { dismissUpload, queueUpload, retryUploads, uploadKey, useUpload, type UploadOwner } from "../uploads";
import { Spinner, toast } from "./ui";

type Props = {
  owner: UploadOwner;
  recordId?: number;
  field: string;
  label: string;
  hint: string;
  fileName?: string;
  accept?: string;
  error?: boolean;
  disabled?: boolean;
  /** Called before uploading when the record must be saved first; returns the id. */
  ensureSaved?: () => Promise<number | undefined>;
  /** The file was removed (uploads that finish are announced through `useUploadDone`). */
  onChange: (name: string) => void;
  preview?: boolean;
  capture?: boolean;
  /** Longest side kept when shrinking a photo (a carnet photo needs less than a certificate). */
  maxSide?: number;
};

const MAX_PICK_BYTES = 25 * 1024 * 1024;

export function FileUpload({ owner, recordId, field, label, hint, fileName, accept = "image/*,application/pdf", error, disabled, ensureSaved, onChange, preview, capture, maxSide }: Props) {
  const input = useRef<HTMLInputElement>(null);
  const [starting, setStarting] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [over, setOver] = useState(false);
  const [version, setVersion] = useState(0);
  const [localPreview, setLocalPreview] = useState("");
  const job = useUpload(recordId ? uploadKey(owner, recordId, field) : "");
  const url = recordId ? `/api/files/${owner}/${recordId}/${field}` : "";

  // A new file arrived for this slot: show it instead of the cached one.
  useEffect(() => setVersion((v) => v + 1), [fileName]);
  useEffect(() => () => void (localPreview && URL.revokeObjectURL(localPreview)), [localPreview]);

  const pick = async (file: File | undefined) => {
    if (!file || disabled) return;
    if (file.size > MAX_PICK_BYTES) {
      toast("Ese archivo es muy grande. Use una foto o un PDF de menos de 8 MB.", "error");
      return;
    }
    if (!/^image\//.test(file.type) && file.type !== "application/pdf" && !/\.(jpe?g|png|webp|heic|heif|pdf)$/i.test(file.name)) {
      toast("Suba una foto (JPG, PNG, HEIC) o un PDF.", "error");
      return;
    }
    setStarting(true);
    try {
      const id = recordId || (await ensureSaved?.());
      if (!id) throw new Error("Guarde primero para poder subir archivos.");
      if (/^image\//.test(file.type)) setLocalPreview(URL.createObjectURL(file));
      await queueUpload({ owner, id, field, label, maxSide }, file);
    } catch (e) {
      toast((e as Error).message, "error");
    } finally {
      setStarting(false);
      if (input.current) input.current.value = "";
    }
  };

  const remove = async () => {
    if (!recordId || !window.confirm("¿Eliminar este archivo?")) return;
    setRemoving(true);
    try {
      await api.del(`/api/files/${owner}/${recordId}/${field}`);
      setLocalPreview("");
      onChange("");
    } catch (e) {
      toast((e as Error).message, "error");
    } finally {
      setRemoving(false);
    }
  };

  const onDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    setOver(false);
    void pick(event.dataTransfer.files?.[0]);
  };

  const busy = starting || removing || job?.status === "preparing" || job?.status === "queued" || job?.status === "uploading";
  const percent = job?.status === "uploading" ? Math.round(job.progress * 100) : 0;
  const isImage = fileName && /\.(jpe?g|png|webp)$/i.test(fileName);
  const thumb = preview && (localPreview || (isImage && url ? `${url}?v=${version}` : ""));

  let status: string = fileName || hint;
  if (starting || job?.status === "preparing") status = "Preparando el archivo…";
  else if (job?.status === "queued") status = "En fila para subir…";
  else if (job?.status === "uploading") status = `Subiendo… ${percent}%`;
  else if (job?.status === "waiting") status = `${job.error || "Esperando conexión"} · guardado en este dispositivo`;
  else if (job?.status === "error") status = job.error || "No se pudo subir";

  const state = job?.status === "error" ? "is-failed" : job?.status === "waiting" ? "is-waiting" : busy ? "is-busy" : fileName ? "is-filled" : "";

  return (
    <div
      className={`upload ${state} ${error && !fileName && !job ? "has-error" : ""} ${over ? "is-over" : ""}`}
      onDragOver={(e) => {
        if (disabled) return;
        e.preventDefault();
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={onDrop}
    >
      <div className="upload__icon">
        {thumb ? (
          <img src={thumb} alt="" />
        ) : busy ? (
          <Spinner />
        ) : job?.status === "error" ? (
          <TriangleAlert />
        ) : job?.status === "waiting" ? (
          <CloudUpload />
        ) : fileName ? (
          <FileCheck2 />
        ) : capture ? (
          <Camera />
        ) : (
          <Upload />
        )}
      </div>
      <div className="upload__text">
        <b>{label}</b>
        <span aria-live="polite">{status}</span>
        {job?.status === "uploading" && (
          <div className="upload__bar" role="progressbar" aria-valuenow={percent} aria-valuemin={0} aria-valuemax={100}>
            <i style={{ width: `${percent}%` }} />
          </div>
        )}
      </div>
      <div className="upload__actions">
        {job?.status === "waiting" && (
          <button className="btn btn--ghost btn--sm" type="button" onClick={() => retryUploads(job.key)}>
            <RotateCw /> Reintentar
          </button>
        )}
        {job?.status === "error" && (
          <button className="icon-btn" type="button" onClick={() => dismissUpload(job.key)} aria-label="Descartar" title="Descartar">
            <X />
          </button>
        )}
        {fileName && url && !job && (
          <a className="icon-btn" href={url} target="_blank" rel="noreferrer" aria-label="Ver archivo" title="Ver">
            <Eye />
          </a>
        )}
        {fileName && !disabled && !job && (
          <button className="icon-btn" type="button" onClick={remove} disabled={removing} aria-label="Eliminar archivo" title="Eliminar">
            <Trash2 />
          </button>
        )}
        {!disabled && job?.status !== "waiting" && (
          <button className="btn btn--ghost btn--sm" type="button" disabled={busy} onClick={() => input.current?.click()}>
            {fileName || job?.status === "error" ? "Cambiar" : "Subir"}
          </button>
        )}
      </div>
      <input ref={input} type="file" accept={accept} hidden onChange={(e) => void pick(e.target.files?.[0])} />
    </div>
  );
}
