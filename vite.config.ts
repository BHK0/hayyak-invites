import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

// ogg-opus-decoder can also load a 4 MB speech-enhancing build of its decoder. Nothing here asks for it,
// so it is left out of the build.
const LEFT_OUT = "virtual:opus-ml-left-out";
const withoutOpusMl: Plugin = {
  name: "without-opus-ml",
  enforce: "pre",
  resolveId: (id) => (id === "@wasm-audio-decoders/opus-ml" ? LEFT_OUT : null),
  load: (id) => (id === LEFT_OUT ? "export {};" : null),
};

export default defineConfig({
  plugins: [react(), tailwindcss(), withoutOpusMl],
});
