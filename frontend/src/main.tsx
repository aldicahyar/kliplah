import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./styles/global.css";
import "./styles/animationPicker.css";
import "./styles/editorAudio.css";
import "./styles/stylePresets.css";
import "./styles/notice.css";
import "./styles/clipGroup.css";
import "./styles/sourceLabel.css";
import "./styles/cover.css";
import "./styles/bumper.css";
import "./styles/keyword.css";
import "./styles/split.css";
import { App } from "./App";
import {
  applyThemeClass,
  getSystemPrefersLight,
  readThemePreference,
  resolveTheme,
} from "./lib/theme";

applyThemeClass(resolveTheme(readThemePreference(), getSystemPrefersLight()));

const rootElement = document.getElementById("root");
if (!rootElement) {
  throw new Error("Root element #root not found");
}

createRoot(rootElement).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
