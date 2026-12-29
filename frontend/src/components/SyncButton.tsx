import { RefreshCw } from "lucide-react";

interface SyncButtonProps {
  syncing: boolean;
  onSync: () => void;
}

export function SyncButton({ syncing, onSync }: SyncButtonProps) {
  return (
    <button
      type="button"
      className="btn-sync"
      disabled={syncing}
      onClick={onSync}
      aria-label="Sync Garmin data now"
    >
      <RefreshCw size={14} className={syncing ? "spin" : ""} />
      <span>{syncing ? "Syncing" : "Sync now"}</span>
    </button>
  );
}
