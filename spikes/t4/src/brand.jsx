import React, { createContext, useContext } from "react";

// Placeholder sandbox brand (made by the agent, no owner input). Scenes read
// colours and fonts from here, never hardcode them (TRD §4.4).
export const SANDBOX_BRAND = {
  colors: {
    bg: "#F4F3EF",
    grid: "#E6E4DE",
    fg: "#16181D",
    muted: "#6B6F78",
    card: "#FFFFFF",
    accent: "#3D5AFE",
    accentSoft: "#DDE3FF",
    warn: "#E5484D",
  },
  font: "Inter, 'Helvetica Neue', 'DejaVu Sans', Arial, sans-serif",
  mono: "'JetBrains Mono', Menlo, 'DejaVu Sans Mono', monospace",
  radius: 28,
};
const BrandContext = createContext(SANDBOX_BRAND);
export const BrandProvider = ({ brand, children }) => (
  <BrandContext.Provider value={brand}>{children}</BrandContext.Provider>
);
export const useBrand = () => useContext(BrandContext);
