import { describe, expect, test } from "bun:test";
import { es } from "./es";
import { t } from "./index";

describe("i18n", () => {
  test("sin idioma guardado devuelve el inglés tal cual", () => {
    expect(t("Settings")).toBe("Settings");
  });
  test("sustituye variables", () => {
    expect(t("Hello {name}", { name: "Ana" })).toBe("Hello Ana");
  });
  test("las traducciones conservan los marcadores {variable}", () => {
    for (const [en, tr] of Object.entries(es)) {
      const a = (en.match(/\{\w+\}/g) ?? []).sort().join();
      const b = (tr.match(/\{\w+\}/g) ?? []).sort().join();
      expect(b).toBe(a);
    }
  });
});

describe("i18n con idioma español guardado", () => {
  test("t() y tColumn() traducen y las claves sin traducción quedan en inglés", async () => {
    const store: Record<string, string> = { "agetor:locale": "es" };
    (globalThis as any).localStorage = { getItem: (k: string) => store[k] ?? null, setItem: () => {} };
    try {
      // Query distinta para evaluar el módulo de nuevo con el idioma ya guardado.
      // @ts-expect-error la query solo sirve para forzar una evaluación nueva del módulo
      const m = await import("./index.ts?es");
      expect(m.getLocale()).toBe("es");
      expect(m.t("Settings")).toBe("Ajustes");
      expect(m.t("Confirm")).toBe("Confirmar");
      expect(m.t("current branch")).toBe("rama actual");
      expect(m.t("Not translated yet")).toBe("Not translated yet");
      expect(m.tColumn("Review")).toBe("En revisión");
    } finally {
      delete (globalThis as any).localStorage;
    }
  });
});

describe("cobertura de las pantallas principales", () => {
  test("los textos vistos en capturas tienen traducción", () => {
    const vistos = [
      "Waiting for you", "The agent asked you a question", "The agent needs your answer to continue",
      "Conversation", "Changes", "Terminal", "Runs", "Details", "you", "All harnesses", "All repos",
      "Tasks return here when a run needs another go", "Ideas you haven't queued yet", "Needs your attention",
      "Getting started", "{done} of {total}", "Add a project", "Folder", "Files / Folders",
      "Type your own answer", "Space to talk", "Trust these folders for Claude Code?", "Trust", "Don't trust",
      "Answer", "Claude is asking — answer it in the card above (its text box takes a note with an option, or your own answer).",
      "Turned on {names} because it's installed — turn it off in Settings",
    ];
    expect(vistos.filter((k) => !(k in es))).toEqual([]);
  });
});
