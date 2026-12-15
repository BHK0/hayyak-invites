import { StrictMode, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import "./index.css";
import "./lib/theme";
import { App } from "./App";
import { BackendContext } from "./backend/context";
import { ConvexRoot } from "./backend/convexBackend";
import { ToastProvider } from "./components/toast";

const root = createRoot(document.getElementById("root")!);
const render = (tree: ReactNode) =>
  root.render(
    <StrictMode>
      <ToastProvider>{tree}</ToastProvider>
    </StrictMode>,
  );

// Development-only: open the app with ?mock=1 to see every screen with made-up data,
// no sign-in and no server. `import.meta.env.DEV` is a constant `false` in production
// builds, so this branch and the whole src/mock/ folder are left out of the bundle.
if (import.meta.env.DEV && new URLSearchParams(window.location.search).has("mock")) {
  void import("./mock/mockBackend").then(({ createMockBackend }) => {
    const backend = createMockBackend(new URLSearchParams(window.location.search));
    render(
      <BackendContext.Provider value={backend}>
        <App />
      </BackendContext.Provider>,
    );
  });
} else {
  render(
    <ConvexRoot>
      <App />
    </ConvexRoot>,
  );
}
