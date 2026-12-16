import { useEffect } from "react";
import { CloudUpload, Loader2, RotateCw, WifiOff } from "lucide-react";
import { useConnection, warmUp } from "../api";
import { resumeUploads, retryUploads, useUploads } from "../uploads";

/**
 * Tells the person, in plain words, what the connection is doing, so a slow
 * or lost signal never looks like the portal lost their work. Also shows the
 * documents still on their way up.
 */
export function ConnectionBar() {
  const { online, slow, retrying } = useConnection();
  const uploads = useUploads();

  useEffect(() => {
    warmUp();
    void resumeUploads();
  }, []);

  const moving = uploads.filter((u) => u.status === "uploading" || u.status === "queued" || u.status === "preparing").length;
  const waiting = uploads.filter((u) => u.status === "waiting").length;

  let bar = null;
  if (!online) {
    bar = (
      <div className="conn conn--off" role="status">
        <WifiOff />
        <span>
          <b>Sin conexión.</b> Siga trabajando: todo queda guardado en este dispositivo y se envía solo cuando vuelva la señal.
        </span>
      </div>
    );
  } else if (retrying) {
    bar = (
      <div className="conn conn--slow" role="status">
        <Loader2 className="spin" />
        <span>
          <b>Reconectando…</b> No cierre la página; no se ha perdido nada.
        </span>
      </div>
    );
  } else if (slow) {
    bar = (
      <div className="conn conn--slow" role="status">
        <Loader2 className="spin" />
        <span>
          <b>La conexión está lenta.</b> Seguimos trabajando, espere un momento.
        </span>
      </div>
    );
  }

  return (
    <>
      {bar}
      {(moving > 0 || waiting > 0) && (
        <div className={`upchip${waiting && !moving ? " upchip--wait" : ""}`} role="status">
          {moving > 0 ? <Loader2 className="spin" /> : <CloudUpload />}
          <span>
            {moving > 0
              ? `Subiendo ${moving} ${moving === 1 ? "documento" : "documentos"}…`
              : `${waiting} ${waiting === 1 ? "documento espera" : "documentos esperan"} conexión`}
          </span>
          {waiting > 0 && moving === 0 && online && (
            <button type="button" onClick={() => retryUploads()}>
              <RotateCw /> Reintentar
            </button>
          )}
        </div>
      )}
    </>
  );
}
