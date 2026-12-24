import typography from "@tailwindcss/typography";
import type { Config } from "tailwindcss";

export default {
  content: ["./index.html", "./src/**/*.{ts,tsx}"],
  theme: {
    extend: {
      colors: {
        background: "var(--mv-color-background)",
        surface: "var(--mv-color-surface)",
        elevated: "var(--mv-color-elevated)",
        raised: "var(--mv-color-raised)",
        border: "var(--mv-color-border)",
        edge: "var(--mv-color-edge)",
        text: "var(--mv-color-text)",
        muted: "var(--mv-color-muted)",
        faint: "var(--mv-color-faint)",
        primary: "var(--mv-color-primary)",
        accent: "var(--mv-color-accent)",
        "accent-surface": "var(--mv-color-accent-surface)",
        success: "var(--mv-color-success)",
        warning: "var(--mv-color-warning)",
        danger: "var(--mv-color-danger)",
      },
      fontFamily: {
        sans: "var(--mv-font-sans)",
        display: "var(--mv-font-display)",
        mono: "var(--mv-font-mono)",
      },
      boxShadow: {
        soft: "var(--mv-shadow-soft)",
        pop: "var(--mv-shadow-pop)",
        tip: "var(--mv-shadow-tip)",
      },
    },
  },
  plugins: [typography],
} satisfies Config;
