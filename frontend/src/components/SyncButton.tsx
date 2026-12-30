import { RefreshCw } from "lucide-react";

interface SyncButtonProps {
  syncing: boolean;
  onSync: () => void;
}

export function SyncButton({ syncing, onSync }: SyncButtonProps) {
  return (
    <button
      type="button"
      className="btn btn-secondary btn-sm"
      disabled={syncing}
      onClick={onSync}
      aria-label="Sync Garmin data"
    >
      <RefreshCw size={14} strokeWidth={1.75} className={syncing ? "spin" : ""} />
      <span>{syncing ? "Syncing" : "Sync"}</span>
    </button>
  );
}
