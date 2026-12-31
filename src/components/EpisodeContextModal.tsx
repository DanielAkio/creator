import { useEffect, useState } from "react";
import { Check, Gamepad2, Settings2 } from "lucide-react";
import { api } from "../lib/tauri";
import type { SeriesProfile } from "../types";
import { Modal } from "./Modal";

interface EpisodeContextModalProps {
  open: boolean;
  onClose: () => void;
  series: SeriesProfile[];
  selectedSeriesId: string;
  episodeNumber: number | null;
  onApply: (seriesId: string, episodeNumber: number | null) => void;
  onManageSeries: () => void;
}

export function EpisodeContextModal({
  open,
  onClose,
  series,
  selectedSeriesId,
  episodeNumber,
  onApply,
  onManageSeries,
}: EpisodeContextModalProps) {
  const [draftSeriesId, setDraftSeriesId] = useState(selectedSeriesId);
  const [draftEpisode, setDraftEpisode] = useState<string>(
    episodeNumber ? String(episodeNumber) : ""
  );

  useEffect(() => {
    if (open) {
      setDraftSeriesId(selectedSeriesId);
      setDraftEpisode(episodeNumber ? String(episodeNumber) : "");
    }
  }, [open, selectedSeriesId, episodeNumber]);

  const parsedEp = parseInt(draftEpisode.trim(), 10);
  const validEp = Number.isFinite(parsedEp) && parsedEp >= 1 ? parsedEp : null;
  const needsEp = Boolean(draftSeriesId) && validEp === null;

  const handleConfirm = () => {
    if (needsEp) return;
    onApply(draftSeriesId, draftSeriesId ? validEp : null);
    onClose();
  };

  const footer = (
    <div className="flex flex-wrap items-center justify-between gap-2">
      <button
        type="button"
        onClick={() => {
          onClose();
          onManageSeries();
        }}
        className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-700 bg-zinc-800 px-3 py-1.5 text-xs font-medium text-zinc-200 hover:bg-zinc-700"
      >
        <Settings2 className="h-3.5 w-3.5" />
        Gerenciar séries
      </button>

      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={onClose}
          className="rounded-lg border border-zinc-700 bg-zinc-800 px-3.5 py-1.5 text-xs font-medium text-zinc-200 hover:bg-zinc-700"
        >
          Cancelar
        </button>
        <button
          type="button"
          onClick={handleConfirm}
          disabled={needsEp}
          className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-4 py-1.5 text-xs font-semibold text-white hover:bg-indigo-500 disabled:opacity-50"
        >
          <Check className="h-3.5 w-3.5" />
          Aplicar
        </button>
      </div>
    </div>
  );

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Série e Episódio"
      subtitle="Defina a série e o número do episódio deste vídeo"
      size="md"
      footer={footer}
    >
      <div className="space-y-4">
        <div className="space-y-2">
          <div className="text-xs font-medium text-zinc-300">Série</div>
          <div className="max-h-64 space-y-1.5 overflow-y-auto pr-1">
            <button
              type="button"
              onClick={() => setDraftSeriesId("")}
              className={`flex w-full items-center justify-between gap-2 rounded-xl border px-3 py-2.5 text-left transition ${
                draftSeriesId === ""
                  ? "border-emerald-500 bg-emerald-950/20"
                  : "border-zinc-800 bg-zinc-950/60 hover:border-zinc-700"
              }`}
            >
              <span className="flex items-center gap-2.5">
                <Gamepad2
                  className={`h-4 w-4 ${
                    draftSeriesId === "" ? "text-emerald-400" : "text-zinc-500"
                  }`}
                />
                <span className="text-xs font-medium text-white">Sem série (vídeo avulso)</span>
              </span>
              {draftSeriesId === "" && <span className="h-2 w-2 rounded-full bg-emerald-400" />}
            </button>

            {series.map((item) => {
              const active = draftSeriesId === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setDraftSeriesId(item.id)}
                  className={`flex w-full items-center justify-between gap-2 rounded-xl border px-3 py-2 text-left transition ${
                    active
                      ? "border-emerald-500 bg-emerald-950/20"
                      : "border-zinc-800 bg-zinc-950/60 hover:border-zinc-700"
                  }`}
                >
                  <span className="flex min-w-0 items-center gap-2.5">
                    {item.cover_path ? (
                      <img
                        src={api.toAssetUrl(item.cover_path)}
                        alt={item.game_name}
                        className="h-8 w-8 shrink-0 rounded-md border border-zinc-700 object-cover"
                      />
                    ) : (
                      <Gamepad2
                        className={`h-4 w-4 shrink-0 ${
                          active ? "text-emerald-400" : "text-indigo-400"
                        }`}
                      />
                    )}
                    <span className="truncate text-xs font-medium text-white">
                      {item.game_name}
                    </span>
                  </span>
                  {active && <span className="h-2 w-2 shrink-0 rounded-full bg-emerald-400" />}
                </button>
              );
            })}
          </div>
        </div>

        {draftSeriesId && (
          <div className="space-y-1.5">
            <label className="text-xs font-medium text-zinc-300">
              Número do Episódio (obrigatório)
            </label>
            <div className="flex items-center gap-2">
              <div
                className={`flex items-center gap-2 rounded-lg border px-3 py-2 ${
                  needsEp
                    ? "border-amber-500/70 bg-amber-950/20"
                    : "border-zinc-700 bg-zinc-950"
                }`}
              >
                <span className={needsEp ? "text-xs font-semibold text-amber-300" : "text-xs text-zinc-400"}>
                  Ep #
                </span>
                <input
                  type="number"
                  min={1}
                  autoFocus
                  value={draftEpisode}
                  onChange={(e) => setDraftEpisode(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !needsEp) {
                      e.preventDefault();
                      handleConfirm();
                    }
                  }}
                  placeholder="Ex: 1"
                  className="w-24 bg-transparent text-sm font-semibold text-white placeholder:text-zinc-500 focus:outline-none"
                />
              </div>
              {needsEp && (
                <span className="text-xs text-amber-300">
                  Informe um número válido (1 ou maior).
                </span>
              )}
            </div>
          </div>
        )}
      </div>
    </Modal>
  );
}
