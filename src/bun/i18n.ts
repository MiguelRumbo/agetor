/**
 * Traducción de los mensajes del core que ve una persona (errores de la API y
 * líneas de estado del transcript). El idioma es la preferencia `locale`
 * (`"en"` por defecto) que el selector de Ajustes guarda en la tabla
 * `preferences`; el CLI la lee por la misma ruta, así que toda la app comparte
 * un idioma. Diccionario en `i18n-es.ts` (ver `docs/i18n.md`).
 *
 * Los eventos persistidos se guardan tal cual se emitieron: una línea de estado
 * ya escrita no cambia al cambiar de idioma, solo las nuevas.
 */
import { makeTranslator, parseLocale } from "../shared/i18n-core.ts";
import { preferences } from "./db-async.ts";
import { esCore } from "./i18n-es.ts";

// La preferencia vive en la base, que desde la sincronización con el upstream
// solo se lee por `db-async.ts` (el hilo principal no abre `db.ts`). `ct()` es
// síncrono, así que el idioma se guarda en memoria: se actualiza al guardar la
// preferencia (`setCoreLocale`, desde la ruta de Ajustes) y se relee en segundo
// plano si tiene más de `REFRESH_MS`.
const REFRESH_MS = 5_000;
let cached: "en" | "es" = "en";
let readAt = 0;
let reading: Promise<void> | null = null;

/** Relee la preferencia `locale` de la base y actualiza el idioma en memoria. */
export function refreshCoreLocale(): Promise<void> {
  if (reading) return reading;
  reading = (async () => {
    try {
      cached = parseLocale(await preferences.get("locale"));
    } catch {
      /* sin base de datos (tests de módulos sueltos): se queda el último idioma */
    } finally {
      readAt = Date.now();
      reading = null;
    }
  })();
  return reading;
}

/** Fija el idioma en memoria tras guardar la preferencia `locale`. */
export function setCoreLocale(value: unknown): void {
  cached = parseLocale(typeof value === "string" ? value : null);
  readAt = Date.now();
}

export function coreLocale(): "en" | "es" {
  if (Date.now() - readAt > REFRESH_MS) void refreshCoreLocale();
  return cached;
}

export const ct = makeTranslator(esCore, () => coreLocale() === "es");
