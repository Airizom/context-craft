export const STATE_KEY_SELECTED = "contextCraft.selectedPaths";
export const MAX_PREVIEW_BYTES = 200_000;

// Safety caps to avoid OOM when traversing very large folders
// Applies to total file paths collected across the current selection run
export const MAX_COLLECTED_FILES = 10000;

// Upper bound on the total size (in UTF-16 code units, including XML markup and
// CDATA escaping) of the Copy Selected clipboard payload. Keeps the joined string
// well below V8's maximum string length and limits extension host memory use.
export const MAX_COPY_PAYLOAD_CHARS = 50_000_000;
