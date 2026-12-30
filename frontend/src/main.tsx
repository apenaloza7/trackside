import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import "./index.css";
import "./styles/coach-upgrade.css";
import "./styles/thread-drawer.css";
import "./styles/memory-sheet.css";
import "./styles/workout-card.css";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>
);
