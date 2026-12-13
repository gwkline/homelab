// Vite side-effect style imports have no type declarations of their own.
declare module "*.css";

interface ImportMetaEnv {
  readonly VITE_PANEL_ORIGIN: string | undefined;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
