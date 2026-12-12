// Secrets are optional and aren't present during a clean "wrangler types".
interface Bindings {
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
  API_KEY?: string;
  ADMIN_KEY?: string;
  YOUTUBE_COOKIE?: string;
  YT_VISITOR_DATA?: string;
  YT_PO_TOKEN?: string;
}
declare module '*.wasm' {
  const module: WebAssembly.Module;
  export default module;
}
