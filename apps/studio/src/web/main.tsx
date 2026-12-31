import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { createApi } from "./api.js";
import { App } from "./app.js";
import { loadSceneFonts } from "./fonts.js";
import { startTheme } from "./theme.js";
import "./styles.css";
import "./storage.css";
import "./delete-channel.css";
import "./thumbnail.css";
import "./day-list.css";
import "./statistics.css";
import "./phone/index.css";

startTheme();
loadSceneFonts();
createRoot(document.getElementById("root") as HTMLElement).render(
  <StrictMode>
    <App api={createApi()} />
  </StrictMode>,
);
