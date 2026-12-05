/**
 * Client-side mirror of backend/config/afterService.js (ALLOWED_FILE_TYPES, size/count limits).
 * Only used to reject obviously wrong files before uploading — the backend re-checks extension,
 * size and magic bytes and is the real boundary. Keep both lists in sync when adding a type.
 */
export type AfterServiceFileCategory = "firmware" | "pdf" | "document" | "image" | "archive" | "application" | "other";

export const AFTER_SERVICE_FILE_TYPES: Record<string, AfterServiceFileCategory> = {
  bin: "firmware",
  hex: "firmware",
  ori: "firmware",
  mod: "firmware",
  pdf: "pdf",
  txt: "document",
  doc: "document",
  docx: "document",
  xls: "document",
  xlsx: "document",
  jpg: "image",
  jpeg: "image",
  png: "image",
  webp: "image",
  zip: "archive",
  rar: "archive",
  "7z": "archive",
  exe: "application",
  msi: "application",
  apk: "application",
};

export const AFTER_SERVICE_MAX_FILE_MB = 20;
export const AFTER_SERVICE_MAX_FILE_BYTES = AFTER_SERVICE_MAX_FILE_MB * 1024 * 1024;
export const AFTER_SERVICE_MAX_FILES = 20;
export const AFTER_SERVICE_TITLE_MAX = 200;
export const AFTER_SERVICE_DESCRIPTION_MAX = 10000;

/** For the <input type="file" accept> attribute. */
export const AFTER_SERVICE_ACCEPT = Object.keys(AFTER_SERVICE_FILE_TYPES)
  .map((ext) => `.${ext}`)
  .join(",");

export const getFileExtension = (name: string): string => {
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : "";
};

export const getFileCategory = (name: string): AfterServiceFileCategory =>
  AFTER_SERVICE_FILE_TYPES[getFileExtension(name)] ?? "other";

/** null when the file may be uploaded, otherwise a user-facing reason. */
export const validateAfterServiceFile = (file: File): string | null => {
  if (!AFTER_SERVICE_FILE_TYPES[getFileExtension(file.name)]) return "File type not allowed";
  if (file.size === 0) return "File is empty";
  if (file.size > AFTER_SERVICE_MAX_FILE_BYTES) return `Larger than ${AFTER_SERVICE_MAX_FILE_MB} MB`;
  return null;
};

export const formatFileSize = (bytes: number): string => {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB"];
  const i = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  const value = bytes / 1024 ** i;
  return `${value >= 10 || i === 0 ? Math.round(value) : value.toFixed(1)} ${units[i]}`;
};
