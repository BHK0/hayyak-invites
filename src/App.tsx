import { BrowserRouter, Navigate, Route, Routes } from "react-router-dom";
import { useBackend, SessionContext } from "./backend/context";
import { AppShell } from "./components/AppShell";
import { Spinner } from "./components/ui";
import { SignIn, NotAllowed } from "./screens/SignIn";
import { DashboardScreen } from "./screens/Dashboard";
import { GuestsScreen } from "./screens/Guests";
import { TemplatesScreen } from "./screens/Templates";
import { TemplateEditor } from "./screens/TemplateEditor";
import { SendScreen } from "./screens/Send";
import { CampaignScreen } from "./screens/Campaign";
import { InboxScreen } from "./screens/Inbox";
import { SettingsScreen } from "./screens/Settings";

export function App() {
  const me = useBackend().useMe();

  if (me === undefined) {
    return (
      <div className="flex min-h-dvh items-center justify-center" aria-busy="true">
        <Spinner className="size-7" />
      </div>
    );
  }
  if (me.status === "signedOut") return <SignIn />;
  if (me.status === "notAllowed") return <NotAllowed email={me.email} />;

  return (
    <SessionContext.Provider value={{ email: me.email, role: me.role }}>
      <BrowserRouter>
        <Routes>
          <Route element={<AppShell />}>
            <Route index element={<DashboardScreen />} />
            <Route path="guests" element={<GuestsScreen />} />
            <Route path="templates" element={<TemplatesScreen />} />
            <Route path="templates/:id" element={<TemplateEditor />} />
            <Route path="send" element={<SendScreen />} />
            <Route path="send/:id" element={<CampaignScreen />} />
            <Route path="inbox" element={<InboxScreen />} />
            <Route path="inbox/:id" element={<InboxScreen />} />
            <Route path="settings" element={<SettingsScreen />} />
            <Route path="*" element={<Navigate to="/" replace />} />
          </Route>
        </Routes>
      </BrowserRouter>
    </SessionContext.Provider>
  );
}
