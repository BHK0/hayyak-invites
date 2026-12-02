import type { ContextType } from "react";
import { BrowserRouter, Navigate, Route, Routes } from "react-router-dom";
import { useBackend, SessionContext } from "./backend/context";
import { AppShell, InboxShell } from "./components/AppShell";
import { Spinner } from "./components/ui";
import { ErrorBoundary } from "./components/boundary";
import { useSettledMe } from "./backend/useSettledMe";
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
  // a session that drops for a moment (phone back from the background) keeps the app in place
  const me = useSettledMe(useBackend().useMe());

  if (me === undefined) {
    return (
      <div className="flex min-h-dvh items-center justify-center" aria-busy="true">
        <Spinner className="size-7" />
      </div>
    );
  }
  if (me.status === "signedOut") return <SignIn />;
  if (me.status === "notAllowed") return <NotAllowed email={me.email} />;

  const session: Session = { email: me.email, role: me.role, assignee: me.assignee ?? null };

  // A "محادثات فقط" account gets the inbox only; every other address leads back to it.
  // Each screen has its own boundary inside the shell; this one only catches what escapes them.
  return <ErrorBoundary>{me.role === "inbox" ? <InboxApp session={session} /> : <StaffApp session={session} />}</ErrorBoundary>;
}

type Session = NonNullable<ContextType<typeof SessionContext>>;

function InboxApp({ session }: { session: Session }) {
  return (
    <SessionContext.Provider value={session}>
      <BrowserRouter>
        <Routes>
          <Route element={<InboxShell />}>
            <Route path="inbox" element={<InboxScreen />} />
            <Route path="inbox/:id" element={<InboxScreen />} />
            <Route path="*" element={<Navigate to="/inbox" replace />} />
          </Route>
        </Routes>
      </BrowserRouter>
    </SessionContext.Provider>
  );
}

function StaffApp({ session }: { session: Session }) {
  return (
    <SessionContext.Provider value={session}>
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
