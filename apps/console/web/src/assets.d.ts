// Vite side-effect style imports have no type declarations of their own.
declare module "*.css";

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
